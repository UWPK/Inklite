use super::assets::{asset_url, config_dir};
use regex::Regex;
use std::path::{Component, Path, PathBuf};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_opener::OpenerExt;

fn theme_dirs<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<PathBuf>, String> {
    let legacy = config_dir(app, "themes")?;
    let installed = app.path().resource_dir().ok().map(|dir| dir.join("themes"));
    let installed =
        installed.filter(|path| path != &legacy && path.join(".inklite-theme-directory").is_file());
    Ok(installed
        .into_iter()
        .chain(std::iter::once(legacy))
        .collect())
}

#[tauri::command]
pub fn list_themes(app: AppHandle) -> Result<Vec<String>, String> {
    theme_names(&app)
}

pub(crate) fn theme_names<R: Runtime>(app: &AppHandle<R>) -> Result<Vec<String>, String> {
    let mut names = Vec::new();
    for dir in theme_dirs(app)? {
        for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
            let entry = entry.map_err(|e| e.to_string())?;
            if entry.file_type().map_err(|e| e.to_string())?.is_file()
                && entry
                    .path()
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("css"))
            {
                let name = entry.file_name().to_string_lossy().into_owned();
                if !names
                    .iter()
                    .any(|existing: &String| existing.eq_ignore_ascii_case(&name))
                {
                    names.push(name);
                }
            }
        }
    }
    names.sort();
    Ok(names)
}

const MAX_CSS_BYTES: u64 = 4 * 1024 * 1024;
const MAX_IMPORTS: usize = 32;
const MAX_DEPTH: usize = 8;

fn external(value: &str) -> bool {
    value.starts_with('#') || value.starts_with("//") || value.contains(':')
}

fn local_path(root: &Path, base: &Path, value: &str) -> Result<std::path::PathBuf, String> {
    let path_part = value.split(['?', '#']).next().unwrap_or("");
    let decoded = percent_encoding::percent_decode_str(path_part)
        .decode_utf8()
        .map_err(|e| e.to_string())?;
    let path = base
        .join(decoded.as_ref())
        .canonicalize()
        .map_err(|e| format!("主题资源 {value}: {e}"))?;
    if !path.starts_with(root) || !path.is_file() {
        return Err(format!("主题资源超出主题目录：{value}"));
    }
    Ok(path)
}

fn expand_css(
    root: &Path,
    path: &Path,
    active: &mut Vec<std::path::PathBuf>,
    bytes: &mut u64,
    files: &mut usize,
    imports: &Regex,
    urls: &Regex,
    asset: &mut impl FnMut(&Path) -> Result<String, String>,
) -> Result<String, String> {
    if active.len() >= MAX_DEPTH || *files >= MAX_IMPORTS {
        return Err("主题导入层级或文件数量超过限制".into());
    }
    if active.iter().any(|p| p == path) {
        return Err("主题包含循环导入".into());
    }
    let size = std::fs::metadata(path).map_err(|e| e.to_string())?.len();
    *bytes = bytes.checked_add(size).ok_or("主题文件过大")?;
    if *bytes > MAX_CSS_BYTES {
        return Err("主题文件总大小超过 4 MB".into());
    }
    *files += 1;
    active.push(path.to_path_buf());
    let css = std::fs::read_to_string(path).map_err(|e| e.to_string())?;
    let base = path.parent().ok_or("主题路径无效")?;
    let mut combined = String::new();
    let mut last = 0;
    for caps in imports.captures_iter(&css) {
        let whole = caps.get(0).unwrap();
        combined.push_str(&css[last..whole.start()]);
        if caps.name("skip").is_some() {
            combined.push_str(whole.as_str());
        } else {
            let raw = ["idq", "isq", "ibare", "qd", "qs"]
                .iter()
                .find_map(|n| caps.name(n))
                .unwrap()
                .as_str()
                .trim();
            if external(raw) {
                combined.push_str(whole.as_str());
            } else {
                let target = local_path(root, base, raw)?;
                if !target
                    .extension()
                    .is_some_and(|x| x.eq_ignore_ascii_case("css"))
                {
                    return Err("主题只能导入 CSS 文件".into());
                }
                let nested = expand_css(root, &target, active, bytes, files, imports, urls, asset)?;
                let media = caps.name("media").map(|m| m.as_str().trim()).unwrap_or("");
                if media.is_empty() {
                    combined.push_str(&nested);
                } else {
                    combined.push_str(&format!("@media {media} {{\n{nested}\n}}"));
                }
            }
        }
        last = whole.end();
    }
    combined.push_str(&css[last..]);
    let mut result = String::new();
    last = 0;
    for caps in urls.captures_iter(&combined) {
        let whole = caps.get(0).unwrap();
        result.push_str(&combined[last..whole.start()]);
        if caps.name("skip").is_some() {
            result.push_str(whole.as_str());
        } else {
            let raw = ["dq", "sq", "bare"]
                .iter()
                .find_map(|n| caps.name(n))
                .unwrap()
                .as_str()
                .trim();
            if external(raw) {
                result.push_str(whole.as_str());
            } else if let Ok(target) = local_path(root, base, raw) {
                let url = asset(&target)?;
                let suffix = raw.find(['?', '#']).map(|i| &raw[i..]).unwrap_or("");
                result.push_str(&format!("url(\"{url}{suffix}\")"));
            } else {
                result.push_str("url()");
            }
        }
        last = whole.end();
    }
    result.push_str(&combined[last..]);
    active.pop();
    Ok(result)
}

