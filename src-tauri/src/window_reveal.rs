use tauri::WebviewWindow;

#[cfg(windows)]
pub fn initial_background(theme: Option<tauri::Theme>) -> tauri::utils::config::Color {
    use tauri::utils::config::Color;
    match theme {
        Some(tauri::Theme::Dark) => Color(24, 24, 27, 255),
        _ => Color(236, 232, 229, 255),
    }
}

#[tauri::command]
pub async fn show_ready_window(window: WebviewWindow, has_wallpaper: bool) -> Result<(), String> {
    #[cfg(windows)]
    if has_wallpaper {
        let _ = window.set_background_color(Some(initial_background(window.theme().ok())));
        wait_for_wallpaper_surface(&window).await;
    }
    #[cfg(not(windows))]
    let _ = has_wallpaper;
    window.show().map_err(|error| error.to_string())
}

#[cfg(windows)]
async fn wait_for_wallpaper_surface(window: &WebviewWindow) {
    use std::{sync::mpsc, time::Duration};
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use windows::core::w;

    let (tx, rx) = mpsc::channel();
    let queued = window.with_webview(move |view| unsafe {
        let controller = view.controller();
        if controller.SetIsVisible(true).is_err() {
            return;
        }
        let Ok(webview) = controller.CoreWebView2() else {
            return;
        };
        let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, _| {
            let _ = tx.send(());
            Ok(())
        }));
        let _ = webview.CallDevToolsProtocolMethod(
            w!("Page.captureScreenshot"),
            w!(r#"{"format":"jpeg","quality":20}"#),
            &handler,
        );
    });
    if queued.is_ok() {
        let _ = tauri::async_runtime::spawn_blocking(move || {
            let _ = rx.recv_timeout(Duration::from_millis(350));
        })
        .await;
    }
}
