use std::env;
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, RwLock};

use percent_encoding::percent_decode_str;
use tauri::http::Uri;
use tauri::{Manager, State};
use windows_sys::Win32::Foundation::{
    ERROR_CANT_ACCESS_FILE, ERROR_INVALID_DRIVE, ERROR_LOCK_VIOLATION, ERROR_NOT_READY,
    ERROR_SHARING_VIOLATION,
};

use crate::asset_files::{Directory, valid_name};
use crate::sidecar::RpcError;

pub(crate) const ASSET_ORIGIN: &str = "http://phainon-asset.localhost";

enum Backdrops {
    Unconfigured,
    Directory { path: PathBuf, default: bool },
    File(PathBuf),
    Conflict,
}

pub(crate) struct Roots {
    characters: Option<PathBuf>,
    bundled: PathBuf,
    backdrops: Backdrops,
    custom_backdrops: RwLock<Option<Backdrops>>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Status {
    BadRequest,
    Forbidden,
    NotFound,
    MethodNotAllowed,
    UnsupportedMediaType,
    InternalError,
}

impl Status {
    pub(crate) fn response(self) -> (i32, &'static str) {
        match self {
            Self::BadRequest => (400, "Bad Request"),
            Self::Forbidden => (403, "Forbidden"),
            Self::NotFound => (404, "Not Found"),
            Self::MethodNotAllowed => (405, "Method Not Allowed"),
            Self::UnsupportedMediaType => (415, "Unsupported Media Type"),
            Self::InternalError => (500, "Internal Server Error"),
        }
    }
}

fn io_status(error: io::Error) -> Status {
    match error.raw_os_error().map(|code| code as u32) {
        Some(ERROR_CANT_ACCESS_FILE | ERROR_SHARING_VIOLATION | ERROR_LOCK_VIOLATION) => {
            return Status::Forbidden;
        }
        Some(ERROR_INVALID_DRIVE | ERROR_NOT_READY) => return Status::NotFound,
        _ => {}
    }
    match error.kind() {
        io::ErrorKind::NotFound | io::ErrorKind::NotADirectory | io::ErrorKind::IsADirectory => {
            Status::NotFound
        }
        io::ErrorKind::PermissionDenied | io::ErrorKind::InvalidInput => Status::Forbidden,
        _ => {
            eprintln!("原生素材文件打开失败：{error}");
            Status::InternalError
        }
    }
}

fn image_mime(name: &str) -> Option<&'static str> {
    let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
    Some(match extension.as_str() {
        "png" => "image/png",
        "apng" => "image/apng",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "avif" => "image/avif",
        "bmp" => "image/bmp",
        _ => return None,
    })
}

fn character_mime(name: &str) -> Option<&'static str> {
    image_mime(name).or_else(|| {
        let extension = Path::new(name).extension()?.to_str()?.to_ascii_lowercase();
        Some(match extension.as_str() {
            "json" => "application/json",
            "pmx" | "pmd" | "vmd" | "vpd" | "dds" | "tga" | "spa" | "sph" => {
                "application/octet-stream"
            }
            _ => return None,
        })
    })
}

fn name(encoded: &str) -> Result<String, Status> {
    // percent_decode_str 会保留未正确转义的百分号，因此先验证，只解码一次。
    for (pos, ch) in encoded.bytes().enumerate() {
        if ch == b'%'
            && !encoded
                .as_bytes()
                .get(pos + 1..pos + 3)
                .is_some_and(|pair| pair.iter().all(u8::is_ascii_hexdigit))
        {
            return Err(Status::BadRequest);
        }
    }
    let decoded = percent_decode_str(encoded)
        .decode_utf8()
        .map_err(|_| Status::BadRequest)?;
    if decoded.starts_with('.') || !valid_name(&decoded) {
        return Err(Status::Forbidden);
    }
    Ok(decoded.into_owned())
}

