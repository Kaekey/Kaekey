//! Raw HID for the desktop app: the native side of `src/lib/transport/native-hid.ts`.
//!
//! This layer only moves reports. It knows nothing about AULA, Epomaker or any protocol; all of
//! that stays in the shared TypeScript drivers and wasm cores, so the web and desktop apps behave
//! the same. Reports cross the bridge without a report id byte, exactly like WebHID.
//!
//! Each open device is owned by one worker thread. Commands reach it over a channel, so writes,
//! feature reports and the input-report reader never race on the same handle.

use std::collections::{BTreeMap, HashMap};
use std::ffi::CString;
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender, TryRecvError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Duration;

use hidapi::{HidApi, HidDevice};
use serde::{Deserialize, Serialize};
use tauri::ipc::Channel;
use tauri::State;

/// Largest report we handle (up to 1024-byte High-Speed USB 2.0 HID reports, with headroom).
const BUF_LEN: usize = 1025;
/// How long the reader waits for an input report before checking for commands again.
const READ_POLL_MS: i32 = 2;
/// A command waiting this long for its worker means the device is wedged.
const COMMAND_TIMEOUT: Duration = Duration::from_secs(10);

type Reply<T> = Sender<Result<T, String>>;

enum Command {
    Write(Vec<u8>, Reply<()>),
    SendFeature(Vec<u8>, Reply<()>),
    GetFeature(usize, Reply<Vec<u8>>),
    Close(Reply<()>),
}

#[derive(Default)]
pub struct HidState {
    api: Arc<Mutex<Option<HidApi>>>,
    workers: Arc<Mutex<HashMap<u32, Sender<Command>>>>,
    next_id: Arc<AtomicU32>,
}

#[derive(Serialize, Clone, PartialEq, Eq, PartialOrd, Ord)]
#[serde(rename_all = "camelCase")]
pub struct Collection {
    usage_page: u16,
    usage: u16,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceInfo {
    path: String,
    vendor_id: u16,
    product_id: u16,
    product_name: String,
    collections: Vec<Collection>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    vendor_id: u16,
    product_id: u16,
}

fn err(e: impl std::fmt::Display) -> String {
    e.to_string()
}

/// Explain the usual reason a device can't be opened on Linux.
fn open_error(e: hidapi::HidError) -> String {
    let msg = e.to_string();
    if cfg!(target_os = "linux") && msg.to_lowercase().contains("permission") {
        format!("{msg}. Kaekey needs a udev rule to access the keyboard; see src-tauri/udev/70-kaekey.rules")
    } else {
        msg
    }
}

fn with_api<T>(api_lock: &Mutex<Option<HidApi>>, f: impl FnOnce(&mut HidApi) -> Result<T, String>) -> Result<T, String> {
    let mut guard = api_lock.lock().map_err(err)?;
    if guard.is_none() {
        *guard = Some(HidApi::new().map_err(err)?);
    }
    f(guard.as_mut().expect("initialized above"))
}

/// Send a command to a device's worker and wait for its reply, off the async runtime.
async fn ask<T: Send + 'static>(
    state: &HidState,
    id: u32,
    make: impl FnOnce(Reply<T>) -> Command,
) -> Result<T, String> {
    let tx = state
        .workers
        .lock()
        .map_err(err)?
        .get(&id)
        .cloned()
        .ok_or_else(|| "device is not open".to_string())?;
    let (reply_tx, reply_rx) = mpsc::channel();
    tx.send(make(reply_tx)).map_err(|_| "device is closed".to_string())?;
    tauri::async_runtime::spawn_blocking(move || match reply_rx.recv_timeout(COMMAND_TIMEOUT) {
        Ok(result) => result,
        Err(RecvTimeoutError::Timeout) => Err("the device stopped responding".into()),
        Err(RecvTimeoutError::Disconnected) => Err("device is closed".into()),
    })
    .await
    .map_err(err)?
}

/// hidapi expects the leading report id byte (0 for unnumbered descriptors).
fn with_report_id(report_id: u8, data: &[u8]) -> Vec<u8> {
    let mut buf = Vec::with_capacity(data.len() + 1);
    buf.push(report_id);
    buf.extend_from_slice(data);
    buf
}

