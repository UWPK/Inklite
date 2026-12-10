use crate::commands::recovery::{self, RecoveryEntry};
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::{Path, PathBuf},
    sync::{
        Mutex,
        atomic::{AtomicU64, Ordering},
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

static NEXT: AtomicU64 = AtomicU64::new(0);
static CASCADE: AtomicU64 = AtomicU64::new(0);
#[derive(Default)]
pub struct DocumentWindows(Mutex<Registry>);
#[derive(Default)]
struct Registry {
    paths: BTreeMap<PathBuf, (String, String)>,
    pending: BTreeMap<String, String>,
    previous: BTreeSet<String>,
    requests: Vec<String>,
    request_target: Option<String>,
    active: BTreeSet<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenResult {
    label: String,
    created: bool,
    existing_path: Option<String>,
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClaimResult {
    label: String,
    claimed: bool,
    existing_path: Option<String>,
}
fn path_key(path: &str, require_file: bool) -> Result<PathBuf, String> {
    let original = Path::new(path);
    let path = match original.canonicalize() {
        Ok(found) => {
            if !found.is_file() {
                return Err("文档路径不是文件".into());
            }
            found
        }
        Err(e) if !require_file && e.kind() == std::io::ErrorKind::NotFound => {
            let parent = original
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
                .ok_or("文档目录无效")?
                .canonicalize()
                .map_err(|e| e.to_string())?;
            parent.join(original.file_name().ok_or("文档文件名无效")?)
        }
        Err(e) => return Err(e.to_string()),
    };
    #[cfg(windows)]
    let path = PathBuf::from(path.to_string_lossy().to_lowercase());
    Ok(path)
}
fn focus(app: &AppHandle, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        let _ = win.unminimize();
        let _ = win.set_focus();
    }
}
fn registry_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join("document-windows.json"))
}
fn persist(app: &AppHandle, registry: &Registry) -> Result<(), String> {
    let path = registry_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let mut paths = registry.previous.clone();
    paths.extend(
        registry
            .paths
            .values()
            .filter(|(label, _)| label != "main")
            .map(|(_, original)| original.clone()),
    );
    let json = serde_json::to_vec(&paths).map_err(|e| e.to_string())?;
    fsatomic::atomic_write(path, &json).map_err(|e| e.to_string())
}
pub fn initialize(app: &AppHandle, initial: Option<String>) {
    let previous = registry_path(app)
        .ok()
        .and_then(|p| std::fs::read(p).ok())
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    if let Some(state) = app.try_state::<DocumentWindows>() {
        if let Ok(mut registry) = state.0.lock() {
            registry.previous = previous;
            if let Some(path) = initial {
                registry.pending.insert("main".into(), path);
            }
        }
    }
}
pub fn is_reserved(app: &AppHandle, label: &str) -> bool {
    app.try_state::<DocumentWindows>()
        .and_then(|state| {
            state
                .0
                .lock()
                .ok()
                .map(|registry| registry.active.contains(label))
        })
        .unwrap_or(false)
}
#[tauri::command]
pub fn take_launch_path(
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
) -> Option<String> {
    state.0.lock().ok()?.pending.remove(window.label())
}
fn available_target(app: &AppHandle, exclude: Option<&str>) -> Option<WebviewWindow> {
    app.get_webview_window("main")
        .filter(|w| Some(w.label()) != exclude)
        .or_else(|| {
            let windows: Vec<_> = app
                .webview_windows()
                .into_values()
                .filter(|w| Some(w.label()) != exclude && !w.label().starts_with("print-"))
                .collect();
            windows
                .iter()
                .find(|w| w.is_focused().unwrap_or(false))
                .cloned()
                .or_else(|| windows.into_iter().next())
        })
}
#[tauri::command]
pub fn take_open_requests(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
) -> Result<Vec<String>, String> {
    let mut registry = state.0.lock().map_err(|e| e.to_string())?;
    if let Some(target) = registry.request_target.as_deref() {
        if target != window.label() && app.get_webview_window(target).is_some() {
            return Ok(Vec::new());
        }
    }
    registry.request_target = None;
    Ok(std::mem::take(&mut registry.requests))
}
pub fn queue_external(app: &AppHandle, path: String) {
    let mut target = available_target(app, None);
    if let Some(state) = app.try_state::<DocumentWindows>() {
        if let Ok(mut registry) = state.0.lock() {
            registry.requests.push(path);
            if let Some(existing) = registry
                .request_target
                .as_deref()
                .and_then(|label| app.get_webview_window(label))
            {
                target = Some(existing);
            }
            registry.request_target = target.as_ref().map(|w| w.label().to_string());
        }
    }
    if let Some(window) = target {
        let _ = window.emit("open-file-queued", ());
        let _ = window.set_focus();
    }
}
#[tauri::command]
pub fn take_previous_document_windows(
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
) -> Result<Vec<String>, String> {
    if window.label() != "main" {
        return Err("只有主窗口可以恢复上次的窗口".into());
    }
    let registry = state.0.lock().map_err(|e| e.to_string())?;
    Ok(registry.previous.iter().cloned().collect())
}
#[tauri::command]
pub fn ack_previous_document_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
    path: String,
) -> Result<(), String> {
    if window.label() != "main" {
        return Err("只有主窗口可以确认恢复".into());
    }
    let mut registry = state.0.lock().map_err(|e| e.to_string())?;
    let removed = registry.previous.remove(&path);
    if let Err(e) = persist(&app, &registry) {
        if removed {
            registry.previous.insert(path);
        }
        return Err(e);
    }
    Ok(())
}
fn cascade_position(
    parent: (i32, i32),
    size: (u32, u32),
    area: (i32, i32, u32, u32),
    step: u32,
    index: u64,
) -> (i32, i32) {
    let (ax, ay, aw, ah) = area;
    let step = i64::from(step.max(1));
    let offset = step * ((index % 16 + 1) as i64);
    let max_x = i64::from(ax) + i64::from(aw.saturating_sub(size.0));
    let max_y = i64::from(ay) + i64::from(ah.saturating_sub(size.1));
    let wrap_x = i64::from(ax) + offset % (max_x - i64::from(ax) + 1);
    let wrap_y = i64::from(ay) + offset % (max_y - i64::from(ay) + 1);
    let x = i64::from(parent.0) + offset;
    let y = i64::from(parent.1) + offset;
    let x = if x > max_x {
        wrap_x
    } else {
        x.max(i64::from(ax))
    };
    let y = if y > max_y {
        wrap_y
    } else {
        y.max(i64::from(ay))
    };
    (
        x.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
        y.clamp(i64::from(i32::MIN), i64::from(i32::MAX)) as i32,
    )
}
fn cascade_window(child: &WebviewWindow, parent: &WebviewWindow) {
    let (Ok(Some(monitor)), Ok(origin), Ok(size)) = (
        parent.current_monitor(),
        parent.outer_position(),
        child.outer_size(),
    ) else {
        return;
    };
    let child_scale = child.scale_factor().unwrap_or(1.0).max(0.01);
    let scale = monitor.scale_factor().max(0.01);
    let size = (
        (f64::from(size.width) * scale / child_scale)
            .round()
            .clamp(1.0, f64::from(u32::MAX)) as u32,
        (f64::from(size.height) * scale / child_scale)
            .round()
            .clamp(1.0, f64::from(u32::MAX)) as u32,
    );
    let area = monitor.work_area();
    let step = (24.0 * scale).round().clamp(1.0, f64::from(u32::MAX)) as u32;
    let (x, y) = cascade_position(
        (origin.x, origin.y),
        size,
        (
            area.position.x,
            area.position.y,
            area.size.width,
            area.size.height,
        ),
        step,
        CASCADE.fetch_add(1, Ordering::Relaxed),
    );
    let _ = child.set_position(tauri::PhysicalPosition::new(x, y));
}
#[tauri::command]
pub async fn open_document_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
    path: Option<String>,
    recovery: Option<RecoveryEntry>,
) -> Result<OpenResult, String> {
    let canonical = path.as_deref().map(|p| path_key(p, true)).transpose()?;
    let label = format!(
        "document-{}-{}",
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    );
    {
        let mut registry = state.0.lock().map_err(|e| e.to_string())?;
        if let Some(canonical) = &canonical {
            if let Some((existing, original)) = registry.paths.get(canonical) {
                if recovery.is_some() {
                    return Err("已有窗口打开该文件，恢复内容尚未转移".into());
                }
                let existing = existing.clone();
                let original = original.clone();
                drop(registry);
                focus(&app, &existing);
                return Ok(OpenResult {
                    label: existing,
                    created: false,
                    existing_path: Some(original),
                });
            }
            let original = path.clone().unwrap_or_default();
            registry
                .paths
                .insert(canonical.clone(), (label.clone(), original.clone()));
            registry.pending.insert(label.clone(), original);
        }
        registry.active.insert(label.clone());
        if let Some(entry) = recovery.as_ref() {
            if let Err(e) = recovery::write_for(&app, &label, std::slice::from_ref(entry)) {
                if let Some(canonical) = &canonical {
                    registry.paths.remove(canonical);
                }
                registry.pending.remove(&label);
                registry.active.remove(&label);
                return Err(e);
            }
        }
    }
    let window_origin = window;
    let builder = WebviewWindowBuilder::new(&app, &label, WebviewUrl::App("app.html".into()))
        .title("Inklite")
        .inner_size(1000.0, 700.0)
        .decorations(!cfg!(windows))
        .visible(false);
    #[cfg(windows)]
    let builder = builder.background_color(crate::window_reveal::initial_background(
        window_origin.theme().ok(),
    ));
    let created = builder.build();
    if let Ok(window) = &created {
        cascade_window(&window, &window_origin);
        crate::fit_to_work_area(window);
    }
    if let Err(error) = created {
        if let Ok(mut registry) = state.0.lock() {
            if let Some(canonical) = canonical {
                registry.paths.remove(&canonical);
            }
            registry.pending.remove(&label);
            registry.active.remove(&label);
        }
        return Err(error.to_string());
    }
    if let Ok(registry) = state.0.lock() {
        if let Err(e) = persist(&app, &registry) {
            eprintln!("无法保存窗口会话：{e}");
        }
    }
    Ok(OpenResult {
        label,
        created: true,
        existing_path: None,
    })
}
#[tauri::command]
pub fn claim_document_window(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
    path: Option<String>,
) -> Result<ClaimResult, String> {
    let label = window.label().to_string();
    let Some(path) = path else {
        return Ok(ClaimResult {
            label,
            claimed: true,
            existing_path: None,
        });
    };
    let canonical = path_key(&path, false)?;
    let mut registry = state.0.lock().map_err(|e| e.to_string())?;
    if let Some((existing, original)) = registry.paths.get(&canonical) {
        let existing = existing.clone();
        let original = original.clone();
        let same = existing == label;
        drop(registry);
        if !same {
            focus(&app, &existing);
        }
        return Ok(ClaimResult {
            label: existing,
            claimed: same,
            existing_path: Some(original),
        });
    }
    registry
        .paths
        .insert(canonical.clone(), (label.clone(), path));
    if let Err(e) = persist(&app, &registry) {
        registry.paths.remove(&canonical);
        return Err(e);
    }
    Ok(ClaimResult {
        label,
        claimed: true,
        existing_path: None,
    })
}
#[tauri::command]
pub fn release_document_path(
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, DocumentWindows>,
    path: String,
    closing_window: Option<bool>,
) -> Result<(), String> {
    let mut registry = state.0.lock().map_err(|e| e.to_string())?;
    let exact = registry
        .paths
        .iter()
        .find(|(_, (owner, original))| owner == window.label() && original == &path)
        .map(|(key, _)| key.clone());
    let key = exact.or_else(|| path_key(&path, false).ok());
    let mut removed = None;
    if let Some(key) = key {
        if registry
            .paths
            .get(&key)
            .is_some_and(|(owner, _)| owner == window.label())
        {
            removed = registry.paths.remove(&key).map(|value| (key, value));
        }
    }
    let keep = closing_window.unwrap_or(false)
        && window.label() != "main"
        && app
            .webview_windows()
            .keys()
            .filter(|other| !other.starts_with("print-"))
            .all(|other| other == window.label());
    let saved = if keep {
        registry.previous.insert(path.clone())
    } else {
        false
    };
    if let Err(e) = persist(&app, &registry) {
        if saved {
            registry.previous.remove(&path);
        }
        if let Some((key, value)) = removed {
            registry.paths.insert(key, value);
        }
        return Err(e);
    }
    Ok(())
}
#[derive(Clone, Serialize)]
struct RenameNotice {
    from: String,
    to: String,
}

