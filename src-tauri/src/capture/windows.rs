//! Windows capture backends: WASAPI for audio (loopback of the default output for "system",
//! the default input for "mic") and GDI for the screen (the primary display, scaled down with
//! HALFTONE filtering straight into the GRID_W x GRID_H thumbnail).
//!
//! Each capture runs on its own thread until its stop flag is set.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use windows::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject, GdiFlush, GetDC, ReleaseDC, SelectObject,
    SetBrushOrgEx, SetStretchBltMode, StretchBlt, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS, HALFTONE,
    HGDIOBJ, SRCCOPY,
};
use windows::Win32::Media::Audio::{
    eCapture, eConsole, eRender, IAudioCaptureClient, IAudioClient, IMMDevice, IMMDeviceEnumerator, MMDeviceEnumerator,
    AUDCLNT_BUFFERFLAGS_SILENT, AUDCLNT_SHAREMODE_SHARED, AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM,
    AUDCLNT_STREAMFLAGS_LOOPBACK, AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY, WAVEFORMATEX, WAVEFORMATEXTENSIBLE,
};
use windows::Win32::Media::KernelStreaming::{KSDATAFORMAT_SUBTYPE_PCM, WAVE_FORMAT_EXTENSIBLE};
use windows::Win32::Media::Multimedia::{KSDATAFORMAT_SUBTYPE_IEEE_FLOAT, WAVE_FORMAT_IEEE_FLOAT};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoTaskMemFree, CoUninitialize, CLSCTX_ALL, COINIT_MULTITHREADED};
use windows::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN};

use super::{Shared, Stopper, GRID_H, GRID_W};

/// Sets the stop flag and waits for the capture thread.
struct ThreadStopper {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}

impl Stopper for ThreadStopper {
    fn stop(mut self: Box<Self>) {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

/// Run `body` on a new thread. It calls `started` once capture is running (or returns an error
/// first). Returns after that, with the error if it failed to start.
fn spawn_capture(
    name: &str,
    shared: Arc<Shared>,
    body: impl FnOnce(Arc<Shared>, &AtomicBool, &mut dyn FnMut()) -> Result<(), String> + Send + 'static,
) -> Result<Box<dyn Stopper>, String> {
    let stop = Arc::new(AtomicBool::new(false));
    let (ready_tx, ready_rx) = mpsc::channel::<Result<(), String>>();
    let thread = thread::Builder::new()
        .name(name.into())
        .spawn({
            let stop = stop.clone();
            move || {
                let mut started = || {
                    let _ = ready_tx.send(Ok(()));
                };
                if let Err(e) = body(shared.clone(), &stop, &mut started) {
                    let _ = ready_tx.send(Err(e.clone()));
                    shared.end(Some(e));
                }
            }
        })
        .map_err(|e| e.to_string())?;
    match ready_rx.recv() {
        Ok(Ok(())) => Ok(Box::new(ThreadStopper { stop, thread: Some(thread) })),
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

/// Windows errors, with the HRESULT (some carry no message text).
fn err(e: windows::core::Error) -> String {
    let msg = e.message();
    let msg = msg.trim();
    let code = e.code().0 as u32;
    if msg.is_empty() { format!("error 0x{code:08X}") } else { format!("{msg} (0x{code:08X})") }
}

// ---- audio ------------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq)]
enum SampleFormat {
    F32,
    I16,
    I32,
}

/// Mono sample decoding for the stream's mix format.
#[derive(Clone, Copy, Debug)]
struct Format {
    sample: SampleFormat,
    channels: usize,
    block_align: usize,
}

/// # Safety
/// `fmt` must point to a valid WAVEFORMATEX (and its extensible tail when the tag says so).
unsafe fn read_format(fmt: *const WAVEFORMATEX) -> Result<Format, String> {
    let f = unsafe { *fmt };
    let tag = f.wFormatTag as u32;
    let bits = f.wBitsPerSample;
    let float = if tag == WAVE_FORMAT_EXTENSIBLE {
        let ext = unsafe { *(fmt as *const WAVEFORMATEXTENSIBLE) };
        let sub = ext.SubFormat;
        if sub == KSDATAFORMAT_SUBTYPE_IEEE_FLOAT {
            true
        } else if sub == KSDATAFORMAT_SUBTYPE_PCM {
            false
        } else {
            return Err("unsupported audio format".into());
        }
    } else {
        tag == WAVE_FORMAT_IEEE_FLOAT
    };
    let sample = match (float, bits) {
        (true, 32) => SampleFormat::F32,
        (false, 16) => SampleFormat::I16,
        (false, 32) => SampleFormat::I32,
        _ => return Err(format!("unsupported audio sample format ({bits}-bit)")),
    };
    Ok(Format { sample, channels: f.nChannels.max(1) as usize, block_align: f.nBlockAlign as usize })
}

/// Average one interleaved frame to a mono sample in -1..1.
fn mono(frame: &[u8], fmt: Format) -> f32 {
    let sum: f32 = match fmt.sample {
        SampleFormat::F32 => frame.chunks_exact(4).map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]])).sum(),
        SampleFormat::I16 => frame.chunks_exact(2).map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32768.0).sum(),
        SampleFormat::I32 => {
            frame.chunks_exact(4).map(|b| i32::from_le_bytes([b[0], b[1], b[2], b[3]]) as f32 / 2_147_483_648.0).sum()
        }
    };
    sum / fmt.channels as f32
}

