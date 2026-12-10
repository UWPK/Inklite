//! Isolated WebView2 PDF rendering. The editor itself is never navigated.
use super::assets::{config_dir, unique_name};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::{Mutex, mpsc},
    time::Duration,
};
use tauri::{AppHandle, Manager, State, WebviewWindow};
use tauri_plugin_dialog::DialogExt;

struct Job {
    html: Option<String>,
    ready: Option<mpsc::Sender<Result<(), String>>>,
}
#[derive(Default)]
pub struct PrintState(Mutex<BTreeMap<String, Job>>);

#[tauri::command]
pub fn take_print_document(
    window: WebviewWindow,
    state: State<'_, PrintState>,
) -> Result<String, String> {
    let mut jobs = state.0.lock().map_err(|e| e.to_string())?;
    jobs.get_mut(window.label())
        .and_then(|job| job.html.take())
        .ok_or("打印文档不存在或已读取".into())
}
#[tauri::command]
pub fn print_document_ready(
    window: WebviewWindow,
    state: State<'_, PrintState>,
    error: Option<String>,
) -> Result<(), String> {
    let mut jobs = state.0.lock().map_err(|e| e.to_string())?;
    let sender = jobs
        .get_mut(window.label())
        .and_then(|job| job.ready.take())
        .ok_or("打印任务不存在或已结束")?;
    sender
        .send(match error {
            Some(e) => Err(e),
            None => Ok(()),
        })
        .map_err(|_| "打印任务已结束".to_string())
}
struct JobGuard {
    app: AppHandle,
    label: String,
    temporary: PathBuf,
}
impl Drop for JobGuard {
    fn drop(&mut self) {
        if let Some(state) = self.app.try_state::<PrintState>() {
            if let Ok(mut jobs) = state.0.lock() {
                jobs.remove(&self.label);
            }
        }
        if let Some(window) = self.app.get_webview_window(&self.label) {
            let _ = window.destroy();
        }
        let _ = std::fs::remove_file(&self.temporary);
    }
}
fn is_source_destination(source: Option<&str>, output: &Path) -> bool {
    source.is_some_and(|s| {
        Path::new(s) == output
            || Path::new(s)
                .canonicalize()
                .ok()
                .zip(output.canonicalize().ok())
                .is_some_and(|(a, b)| a == b)
    })
}
#[derive(Clone, Copy, serde::Deserialize)]
pub struct PdfMargins {
    top: f64,
    right: f64,
    bottom: f64,
    left: f64,
}

#[cfg(windows)]
const A4_WIDTH: f64 = 595.32;
#[cfg(windows)]
const A4_HEIGHT: f64 = 841.92;

#[tauri::command]
pub async fn export_theme_pdf(
    app: AppHandle,
    window: WebviewWindow,
    html: String,
    suggested: String,
    doc_path: Option<String>,
    margins: Option<PdfMargins>,
) -> Result<Option<String>, String> {
    #[cfg(not(windows))]
    {
        let _ = (app, window, html, suggested, doc_path, margins);
        return Err("主题 PDF 导出目前仅支持 Windows".into());
    }
    #[cfg(windows)]
    {
        if window.label().starts_with("print-") {
            return Err("打印窗口不能启动导出".into());
        }
        if html.len() > 64 * 1024 * 1024 {
            return Err("打印文档超过 64 MB".into());
        }
        let margins = margins.unwrap_or(PdfMargins {
            top: 72.0,
            right: 90.0,
            bottom: 72.0,
            left: 90.0,
        });
        let valid = [margins.top, margins.right, margins.bottom, margins.left]
            .into_iter()
            .all(|value| value.is_finite() && value >= 0.0)
            && margins.left + margins.right < A4_WIDTH
            && margins.top + margins.bottom < A4_HEIGHT;
        if !valid {
            return Err("页边距过宽，请为 A4 正文留出空间。".into());
        }
        let dialog_app = app.clone();
        let Some(chosen) = tauri::async_runtime::spawn_blocking(move || {
            dialog_app
                .dialog()
                .file()
                .add_filter("PDF", &["pdf"])
                .set_file_name(&suggested)
                .blocking_save_file()
        })
        .await
        .map_err(|e| e.to_string())?
        else {
            return Ok(None);
        };
        let output = chosen.into_path().map_err(|e| e.to_string())?;
        if is_source_destination(doc_path.as_deref(), &output) {
            return Err("导出路径不能覆盖源文档".into());
        }
        let label = format!("print-{}", unique_name("pdf"));
        let temporary =
            config_dir(&app, "print-tmp")?.join(format!("{}.pdf", unique_name("document")));
        let (ready_tx, ready_rx) = mpsc::channel();
        app.state::<PrintState>()
            .0
            .lock()
            .map_err(|e| e.to_string())?
            .insert(
                label.clone(),
                Job {
                    html: Some(html),
                    ready: Some(ready_tx),
                },
            );
        let guard = JobGuard {
            app: app.clone(),
            label: label.clone(),
            temporary: temporary.clone(),
        };
        let print_window = tauri::WebviewWindowBuilder::new(
            &app,
            &label,
            tauri::WebviewUrl::App("print.html".into()),
        )
        .title("Inklite Print")
        .inner_size(900.0, 1200.0)
        .visible(false)
        .skip_taskbar(true)
        .build()
        .map_err(|e| format!("无法创建打印窗口：{e}"))?;
        tauri::async_runtime::spawn_blocking(move || {
            ready_rx
                .recv_timeout(Duration::from_secs(90))
                .map_err(|e| format!("等待打印文档超时或失败：{e}"))?
        })
        .await
        .map_err(|e| e.to_string())??;
        print_webview(&print_window, &temporary, margins).await?;
        let output_path = output.clone();
        let result = tauri::async_runtime::spawn_blocking(move || {
            let bytes = std::fs::read(&temporary).map_err(|e| format!("读取 PDF 失败：{e}"))?;
            if !bytes.starts_with(b"%PDF-") {
                return Err("WebView2 未生成有效 PDF".into());
            }
            fsatomic::atomic_write(&output_path, &bytes)
                .map_err(|e| format!("保存 PDF 失败：{e}"))?;
            Ok(Some(output_path.to_string_lossy().into_owned()))
        })
        .await
        .map_err(|e| e.to_string())?;
        drop(guard);
        result
    }
}