fn normalized_canonical(path: &Path) -> Option<PathBuf> {
    let path = path.canonicalize().ok()?;
    #[cfg(windows)]
    let path = PathBuf::from(path.to_string_lossy().to_lowercase());
    Some(path)
}

pub fn rename_root_before(path: &Path) -> Option<PathBuf> {
    normalized_canonical(path)
}

pub fn renamed(app: &AppHandle, old_key: &Path, old_root: &Path, new_root: &Path, directory: bool) {
    let Some(state) = app.try_state::<DocumentWindows>() else {
        return;
    };
    let mut notices = Vec::new();
    if let Ok(mut registry) = state.0.lock() {
        let affected: Vec<_> = registry
            .paths
            .iter()
            .filter(|(key, _)| key.as_path() == old_key || (directory && key.starts_with(old_key)))
            .map(|(key, value)| (key.clone(), value.clone()))
            .collect();
        for (old_file_key, (owner, original)) in affected {
            let new_path = if directory {
                let suffix = Path::new(&original)
                    .strip_prefix(old_root)
                    .ok()
                    .or_else(|| old_file_key.strip_prefix(old_key).ok());
                match suffix {
                    Some(suffix) => new_root.join(suffix),
                    None => continue,
                }
            } else {
                new_root.to_path_buf()
            };
            let Some(new_key) = normalized_canonical(&new_path) else {
                continue;
            };
            if new_key != old_file_key && registry.paths.contains_key(&new_key) {
                eprintln!("重命名后的路径已被其他窗口认领：{}", new_path.display());
                continue;
            }
            let new_path = new_path.to_string_lossy().into_owned();
            registry.paths.remove(&old_file_key);
            registry
                .paths
                .insert(new_key, (owner.clone(), new_path.clone()));
            if registry.pending.get(&owner).is_some_and(|p| p == &original) {
                registry.pending.insert(owner.clone(), new_path.clone());
            }
            if registry.previous.remove(&original) {
                registry.previous.insert(new_path.clone());
            }
            notices.push((
                owner,
                RenameNotice {
                    from: original,
                    to: new_path,
                },
            ));
        }
        if let Err(e) = persist(app, &registry) {
            eprintln!("无法保存窗口会话：{e}");
        }
    }
    for (owner, notice) in notices {
        let _ = app.emit_to(&owner, "document-renamed", notice);
    }
}
pub fn remove(app: &AppHandle, label: &str) {
    let mut notify = None;
    if let Some(state) = app.try_state::<DocumentWindows>() {
        if let Ok(mut registry) = state.0.lock() {
            registry.pending.remove(label);
            registry.active.remove(label);
            let last = app
                .webview_windows()
                .keys()
                .filter(|other| !other.starts_with("print-"))
                .all(|other| other == label);
            if last && label != "main" {
                let save: Vec<_> = registry
                    .paths
                    .values()
                    .filter(|(owner, _)| owner == label)
                    .map(|(_, p)| p.clone())
                    .collect();
                registry.previous.extend(save);
            }
            registry.paths.retain(|_, (owner, _)| owner != label);
            let _ = persist(app, &registry);
            if !registry.requests.is_empty() && registry.request_target.as_deref() == Some(label) {
                notify = available_target(app, Some(label));
                registry.request_target = notify.as_ref().map(|w| w.label().to_string());
            }
        }
    }
    if let Some(window) = notify {
        let _ = window.emit("open-file-queued", ());
    }
}
#[cfg(test)]
mod tests {
    #[test]
    fn missing_and_directory_paths_are_rejected() {
        assert!(super::path_key("", true).is_err());
        assert!(super::path_key(&std::env::temp_dir().to_string_lossy(), true).is_err());
    }
    #[test]
    fn reserve_before_save_matches_canonical_path_after_creation() {
        let root =
            std::env::temp_dir().join(crate::commands::assets::unique_name("window-path-test"));
        std::fs::create_dir_all(&root).unwrap();
        let path = root.join("note.md");
        let key = super::path_key(&path.to_string_lossy(), false).unwrap();
        std::fs::write(&path, b"note").unwrap();
        assert_eq!(key, super::path_key(&path.to_string_lossy(), true).unwrap());
        let alias = root.join(".").join("note.md");
        assert_eq!(
            key,
            super::path_key(&alias.to_string_lossy(), true).unwrap()
        );
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn cascades_and_wraps_inside_work_area() {
        use super::cascade_position;
        assert_eq!(
            cascade_position((100, 100), (600, 400), (0, 0, 1920, 1040), 24, 0),
            (124, 124)
        );
        assert_eq!(
            cascade_position((100, 100), (600, 400), (0, 0, 1920, 1040), 24, 1),
            (148, 148)
        );
        assert_eq!(
            cascade_position((1400, 800), (600, 400), (0, 0, 1920, 1040), 24, 0),
            (24, 24)
        );
        assert_eq!(
            cascade_position((1400, 800), (600, 400), (0, 0, 1920, 1040), 24, 1),
            (48, 48)
        );
        assert_eq!(
            cascade_position((1900, 100), (800, 600), (1920, 0, 1200, 700), 36, 0),
            (1936, 36)
        );
        assert_eq!(
            cascade_position((20, 20), (2000, 1500), (0, 0, 500, 400), 24, 0),
            (0, 0)
        );
    }
}
