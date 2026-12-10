use super::{
    assets::{asset_url, unique_name},
    svg,
};
use base64::Engine;
use std::{
    io::{Read, Write},
    path::{Component, Path},
};
use tauri::AppHandle;

const LIMIT: u64 = 25 * 1024 * 1024;
fn save(bytes: &[u8], doc_path: &str, extension: &str) -> Result<String, String> {
    if bytes.is_empty() || bytes.len() as u64 > LIMIT {
        return Err("图片为空或超过 25 MB".into());
    }
    let parent = Path::new(doc_path)
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or("文档没有目录")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let assets = parent.join("assets");
    std::fs::create_dir_all(&assets).map_err(|e| e.to_string())?;
    let assets = assets.canonicalize().map_err(|e| e.to_string())?;
    if !assets.starts_with(&parent) {
        return Err("图片目录必须位于文档目录内".into());
    }
    let name = format!("pasted-{}.{}", unique_name("image"), extension);
    let path = assets.join(&name);
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&path)
        .map_err(|e| e.to_string())?;
    if let Err(e) = file.write_all(bytes).and_then(|_| file.sync_all()) {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(e.to_string());
    }
    Ok(format!("assets/{name}"))
}
#[tauri::command]
pub fn save_clipboard_image(bytes: Vec<u8>, doc_path: String) -> Result<String, String> {
    if let Ok(text) = std::str::from_utf8(&bytes) {
        let prefix = text.trim_start_matches('\u{feff}').trim_start();
        if prefix.starts_with("<svg")
            || prefix.starts_with("<?xml")
            || prefix.starts_with("<!DOCTYPE")
        {
            svg::validate(&bytes)?;
            return save(&bytes, &doc_path, "svg");
        }
    }
    save(&bytes, &doc_path, imgasset::detect_extension(&bytes))
}
#[tauri::command]
pub fn save_dropped_image(doc_path: String, path: String) -> Result<String, String> {
    let path = Path::new(&path);
    if !path.is_file() || std::fs::metadata(path).map_err(|e| e.to_string())?.len() > LIMIT {
        return Err("图片文件无效或超过 25 MB".into());
    }
    let is_svg = path
        .extension()
        .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"));
    if is_svg {
        let bytes = read_svg(path)?;
        svg::validate(&bytes)?;
        return save(&bytes, &doc_path, "svg");
    }
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if !(bytes.starts_with(b"\x89PNG")
        || bytes.starts_with(b"\xff\xd8\xff")
        || bytes.starts_with(b"GIF8")
        || bytes.starts_with(b"BM")
        || (bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP"))
    {
        return Err("不支持的图片格式".into());
    }
    save(&bytes, &doc_path, imgasset::detect_extension(&bytes))
}
fn resolve_image_path(doc_path: &str, src: &str) -> Result<std::path::PathBuf, String> {
    let decoded = percent_encoding::percent_decode_str(src)
        .decode_utf8()
        .map_err(|e| e.to_string())?;
    let rel = Path::new(decoded.as_ref());
    if rel.components().any(|c| {
        !matches!(
            c,
            Component::Normal(_) | Component::CurDir | Component::ParentDir
        )
    }) {
        return Err("图片路径必须为相对路径".into());
    }
    let parent = Path::new(doc_path)
        .parent()
        .ok_or("文档没有目录")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let target = parent.join(rel).canonicalize().map_err(|e| e.to_string())?;
    let metadata = std::fs::metadata(&target).map_err(|e| e.to_string())?;
    if !metadata.is_file() || metadata.len() > LIMIT {
        return Err("图片文件无效或超过 25 MB".into());
    }
    Ok(target)
}
fn read_svg(path: &Path) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new();
    std::fs::File::open(path)
        .map_err(|e| e.to_string())?
        .take(svg::LIMIT + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| e.to_string())?;
    if bytes.len() as u64 > svg::LIMIT {
        return Err("SVG 超过 2 MB".into());
    }
    Ok(bytes)
}
fn validate_raster(path: &Path) -> Result<(), String> {
    let extension = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !matches!(
        extension.as_str(),
        "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp"
    ) {
        return Err("不支持的图片扩展名".into());
    }
    let mut reader = image::ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    if !matches!(
        reader.format(),
        Some(
            image::ImageFormat::Png
                | image::ImageFormat::Jpeg
                | image::ImageFormat::Gif
                | image::ImageFormat::Bmp
                | image::ImageFormat::WebP
        )
    ) {
        return Err("不支持的图片格式".into());
    }
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(16384);
    limits.max_image_height = Some(16384);
    limits.max_alloc = Some(128 * 1024 * 1024);
    reader.limits(limits);
    let (width, height) = reader
        .into_dimensions()
        .map_err(|e| format!("图片文件无效：{e}"))?;
    if width == 0 || height == 0 || u64::from(width) * u64::from(height) > 32 * 1024 * 1024 {
        return Err("图片尺寸超过限制".into());
    }
    Ok(())
}
fn svg_data_url(path: &Path) -> Result<String, String> {
    let bytes = read_svg(path)?;
    svg::validate(&bytes)?;
    Ok(format!(
        "data:image/svg+xml;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}
#[tauri::command]
pub async fn resolve_image_src(
    app: AppHandle,
    doc_path: String,
    src: String,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let target = resolve_image_path(&doc_path, &src)?;
        if target
            .extension()
            .is_some_and(|ext| ext.eq_ignore_ascii_case("svg"))
        {
            return svg_data_url(&target);
        }
        validate_raster(&target)?;
        asset_url(&app, &target)
    })
    .await
    .map_err(|e| e.to_string())?
}
const PICGO_ADDRESS: std::net::SocketAddr = std::net::SocketAddr::V4(std::net::SocketAddrV4::new(
    std::net::Ipv4Addr::LOCALHOST,
    36677,
));
static PICGO_START: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn picgo_listening() -> bool {
    std::net::TcpStream::connect_timeout(&PICGO_ADDRESS, std::time::Duration::from_millis(350))
        .is_ok()
}

fn connect_picgo(path: Option<&str>) -> Result<(), String> {
    if picgo_listening() {
        return Ok(());
    }
    let Some(path) = path.map(str::trim).filter(|path| !path.is_empty()) else {
        return Err("PicGo/PicList 的本地服务未开启。可在图像设置中选择程序路径，也可在 PicGo/PicList 中开启 36677 端口。".into());
    };
    let _launch = PICGO_START.lock().map_err(|e| e.to_string())?;
    if picgo_listening() {
        return Ok(());
    }
    let path = Path::new(path);
    if !path.is_absolute()
        || !path.is_file()
        || (cfg!(windows)
            && !path
                .extension()
                .is_some_and(|ext| ext.eq_ignore_ascii_case("exe")))
    {
        return Err("请选择有效的 PicGo/PicList 可执行文件。".into());
    }
    let mut child = std::process::Command::new(path)
        .current_dir(path.parent().ok_or("无法确定图床程序目录")?)
        .spawn()
        .map_err(|e| format!("无法启动 PicGo/PicList：{e}"))?;
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(10);
    while std::time::Instant::now() < deadline {
        if picgo_listening() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    Err("PicGo/PicList 未在 127.0.0.1:36677 提供服务。请在图床应用中开启本地服务。".into())
}

#[tauri::command]
pub async fn probe_picgo(picgo_path: Option<String>) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || connect_picgo(picgo_path.as_deref()))
        .await
        .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn upload_picgo(
    doc_path: String,
    relative_path: String,
    picgo_path: Option<String>,
) -> Result<String, String> {
    let rel = Path::new(&relative_path);
    if rel.components().any(|c| !matches!(c, Component::Normal(_))) {
        return Err("图片路径无效".into());
    }
    let parent = Path::new(&doc_path)
        .parent()
        .ok_or("文档没有目录")?
        .canonicalize()
        .map_err(|e| e.to_string())?;
    let path = parent.join(rel).canonicalize().map_err(|e| e.to_string())?;
    let assets = parent
        .join("assets")
        .canonicalize()
        .map_err(|e| e.to_string())?;
    if !assets.starts_with(&parent) || !path.starts_with(&assets) || !path.is_file() {
        return Err("图片必须位于文档的 assets 目录".into());
    }
    probe_picgo(picgo_path).await?;
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(std::time::Duration::from_secs(60))
        .build()
        .map_err(|e| e.to_string())?;
    picgo_request(&client, "http://127.0.0.1:36677/upload", &path).await
}

async fn picgo_request(
    client: &reqwest::Client,
    endpoint: &str,
    path: &Path,
) -> Result<String, String> {
    let response: serde_json::Value = client
        .post(endpoint)
        .json(&serde_json::json!({"list": [picgo_path(path)]}))
        .send()
        .await
        .map_err(|e| e.to_string())?
        .error_for_status()
        .map_err(|e| e.to_string())?
        .json()
        .await
        .map_err(|e| e.to_string())?;
    parse_picgo_response(&response)
}

fn picgo_path(path: &Path) -> String {
    let text = path.to_string_lossy();
    #[cfg(windows)]
    {
        if let Some(unc) = text.strip_prefix(r"\\?\UNC\") {
            return format!(r"\\{unc}");
        }
        if let Some(local) = text.strip_prefix(r"\\?\") {
            return local.to_string();
        }
    }
    text.into_owned()
}
fn parse_picgo_response(response: &serde_json::Value) -> Result<String, String> {
    if response.get("success").and_then(|v| v.as_bool()) == Some(false) {
        return Err(format!("PicGo 上传失败: {response}"));
    }
    let url = response
        .get("result")
        .and_then(|v| v.as_array())
        .and_then(|v| v.first())
        .and_then(|v| v.as_str())
        .ok_or_else(|| format!("PicGo 上传失败: {response}"))?;
    if !(url.starts_with("https://") || url.starts_with("http://")) {
        return Err("PicGo 返回了无效的图片地址".into());
    }
    Ok(url.into())
}

#[cfg(test)]
mod tests {
    use super::parse_picgo_response;
    use serde_json::json;
    #[test]
    fn relative_parent_images_are_validated_and_absolute_paths_rejected() {
        let root = std::env::temp_dir().join(super::unique_name("relative-image-test"));
        let docs = root.join("docs");
        std::fs::create_dir_all(&docs).unwrap();
        let mut bmp = [0u8; 58];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[2] = 58;
        bmp[10] = 54;
        bmp[14] = 40;
        bmp[18] = 1;
        bmp[22] = 1;
        bmp[26] = 1;
        bmp[28] = 24;
        bmp[34] = 4;
        let image = root.join("a b.bmp");
        std::fs::write(&image, bmp).unwrap();
        let doc = docs.join("note.md");
        let doc = doc.to_string_lossy();
        assert_eq!(
            super::resolve_image_path(&doc, "../a%20b.bmp").unwrap(),
            image.canonicalize().unwrap()
        );
        assert!(super::resolve_image_path(&doc, &image.to_string_lossy()).is_err());
        std::fs::write(root.join("not-image.png"), b"not an image").unwrap();
        let bad = super::resolve_image_path(&doc, "../not-image.png").unwrap();
        assert!(super::validate_raster(&bad).is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
    #[cfg(windows)]
    #[test]
    fn picgo_uses_normal_windows_paths() {
        assert_eq!(
            super::picgo_path(std::path::Path::new(r"\\?\C:\notes\a.png")),
            r"C:\notes\a.png"
        );
        assert_eq!(
            super::picgo_path(std::path::Path::new(r"\\?\UNC\server\share\a.png")),
            r"\\server\share\a.png"
        );
    }
    #[test]
    fn dropped_svg_is_saved_and_returned_as_inert_data() {
        let root = std::env::temp_dir().join(super::unique_name("svg-drop-test"));
        std::fs::create_dir_all(&root).unwrap();
        let doc = root.join("note.md");
        let svg = root.join("shape.svg");
        std::fs::write(&svg, br#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10"/></svg>"#).unwrap();
        let relative = super::save_dropped_image(
            doc.to_string_lossy().into_owned(),
            svg.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(relative.ends_with(".svg"));
        let clipboard = super::save_clipboard_image(
            std::fs::read(&svg).unwrap(),
            doc.to_string_lossy().into_owned(),
        )
        .unwrap();
        assert!(clipboard.ends_with(".svg"));
        std::fs::remove_file(root.join(clipboard)).unwrap();
        let saved = root.join(&relative);
        assert!(
            super::svg_data_url(&saved)
                .unwrap()
                .starts_with("data:image/svg+xml;base64,")
        );
        std::fs::write(&svg, br#"<svg><script>alert(1)</script></svg>"#).unwrap();
        assert!(
            super::save_dropped_image(
                doc.to_string_lossy().into_owned(),
                svg.to_string_lossy().into_owned()
            )
            .is_err()
        );
        std::fs::remove_file(saved).unwrap();
        std::fs::remove_dir(root.join("assets")).unwrap();
        std::fs::remove_file(svg).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn raster_header_check_never_decodes_pixel_data() {
        let root = std::env::temp_dir().join(super::unique_name("raster-header-test"));
        std::fs::create_dir_all(&root).unwrap();
        let mut bmp = [0u8; 54];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[2] = 58;
        bmp[10] = 54;
        bmp[14] = 40;
        bmp[18] = 1;
        bmp[22] = 1;
        bmp[26] = 1;
        bmp[28] = 24;
        bmp[34] = 4;
        let path = root.join("header.bmp");
        std::fs::write(&path, bmp).unwrap();
        assert!(super::validate_raster(&path).is_ok());
        let disguised = root.join("active.html");
        std::fs::write(&disguised, bmp).unwrap();
        assert!(super::validate_raster(&disguised).is_err());
        std::fs::remove_file(disguised).unwrap();
        std::fs::remove_file(path).unwrap();
        std::fs::remove_dir(root).unwrap();
    }
    #[test]
    fn picgo_request_parses_local_http_response() {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 4096];
            let n = stream.read(&mut request).unwrap();
            assert!(String::from_utf8_lossy(&request[..n]).starts_with("POST /upload HTTP/1.1"));
            let body = r#"{"success":true,"result":["https://example.com/image.png"]}"#;
            write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
        });
        let client = reqwest::Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .unwrap();
        let url = tauri::async_runtime::block_on(super::picgo_request(
            &client,
            &format!("http://{addr}/upload"),
            std::path::Path::new("image.png"),
        ))
        .unwrap();
        server.join().unwrap();
        assert_eq!(url, "https://example.com/image.png");
    }
    #[test]
    fn picgo_response_accepts_only_successful_web_urls() {
        assert_eq!(
            parse_picgo_response(&json!({"success":true,"result":["https://example.com/a.png"]}))
                .unwrap(),
            "https://example.com/a.png"
        );
        assert!(
            parse_picgo_response(&json!({"success":false,"result":["https://example.com/a.png"]}))
                .is_err()
        );
        assert!(
            parse_picgo_response(&json!({"success":true,"result":["file:///secret"]})).is_err()
        );
        assert!(parse_picgo_response(&json!({"success":true,"result":[]})).is_err());
    }
}
