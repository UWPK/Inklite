use super::assets::{config_dir, unique_name};
use serde::Serialize;
use std::{
    io::Write,
    path::Path,
    process::{Command, Stdio},
};
use tauri::AppHandle;
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

const PROFILES: [(&str, &str, &str, &str); 4] = [
    (
        "pdf-typst",
        "PDF (Typst)",
        "pdf",
        "from: markdown\nto: typst\npdf-engine: typst\nstandalone: true\n",
    ),
    (
        "pdf-xelatex",
        "PDF (XeLaTeX)",
        "pdf",
        if cfg!(windows) {
            "from: markdown\nto: latex\npdf-engine: xelatex\nstandalone: true\nvariables:\n  CJKmainfont: Microsoft YaHei\n"
        } else {
            "from: markdown\nto: latex\npdf-engine: xelatex\nstandalone: true\nvariables:\n  CJKmainfont: Noto Sans CJK SC\n"
        },
    ),
    (
        "latex-source",
        "LaTeX 源码",
        "tex",
        "from: markdown\nto: latex\nstandalone: true\n",
    ),
    (
        "docx-standard",
        "Word 文档",
        "docx",
        "from: markdown\nto: docx\nstandalone: true\n",
    ),
];
fn ensure_profiles(app: &AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = config_dir(app, "export-profiles")?;
    for (id, _, _, yaml) in PROFILES {
        let path = dir.join(format!("{id}.yaml"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(path)
        {
            Ok(mut f) => f.write_all(yaml.as_bytes()).map_err(|e| e.to_string())?,
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(dir)
}
#[tauri::command]
pub fn open_pandoc_profiles(app: AppHandle) -> Result<(), String> {
    let dir = ensure_profiles(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| e.to_string())
}
#[derive(Serialize)]
pub struct Environment {
    pandoc: String,
    typst: String,
    xelatex: String,
}
fn command(exe: &str) -> Command {
    let mut cmd = Command::new(exe);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}
fn system_executable(name: &str) -> Option<String> {
    let search = std::env::var_os("PATH")?;
    let file = if cfg!(windows) {
        format!("{name}.exe")
    } else {
        name.to_owned()
    };
    std::env::split_paths(&search)
        .filter(|dir| dir.is_absolute())
        .map(|dir| dir.join(&file))
        .find(|path| path.is_file())
        .map(|path| path.to_string_lossy().into_owned())
}

#[derive(Serialize)]
pub struct ExportToolPaths {
    pandoc: Option<String>,
    typst: Option<String>,
    xelatex: Option<String>,
}

#[tauri::command]
pub async fn export_tool_paths() -> Result<ExportToolPaths, String> {
    tauri::async_runtime::spawn_blocking(|| ExportToolPaths {
        pandoc: system_executable("pandoc"),
        typst: system_executable("typst"),
        xelatex: system_executable("xelatex"),
    })
    .await
    .map_err(|e| e.to_string())
}

fn version(exe: &str) -> String {
    match command(exe).arg("--version").output() {
        Ok(out) if out.status.success() => String::from_utf8_lossy(&out.stdout)
            .lines()
            .next()
            .unwrap_or("")
            .to_string(),
        Ok(out) => String::from_utf8_lossy(&out.stderr).trim().to_string(),
        Err(e) => format!("未找到：{e}"),
    }
}
fn executable_or_default<'a>(path: Option<&'a str>, default: &'a str) -> &'a str {
    path.map(str::trim)
        .filter(|path| !path.is_empty())
        .unwrap_or(default)
}

fn typst_engine<'a>(profile: &str, path: Option<&'a str>) -> Option<&'a str> {
    if profile == "pdf-typst" {
        path.map(str::trim).filter(|path| !path.is_empty())
    } else {
        None
    }
}
fn export_engine<'a>(
    profile: &str,
    typst: Option<&'a str>,
    xelatex: Option<&'a str>,
) -> Option<&'a str> {
    if profile == "pdf-xelatex" {
        xelatex.map(str::trim).filter(|p| !p.is_empty())
    } else {
        typst_engine(profile, typst)
    }
}
#[tauri::command]
pub async fn pandoc_environment(
    pandoc_path: Option<String>,
    typst_path: Option<String>,
    xelatex_path: Option<String>,
) -> Result<Environment, String> {
    tauri::async_runtime::spawn_blocking(move || Environment {
        pandoc: version(executable_or_default(
            pandoc_path.as_deref(),
            &system_executable("pandoc").unwrap_or_else(|| "pandoc".into()),
        )),
        typst: version(executable_or_default(
            typst_path.as_deref(),
            &system_executable("typst").unwrap_or_else(|| "typst".into()),
        )),
        xelatex: version(executable_or_default(
            xelatex_path.as_deref(),
            &system_executable("xelatex").unwrap_or_else(|| "xelatex".into()),
        )),
    })
    .await
    .map_err(|e| e.to_string())
}
#[tauri::command]
pub async fn export_pandoc(
    app: AppHandle,
    content: String,
    doc_path: Option<String>,
    profile: String,
    default_name: String,
    pandoc_path: Option<String>,
    typst_path: Option<String>,
    xelatex_path: Option<String>,
) -> Result<Option<String>, String> {
    let (_, label, ext, _) = PROFILES
        .iter()
        .find(|(id, _, _, _)| *id == profile)
        .ok_or("未知导出预设")?;
    let label = *label;
    let ext = *ext;
    let defaults = ensure_profiles(&app)?.join(format!("{profile}.yaml"));
    let dialog_app = app.clone();
    let Some(chosen) = tauri::async_runtime::spawn_blocking(move || {
        dialog_app
            .dialog()
            .file()
            .add_filter(label, &[ext])
            .set_file_name(&default_name)
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?
    else {
        return Ok(None);
    };
    let output = chosen.into_path().map_err(|e| e.to_string())?;
    if doc_path.as_deref().is_some_and(|p| {
        Path::new(p) == output
            || (Path::new(p)
                .canonicalize()
                .ok()
                .zip(output.canonicalize().ok())
                .is_some_and(|(a, b)| a == b))
    }) {
        return Err("导出路径不能覆盖源文档".into());
    }
    let work_dir = doc_path
        .as_deref()
        .and_then(|p| Path::new(p).parent())
        .filter(|p| !p.as_os_str().is_empty())
        .map(|p| p.to_path_buf())
        .unwrap_or(std::env::current_dir().map_err(|e| e.to_string())?)
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let tmp_dir = config_dir(&app, "export-tmp")?;
    let temp = tmp_dir.join(format!("{}.{}", unique_name("export"), ext));
    let output_clone = output.clone();
    let latex_media = if profile == "latex-source" {
        let parent = output
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .ok_or("导出路径没有目录")?
            .canonicalize()
            .map_err(|e| e.to_string())?;
        let stem = output
            .file_stem()
            .ok_or("导出文件名无效")?
            .to_string_lossy();
        let media_name = format!("{stem}-assets");
        let destination = parent.join(&media_name);
        let stage = parent.join(unique_name("media-stage"));
        std::fs::create_dir(&stage).map_err(|e| e.to_string())?;
        Some((stage, media_name, destination))
    } else {
        None
    };
    tauri::async_runtime::spawn_blocking(move || {
        let result = (|| {
            let default_pandoc = system_executable("pandoc").unwrap_or_else(|| "pandoc".into());
            let mut command = command(executable_or_default(
                pandoc_path.as_deref(),
                &default_pandoc,
            ));
            if let Some((stage, media_name, _)) = &latex_media {
                command
                    .current_dir(stage)
                    .arg("--extract-media")
                    .arg(media_name);
            } else {
                command.current_dir(&work_dir);
            }
            command.arg("--defaults").arg(defaults);
            if let Some(engine) =
                export_engine(&profile, typst_path.as_deref(), xelatex_path.as_deref())
            {
                command.arg("--pdf-engine").arg(engine);
            }
            let mut child = command
                .arg("--resource-path")
                .arg(&work_dir)
                .arg("-o")
                .arg(&temp)
                .stdin(Stdio::piped())
                .stdout(Stdio::null())
                .stderr(Stdio::piped())
                .spawn()
                .map_err(|e| format!("无法启动 Pandoc：{e}"))?;
            let mut stdin = child.stdin.take().ok_or("无法打开 Pandoc 输入")?;
            let writer = std::thread::spawn(move || stdin.write_all(content.as_bytes()));
            let result = child.wait_with_output().map_err(|e| e.to_string())?;
            let written = writer.join().map_err(|_| "写入 Pandoc 失败")?;
            if !result.status.success() {
                let stderr = String::from_utf8_lossy(&result.stderr).trim().to_string();
                if let Some(engine) =
                    export_engine(&profile, typst_path.as_deref(), xelatex_path.as_deref())
                {
                    return Err(format!("PDF 引擎路径：{engine}\nPandoc 导出失败：{stderr}"));
                }
                return Err(stderr);
            }
            written.map_err(|e| e.to_string())?;
            let bytes = std::fs::read(&temp).map_err(|e| e.to_string())?;
            if let Some((stage, media_name, destination)) = &latex_media {
                let media = stage.join(media_name);
                if media.exists() {
                    if destination.exists() {
                        return Err(format!("图片资源目录已存在：{}", destination.display()));
                    }
                    std::fs::rename(media, destination).map_err(|e| e.to_string())?;
                }
            }
            fsatomic::atomic_write(&output_clone, &bytes).map_err(|e| e.to_string())?;
            Ok(Some(output_clone.to_string_lossy().into_owned()))
        })();
        let _ = std::fs::remove_file(&temp);
        if let Some((stage, _, _)) = &latex_media {
            let _ = std::fs::remove_dir_all(stage);
        }
        result
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub fn open_export(app: AppHandle, path: String, reveal: bool) -> Result<(), String> {
    if reveal {
        app.opener()
            .reveal_item_in_dir(path)
            .map_err(|e| e.to_string())
    } else {
        app.opener()
            .open_path(path, None::<&str>)
            .map_err(|e| e.to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{executable_or_default, export_engine, typst_engine};

    #[test]
    fn configured_typst_is_used_only_by_typst_profile() {
        let path = r"E:\Program Files\Typst\typst.exe";
        assert_eq!(typst_engine("pdf-typst", Some(path)), Some(path));
        assert_eq!(typst_engine("pdf-typst", None), None);
        assert_eq!(typst_engine("pdf-typst", Some("   ")), None);
        assert_eq!(typst_engine("pdf-xelatex", Some(path)), None);
        assert_eq!(typst_engine("docx-standard", Some(path)), None);
        assert_eq!(
            export_engine("pdf-xelatex", Some("typst"), Some(path)),
            Some(path)
        );
        assert_eq!(
            export_engine("pdf-typst", Some(path), Some("xelatex")),
            Some(path)
        );
        assert_eq!(export_engine("docx-standard", Some(path), Some(path)), None);
        assert_eq!(executable_or_default(Some(path), "typst"), path);
        assert_eq!(executable_or_default(Some("  "), "typst"), "typst");
    }
}
