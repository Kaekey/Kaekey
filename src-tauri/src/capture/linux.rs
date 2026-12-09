//! Linux capture backends: PipeWire for audio, and the xdg-desktop-portal ScreenCast (which hands
//! out a PipeWire stream) for the screen. Works on Wayland and X11 alike.
//!
//! Each stream runs its own PipeWire main loop on a dedicated thread; `Stopper::stop` quits it.

use std::cell::Cell;
use std::os::fd::OwnedFd;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use ashpd::desktop::screencast::{CursorMode, Screencast, SelectSourcesOptions, SourceType};
use ashpd::desktop::PersistMode;
use pipewire as pw;
use pw::properties::properties;
use pw::spa;
use pw::spa::param::format::{FormatProperties, MediaSubtype, MediaType};
use pw::spa::param::video::VideoFormat;
use pw::spa::pod::Pod;
use pw::stream::{StreamBox, StreamFlags, StreamState};
use tauri::{AppHandle, Manager};

use super::{Shared, Stopper, GRID_H, GRID_W};

/// Quits a stream's PipeWire loop and waits for its thread.
struct LoopStopper {
    quit: pw::channel::Sender<()>,
    /// Tells a reconnecting stream that this quit is final.
    stopping: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
    /// Screen only: closes the portal session.
    portal: Option<tokio::sync::oneshot::Sender<()>>,
}

impl Stopper for LoopStopper {
    fn stop(mut self: Box<Self>) {
        self.stopping.store(true, Ordering::SeqCst);
        let _ = self.quit.send(());
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
        if let Some(portal) = self.portal.take() {
            let _ = portal.send(());
        }
    }
}

/// Run `body` (which builds and connects a stream) on a new thread with its own main loop.
/// Returns once the stream is connected, or with the error that prevented it. `body` gets a flag
/// that is set when the capture is being stopped for good (vs. its loop quitting to reconnect).
fn spawn_loop(
    name: &str,
    shared: Arc<Shared>,
    body: impl FnOnce(&pw::main_loop::MainLoopRc, Arc<Shared>, &mut dyn FnMut(), &AtomicBool) -> Result<(), pw::Error>
        + Send
        + 'static,
) -> Result<LoopStopper, String> {
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let (quit_tx, quit_rx) = pw::channel::channel::<()>();
    let stopping = Arc::new(AtomicBool::new(false));
    let stopping_thread = stopping.clone();
    let thread = thread::Builder::new()
        .name(name.into())
        .spawn(move || {
            pw::init();
            let result = (|| {
                let mainloop = pw::main_loop::MainLoopRc::new(None)?;
                let _quit = quit_rx.attach(mainloop.loop_(), {
                    let mainloop = mainloop.clone();
                    move |_| mainloop.quit()
                });
                let mut started = || {
                    let _ = ready_tx.send(Ok(()));
                };
                body(&mainloop, shared.clone(), &mut started, &stopping_thread)
            })();
            if let Err(e) = result {
                let msg = e.to_string();
                let _ = ready_tx.send(Err(msg.clone()));
                shared.end(Some(msg));
            }
        })
        .map_err(|e| e.to_string())?;
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(LoopStopper { quit: quit_tx, stopping, thread: Some(thread), portal: None }),
        Ok(Err(e)) => {
            let _ = thread.join();
            Err(e)
        }
        Err(_) => {
            let _ = thread.join();
            Err("capture thread exited".into())
        }
    }
}

fn serialize(obj: pw::spa::pod::Object) -> Vec<u8> {
    pw::spa::pod::serialize::PodSerializer::serialize(std::io::Cursor::new(Vec::new()), &pw::spa::pod::Value::Object(obj))
        .expect("serializing a format pod")
        .0
        .into_inner()
}

/// A screen stream that leaves the graph (sharing stopped from the system) ends the session.
fn watch_state(shared: &Shared, old: &StreamState, new: &StreamState) {
    match new {
        StreamState::Error(e) => shared.end(Some(e.clone())),
        StreamState::Unconnected if !matches!(old, StreamState::Unconnected) => shared.end(None),
        _ => {}
    }
}

// ---- audio ------------------------------------------------------------------------------------