fn load_css(
    root: &Path,
    path: &Path,
    mut asset: impl FnMut(&Path) -> Result<String, String>,
) -> Result<String, String> {
    let imports = Regex::new(r#"(?s)(?P<skip>/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?i:@import)\s+(?:url\(\s*(?:"(?P<idq>[^"]*)"|'(?P<isq>[^']*)'|(?P<ibare>[^'"\)\s]+))\s*\)|"(?P<qd>[^"]*)"|'(?P<qs>[^']*)')\s*(?P<media>[^;]*);"#).map_err(|e| e.to_string())?;
    let urls = Regex::new(r#"(?s)(?P<skip>/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')|(?i:url)\(\s*(?:"(?P<dq>[^"]*)"|'(?P<sq>[^']*)'|(?P<bare>[^'"\)\s]+))\s*\)"#).map_err(|e| e.to_string())?;
    expand_css(
        root,
        path,
        &mut Vec::new(),
        &mut 0,
        &mut 0,
        &imports,
        &urls,
        &mut asset,
    )
}

#[tauri::command]
pub fn read_theme(app: AppHandle, name: String) -> Result<String, String> {
    let name_path = Path::new(&name);
    if name_path.components().count() != 1
        || !matches!(name_path.components().next(), Some(Component::Normal(_)))
        || !name_path
            .extension()
            .is_some_and(|x| x.eq_ignore_ascii_case("css"))
    {
        return Err("主题名称无效".into());
    }
    for dir in theme_dirs(&app)? {
        let root = dir.canonicalize().map_err(|e| e.to_string())?;
        let path = match root.join(name_path).canonicalize() {
            Ok(path) => path,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => continue,
            Err(e) => return Err(e.to_string()),
        };
        if !path.starts_with(&root) || !path.is_file() {
            return Err("主题路径无效".into());
        }
        return load_css(&root, &path, |path| asset_url(&app, path));
    }
    Err("找不到主题文件".into())
}
#[tauri::command]
pub fn open_themes_dir(app: AppHandle) -> Result<(), String> {
    let path = theme_dirs(&app)?.remove(0);
    app.opener()
        .open_path(path.to_string_lossy().into_owned(), None::<&str>)
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn resolves_nested_imports_and_rejects_cycles() {
        let root = std::env::temp_dir().join(super::super::assets::unique_name("theme-test"));
        std::fs::create_dir_all(root.join("vue")).unwrap();
        std::fs::write(
            root.join("vue.css"),
            "@import 'vue/fonts.css';\nbody { color: red }",
        )
        .unwrap();
        std::fs::write(
            root.join("vue/fonts.css"),
            "@import url('nested.css');\n@font-face { src: url('font.woff2') }",
        )
        .unwrap();
        std::fs::write(
            root.join("vue/nested.css"),
            ".nested { background: url(\"icon.png\") }",
        )
        .unwrap();
        std::fs::write(root.join("vue/font.woff2"), b"font").unwrap();
        std::fs::write(root.join("vue/icon.png"), b"image").unwrap();
        let root = root.canonicalize().unwrap();
        let css = load_css(&root, &root.join("vue.css"), |p| {
            Ok(format!(
                "asset://{}",
                p.file_name().unwrap().to_string_lossy()
            ))
        })
        .unwrap();
        assert!(css.contains("asset://font.woff2"));
        assert!(css.contains("asset://icon.png"));
        assert!(css.contains("color: red"));
        std::fs::write(root.join("vue/nested.css"), "@import '../vue.css';").unwrap();
        assert!(load_css(&root, &root.join("vue.css"), |_| Ok(String::new())).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
