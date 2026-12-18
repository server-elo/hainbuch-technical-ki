use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{
    menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    AppHandle, Emitter, Manager, UserAttentionType, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};

static IS_QUITTING: AtomicBool = AtomicBool::new(false);
static ALWAYS_ON_TOP: AtomicBool = AtomicBool::new(false);

fn show_and_focus(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
        let _ = win.emit("fred-focus-input", ());
    }
}

fn toggle_window(app: &AppHandle) {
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
    ALWAYS_ON_TOP.store(on_top, Ordering::SeqCst);
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.set_always_on_top(on_top);
    }
    on_top
}

#[tauri::command]
fn get_desktop_info() -> serde_json::Value {
    serde_json::json!({
        "engine": "tauri",
        "version": env!("CARGO_PKG_VERSION"),
        "platform": std::env::consts::OS,
        "arch": std::env::consts::ARCH,
        "shortcut": if cfg!(target_os = "macos") { "Cmd+Shift+F" } else { "Ctrl+Shift+F" },
        "alwaysOnTop": ALWAYS_ON_TOP.load(Ordering::SeqCst)
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shortcut = Shortcut::new(Some(Modifiers::SUPER | Modifiers::SHIFT), Code::KeyF);
    #[cfg(not(target_os = "macos"))]
    let shortcut = Shortcut::new(Some(Modifiers::CONTROL | Modifiers::SHIFT), Code::KeyF);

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
                        toggle_window(app);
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
            // Register global hotkey Ctrl+Shift+F (Win/Linux) or Cmd+Shift+F (macOS)
            let _ = app.global_shortcut().register(shortcut);

            // Build native System Tray menu
            let open_item = MenuItem::with_id(app, "open", "HAINBUCH Fred öffnen", true, None::<&str>)?;
            let shortcut_hint = MenuItem::with_id(
                app,
                "hint",
                if cfg!(target_os = "macos") {
                    "Schnellstart: ⌘ + Shift + F"
                } else {
                    "Schnellstart: Strg + Shift + F"
                },
                false,
                None::<&str>,
            )?;
            let pin_item = CheckMenuItem::with_id(
                app,
                "pin",
                "Immer im Vordergrund (über CAD/CAM)",
                true,
                false,
                None::<&str>,
            )?;
            let sep1 = PredefinedMenuItem::separator(app)?;
            let sep2 = PredefinedMenuItem::separator(app)?;
            let quit_item = MenuItem::with_id(app, "quit", "Beenden", true, None::<&str>)?;

            let tray_menu = Menu::with_items(
                app,
                &[&open_item, &shortcut_hint, &sep1, &pin_item, &sep2, &quit_item],
            )?;

            let pin_clone = pin_item.clone();
            let mut tray_builder = TrayIconBuilder::with_id("hainbuch-tray")
                .menu(&tray_menu)
                .tooltip("HAINBUCH Technical Advisor (Fred)")
                .show_menu_on_left_click(false)
                .on_menu_event(move |app, event| match event.id.as_ref() {
                    "open" => show_and_focus(app),
                    "pin" => {
                        let next = !ALWAYS_ON_TOP.load(Ordering::SeqCst);
                        ALWAYS_ON_TOP.store(next, Ordering::SeqCst);
                        let _ = pin_clone.set_checked(next);
                        if let Some(win) = app.get_webview_window("main") {
                            let _ = win.set_always_on_top(next);
                        }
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
                        toggle_window(tray.app_handle());
                    }
                });

            if let Some(icon) = app.default_window_icon().cloned() {
                tray_builder = tray_builder.icon(icon);
            }
            let _ = tray_builder.build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            // Keep Fred alive in the System Tray when clicking the close button
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !IS_QUITTING.load(Ordering::SeqCst) {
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