#[cfg(windows)]
async fn print_webview(
    window: &WebviewWindow,
    path: &Path,
    margins: PdfMargins,
) -> Result<(), String> {
    use std::os::windows::ffi::OsStrExt;
    use webview2_com::{
        Microsoft::Web::WebView2::Win32::{ICoreWebView2_7, ICoreWebView2Environment6},
        PrintToPdfCompletedHandler,
    };
    use windows::core::{Interface, PCWSTR};
    let wide: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
    let (tx, rx) = mpsc::channel::<Result<(), String>>();
    window
        .with_webview(move |webview| {
            let callback_tx = tx.clone();
            let result = (|| -> windows::core::Result<()> {
                unsafe {
                    let core: ICoreWebView2_7 = webview.controller().CoreWebView2()?.cast()?;
                    let env: ICoreWebView2Environment6 = webview.environment().cast()?;
                    let settings = env.CreatePrintSettings()?;
                    settings.SetPageWidth(A4_WIDTH / 72.0)?;
                    settings.SetPageHeight(A4_HEIGHT / 72.0)?;
                    settings.SetMarginTop(margins.top / 72.0)?;
                    settings.SetMarginBottom(margins.bottom / 72.0)?;
                    settings.SetMarginLeft(margins.left / 72.0)?;
                    settings.SetMarginRight(margins.right / 72.0)?;
                    settings.SetShouldPrintBackgrounds(true)?;
                    settings.SetShouldPrintHeaderAndFooter(false)?;
                    let handler =
                        PrintToPdfCompletedHandler::create(Box::new(move |status, success| {
                            let result = status.map_err(|e| e.to_string()).and_then(|_| {
                                if success {
                                    Ok(())
                                } else {
                                    Err("WebView2 未能打印 PDF".into())
                                }
                            });
                            let _ = callback_tx.send(result);
                            Ok(())
                        }));
                    core.PrintToPdf(PCWSTR(wide.as_ptr()), &settings, &handler)?;
                }
                Ok(())
            })();
            if let Err(error) = result {
                let _ = tx.send(Err(format!("WebView2 打印初始化失败：{error}")));
            }
        })
        .map_err(|e| format!("无法访问打印窗口：{e}"))?;
    tauri::async_runtime::spawn_blocking(move || {
        rx.recv_timeout(Duration::from_secs(120))
            .map_err(|e| format!("等待 PDF 打印超时或失败：{e}"))?
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    #[test]
    fn rejects_the_source_as_a_destination() {
        assert!(super::is_source_destination(
            Some("note.md"),
            std::path::Path::new("note.md")
        ));
        assert!(!super::is_source_destination(
            Some("note.md"),
            std::path::Path::new("note.pdf")
        ));
        assert!(!super::is_source_destination(
            None,
            std::path::Path::new("note.pdf")
        ));
    }
}
