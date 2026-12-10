//! Linux (WebKitGTK): keep the page's timers running at full rate while the window is hidden.
//!
//! WebKit slows DOM timers in hidden pages to about once a second ("HiddenPageDOMTimerThrottling").
//! Live lighting (wave, screen sync, audio visualizer) runs on page timers, so with the app in the
//! tray it would nearly freeze. The feature switch API is WebKitGTK 2.42+ and isn't in the Rust
//! bindings, so it's looked up at runtime: on older WebKitGTK this does nothing.

use std::ffi::{c_char, c_int, c_void, CStr};

use tauri::{Runtime, WebviewWindow};
use webkit2gtk::glib::object::ObjectType;
use webkit2gtk::WebViewExt;

const FEATURE: &CStr = c"HiddenPageDOMTimerThrottling";

type GetAllFeatures = unsafe extern "C" fn() -> *mut c_void;
type ListLength = unsafe extern "C" fn(*mut c_void) -> usize;
type ListGet = unsafe extern "C" fn(*mut c_void, usize) -> *mut c_void;
type FeatureId = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type SetFeature = unsafe extern "C" fn(*mut c_void, *mut c_void, c_int);
type ListUnref = unsafe extern "C" fn(*mut c_void);

/// # Safety
/// `T` must be the function pointer type matching the C symbol `name`.
unsafe fn symbol<T>(name: &CStr) -> Option<T> {
    let ptr = unsafe { libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr()) };
    (!ptr.is_null()).then(|| unsafe { std::mem::transmute_copy::<*mut c_void, T>(&ptr) })
}

/// # Safety
/// `settings` must be a live `WebKitSettings*`.
unsafe fn disable_timer_throttling(settings: *mut c_void) -> bool {
    unsafe {
        let (Some(all), Some(len), Some(get), Some(id), Some(set), Some(unref)) = (
            symbol::<GetAllFeatures>(c"webkit_settings_get_all_features"),
            symbol::<ListLength>(c"webkit_feature_list_get_length"),
            symbol::<ListGet>(c"webkit_feature_list_get"),
            symbol::<FeatureId>(c"webkit_feature_get_identifier"),
            symbol::<SetFeature>(c"webkit_settings_set_feature_enabled"),
            symbol::<ListUnref>(c"webkit_feature_list_unref"),
        ) else {
            return false;
        };
        let list = all();
        if list.is_null() {
            return false;
        }
        let mut done = false;
        for i in 0..len(list) {
            let feature = get(list, i);
            let name = id(feature);
            if !name.is_null() && CStr::from_ptr(name) == FEATURE {
                set(settings, feature, 0);
                done = true;
                break;
            }
        }
        unref(list);
        done
    }
}

pub fn keep_timers_running_when_hidden<R: Runtime>(window: &WebviewWindow<R>) {
    let _ = window.with_webview(|webview| {
        let view = webview.inner();
        if let Some(settings) = WebViewExt::settings(&view) {
            // SAFETY: a live WebKitSettings owned by the view, used on the main thread.
            let ok = unsafe { disable_timer_throttling(settings.as_ptr() as *mut c_void) };
            if !ok {
                eprintln!("Kaekey: WebKitGTK < 2.42, live lighting slows down while the window is hidden");
            }
        }
    });
}