/// Normalize one raw `hidapi::HidDevice::read_timeout` buffer to match WebHID's `inputreport.data`
/// (payload without report id). For numbered report descriptors (`report_id > 0`), hidapi places
/// the report id in byte 0; filter to `report_id` and strip it. For unnumbered descriptors
/// (`report_id == 0`), pass the bytes through unchanged.
fn extract_input_report(raw: &[u8], report_id: u8) -> Option<&[u8]> {
    if report_id == 0 {
        return Some(raw);
    }
    if raw.first() == Some(&report_id) {
        Some(&raw[1..])
    } else {
        None
    }
}

fn handle(device: &HidDevice, command: Command, report_id: u8) -> bool {
    match command {
        Command::Write(data, reply) => {
            let _ = reply.send(device.write(&with_report_id(report_id, &data)).map(|_| ()).map_err(err));
        }
        Command::SendFeature(data, reply) => {
            let _ = reply.send(device.send_feature_report(&with_report_id(0, &data)).map_err(err));
        }
        Command::GetFeature(len, reply) => {
            // Every platform's hidapi puts the report id in byte 0 of the result: strip it.
            let mut buf = vec![0u8; len.min(BUF_LEN - 1) + 1];
            let result = device.get_feature_report(&mut buf).map_err(err).map(|n| {
                let n = n.min(buf.len());
                if n > 0 { buf[1..n].to_vec() } else { Vec::new() }
            });
            let _ = reply.send(result);
        }
        Command::Close(reply) => {
            let _ = reply.send(Ok(()));
            return false;
        }
    }
    true
}

/// Owns one device until it is closed (or every sender is dropped).
fn worker(device: HidDevice, commands: Receiver<Command>, mut reports: Option<Channel<Vec<u8>>>, report_id: u8) {
    let mut buf = [0u8; BUF_LEN];
    loop {
        let Some(channel) = reports.as_ref() else {
            // Feature-report device (or reader stopped): just serve commands.
            match commands.recv() {
                Ok(c) => {
                    if handle(&device, c, report_id) {
                        continue;
                    }
                    return;
                }
                Err(_) => return,
            }
        };
        // Input-report device: serve queued commands, then read briefly.
        match commands.try_recv() {
            Ok(c) => {
                if !handle(&device, c, report_id) {
                    return;
                }
                continue;
            }
            Err(TryRecvError::Disconnected) => return,
            Err(TryRecvError::Empty) => {}
        }
        match device.read_timeout(&mut buf, READ_POLL_MS) {
            Ok(0) => {}
            Ok(n) => {
                if let Some(payload) = extract_input_report(&buf[..n], report_id) {
                    if channel.send(payload.to_vec()).is_err() {
                        reports = None; // the page went away
                    }
                }
            }
            // Unplugged: stop reading; commands now fail and the UI notices the device is gone.
            Err(_) => reports = None,
        }
    }
}

/// Plugged-in HID devices matching any filter, one entry per device path with all its
/// top-level collections (hidapi lists each collection separately on Linux and macOS).
#[tauri::command]
pub async fn hid_list(state: State<'_, HidState>, filters: Vec<Filter>) -> Result<Vec<DeviceInfo>, String> {
    let api = Arc::clone(&state.api);
    tauri::async_runtime::spawn_blocking(move || list_api(&api, &filters))
        .await
        .map_err(err)?
}

#[cfg(test)]
fn list(state: &HidState, filters: &[Filter]) -> Result<Vec<DeviceInfo>, String> {
    list_api(&state.api, filters)
}

fn list_api(api_lock: &Mutex<Option<HidApi>>, filters: &[Filter]) -> Result<Vec<DeviceInfo>, String> {
    with_api(api_lock, |api| {
        api.refresh_devices().map_err(err)?;
        let mut by_path: BTreeMap<String, DeviceInfo> = BTreeMap::new();
        for d in api.device_list() {
            if !filters.iter().any(|f| f.vendor_id == d.vendor_id() && f.product_id == d.product_id()) {
                continue;
            }
            let path = d.path().to_string_lossy().into_owned();
            let entry = by_path.entry(path.clone()).or_insert_with(|| DeviceInfo {
                path,
                vendor_id: d.vendor_id(),
                product_id: d.product_id(),
                product_name: d.product_string().unwrap_or_default().to_string(),
                collections: Vec::new(),
            });
            let c = Collection { usage_page: d.usage_page(), usage: d.usage() };
            if !entry.collections.contains(&c) {
                entry.collections.push(c);
            }
        }
        Ok(by_path.into_values().collect())
    })
}