/// How long a dropped audio stream keeps trying to come back before the capture ends.
const RECONNECT_FOR: Duration = Duration::from_secs(10);
const RECONNECT_DELAY: Duration = Duration::from_millis(500);

struct AudioData {
    format: spa::param::audio::AudioInfoRaw,
    shared: Arc<Shared>,
    mainloop: pw::main_loop::MainLoopRc,
    streaming: Rc<Cell<Option<Instant>>>,
}

/// Connect one capture stream and run the loop until it quits: stopped for good, or the stream
/// dropped (its device went away, profile change, PipeWire restart) and should be reconnected.
fn run_audio_stream(
    mainloop: &pw::main_loop::MainLoopRc,
    system: bool,
    shared: &Arc<Shared>,
    streaming: &Rc<Cell<Option<Instant>>>,
    connected: &mut dyn FnMut(),
) -> Result<(), pw::Error> {
    let context = pw::context::ContextRc::new(mainloop, None)?;
    let core = context.connect_rc(None)?;
    // PipeWire itself went away (restart): leave the loop and reconnect.
    let _core_listener = core
        .add_listener_local()
        .error({
            let mainloop = mainloop.clone();
            move |id, _seq, _res, _msg| {
                if id == pw::core::PW_ID_CORE {
                    mainloop.quit();
                }
            }
        })
        .register();
    let mut props = properties! {
        *pw::keys::MEDIA_TYPE => "Audio",
        *pw::keys::MEDIA_CATEGORY => "Capture",
        *pw::keys::MEDIA_ROLE => "Music",
        *pw::keys::APP_NAME => "Kaekey",
        *pw::keys::NODE_NAME => "kaekey-audio-visualizer",
        *pw::keys::NODE_DESCRIPTION => "Kaekey audio visualizer",
    };
    if system {
        props.insert(*pw::keys::STREAM_CAPTURE_SINK, "true");
    }
    let stream = StreamBox::new(&core, "kaekey-audio-visualizer", props)?;
    let data = AudioData { format: Default::default(), shared: shared.clone(), mainloop: mainloop.clone(), streaming: streaming.clone() };
    let _listener = stream
        .add_local_listener_with_user_data(data)
        .state_changed(|_, data, old, new| match new {
            StreamState::Streaming => data.streaming.set(Some(Instant::now())),
            StreamState::Error(_) => data.mainloop.quit(),
            StreamState::Unconnected if !matches!(old, StreamState::Unconnected) => data.mainloop.quit(),
            _ => {}
        })
        .param_changed(|_, data, id, param| {
            let Some(param) = param else { return };
            if id != pw::spa::param::ParamType::Format.as_raw() {
                return;
            }
            if let Ok((MediaType::Audio, MediaSubtype::Raw)) = pw::spa::param::format_utils::parse_format(param) {
                let _ = data.format.parse(param);
            }
        })
        .process(|stream, data| {
            let Some(mut buffer) = stream.dequeue_buffer() else { return };
            let datas = buffer.datas_mut();
            let Some(d) = datas.first_mut() else { return };
            let channels = data.format.channels().max(1) as usize;
            let size = d.chunk().size() as usize;
            let offset = d.chunk().offset() as usize;
            let Some(bytes) = d.data() else { return };
            let Some(bytes) = bytes.get(offset..offset.saturating_add(size)) else { return };
            let Ok(mut ring) = data.shared.ring.lock() else { return };
            let Some(ring) = ring.as_mut() else { return };
            for frame in bytes.chunks_exact(4 * channels) {
                let sum: f32 = frame
                    .chunks_exact(4)
                    .map(|s| f32::from_le_bytes([s[0], s[1], s[2], s[3]]))
                    .sum();
                ring.push(sum / channels as f32);
            }
        })
        .register()?;

    // F32 interleaved; rate and channels left open to take the graph's native ones.
    let mut info = spa::param::audio::AudioInfoRaw::new();
    info.set_format(spa::param::audio::AudioFormat::F32LE);
    let values = serialize(pw::spa::pod::Object {
        type_: pw::spa::utils::SpaTypes::ObjectParamFormat.as_raw(),
        id: pw::spa::param::ParamType::EnumFormat.as_raw(),
        properties: info.into(),
    });
    let mut params = [Pod::from_bytes(&values).expect("format pod")];
    stream.connect(
        spa::utils::Direction::Input,
        None,
        StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS,
        &mut params,
    )?;
    connected();
    mainloop.run();
    Ok(())
}

