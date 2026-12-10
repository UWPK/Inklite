//! Private, validated raster backgrounds for light and dark palettes.
use super::assets::asset_url;
use std::{
    fs::File,
    io::{BufReader, Seek, SeekFrom},
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::{AppHandle, Manager};

const LEGACY_BACKGROUND: &str = "background-image.bin";
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum BackgroundScheme {
    Light,
    Dark,
}

impl BackgroundScheme {
    fn path(self, root: &Path) -> PathBuf {
        root.join(match self {
            Self::Light => "background-light.bin",
            Self::Dark => "background-dark.bin",
        })
    }
}

fn wallpaper_reader(file: &File) -> Result<(), String> {
    let reader = image::ImageReader::new(BufReader::new(file))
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
        return Err("请选择 PNG、JPEG、GIF、BMP 或 WebP 图片".into());
    }
    // Read the dimensions only; the WebView handles image decoding and window scaling.
    let (width, height) = reader
        .into_dimensions()
        .map_err(|e| format!("背景图片无效：{e}"))?;
    if width == 0 || height == 0 {
        return Err("背景图片尺寸无效".into());
    }
    Ok(())
}

fn migrate_background(root: &Path) -> Result<(), String> {
    let legacy = root.join(LEGACY_BACKGROUND);
    if !legacy.try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    for scheme in [BackgroundScheme::Light, BackgroundScheme::Dark] {
        let path = scheme.path(root);
        if !path.try_exists().map_err(|e| e.to_string())? {
            let source = File::open(&legacy).map_err(|e| e.to_string())?;
            fsatomic::atomic_write_from(path, source).map_err(|e| e.to_string())?;
        }
    }
    std::fs::remove_file(legacy).map_err(|e| e.to_string())
}

fn config_path(app: &AppHandle, scheme: BackgroundScheme) -> Result<PathBuf, String> {
    let root = app.path().app_config_dir().map_err(|e| e.to_string())?;
    migrate_background(&root)?;
    Ok(scheme.path(&root))
}
#[tauri::command]
pub async fn set_background_image(
    app: AppHandle,
    scheme: BackgroundScheme,
    path: String,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        let source = Path::new(&path);
        let extension = source
            .extension()
            .and_then(|s| s.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !matches!(
            extension.as_str(),
            "png" | "jpg" | "jpeg" | "gif" | "bmp" | "webp"
        ) {
            return Err("请选择 PNG、JPEG、GIF、BMP 或 WebP 图片".into());
        }
        let mut file = File::open(source).map_err(|e| e.to_string())?;
        if !file.metadata().map_err(|e| e.to_string())?.is_file() {
            return Err("请选择图片文件".into());
        }
        wallpaper_reader(&file)?;
        file.seek(SeekFrom::Start(0)).map_err(|e| e.to_string())?;
        let destination = config_path(&app, scheme)?;
        if let Some(parent) = destination.parent() {
            std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
        }
        fsatomic::atomic_write_from(destination, file).map_err(|e| e.to_string())?;
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}
#[derive(serde::Serialize)]
pub struct WallpaperAsset {
    url: String,
    downsample: bool,
}

#[tauri::command]
pub async fn load_background_image(
    app: AppHandle,
    scheme: BackgroundScheme,
) -> Result<Option<WallpaperAsset>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        let path = config_path(&app, scheme)?;
        if !path.try_exists().map_err(|e| e.to_string())? {
            return Ok(None);
        }
        let metadata = path.metadata().map_err(|e| e.to_string())?;
        let version = metadata
            .modified()
            .ok()
            .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
            .map_or(0, |age| age.as_nanos());
        let url = asset_url(&app, &path)?;
        let downsample = File::open(&path)
            .ok()
            .and_then(|file| {
                image::ImageReader::new(BufReader::new(file))
                    .with_guessed_format()
                    .ok()
            })
            .is_some_and(|reader| {
                matches!(
                    reader.format(),
                    Some(image::ImageFormat::Jpeg | image::ImageFormat::Bmp)
                )
            });
        Ok(Some(WallpaperAsset {
            url: format!("{url}?v={version}"),
            downsample,
        }))
    })
    .await
    .map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn clear_background_image(
    app: AppHandle,
    scheme: BackgroundScheme,
) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
        let _guard = LOCK.lock().map_err(|e| e.to_string())?;
        match std::fs::remove_file(config_path(&app, scheme)?) {
            Ok(()) => Ok(()),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
            Err(e) => Err(e.to_string()),
        }
    })
    .await
    .map_err(|e| e.to_string())?
}
#[cfg(test)]
mod tests {
    use super::{BackgroundScheme, File, LEGACY_BACKGROUND, migrate_background, wallpaper_reader};

    #[test]
    fn migrates_the_old_wallpaper_without_overwriting_a_palette_choice() {
        let root = std::env::temp_dir().join(super::super::assets::unique_name("wallpaper-test"));
        std::fs::create_dir_all(&root).unwrap();
        let legacy = root.join(LEGACY_BACKGROUND);
        let light = BackgroundScheme::Light.path(&root);
        let dark = BackgroundScheme::Dark.path(&root);
        std::fs::write(&legacy, b"old wallpaper").unwrap();
        std::fs::write(&dark, b"new dark wallpaper").unwrap();

        migrate_background(&root).unwrap();
        assert!(!legacy.exists());
        assert_eq!(std::fs::read(&light).unwrap(), b"old wallpaper");
        assert_eq!(std::fs::read(&dark).unwrap(), b"new dark wallpaper");

        std::fs::remove_file(light).unwrap();
        migrate_background(&root).unwrap();
        assert!(!BackgroundScheme::Light.path(&root).exists());
        assert_eq!(std::fs::read(&dark).unwrap(), b"new dark wallpaper");
        std::fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn admits_high_resolution_wallpapers_without_decoding_pixels() {
        let path = std::env::temp_dir().join(super::super::assets::unique_name("wallpaper-header"));
        let mut bmp = [0u8; 54];
        bmp[..2].copy_from_slice(b"BM");
        bmp[14] = 40;
        bmp[18..22].copy_from_slice(&24_000u32.to_le_bytes());
        bmp[22..26].copy_from_slice(&16_000u32.to_le_bytes());
        bmp[26] = 1;
        bmp[28] = 24;
        std::fs::write(&path, bmp).unwrap();
        wallpaper_reader(&File::open(&path).unwrap()).unwrap();
        std::fs::write(&path, b"<svg/>").unwrap();
        assert!(wallpaper_reader(&File::open(&path).unwrap()).is_err());
        std::fs::remove_file(path).unwrap();
    }
}