fn parse(uri: &str) -> Result<(&str, Vec<String>), Status> {
    let parsed = uri.parse::<Uri>().map_err(|_| Status::BadRequest)?;
    if parsed.scheme_str() != Some("http")
        || parsed.authority().map(|a| a.as_str()) != Some("phainon-asset.localhost")
    {
        return Err(Status::Forbidden);
    }
    // 使用原始路径，防止 URI 解析器去掉片段或重新解释转义。
    let path = uri.strip_prefix(ASSET_ORIGIN).ok_or(Status::Forbidden)?;
    if path.contains(['?', '#']) {
        return Err(Status::BadRequest);
    }
    let (scope, path) = path
        .strip_prefix('/')
        .and_then(|s| s.split_once('/'))
        .ok_or(Status::NotFound)?;
    let parts = path.split('/').map(name).collect::<Result<Vec<_>, _>>()?;
    Ok((scope, parts))
}

pub(crate) struct Asset {
    pub(crate) file: File,
    pub(crate) size: u64,
    pub(crate) mime: &'static str,
}

fn default_backdrops(bundled: &Path, development: bool) -> Backdrops {
    let path = if development {
        PathBuf::from("E:/Photo/白厄/官图")
    } else {
        bundled.join("backdrops")
    };
    if development || path.is_dir() {
        Backdrops::Directory { path, default: true }
    } else {
        Backdrops::Unconfigured
    }
}

impl Roots {
    pub(crate) fn configured(app: &impl Manager<tauri::Wry>, data_dir: &Path) -> tauri::Result<Arc<Self>> {
        let override_root = env::var_os("PHAINON_ROOT").map(PathBuf::from);
        let source = Path::new(env!("CARGO_MANIFEST_DIR"))
            .parent()
            .unwrap()
            .parent()
            .unwrap();
        let project = override_root.as_deref().unwrap_or(source);
        let characters = Some(data_dir.join("characters"));
        let bundled = if tauri::is_dev() {
            project.join("assets")
        } else {
            app.path().resource_dir()?.join("assets")
        };
        let backdrops = match (
            env::var_os("PHAINON_BACKDROPS_DIR"),
            env::var_os("PHAINON_BACKDROPS_FILE"),
        ) {
            (Some(path), None) => Backdrops::Directory {
                path: path.into(),
                default: false,
            },
            (None, Some(path)) => Backdrops::File(path.into()),
            (None, None) => default_backdrops(&bundled, tauri::is_dev()),
            (Some(_), Some(_)) => Backdrops::Conflict,
        };
        Ok(Arc::new(Self {
            characters,
            bundled,
            backdrops,
            custom_backdrops: RwLock::default(),
        }))
    }

    pub(crate) fn open(&self, uri: &str) -> Result<Asset, Status> {
        let (scope, parts) = parse(uri)?;
        let leaf = parts.last().unwrap();
        let (file, mime) = match scope {
            "backdrops" => {
                let mime = image_mime(leaf).ok_or(Status::UnsupportedMediaType)?;
                let custom = self.custom_backdrops.read().unwrap();
                let file = match custom.as_ref().unwrap_or(&self.backdrops) {
                    Backdrops::Unconfigured => return Err(Status::NotFound),
                    Backdrops::Directory { path, .. } => open_from(path, &parts),
                    Backdrops::File(path) => {
                        let (root, exact) = exact_file(path).map_err(io_status)?;
                        if parts.as_slice() != [exact] {
                            return Err(Status::Forbidden);
                        }
                        open_from(root, &parts)
                    }
                    Backdrops::Conflict => return Err(Status::InternalError),
                }?;
                (file, mime)
            }
            "characters" => {
                let root = self.characters.as_deref().ok_or(Status::NotFound)?;
                if parts.len() < 2 {
                    return Err(Status::Forbidden);
                }
                let mime = character_mime(leaf).ok_or(Status::UnsupportedMediaType)?;
                (open_from(root, &parts)?, mime)
            }
            "bundled" => {
                let permitted = matches!(parts.as_slice(), [characters, role, group, ..]
                    if characters == "characters" && !role.is_empty()
                        && matches!(group.as_str(), "pixel" | "mmd" | "avatar" | "models" | "motions" | "workshop" | "easel" | "theme"));
                let mime = if parts.as_slice() == ["vendor", "ammo.wasm"]
                    || parts.as_slice() == ["vendor", "ammo.wasm.wasm"]
                {
                    "application/wasm"
                } else if (permitted && parts.len() > 3)
                    || (parts.len() == 2 && parts[0] == "pixel-room" && matches!(
                        leaf.as_str(), "room.json" | "room-atlas.json" | "room-atlas.png"
                            | "machine-atlas.json" | "machine-atlas.png"
                    ))
                {
                    character_mime(leaf).ok_or(Status::UnsupportedMediaType)?
                } else {
                    return Err(Status::Forbidden);
                };
                (open_from(&self.bundled, &parts)?, mime)
            }
            _ => return Err(Status::NotFound),
        };
        let size = file.metadata().map_err(io_status)?.len();
        Ok(Asset { file, size, mime })
    }