/// Releases COM on the capture thread when it ends.
struct ComGuard;
impl Drop for ComGuard {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

fn audio_thread(system: bool, shared: Arc<Shared>, stop: &AtomicBool, started: &mut dyn FnMut()) -> Result<(), String> {
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.ok().map_err(err)?;
    let _com = ComGuard;
    unsafe {
        let enumerator: IMMDeviceEnumerator = CoCreateInstance(&MMDeviceEnumerator, None, CLSCTX_ALL).map_err(err)?;
        // Loopback records what an output device plays; otherwise record the default input.
        let device = enumerator
            .GetDefaultAudioEndpoint(if system { eRender } else { eCapture }, eConsole)
            .map_err(|e| if system { format!("no audio output device: {}", err(e)) } else { format!("no microphone: {}", err(e)) })?;
        let (client, format) = open_client(&device, system)?;
        let capture: IAudioCaptureClient = client.GetService().map_err(err)?;
        client.Start().map_err(err)?;
        started();

        let mut last_data = Instant::now();
        while !stop.load(Ordering::SeqCst) {
            thread::sleep(Duration::from_millis(10));
            let mut got = false;
            loop {
                let packet = capture.GetNextPacketSize().map_err(err)?;
                if packet == 0 {
                    break;
                }
                let mut data = std::ptr::null_mut();
                let mut frames = 0u32;
                let mut flags = 0u32;
                capture.GetBuffer(&mut data, &mut frames, &mut flags, None, None).map_err(err)?;
                if let Ok(mut ring) = shared.ring.lock() {
                    if let Some(ring) = ring.as_mut() {
                        let silent = flags & (AUDCLNT_BUFFERFLAGS_SILENT.0 as u32) != 0;
                        if silent || data.is_null() {
                            (0..frames).for_each(|_| ring.push(0.0));
                        } else {
                            let bytes = std::slice::from_raw_parts(data, frames as usize * format.block_align);
                            for frame in bytes.chunks_exact(format.block_align) {
                                ring.push(mono(frame, format));
                            }
                        }
                    }
                }
                capture.ReleaseBuffer(frames).map_err(err)?;
                got = true;
            }
            // Loopback delivers nothing while nothing plays: don't leave the last sound frozen.
            if got {
                last_data = Instant::now();
            } else if last_data.elapsed() > Duration::from_millis(100) {
                if let Ok(mut ring) = shared.ring.lock() {
                    if let Some(ring) = ring.as_mut() {
                        (0..super::analyser::FFT_SIZE).for_each(|_| ring.push(0.0));
                    }
                }
                last_data = Instant::now();
            }
        }
        let _ = client.Stop();
    }
    Ok(())
}

const BUFFER_100NS: i64 = 1_000_000; // 100 ms

/// Open the device in its own mix format; if that's refused (or one we can't decode, e.g. some
/// multi-channel virtual devices), open it as 48 kHz stereo float and let Windows convert.
unsafe fn open_client(device: &IMMDevice, system: bool) -> Result<(IAudioClient, Format), String> {
    let base = if system { AUDCLNT_STREAMFLAGS_LOOPBACK } else { 0 };
    unsafe {
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(err)?;
        let mix = client.GetMixFormat().map_err(err)?;
        let native = read_format(mix).and_then(|format| {
            client.Initialize(AUDCLNT_SHAREMODE_SHARED, base, BUFFER_100NS, 0, mix, None).map_err(err)?;
            Ok(format)
        });
        CoTaskMemFree(Some(mix as *const _));
        if let Ok(format) = native {
            return Ok((client, format));
        }

        // A failed Initialize leaves the client unusable: start over with a fresh one.
        let client: IAudioClient = device.Activate(CLSCTX_ALL, None).map_err(err)?;
        let wanted = WAVEFORMATEX {
            wFormatTag: WAVE_FORMAT_IEEE_FLOAT as u16,
            nChannels: 2,
            nSamplesPerSec: 48_000,
            nAvgBytesPerSec: 48_000 * 8,
            nBlockAlign: 8,
            wBitsPerSample: 32,
            cbSize: 0,
        };
        let flags = base | AUDCLNT_STREAMFLAGS_AUTOCONVERTPCM | AUDCLNT_STREAMFLAGS_SRC_DEFAULT_QUALITY;
        client.Initialize(AUDCLNT_SHAREMODE_SHARED, flags, BUFFER_100NS, 0, &wanted, None).map_err(|e| {
            let native = native.err().unwrap_or_default();
            format!("couldn't open the audio device: {native}; as 48 kHz stereo: {}", err(e))
        })?;
        Ok((client, Format { sample: SampleFormat::F32, channels: 2, block_align: 8 }))
    }
}

pub fn start_audio(system: bool, shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    spawn_capture("capture-audio", shared, move |shared, stop, started| audio_thread(system, shared, stop, started))
}

// ---- screen -----------------------------------------------------------------------------------

const FRAME_INTERVAL: Duration = Duration::from_millis(40);

fn screen_thread(shared: Arc<Shared>, stop: &AtomicBool, started: &mut dyn FnMut()) -> Result<(), String> {
    unsafe {
        let screen = GetDC(None);
        if screen.is_invalid() {
            return Err("couldn't open the screen".into());
        }
        let mem = CreateCompatibleDC(Some(screen));
        let info = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: GRID_W as i32,
                biHeight: -(GRID_H as i32), // top-down rows
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let mut bits = std::ptr::null_mut();
        let dib = match CreateDIBSection(Some(screen), &info, DIB_RGB_COLORS, &mut bits, None, 0) {
            Ok(dib) if !bits.is_null() => dib,
            _ => {
                let _ = DeleteDC(mem);
                ReleaseDC(None, screen);
                return Err("couldn't create the capture bitmap".into());
            }
        };
        let old = SelectObject(mem, HGDIOBJ(dib.0));
        // HALFTONE averages every source pixel under each thumbnail pixel.
        SetStretchBltMode(mem, HALFTONE);
        let _ = SetBrushOrgEx(mem, 0, 0, None);
        started();

        let mut result = Ok(());
        while !stop.load(Ordering::SeqCst) {
            let t = Instant::now();
            let (w, h) = (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN));
            let ok = if w == GRID_W as i32 && h == GRID_H as i32 {
                BitBlt(mem, 0, 0, w, h, Some(screen), 0, 0, SRCCOPY).is_ok()
            } else {
                StretchBlt(mem, 0, 0, GRID_W as i32, GRID_H as i32, Some(screen), 0, 0, w, h, SRCCOPY).as_bool()
            };
            if !ok {
                result = Err("screen capture failed".to_string());
                break;
            }
            let _ = GdiFlush();
            let bgra = std::slice::from_raw_parts(bits as *const u8, GRID_W * GRID_H * 4);
            let mut rgba = vec![0u8; bgra.len()];
            for (o, i) in rgba.chunks_exact_mut(4).zip(bgra.chunks_exact(4)) {
                o.copy_from_slice(&[i[2], i[1], i[0], 255]);
            }
            if let Ok(mut slot) = shared.frame.lock() {
                *slot = Some(rgba);
            }
            thread::sleep(FRAME_INTERVAL.saturating_sub(t.elapsed()));
        }

        SelectObject(mem, old);
        let _ = DeleteObject(HGDIOBJ(dib.0));
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
        result
    }
}