#[cfg(test)]
fn open(state: &HidState, path: String, reports: Option<Channel<Vec<u8>>>) -> Result<u32, String> {
    open_inner(&state.api, &state.workers, &state.next_id, path, reports, 0)
}

fn open_inner(
    api_lock: &Mutex<Option<HidApi>>,
    workers: &Mutex<HashMap<u32, Sender<Command>>>,
    next_id: &AtomicU32,
    path: String,
    reports: Option<Channel<Vec<u8>>>,
    report_id: u8,
) -> Result<u32, String> {
    let c_path = CString::new(path).map_err(err)?;
    let device = with_api(api_lock, |api| api.open_path(&c_path).map_err(open_error))?;
    let id = next_id.fetch_add(1, Ordering::Relaxed) + 1;
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name(format!("hid-{id}"))
        .spawn(move || worker(device, rx, reports, report_id))
        .map_err(err)?;
    workers.lock().map_err(err)?.insert(id, tx);
    Ok(id)
}

/// Open a device for feature reports.
#[tauri::command]
pub async fn hid_open(state: State<'_, HidState>, path: String) -> Result<u32, String> {
    let api = Arc::clone(&state.api);
    let workers = Arc::clone(&state.workers);
    let next_id = Arc::clone(&state.next_id);
    tauri::async_runtime::spawn_blocking(move || open_inner(&api, &workers, &next_id, path, None, 0))
        .await
        .map_err(err)?
}

/// Open a device for output reports, streaming its input reports to `on_report`.
/// Pass `report_id` for numbered report descriptors (defaults to 0 = unnumbered).
#[tauri::command]
pub async fn hid_open_reports(
    state: State<'_, HidState>,
    path: String,
    on_report: Channel<Vec<u8>>,
    report_id: Option<u8>,
) -> Result<u32, String> {
    let api = Arc::clone(&state.api);
    let workers = Arc::clone(&state.workers);
    let next_id = Arc::clone(&state.next_id);
    let rid = report_id.unwrap_or(0);
    tauri::async_runtime::spawn_blocking(move || open_inner(&api, &workers, &next_id, path, Some(on_report), rid))
        .await
        .map_err(err)?
}

#[tauri::command]
pub async fn hid_write(state: State<'_, HidState>, id: u32, data: Vec<u8>) -> Result<(), String> {
    ask(&state, id, |r| Command::Write(data, r)).await
}

#[tauri::command]
pub async fn hid_send_feature(state: State<'_, HidState>, id: u32, data: Vec<u8>) -> Result<(), String> {
    ask(&state, id, |r| Command::SendFeature(data, r)).await
}

#[tauri::command]
pub async fn hid_get_feature(state: State<'_, HidState>, id: u32, length: usize) -> Result<Vec<u8>, String> {
    ask(&state, id, |r| Command::GetFeature(length, r)).await
}

#[tauri::command]
pub async fn hid_close(state: State<'_, HidState>, id: u32) -> Result<(), String> {
    let result = ask(&state, id, Command::Close).await;
    state.workers.lock().map_err(err)?.remove(&id);
    result
}