    fn list_backdrops(&self) -> Result<Vec<String>, RpcError> {
        let unavailable = |error: io::Error| {
            RpcError::new("BACKDROPS_UNAVAILABLE", format!("读取图库失败：{error}"))
        };
        let custom = self.custom_backdrops.read().unwrap();
        let source = custom.as_ref().unwrap_or(&self.backdrops);
        if custom.is_some() {
            return Ok(inspect_backdrops(source)?.images);
        }
        match source {
            Backdrops::Unconfigured => Ok(Vec::new()),
            Backdrops::Directory { path, default } => {
                let directory = match Directory::for_listing(path) {
                    Ok(directory) => directory,
                    Err(error) if *default && missing(&error) => return Ok(Vec::new()),
                    Err(error) => return Err(unavailable(error)),
                };
                let mut images = Vec::new();
                for name in directory.names().map_err(unavailable)? {
                    if name.starts_with('.') || !valid_name(&name) || image_mime(&name).is_none() {
                        continue;
                    }
                    match directory.file(std::slice::from_ref(&name)) {
                        Ok(_) => images.push(name),
                        Err(error)
                            if missing(&error)
                                || error.raw_os_error() == Some(ERROR_CANT_ACCESS_FILE as i32) => {}
                        Err(error) => return Err(unavailable(error)),
                    }
                }
                images.sort();
                Ok(images)
            }
            Backdrops::File(path) => {
                let (parent, name) = exact_file(path).map_err(unavailable)?;
                if image_mime(name).is_none() {
                    return Err(RpcError::new(
                        "BACKDROPS_UNAVAILABLE",
                        "指定的图库文件格式不受支持。",
                    ));
                }
                Directory::open(parent)
                    .and_then(|d| d.file(&[name.to_owned()]))
                    .map_err(unavailable)?;
                Ok(vec![name.to_owned()])
            }
            Backdrops::Conflict => Err(RpcError::new(
                "BACKDROPS_UNAVAILABLE",
                "图库目录和指定文件不能同时配置。",
            )),
        }
    }
}

#[derive(serde::Serialize)]
pub(crate) struct GalleryContents {
    directory: String,
    images: Vec<String>,
    failures: Vec<(String, String)>,
}

fn gallery_error(error: io::Error) -> RpcError {
    RpcError::new("BACKDROPS_UNAVAILABLE", format!("读取图库失败：{error}"))
}