/// Mirrors the primary display (Windows has no picker for this).
pub fn start_screen(shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    spawn_capture("capture-screen", shared, screen_thread)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture::analyser::SampleRing;

    #[test]
    fn mono_mixes_formats() {
        let f32s = Format { sample: SampleFormat::F32, channels: 2, block_align: 8 };
        let frame: Vec<u8> = [0.5f32, -0.25].iter().flat_map(|v| v.to_le_bytes()).collect();
        assert!((mono(&frame, f32s) - 0.125).abs() < 1e-6);
        let i16s = Format { sample: SampleFormat::I16, channels: 2, block_align: 4 };
        let frame: Vec<u8> = [16384i16, 16384].iter().flat_map(|v| v.to_le_bytes()).collect();
        assert!((mono(&frame, i16s) - 0.5).abs() < 1e-6);
    }

    fn audio(system: bool) {
        let shared = Arc::new(Shared::default());
        *shared.ring.lock().unwrap() = Some(SampleRing::new());
        let stopper = start_audio(system, shared.clone()).expect("start");
        thread::sleep(Duration::from_millis(600));
        let samples = shared.ring.lock().unwrap().as_ref().unwrap().snapshot();
        let peak = samples.iter().fold(0f32, |m, s| m.max(s.abs()));
        println!("{} peak: {peak}", if system { "system audio" } else { "mic" });
        assert!(!shared.ended.load(Ordering::SeqCst), "still running");
        stopper.stop();
    }

    /// `cargo test -- --ignored` on Windows (or under Wine).
    #[test]
    #[ignore = "needs an audio output"]
    fn system_audio_capture_runs() {
        audio(true);
    }

    #[test]
    #[ignore = "needs a microphone"]
    fn mic_capture_runs() {
        audio(false);
    }

    #[test]
    #[ignore = "needs a display"]
    fn screen_capture_runs() {
        let shared = Arc::new(Shared::default());
        let stopper = start_screen(shared.clone()).expect("start");
        thread::sleep(Duration::from_millis(300));
        let frame = shared.frame.lock().unwrap().clone().expect("a frame");
        assert_eq!(frame.len(), GRID_W * GRID_H * 4);
        println!("screen thumbnail top-left pixel: {:?}", &frame[..4]);
        stopper.stop();
    }
}