/// Close everything (the page reloaded and lost its handles).
#[tauri::command]
pub async fn hid_close_all(state: State<'_, HidState>) -> Result<(), String> {
    let workers: Vec<Sender<Command>> = state.workers.lock().map_err(err)?.drain().map(|(_, tx)| tx).collect();
    for tx in workers {
        let (reply_tx, reply_rx) = mpsc::channel();
        if tx.send(Command::Close(reply_tx)).is_ok() {
            let _ = tauri::async_runtime::spawn_blocking(move || reply_rx.recv_timeout(COMMAND_TIMEOUT)).await;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn with_report_id_prepends_id() {
        assert_eq!(with_report_id(0, &[0x5c, 0x06]), vec![0x00, 0x5c, 0x06]);
        assert_eq!(with_report_id(0x22, &[0x12, 0x26]), vec![0x22, 0x12, 0x26]);
    }

    #[test]
    fn extract_input_report_handles_unnumbered_and_numbered() {
        // Unnumbered (report_id == 0): passes payload through unchanged.
        assert_eq!(extract_input_report(&[0x5c, 0x01, 0x02], 0), Some(&[0x5c, 0x01, 0x02][..]));
        // Numbered (report_id > 0): filters by byte 0 and strips the report id.
        assert_eq!(extract_input_report(&[0x22, 0x12, 0x34], 0x22), Some(&[0x12, 0x34][..]));
        assert_eq!(extract_input_report(&[0x21, 0x00, 0xff], 0x22), None);
        assert_eq!(extract_input_report(&[], 0x22), None);
        // High-Speed 1024-byte numbered report fits in BUF_LEN.
        let mut big = vec![0u8; 1024];
        big[0] = 0x22;
        big[1] = 0x12;
        assert!(BUF_LEN >= big.len());
        let stripped = extract_input_report(&big, 0x22).unwrap();
        assert_eq!(stripped.len(), 1023);
        assert_eq!(stripped[0], 0x12);
    }
}

/// Against a plugged-in AULA WIN 68 HE MAX, read-only:
/// `cargo test -- --ignored` (skips if none is connected).
#[cfg(test)]
mod hardware {
    use super::*;
    use std::sync::{Arc, Mutex as StdMutex};
    use tauri::ipc::InvokeResponseBody;

    const AULA: Filter = Filter { vendor_id: 0x1ca2, product_id: 0x1901 };

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    /// Send one request and wait for an input report that answers it (same 0x5c command echo).
    fn exchange(state: &HidState, id: u32, inbox: &Arc<StdMutex<Vec<Vec<u8>>>>, request: Vec<u8>) -> Vec<u8> {
        inbox.lock().unwrap().clear();
        tauri::async_runtime::block_on(ask(state, id, |r| Command::Write(request, r))).expect("write");
        for _ in 0..200 {
            if let Some(reply) = inbox.lock().unwrap().iter().find(|r| r.first() == Some(&0x5c)).cloned() {
                return reply;
            }
            thread::sleep(Duration::from_millis(5));
        }
        panic!("no reply within 1 s");
    }

    #[test]
    #[ignore = "needs an AULA WIN 68 HE MAX plugged in"]
    fn aula_list_open_query_close() {
        let state = HidState::default();
        let devices = list(&state, &[AULA]).expect("list");
        let Some(config) = devices.iter().find(|d| d.collections.iter().any(|c| c.usage_page == 0xffa0)) else {
            eprintln!("no AULA keyboard with a 0xFFA0 interface; skipping");
            return;
        };
        println!("{} paths; config interface {} {:?}", devices.len(), config.path,
            config.collections.iter().map(|c| format!("{:04x}:{:04x}", c.usage_page, c.usage)).collect::<Vec<_>>());

        let inbox = Arc::new(StdMutex::new(Vec::<Vec<u8>>::new()));
        let sink = inbox.clone();
        let channel: Channel<Vec<u8>> = Channel::new(move |body| {
            if let InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(serde_json::from_str(&json).unwrap());
            }
            Ok(())
        });
        let id = open(&state, config.path.clone(), Some(channel)).expect("open");

        // "sync" handshake: reply carries the firmware string.
        let sync = exchange(&state, id, &inbox, hex("5c06019701020304ffff"));
        assert_eq!(sync.len(), 64, "input reports arrive without a report id byte");
        let text = String::from_utf8_lossy(&sync);
        assert!(text.contains("App V"), "sync reply: {sync:02x?}");

        // Query order 38: model name.
        let name = exchange(&state, id, &inbox, hex("5c03009326ffff"));
        assert!(String::from_utf8_lossy(&name).contains("WIN 68 HE MAX"), "name reply: {name:02x?}");
        println!("firmware reply ok; name reply ok");

        tauri::async_runtime::block_on(ask(&state, id, Command::Close)).expect("close");
        state.workers.lock().unwrap().remove(&id);
        let closed = tauri::async_runtime::block_on(ask(&state, id, |r| Command::Write(vec![0], r)));
        assert!(closed.is_err(), "commands fail after close");
    }
}