/// `system`: capture what's playing on the default output (its monitor); otherwise the default mic.
/// A dropped stream is reconnected for up to RECONNECT_FOR before the capture ends.
pub fn start_audio(system: bool, shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    let stopper = spawn_loop("capture-audio", shared, move |mainloop, shared, started, stopping| {
        let streaming = Rc::new(Cell::new(None::<Instant>));
        let mut first = true;
        let mut since = Instant::now(); // when the stream was last known healthy
        loop {
            let mut connected = || {
                if first {
                    first = false;
                    started();
                }
            };
            let result = run_audio_stream(mainloop, system, &shared, &streaming, &mut connected);
            if first {
                return result; // never connected: report the error to the caller
            }
            if stopping.load(Ordering::SeqCst) {
                return Ok(());
            }
            // It was streaming until it dropped just now: start the reconnect window from here.
            if streaming.take().is_some() {
                since = Instant::now();
            }
            if since.elapsed() > RECONNECT_FOR {
                let why = result.err().map(|e| e.to_string()).unwrap_or_else(|| "the audio device went away".into());
                shared.end(Some(why));
                return Ok(());
            }
            thread::sleep(RECONNECT_DELAY);
            if stopping.load(Ordering::SeqCst) {
                return Ok(());
            }
        }
    })?;
    Ok(Box::new(stopper))
}

// ---- screen -----------------------------------------------------------------------------------

struct VideoData {
    format: spa::param::video::VideoInfoRaw,
    shared: Arc<Shared>,
}

/// Byte offsets of R, G, B within a pixel, and the pixel size, for the formats we accept.
fn layout(format: VideoFormat) -> Option<([usize; 3], usize)> {
    Some(match format {
        VideoFormat::RGBx | VideoFormat::RGBA => ([0, 1, 2], 4),
        VideoFormat::BGRx | VideoFormat::BGRA => ([2, 1, 0], 4),
        VideoFormat::xRGB | VideoFormat::ARGB => ([1, 2, 3], 4),
        VideoFormat::xBGR | VideoFormat::ABGR => ([3, 2, 1], 4),
        VideoFormat::RGB => ([0, 1, 2], 3),
        VideoFormat::BGR => ([2, 1, 0], 3),
        _ => return None,
    })
}

/// Average a frame down to a GRID_W x GRID_H RGBA thumbnail, sampling a few points per cell
/// (cheap even for 4K frames).
pub fn thumbnail(bytes: &[u8], width: usize, height: usize, stride: usize, rgb: [usize; 3], bpp: usize) -> Option<Vec<u8>> {
    const SAMPLES: usize = 6; // per axis, per cell
    if width == 0 || height == 0 || stride < width * bpp || bytes.len() < stride * (height - 1) + width * bpp {
        return None;
    }
    let mut out = vec![0u8; GRID_W * GRID_H * 4];
    for gy in 0..GRID_H {
        for gx in 0..GRID_W {
            let (mut r, mut g, mut b) = (0u32, 0u32, 0u32);
            for sy in 0..SAMPLES {
                let y = ((gy * SAMPLES + sy) * 2 + 1) * height / (GRID_H * SAMPLES * 2);
                for sx in 0..SAMPLES {
                    let x = ((gx * SAMPLES + sx) * 2 + 1) * width / (GRID_W * SAMPLES * 2);
                    let p = y * stride + x * bpp;
                    r += bytes[p + rgb[0]] as u32;
                    g += bytes[p + rgb[1]] as u32;
                    b += bytes[p + rgb[2]] as u32;
                }
            }
            let n = (SAMPLES * SAMPLES) as u32;
            let o = (gy * GRID_W + gx) * 4;
            out[o] = (r / n) as u8;
            out[o + 1] = (g / n) as u8;
            out[o + 2] = (b / n) as u8;
            out[o + 3] = 255;
        }
    }
    Some(out)
}

