//! Screen and audio capture for the live lighting effects (Screen colour sync, Audio visualizer).
//! Desktop-only features: the web app doesn't offer them.
//!
//! The page polls a session with `capture_read` at its own frame rate and gets, as raw bytes:
//! - audio: `FFT_SIZE / 2` frequency bytes, the same as a Web Audio AnalyserNode would give;
//! - screen: a `GRID_W` x `GRID_H` RGBA thumbnail of the shared screen (empty until the first frame).
//!
//! The key mapping stays in the shared TypeScript (src/lib/live-fx.ts). Backends: PipeWire and
//! the xdg-desktop-portal on Linux; WASAPI and GDI on Windows. macOS reports no support for now.

pub mod analyser;
#[cfg(target_os = "linux")]
mod linux;
#[cfg(windows)]
mod windows;

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::Response;
use tauri::{AppHandle, State};

use analyser::{Analyser, SampleRing};

pub const GRID_W: usize = 32;
pub const GRID_H: usize = 18;

/// Written by a capture backend, read by `capture_read`.
#[derive(Default)]
pub struct Shared {
    ended: AtomicBool,
    error: Mutex<Option<String>>,
    /// Audio: latest mono samples.
    pub ring: Mutex<Option<SampleRing>>,
    /// Screen: latest RGBA thumbnail.
    pub frame: Mutex<Option<Vec<u8>>>,
}

impl Shared {
    /// The stream ended (stopped from the system, device gone, error). Reads fail from now on.
    pub fn end(&self, error: Option<String>) {
        if let Some(e) = error {
            if let Ok(mut slot) = self.error.lock() {
                slot.get_or_insert(e);
            }
        }
        self.ended.store(true, Ordering::SeqCst);
    }
}

/// Stops a backend and releases what it holds.
pub trait Stopper: Send {
    fn stop(self: Box<Self>);
}

enum Kind {
    Audio(Mutex<Analyser>),
    Screen,
}

struct Session {
    kind: Kind,
    shared: Arc<Shared>,
    stopper: Option<Box<dyn Stopper>>,
}

#[derive(Default)]
pub struct CaptureState {
    sessions: Mutex<HashMap<u32, Session>>,
    next_id: AtomicU32,
}

impl CaptureState {
    fn add(&self, kind: Kind, shared: Arc<Shared>, stopper: Box<dyn Stopper>) -> Result<u32, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed) + 1;
        let session = Session { kind, shared, stopper: Some(stopper) };
        self.sessions.lock().map_err(|e| e.to_string())?.insert(id, session);
        Ok(id)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Support {
    screen: bool,
    /// The system asks which screen to share (Linux portal); otherwise the main display is used.
    screen_picker: bool,
    mic: bool,
    system: bool,
}

#[tauri::command]
pub fn capture_support() -> Support {
    let on = cfg!(any(target_os = "linux", windows));
    Support { screen: on, screen_picker: cfg!(target_os = "linux"), mic: on, system: on }
}

/// Start capturing audio: "system" (what's playing on the default output) or "mic".
#[tauri::command]
pub async fn capture_audio_start(state: State<'_, CaptureState>, source: String) -> Result<u32, String> {
    let system = match source.as_str() {
        "system" => true,
        "mic" => false,
        other => return Err(format!("unknown audio source {other:?}")),
    };
    let shared = Arc::new(Shared::default());
    *shared.ring.lock().map_err(|e| e.to_string())? = Some(SampleRing::new());
    let stopper = start_audio(system, shared.clone()).await?;
    state.add(Kind::Audio(Mutex::new(Analyser::new())), shared, stopper)
}

/// Ask the user which screen to share and start capturing it. `None` if they cancel.
#[tauri::command]
pub async fn capture_screen_start(app: AppHandle, state: State<'_, CaptureState>) -> Result<Option<u32>, String> {
    let shared = Arc::new(Shared::default());
    match start_screen(&app, shared.clone()).await? {
        Some(stopper) => state.add(Kind::Screen, shared, stopper).map(Some),
        None => Ok(None),
    }
}

/// Latest data of a session (see the module docs). Fails once the stream has ended.
#[tauri::command]
pub async fn capture_read(state: State<'_, CaptureState>, id: u32) -> Result<Response, String> {
    let sessions = state.sessions.lock().map_err(|e| e.to_string())?;
    let session = sessions.get(&id).ok_or_else(|| "capture is not running".to_string())?;
    let shared = &session.shared;
    if shared.ended.load(Ordering::SeqCst) {
        let error = shared.error.lock().ok().and_then(|e| e.clone());
        return Err(error.unwrap_or_else(|| "ended".into()));
    }
    let bytes = match &session.kind {
        Kind::Audio(analyser) => {
            let samples = shared
                .ring
                .lock()
                .map_err(|e| e.to_string())?
                .as_ref()
                .map(SampleRing::snapshot)
                .unwrap_or_default();
            analyser.lock().map_err(|e| e.to_string())?.byte_frequency_data(&samples)
        }
        Kind::Screen => shared.frame.lock().map_err(|e| e.to_string())?.clone().unwrap_or_default(),
    };
    Ok(Response::new(bytes))
}

#[tauri::command]
pub async fn capture_stop(state: State<'_, CaptureState>, id: u32) -> Result<(), String> {
    let session = state.sessions.lock().map_err(|e| e.to_string())?.remove(&id);
    if let Some(mut session) = session {
        session.shared.end(None);
        if let Some(stopper) = session.stopper.take() {
            // Stopping joins the capture thread: keep that off the async runtime.
            tauri::async_runtime::spawn_blocking(move || stopper.stop()).await.map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[cfg(target_os = "linux")]
async fn start_audio(system: bool, shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    tauri::async_runtime::spawn_blocking(move || linux::start_audio(system, shared))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "linux")]
async fn start_screen(app: &AppHandle, shared: Arc<Shared>) -> Result<Option<Box<dyn Stopper>>, String> {
    linux::start_screen(app, shared).await
}

#[cfg(windows)]
async fn start_audio(system: bool, shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    tauri::async_runtime::spawn_blocking(move || windows::start_audio(system, shared))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(windows)]
async fn start_screen(_app: &AppHandle, shared: Arc<Shared>) -> Result<Option<Box<dyn Stopper>>, String> {
    tauri::async_runtime::spawn_blocking(move || windows::start_screen(shared).map(Some))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(any(target_os = "linux", windows)))]
async fn start_audio(_system: bool, _shared: Arc<Shared>) -> Result<Box<dyn Stopper>, String> {
    Err("audio capture isn't available on this OS yet".into())
}

#[cfg(not(any(target_os = "linux", windows)))]
async fn start_screen(_app: &AppHandle, _shared: Arc<Shared>) -> Result<Option<Box<dyn Stopper>>, String> {
    Err("screen capture isn't available on this OS yet".into())
}
