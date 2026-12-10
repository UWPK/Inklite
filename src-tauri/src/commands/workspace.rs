//! Workspace and standalone document watchers, isolated per window and purpose.
use notify::{EventKind, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{collections::BTreeMap, path::Path, sync::Mutex};
use tauri::{AppHandle, Emitter, State, WebviewWindow};
use vaultscan::FileNode;

#[derive(Default)]
pub struct WatcherState(Mutex<BTreeMap<(String, bool), RecommendedWatcher>>);
impl WatcherState {
    pub fn remove(&self, label: &str) {
        if let Ok(mut watchers) = self.0.lock() {
            watchers.retain(|(owner, _), _| owner != label);
        }
    }
}
#[derive(Clone, Serialize)]
struct ChangeEvent {
    kind: &'static str,
    paths: Vec<String>,
}
#[tauri::command]
pub async fn open_folder(path: String) -> Result<Vec<FileNode>, String> {
    tauri::async_runtime::spawn_blocking(move || vaultscan::scan(&path).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn watch_folder(
    path: String,
    app: AppHandle,
    window: WebviewWindow,
    state: State<'_, WatcherState>,
    document_only: Option<bool>,
) -> Result<(), String> {
    let document_only = document_only.unwrap_or(false);
    let label = window.label().to_string();
    let key = (label.clone(), document_only);
    let mut watchers = state.0.lock().map_err(|e| e.to_string())?;
    if document_only {
        if let Some(watcher) = watchers.get_mut(&key) {
            return watcher
                .watch(Path::new(&path), RecursiveMode::NonRecursive)
                .map_err(|e| e.to_string());
        }
    }
    let target = label.clone();
    let emitter = app.clone();
    let mut watcher = notify::recommended_watcher(move |res: notify::Result<notify::Event>| {
        let Ok(event) = res else { return };
        let paths = event
            .paths
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        let _ = emitter.emit_to(
            &target,
            "workspace:change",
            ChangeEvent {
                kind: classify(&event.kind),
                paths,
            },
        );
    })
    .map_err(|e| e.to_string())?;
    let mode = if document_only {
        RecursiveMode::NonRecursive
    } else {
        RecursiveMode::Recursive
    };
    watcher
        .watch(Path::new(&path), mode)
        .map_err(|e| e.to_string())?;
    watchers.insert(key, watcher);
    Ok(())
}
#[tauri::command]
pub fn unwatch_document_folder(
    path: String,
    window: WebviewWindow,
    state: State<'_, WatcherState>,
) -> Result<(), String> {
    let mut watchers = state.0.lock().map_err(|error| error.to_string())?;
    if let Some(watcher) = watchers.get_mut(&(window.label().to_string(), true)) {
        let _ = watcher.unwatch(Path::new(&path));
    }
    Ok(())
}

fn classify(kind: &EventKind) -> &'static str {
    match kind {
        EventKind::Create(_) => "create",
        EventKind::Modify(_) => "modify",
        EventKind::Remove(_) => "remove",
        _ => "other",
    }
}
