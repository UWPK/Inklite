use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use tauri::{AppHandle, Manager, WebviewWindow};

#[derive(Clone, Serialize, Deserialize)]
pub struct RecoveryEntry {
    pub id: String,
    pub path: Option<String>,
    pub name: String,
    pub content: String,
    pub format: String,
}
#[derive(Serialize)]
pub struct OrphanRecovery {
    pub label: String,
    pub entries: Vec<RecoveryEntry>,
}
fn valid_child_label(label: &str) -> bool {
    label.strip_prefix("document-").is_some_and(|tail| {
        !tail.is_empty() && tail.bytes().all(|b| b.is_ascii_digit() || b == b'-')
    })
}
fn recovery_path(app: &AppHandle, label: &str) -> Result<PathBuf, String> {
    let dir = app.path().app_config_dir().map_err(|e| e.to_string())?;
    if label == "main" {
        Ok(dir.join("recovery.json"))
    } else if valid_child_label(label) {
        Ok(dir.join("recovery-windows").join(format!("{label}.json")))
    } else {
        Err("恢复记录窗口标识无效".into())
    }
}
pub fn write_for(app: &AppHandle, label: &str, entries: &[RecoveryEntry]) -> Result<(), String> {
    let path = recovery_path(app, label)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let json = serde_json::to_vec_pretty(entries).map_err(|e| e.to_string())?;
    fsatomic::atomic_write(path, &json).map_err(|e| e.to_string())
}
fn read(path: PathBuf) -> Vec<RecoveryEntry> {
    fsatomic::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str(&text).ok())
        .unwrap_or_default()
}
fn remove(path: PathBuf) -> Result<(), String> {
    match std::fs::remove_file(path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e.to_string()),
    }
}
#[tauri::command]
pub fn save_recovery(
    app: AppHandle,
    window: WebviewWindow,
    entries: Vec<RecoveryEntry>,
) -> Result<(), String> {
    write_for(&app, window.label(), &entries)
}
#[tauri::command]
pub fn load_recovery(app: AppHandle, window: WebviewWindow) -> Vec<RecoveryEntry> {
    recovery_path(&app, window.label())
        .map(read)
        .unwrap_or_default()
}
#[tauri::command]
pub fn clear_recovery(app: AppHandle, window: WebviewWindow) -> Result<(), String> {
    remove(recovery_path(&app, window.label())?)
}
#[tauri::command]
pub fn list_orphan_recoveries(
    app: AppHandle,
    window: WebviewWindow,
) -> Result<Vec<OrphanRecovery>, String> {
    if window.label() != "main" {
        return Err("只有主窗口可以查看孤立恢复记录".into());
    }
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("recovery-windows");
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(e) => return Err(e.to_string()),
    };
    let mut result = Vec::new();
    for item in entries {
        let item = item.map_err(|e| e.to_string())?;
        if !item.file_type().map_err(|e| e.to_string())?.is_file() {
            continue;
        }
        let name = item.file_name().to_string_lossy().into_owned();
        let Some(label) = name.strip_suffix(".json") else {
            continue;
        };
        if !valid_child_label(label)
            || app.get_webview_window(label).is_some()
            || crate::document_windows::is_reserved(&app, label)
        {
            continue;
        }
        let entries = read(item.path());
        if !entries.is_empty() {
            result.push(OrphanRecovery {
                label: label.into(),
                entries,
            });
        }
    }
    Ok(result)
}
#[tauri::command]
pub fn clear_orphan_recovery(
    app: AppHandle,
    window: WebviewWindow,
    label: String,
) -> Result<(), String> {
    if window.label() != "main" || !valid_child_label(&label) {
        return Err("恢复记录标识无效".into());
    }
    if app.get_webview_window(&label).is_some()
        || crate::document_windows::is_reserved(&app, &label)
    {
        return Err("该窗口仍在运行".into());
    }
    remove(recovery_path(&app, &label)?)
}
#[cfg(test)]
mod tests {
    #[test]
    fn recovery_labels_cannot_escape_directory() {
        assert!(super::valid_child_label("document-123-4"));
        assert!(!super::valid_child_label("document-../recovery"));
        assert!(!super::valid_child_label("main"));
    }
}