fn inspect_backdrops(source: &Backdrops) -> Result<GalleryContents, RpcError> {
    let mut result = GalleryContents { directory: String::new(), images: vec![], failures: vec![] };
    let path = match source {
        Backdrops::Unconfigured => return Ok(result),
        Backdrops::Directory { path, .. } => path,
        Backdrops::File(path) => {
            let (root, name) = exact_file(path).map_err(gallery_error)?;
            Directory::open(root).and_then(|d| d.file(&[name.to_owned()])).map_err(gallery_error)?;
            result.directory = path.to_string_lossy().into_owned();
            result.images.push(name.to_owned());
            return Ok(result);
        }
        Backdrops::Conflict => return Err(RpcError::new("BACKDROPS_UNAVAILABLE", "图库目录和指定文件不能同时配置。")),
    };
    result.directory = path.to_string_lossy().into_owned();
    let mut pending = vec![(PathBuf::new(), Directory::for_listing(path).map_err(gallery_error)?)];
    while let Some((prefix, directory)) = pending.pop() {
        for name in directory.names().map_err(gallery_error)? {
            if name.starts_with('.') || !valid_name(&name) { continue; }
            let relative = prefix.join(&name);
            let display = relative.to_string_lossy().replace('\\', "/");
            if image_mime(&name).is_some() {
                match directory.file(&[name]) {
                    Ok(_) => result.images.push(display),
                    Err(error) => result.failures.push((display, error.to_string())),
                }
            } else if Path::new(&name).extension().is_some_and(|ext| {
                matches!(ext.to_string_lossy().to_ascii_lowercase().as_str(), "heic" | "heif" | "tiff" | "tif" | "jxl" | "svg")
            }) {
                result.failures.push((display, "WebView2 素材服务不支持此图片格式".into()));
            } else if let Ok(child) = Directory::for_listing(&path.join(&relative)) {
                pending.push((relative, child));
            }
        }
    }
    result.images.sort();
    result.failures.sort();
    Ok(result)
}

#[tauri::command]
pub(crate) async fn inspect_gallery(roots: State<'_, Arc<Roots>>) -> Result<GalleryContents, RpcError> {
    let roots = Arc::clone(roots.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let custom = roots.custom_backdrops.read().unwrap();
        inspect_backdrops(custom.as_ref().unwrap_or(&roots.backdrops))
    }).await.map_err(|error| RpcError::new("BACKDROPS_UNAVAILABLE", format!("图库任务终止：{error}")))?
}

#[tauri::command]
pub(crate) async fn configure_gallery(
    roots: State<'_, Arc<Roots>>, directory: String, validate_only: bool,
) -> Result<(), RpcError> {
    let roots = Arc::clone(roots.inner());
    tauri::async_runtime::spawn_blocking(move || {
        let selected = if directory.is_empty() { None } else {
            let path = PathBuf::from(directory);
            if path.parent().is_none() {
                return Err(RpcError::new("BACKDROPS_UNAVAILABLE", "请选择专用图库目录。"));
            }
            Directory::for_listing(&path).map_err(gallery_error)?;
            Some(Backdrops::Directory { path, default: false })
        };
        if !validate_only { *roots.custom_backdrops.write().unwrap() = selected; }
        Ok(())
    }).await.map_err(|error| RpcError::new("BACKDROPS_UNAVAILABLE", format!("图库任务终止：{error}")))?
}

fn missing(error: &io::Error) -> bool {
    error.kind() == io::ErrorKind::NotFound
        || matches!(
            error.raw_os_error().map(|code| code as u32),
            Some(ERROR_INVALID_DRIVE | ERROR_NOT_READY)
        )
}

fn exact_file(path: &Path) -> io::Result<(&Path, &str)> {
    path.parent()
        .zip(path.file_name().and_then(|s| s.to_str()))
        .filter(|(_, name)| !name.starts_with('.') && valid_name(name))
        .ok_or_else(|| io::ErrorKind::InvalidInput.into())
}

fn open_from(root: &Path, path: &[String]) -> Result<File, Status> {
    Directory::open(root)
        .and_then(|root| root.file(path))
        .map_err(io_status)
}

#[cfg(test)]
#[path = "asset_tests.rs"]
mod tests;

#[tauri::command]
pub(crate) async fn list_backdrops(roots: State<'_, Arc<Roots>>) -> Result<Vec<String>, RpcError> {
    let roots = Arc::clone(roots.inner());
    tauri::async_runtime::spawn_blocking(move || roots.list_backdrops())
        .await
        .map_err(|error| RpcError::new("BACKDROPS_UNAVAILABLE", format!("图库任务终止：{error}")))?
}
