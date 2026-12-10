use std::{
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager, Runtime};

static NEXT: AtomicU64 = AtomicU64::new(0);
pub fn unique_name(ext: &str) -> String {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    format!("{now}-{}-{ext}", NEXT.fetch_add(1, Ordering::Relaxed))
}
pub fn config_dir<R: Runtime>(app: &AppHandle<R>, name: &str) -> Result<PathBuf, String> {
    let path = app
        .path()
        .app_config_dir()
        .map_err(|e| e.to_string())?
        .join(name);
    std::fs::create_dir_all(&path).map_err(|e| e.to_string())?;
    Ok(path)
}
pub fn asset_url(app: &AppHandle, path: &Path) -> Result<String, String> {
    let path = path.canonicalize().map_err(|e| e.to_string())?;
    app.asset_protocol_scope()
        .allow_file(&path)
        .map_err(|e| e.to_string())?;
    let path = path.to_string_lossy();
    let mut encoded = String::new();
    for b in path.bytes() {
        if b.is_ascii_alphanumeric() || b"-_.!~*'()".contains(&b) {
            encoded.push(b as char);
        } else {
            encoded.push_str(&format!("%{b:02X}"));
        }
    }
    #[cfg(windows)]
    let scheme = "http://asset.localhost/";
    #[cfg(not(windows))]
    let scheme = "asset://localhost/";
    Ok(format!("{scheme}{encoded}"))
}

#[tauri::command]
pub fn interface_font(app: AppHandle, family: String) -> Result<Option<String>, String> {
    let file = match family.as_str() {
        "LXGW Neo ZhiSong" => "LXGWNeoZhiSong.ttf",
        "LXGW Neo XiHei" => "LXGWNeoXiHei.ttf",
        "PingFang SC" => "PingFangSC-Regular.otf",
        _ => return Ok(None),
    };
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let roots = [
        executable.parent().unwrap_or(Path::new(".")).join("Fonts"),
        app.path()
            .app_config_dir()
            .map_err(|e| e.to_string())?
            .join("Fonts"),
    ];
    for root in roots {
        let Ok(root) = root.canonicalize() else {
            continue;
        };
        let Some(path) = std::iter::once(root.join(file))
            .chain(
                std::fs::read_dir(&root)
                    .into_iter()
                    .flatten()
                    .filter_map(Result::ok)
                    .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                    .map(|entry| entry.path().join(file)),
            )
            .filter_map(|path| path.canonicalize().ok())
            .find(|path| path.starts_with(&root) && path.is_file())
        else {
            continue;
        };
        return asset_url(&app, &path).map(Some);
    }
    Ok(None)
}