fn screen_stream(fd: OwnedFd, node: u32, shared: Arc<Shared>) -> Result<LoopStopper, String> {
    spawn_loop("capture-screen", shared, move |mainloop, shared, started, _stopping| {
        let context = pw::context::ContextRc::new(mainloop, None)?;
        let core = context.connect_fd_rc(fd, None)?;
        let stream = StreamBox::new(
            &core,
            "kaekey-screen-sync",
            properties! {
                *pw::keys::MEDIA_TYPE => "Video",
                *pw::keys::MEDIA_CATEGORY => "Capture",
                *pw::keys::MEDIA_ROLE => "Screen",
                *pw::keys::APP_NAME => "Kaekey",
            },
        )?;
        let _listener = stream
            .add_local_listener_with_user_data(VideoData { format: Default::default(), shared })
            .state_changed(|_, data, old, new| watch_state(&data.shared, &old, &new))
            .param_changed(|_, data, id, param| {
                let Some(param) = param else { return };
                if id != pw::spa::param::ParamType::Format.as_raw() {
                    return;
                }
                if let Ok((MediaType::Video, MediaSubtype::Raw)) = pw::spa::param::format_utils::parse_format(param) {
                    let _ = data.format.parse(param);
                }
            })
            .process(|stream, data| {
                let Some(mut buffer) = stream.dequeue_buffer() else { return };
                let Some((rgb, bpp)) = layout(data.format.format()) else { return };
                let size = data.format.size();
                let (width, height) = (size.width as usize, size.height as usize);
                let datas = buffer.datas_mut();
                let Some(d) = datas.first_mut() else { return };
                let chunk = d.chunk();
                let (offset, len) = (chunk.offset() as usize, chunk.size() as usize);
                let stride = match chunk.stride() {
                    s if s > 0 => s as usize,
                    _ => width * bpp,
                };
                // Unmappable (DMA-BUF) or empty (cursor-only update) buffers carry no pixels: skip.
                let Some(bytes) = d.data() else { return };
                if len == 0 {
                    return;
                }
                let Some(bytes) = bytes.get(offset..(offset + len).min(bytes.len())) else { return };
                if let Some(frame) = thumbnail(bytes, width, height, stride, rgb, bpp) {
                    if let Ok(mut slot) = data.shared.frame.lock() {
                        *slot = Some(frame);
                    }
                }
            })
            .register()?;

        // Raw formats we can read from memory. No modifiers are offered, so the compositor sends
        // shared-memory buffers instead of DMA-BUFs.
        let values = serialize(pw::spa::pod::object!(
            pw::spa::utils::SpaTypes::ObjectParamFormat,
            pw::spa::param::ParamType::EnumFormat,
            pw::spa::pod::property!(FormatProperties::MediaType, Id, MediaType::Video),
            pw::spa::pod::property!(FormatProperties::MediaSubtype, Id, MediaSubtype::Raw),
            pw::spa::pod::property!(
                FormatProperties::VideoFormat,
                Choice,
                Enum,
                Id,
                VideoFormat::BGRx,
                VideoFormat::BGRx,
                VideoFormat::BGRA,
                VideoFormat::RGBx,
                VideoFormat::RGBA,
                VideoFormat::xRGB,
                VideoFormat::ARGB,
                VideoFormat::xBGR,
                VideoFormat::ABGR,
                VideoFormat::RGB,
                VideoFormat::BGR
            ),
            pw::spa::pod::property!(
                FormatProperties::VideoSize,
                Choice,
                Range,
                Rectangle,
                pw::spa::utils::Rectangle { width: 1920, height: 1080 },
                pw::spa::utils::Rectangle { width: 1, height: 1 },
                pw::spa::utils::Rectangle { width: 8192, height: 8192 }
            ),
            pw::spa::pod::property!(
                FormatProperties::VideoFramerate,
                Choice,
                Range,
                Fraction,
                pw::spa::utils::Fraction { num: 30, denom: 1 },
                pw::spa::utils::Fraction { num: 0, denom: 1 },
                pw::spa::utils::Fraction { num: 240, denom: 1 }
            ),
        ));
        let mut params = [Pod::from_bytes(&values).expect("format pod")];
        stream.connect(
            spa::utils::Direction::Input,
            Some(node),
            StreamFlags::AUTOCONNECT | StreamFlags::MAP_BUFFERS,
            &mut params,
        )?;
        started();
        mainloop.run();
        Ok(())
    })
}

