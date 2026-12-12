use std::path::Path;

// Only pass paths as arguments to a known viewer. Never execute a document
// through its file association. Return false when the fallback lacks --goto.
#[tauri::command]
pub async fn open_local_reference(path: String, line: Option<u32>) -> Result<bool, String> {
    tauri::async_runtime::spawn_blocking(move || open_reference(Path::new(&path), line))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(not(windows))]
fn open_reference(_: &Path, _: Option<u32>) -> Result<bool, String> {
    Err("此版本仅在 Windows 支持本地文件引用".into())
}

#[cfg(windows)]
fn open_reference(path: &Path, line: Option<u32>) -> Result<bool, String> {
    use std::env;
    use std::path::{Component, Prefix};
    use std::process::Command;

    let Some(Component::Prefix(prefix)) = path.components().next() else {
        return Err("需要本机文件路径".into());
    };
    if !matches!(prefix.kind(), Prefix::Disk(_))
        || !path.is_absolute()
        || path.to_string_lossy()[2..].contains(':')
    {
        return Err("仅支持本机磁盘路径".into());
    }
    let windows = env::var_os("SystemRoot").ok_or("找不到 Windows 目录")?;
    if path.is_dir() {
        Command::new(Path::new(&windows).join("explorer.exe"))
            .arg(path)
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(true);
    }
    if !path.is_file() {
        return Err("找不到引用的文件".into());
    }
    let mut candidates = Vec::new();
    if let Some(local) = env::var_os("LOCALAPPDATA") {
        candidates.push(Path::new(&local).join("Programs/Microsoft VS Code/Code.exe"));
    }
    if let Some(programs) = env::var_os("ProgramFiles") {
        candidates.push(Path::new(&programs).join("Microsoft VS Code/Code.exe"));
    }
    if let Some(paths) = env::var_os("PATH") {
        for bin in env::split_paths(&paths) {
            if bin.is_absolute() && bin.ends_with("Microsoft VS Code/bin") {
                candidates.push(bin.join("../Code.exe"));
            }
        }
    }
    if let Some(code) = candidates.into_iter().find(|file| file.is_file()) {
        Command::new(code)
            .arg("--goto")
            .arg(format!("{}:{}", path.display(), line.unwrap_or(1)))
            .spawn()
            .map_err(|e| e.to_string())?;
        return Ok(true);
    }
    Command::new(Path::new(&windows).join("System32/notepad.exe"))
        .arg(path)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(line.is_none())
}
