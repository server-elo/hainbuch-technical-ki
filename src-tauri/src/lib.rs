use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, UserAttentionType, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

static IS_QUITTING: AtomicBool = AtomicBool::new(false);
static ALWAYS_ON_TOP: AtomicBool = AtomicBool::new(false);
static HAS_TRAY: AtomicBool = AtomicBool::new(false);
static SHORTCUT_ACTIVE: AtomicBool = AtomicBool::new(false);

struct PinMenuState(CheckMenuItem<tauri::Wry>);

fn show_and_focus(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("fred-focus-input", ());
    }
}

fn toggle_window_from_hotkey(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        let focused = win.is_focused().unwrap_or(false);
        if visible && !minimized && focused {
            let _ = win.hide();
        } else {
            show_and_focus(app);
        }
    }
}

fn toggle_window_from_tray(app: &AppHandle) {
    // Clicking the tray icon on Windows/Linux moves focus to the taskbar before MouseButtonState::Up,
    // so toggle based on visibility + minimized state rather than requiring window focus.
    if let Some(win) = app.get_webview_window("main") {
        let visible = win.is_visible().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = win.hide();
        } else {
            show_and_focus(app);
        }
    }
}

fn apply_always_on_top(app: &AppHandle, on_top: bool) {
    ALWAYS_ON_TOP.store(on_top, Ordering::SeqCst);
    if let Some(pin_state) = app.try_state::<PinMenuState>() {
        let _ = pin_state.0.set_checked(on_top);
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(on_top);
        let _ = win.emit("always-on-top-changed", on_top);
    }
}

#[tauri::command]
fn focus_main_window(app: AppHandle) {
    show_and_focus(&app);
}

#[tauri::command]
fn request_window_attention(app: AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let focused = win.is_focused().unwrap_or(false);
        let minimized = win.is_minimized().unwrap_or(false);
        if !focused || minimized {
            let _ = win.request_user_attention(Some(UserAttentionType::Informational));
        }
    }
}

#[tauri::command]
fn set_always_on_top(app: AppHandle, on_top: bool) -> bool {
    apply_always_on_top(&app, on_top);
    on_top
}

#[tauri::command]
fn get_desktop_info() -> serde_json::Value {
    let shortcut_active = SHORTCUT_ACTIVE.load(Ordering::SeqCst);
    serde_json::json!({
        "engine": "tauri",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "shortcut": if !shortcut_active {
            ""
        } else if cfg!(target_os = "macos") {
            "Cmd+Option+F"
        } else {
            "Ctrl+Alt+F"
        },
        "shortcutActive": shortcut_active,
        "hasTray": HAS_TRAY.load(Ordering::SeqCst),
        "alwaysOnTop": ALWAYS_ON_TOP.load(Ordering::SeqCst)
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    #[cfg(target_os = "macos")]
    let shortcut = Shortcut::new(Some(Modifiers::SUPER | Modifiers::ALT), Code::KeyF);
    #[cfg(not(target_os = "macos"))]
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyF);

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_and_focus(app);
        }))
        .plugin(tauri_plugin_window_state::Builder::default().build())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_opener::init())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(move |app, triggered, event| {
                    if triggered == &shortcut && event.state() == ShortcutState::Pressed {
                        toggle_window_from_hotkey(app);
                    }
                })
                .build(),
        )
        .invoke_handler(tauri::generate_handler![
            focus_main_window,
            request_window_attention,
            set_always_on_top,
            get_desktop_info
        ])
        .setup(move |app| {
            // Enable WebKitGTK MediaStream + audio-only microphone permission on Linux for Voice Live
            #[cfg(target_os = "linux")]
            if let Some(win) = app.get_webview_window("main") {
                let _ = win.with_webview(|platform_webview| {
                    use webkit2gtk::{
                        glib::object::Cast, PermissionRequestExt, SettingsExt,
                        UserMediaPermissionRequest, UserMediaPermissionRequestExt, WebViewExt,
                    };
                    let wv = platform_webview.inner();
                    if let Some(settings) = WebViewExt::settings(&wv) {
                        settings.set_enable_media_stream(true);
                        settings.set_enable_webaudio(true);
                    }
                    wv.connect_permission_request(|_wv, request| {
                        if let Some(media_req) = request.downcast_ref::<UserMediaPermissionRequest>() {
                            if media_req.is_for_audio_device() && !media_req.is_for_video_device() {
                                request.allow();
                                return true;
                            }
                        }
                        false
                    });
                });
            }

            // Register non-conflicting global hotkey: Ctrl+Alt+F (Win/Linux) or Cmd+Option+F (macOS)
            let shortcut_ok = app.global_shortcut().register(shortcut).is_ok();
            SHORTCUT_ACTIVE.store(shortcut_ok, Ordering::SeqCst);

            // Build native System Tray menu (degrade gracefully on minimal Linux desktops without tray)
            let open_item = MenuItem::with_id(app, "open", "HAINBUCH Fred öffnen", true, None::<&str>)?;
            let shortcut_label = if !shortcut_ok {
                "Schnellstart-Taste nicht verfügbar"
            } else if cfg!(target_os = "macos") {
                "Schnellstart: ⌘ + ⌥ + F"
            } else {
                "Schnellstart: Strg + Alt + F"
            };
            let shortcut_hint = MenuItem::with_id(app, "hint", shortcut_label, false, None::<&str>)?;
            let pin_item = CheckMenuItem::with_id(
                app,
                "pin",
                "Immer im Vordergrund (über CAD/CAM)",
                true,
                false,
                None::<&str>,
            )?;
            app.manage(PinMenuState(pin_item.clone()));

            let sep1 = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[&open_item, &shortcut_hint, &sep1, &pin_item, &sep2, &quit_item],
            )?;

            let mut tray_builder = TrayIconBuilder::with_id("hainbuch-tray")
                .menu(&tray_menu)
                .tooltip("HAINBUCH Technical Advisor (Fred)")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_and_focus(app),
                    "pin" => {
                        let next = !ALWAYS_ON_TOP.load(Ordering::SeqCst);
                        apply_always_on_top(app, next);
                    }
                    "quit" => {
                        IS_QUITTING.store(true, Ordering::SeqCst);
                        app.exit(0);
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        toggle_window_from_tray(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            match tray_builder.build(app) {
                Ok(_) => {
                    HAS_TRAY.store(true, Ordering::SeqCst);
                }
                Err(e) => {
                    HAS_TRAY.store(false, Ordering::SeqCst);
                    eprintln!("[tray] system tray unavailable, running without tray icon: {e}");
                }
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep Fred alive in the System Tray only when a tray icon actually exists
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !IS_QUITTING.load(Ordering::SeqCst) && HAS_TRAY.load(Ordering::SeqCst) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while building HAINBUCH Technical Advisor")
        .run(|app_handle, event| {
            #[cfg(target_os = "macos")]
            if let tauri::RunEvent::Reopen { .. } = event {
                show_and_focus(app_handle);
            }
            if let tauri::RunEvent::ExitRequested { .. } = event {
                IS_QUITTING.store(true, Ordering::SeqCst);
            }
        });
}