/// Lets the portal skip its picker next time (where the desktop supports that).
fn token_path(app: &AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("screencast-restore-token"))
}

/// Ask for a screen through the portal and start reading it. `Ok(None)` if the user cancels.
pub async fn start_screen(app: &AppHandle, shared: Arc<Shared>) -> Result<Option<Box<dyn Stopper>>, String> {
    let err = |e: ashpd::Error| e.to_string();
    let proxy = Screencast::new().await.map_err(err)?;
    let session = proxy.create_session(Default::default()).await.map_err(err)?;
    let token_file = token_path(app);
    let token = token_file.as_ref().and_then(|p| std::fs::read_to_string(p).ok());
    proxy
        .select_sources(
            &session,
            SelectSourcesOptions::default()
                .set_cursor_mode(CursorMode::HIDDEN)
                .set_sources(SourceType::MONITOR)
                .set_multiple(false)
                .set_persist_mode(PersistMode::ExplicitlyRevoked)
                .set_restore_token(token.as_deref().map(str::trim)),
        )
        .await
        .map_err(err)?;
    let streams = match proxy.start(&session, None, Default::default()).await.map_err(err)?.response() {
        Ok(streams) => streams,
        Err(ashpd::Error::Response(ashpd::desktop::ResponseError::Cancelled)) => {
            let _ = session.close().await;
            return Ok(None);
        }
        Err(e) => {
            let _ = session.close().await;
            return Err(e.to_string());
        }
    };
    if let (Some(path), Some(token)) = (&token_file, streams.restore_token()) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, token);
    }
    let Some(node) = streams.streams().first().map(|s| s.pipe_wire_node_id()) else {
        let _ = session.close().await;
        return Err("no screen was shared".into());
    };
    let fd = proxy.open_pipe_wire_remote(&session, Default::default()).await.map_err(err)?;

    let mut stopper = match screen_stream(fd, node, shared) {
        Ok(s) => s,
        Err(e) => {
            let _ = session.close().await;
            return Err(e);
        }
    };
    // The portal session lives until the capture stops.
    let (close_tx, close_rx) = tokio::sync::oneshot::channel::<()>();
    tauri::async_runtime::spawn(async move {
        let _ = close_rx.await;
        let _ = session.close().await;
        drop(proxy);
    });
    stopper.portal = Some(close_tx);
    Ok(Some(Box::new(stopper)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::analyser::SampleRing;

    #[test]
    fn thumbnail_reads_bgrx_with_padding() {
        // 64x36 BGRx frame, left half red, right half blue, with 16 bytes of row padding.
        let (w, h, stride) = (64usize, 36usize, 64 * 4 + 16);
        let mut bytes = vec![0u8; stride * h];
        for y in 0..h {
            for x in 0..w {
                let p = y * stride + x * 4;
                if x < w / 2 { bytes[p + 2] = 255 } else { bytes[p] = 255 } // BGRx: R at 2, B at 0
            }
        }
        let (rgb, bpp) = layout(VideoFormat::BGRx).unwrap();
        let t = thumbnail(&bytes, w, h, stride, rgb, bpp).unwrap();
        assert_eq!(&t[0..4], &[255, 0, 0, 255], "top-left is red");
        let last = (GRID_W * GRID_H - 1) * 4;
        assert_eq!(&t[last..last + 4], &[0, 0, 255, 255], "bottom-right is blue");
    }

    #[test]
    fn thumbnail_rejects_short_buffers() {
        assert!(thumbnail(&[0; 10], 64, 36, 256, [0, 1, 2], 4).is_none());
    }

    /// Captures a moment of system audio through PipeWire: `cargo test -- --ignored --nocapture`.
    #[test]
    #[ignore = "needs a PipeWire session"]
    fn system_audio_capture_runs() {
        let shared = Arc::new(Shared::default());
        *shared.ring.lock().unwrap() = Some(SampleRing::new());
        let stopper = start_audio(true, shared.clone()).expect("start");
        thread::sleep(std::time::Duration::from_millis(800));
        let samples = shared.ring.lock().unwrap().as_ref().unwrap().snapshot();
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        println!("system audio peak over the last {} samples: {peak}", samples.len());
        assert!(!shared.ended.load(std::sync::atomic::Ordering::SeqCst), "stream still running");
        stopper.stop();
    }
}
