use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::time::Duration;
use std::sync::atomic::{AtomicBool, Ordering};

use memmap2::Mmap;
use reqwest::{Client, Response, StatusCode, header, redirect};
use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, State, WebviewWindow, ipc::Channel};
use tauri_plugin_updater::{Update, UpdaterExt};
use tokio::{fs, io::AsyncWriteExt, sync::Mutex};

use crate::{MAIN_WINDOW, recovery::{self, Recovery}, sidecar::RpcError};

const ASSET_BASE: &str = "https://github.com/Jonah-Wu23/Phainon-agent/releases/download";
const MAX_BYTES: u64 = 2 * 1024 * 1024 * 1024;

pub(crate) struct DesktopUpdater {
    cache: PathBuf,
    pending: Mutex<Option<PendingUpdate>>,
    paused: AtomicBool,
}

struct PendingUpdate {
    update: Update,
    ready: bool,
}

struct MappedPackage {
    bytes: Mmap,
    _file: std::fs::File,
}

impl DesktopUpdater {
    pub(crate) fn new(data: &Path) -> Self {
        Self { cache: data.join("updates"), pending: Mutex::new(None), paused: AtomicBool::new(false) }
    }
}

#[derive(Serialize)]
pub(crate) struct Offer {
    version: String,
    notes: Option<String>,
    bytes: Option<u64>,
    ready: bool,
}

#[derive(Serialize)]
pub(crate) struct Progress {
    bytes: u64,
    total: Option<u64>,
    verifying: bool,
}

fn error(code: &str, message: impl std::fmt::Display) -> RpcError {
    RpcError::new(code, message.to_string())
}

fn upstream_error(code: &str, err: tauri_plugin_updater::Error) -> RpcError {
    match err {
        tauri_plugin_updater::Error::Reqwest(err) => error(code, err.without_url()),
        tauri_plugin_updater::Error::ReleaseNotFound => error("UPDATE_FEED_UNAVAILABLE", "未能从 GitHub 读取桌面更新清单，请稍后重新检查。"),
        tauri_plugin_updater::Error::SignatureUtf8(_) => error(code, "发布清单的签名无法解码为 UTF-8。"),
        err => error(code, err),
    }
}

fn check_window(window: &WebviewWindow) -> Result<(), RpcError> {
    if window.label() != MAIN_WINDOW || !cfg!(all(windows, target_arch = "x86_64")) {
        return Err(error("UPDATE_UNAVAILABLE", "当前窗口不提供 Windows x64 桌面更新。"));
    }
    Ok(())
}

#[tauri::command]
pub(crate) fn update_version(app: AppHandle, window: WebviewWindow) -> Result<String, RpcError> {
    check_window(&window)?;
    Ok(app.package_info().version.to_string())
}

#[tauri::command]
pub(crate) async fn update_restore_drafts(window: WebviewWindow, state: State<'_, DesktopUpdater>) -> Result<HashMap<String, String>, RpcError> {
    check_window(&window)?;
    let path = state.cache.join("drafts.json");
    let bytes = match fs::read(&path).await {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(HashMap::new()),
        Err(err) => return Err(error("UPDATE_DRAFTS", err)),
    };
    let drafts = serde_json::from_slice(&bytes).map_err(|err| error("UPDATE_DRAFTS", err))?;
    remove_if_present(&path).await.map_err(|err| error("UPDATE_DRAFTS", err))?;
    Ok(drafts)
}

#[tauri::command]
pub(crate) async fn update_check(app: AppHandle, window: WebviewWindow, state: State<'_, DesktopUpdater>) -> Result<Option<Offer>, RpcError> {
    check_window(&window)?;
    let mut pending = state.pending.try_lock().map_err(|_| error("UPDATE_BUSY", "已有更新操作正在进行。"))?;
    let update = app.updater_builder().timeout(Duration::from_secs(20))
        .version_comparator(|current, release| release.version.pre.is_empty() && release.version > current)
        .configure_client(|client| client.redirect(github_redirect())).build()
        .map_err(|err| upstream_error("UPDATE_CHECK", err))?
        .check().await.map_err(|err| upstream_error("UPDATE_CHECK", err))?;
    let Some(update) = update else {
        *pending = None;
        remove_if_present(&state.cache.join("installer.part")).await.map_err(|err| error("UPDATE_CACHE", err))?;
        return Ok(None);
    };
    let expected_url = format!("{ASSET_BASE}/v{0}/Phainon_{0}_x64-setup.exe", update.version);
    if update.download_url.as_str() != expected_url {
        return Err(error("UPDATE_URL", "发布清单中的 Windows 安装包链接与版本不匹配。"));
    }
    let ready = pending.as_ref().is_some_and(|old| old.ready && old.update.signature == update.signature && old.update.version == update.version);
    let bytes = update.raw_json.get("bytes").and_then(Value::as_u64);
    let offer = Offer { version: update.version.clone(), notes: update.body.clone(), ready, bytes };
    *pending = Some(PendingUpdate { update, ready });
    Ok(Some(offer))
}

#[tauri::command]
pub(crate) fn update_pause(window: WebviewWindow, state: State<'_, DesktopUpdater>) -> Result<(), RpcError> {
    check_window(&window)?;
    state.paused.store(true, Ordering::Release);
    Ok(())
}

#[tauri::command]
pub(crate) async fn update_download(window: WebviewWindow, state: State<'_, DesktopUpdater>, progress: Channel<Progress>) -> Result<bool, RpcError> {
    check_window(&window)?;
    let mut pending = state.pending.try_lock().map_err(|_| error("UPDATE_BUSY", "已有更新操作正在进行。"))?;
    let pending = pending.as_mut().ok_or_else(|| error("UPDATE_MISSING", "请先检查更新。"))?;
    pending.ready = false;
    state.paused.store(false, Ordering::Release);
    let path = download(&state.cache, &pending.update, &progress, &state.paused).await?;
    if state.paused.load(Ordering::Acquire) { return Ok(false); }
    verify_package(pending, path).await?;
    Ok(true)
}

async fn verify_package(pending: &mut PendingUpdate, path: PathBuf) -> Result<MappedPackage, RpcError> {
    pending.ready = false;
    let update = pending.update.clone();
    let package = path.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let bytes = map_package(&package)?;
        update.verify(&bytes.bytes).map_err(|err| upstream_error("UPDATE_SIGNATURE", err))?;
        Ok::<_, RpcError>(bytes)
    }).await.map_err(|err| error("UPDATE_VERIFY", err))?;
    match result {
        Ok(bytes) => {
            pending.ready = true;
            Ok(bytes)
        }
        Err(mut failure) => {
            if let Err(err) = remove_if_present(&path).await {
                failure.message.push_str(&format!("。清理失败：{err}"));
            }
            Err(failure)
        }
    }
}

#[tauri::command]
pub(crate) async fn update_install(app: AppHandle, window: WebviewWindow, state: State<'_, DesktopUpdater>, drafts: HashMap<String, String>) -> Result<(), RpcError> {
    check_window(&window)?;
    let mut pending = state.pending.try_lock().map_err(|_| error("UPDATE_BUSY", "已有更新操作正在进行。"))?;
    let pending = pending.as_mut().filter(|pending| pending.ready)
        .ok_or_else(|| error("UPDATE_MISSING", "安装前请下载并校验更新。"))?;
    let path = state.cache.join("installer.part");
    let bytes = verify_package(pending, path).await?;
    disk_space(&std::env::temp_dir(), bytes.bytes.len() as u64)?;
    let bridge = app.state::<Recovery>().begin_install()?;
    if let Err(err) = bridge.request("app.update.prepare", Value::Null).await {
        if err.code.as_str() == Some("SIDECAR_TIMEOUT") {
            if let Err(cancel) = bridge.request("app.update.cancel", Value::Null).await {
                eprintln!("取消更新准备未得到响应：{}", cancel.message);
            }
        }
        recovery::cancel_install(&app, false);
        return Err(err);
    }
    let draft_path = state.cache.join("drafts.json");
    let result = async {
        tauri::async_runtime::spawn_blocking(move || bridge.finish_update_shutdown())
            .await.map_err(|err| error("SIDECAR_SHUTDOWN", err))??;
        save_drafts(&draft_path, &drafts).await?;
        let installer = pending.update.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let package = bytes;
            installer.install(&package.bytes)
        })
            .await.map_err(|err| error("UPDATE_INSTALL", err))?
            .map_err(|err| upstream_error("UPDATE_INSTALL", err))
    }.await;
    if result.is_err() {
        recovery::cancel_install(&app, true);
        if let Err(err) = remove_if_present(&draft_path).await { eprintln!("清理更新草稿失败：{err}"); }
    }
    result
}

async fn save_drafts(path: &Path, drafts: &HashMap<String, String>) -> Result<(), RpcError> {
    let bytes = serde_json::to_vec(drafts).map_err(|err| error("UPDATE_DRAFTS", err))?;
    let staged = path.with_extension("tmp");
    let io = |err| error("UPDATE_DRAFTS", err);
    let mut file = fs::File::create(&staged).await.map_err(io)?;
    file.write_all(&bytes).await.map_err(io)?;
    file.sync_all().await.map_err(io)?;
    drop(file);
    fs::rename(staged, path).await.map_err(io)
}

async fn download(cache: &Path, update: &Update, progress: &Channel<Progress>, paused: &AtomicBool) -> Result<PathBuf, RpcError> {
    let io = |err| error("UPDATE_CACHE", err);
    fs::create_dir_all(cache).await.map_err(io)?;
    let path = cache.join("installer.part");
    let identity_path = cache.join("installer-release.json");
    let identity = json!([update.version, update.download_url, update.signature]).to_string();
    let existing = match fs::read_to_string(&identity_path).await {
        Ok(existing) => existing,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(err) => return Err(io(err)),
    };
    let mut file = fs::OpenOptions::new().read(true).write(true).create(true).truncate(existing != identity).open(&path).await.map_err(io)?;
    if existing != identity { fs::write(&identity_path, identity).await.map_err(io)?; }
    let mut bytes = file.metadata().await.map_err(io)?.len();
    let client = Client::builder().connect_timeout(Duration::from_secs(15)).read_timeout(Duration::from_secs(30))
        .redirect(github_redirect()).build().map_err(|err| error("UPDATE_DOWNLOAD", err))?;
    let request = client.get(update.download_url.clone()).header(header::ACCEPT_ENCODING, "identity");
    let request = if bytes > 0 { request.header(header::RANGE, format!("bytes={bytes}-")) } else { request };
    let mut response = request.send().await.map_err(|err| error("UPDATE_DOWNLOAD", err.without_url()))?;
    if bytes > 0 && response.status() == StatusCode::RANGE_NOT_SATISFIABLE {
        let _ = progress.send(Progress { bytes, total: Some(bytes), verifying: true });
        return Ok(path);
    }
    let total = match response.status() {
        StatusCode::PARTIAL_CONTENT if bytes > 0 => Some(range_total(&response, bytes)?),
        StatusCode::OK => {
            file.set_len(0).await.map_err(io)?;
            bytes = 0;
            response.content_length()
        }
        status => return Err(error("UPDATE_HTTP", status)),
    };
    if total.is_some_and(|total| total > MAX_BYTES) {
        return Err(error("UPDATE_SIZE", "安装包大小超出 2 GiB。"));
    }
    if let Some(total) = total { disk_space(cache, total.saturating_sub(bytes))?; }
    use tokio::io::AsyncSeekExt;
    file.seek(std::io::SeekFrom::Start(bytes)).await.map_err(io)?;
    let _ = progress.send(Progress { bytes, total, verifying: false });
    let mut reported = std::time::Instant::now();
    while let Some(chunk) = response.chunk().await.map_err(|err| error("UPDATE_DOWNLOAD", err.without_url()))? {
        if paused.load(Ordering::Acquire) {
            file.sync_all().await.map_err(io)?;
            let _ = progress.send(Progress { bytes, total, verifying: false });
            return Ok(path);
        }
        bytes += chunk.len() as u64;
        if bytes > total.unwrap_or(MAX_BYTES) { return Err(error("UPDATE_SIZE", "下载字节数超出安装包长度。")); }
        file.write_all(&chunk).await.map_err(io)?;
        if reported.elapsed() >= Duration::from_millis(200) {
            let _ = progress.send(Progress { bytes, total, verifying: false });
            reported = std::time::Instant::now();
        }
    }
    file.sync_all().await.map_err(io)?;
    if bytes == 0 || total.is_some_and(|total| total != bytes) {
        return Err(error("UPDATE_SIZE", "安装包下载未完整结束。"));
    }
    let _ = progress.send(Progress { bytes, total, verifying: true });
    Ok(path)
}

fn github_redirect() -> redirect::Policy {
    redirect::Policy::custom(|attempt| {
        let url = attempt.url();
        if url.scheme() == "https" && attempt.previous().len() < 5
            && matches!(url.host_str(), Some("github.com" | "release-assets.githubusercontent.com" | "objects.githubusercontent.com"))
        {
            attempt.follow()
        } else {
            attempt.error("更新链接跳转到了不受支持的地址。")
        }
    })
}

fn range_total(response: &Response, offset: u64) -> Result<u64, RpcError> {
    let range = response.headers().get(header::CONTENT_RANGE).and_then(|value| value.to_str().ok());
    let total = range.and_then(|value| value.rsplit_once('/')).and_then(|(_, value)| value.parse::<u64>().ok());
    if let Some(total) = total.filter(|total| *total > offset) {
        let expected = format!("bytes {offset}-{}/{total}", total - 1);
        if range == Some(expected.as_str()) && response.content_length() == Some(total - offset) { return Ok(total); }
    }
    Err(error("UPDATE_RANGE", "下载服务器返回了错误的续传范围。"))
}

fn disk_space(path: &Path, required: u64) -> Result<(), RpcError> {
    let available = fs2::available_space(path).map_err(|err| error("UPDATE_DISK", err))?;
    if available < required { return Err(error("UPDATE_DISK", "磁盘空间不足，请清理空间后重试。")); }
    Ok(())
}

fn map_package(path: &Path) -> Result<MappedPackage, RpcError> {
    let mut options = std::fs::OpenOptions::new();
    options.read(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        use windows_sys::Win32::Storage::FileSystem::FILE_SHARE_READ;
        options.share_mode(FILE_SHARE_READ);
    }
    let file = options.open(path).map_err(|err| error("UPDATE_CACHE", err))?;
    let size = file.metadata().map_err(|err| error("UPDATE_CACHE", err))?.len();
    if size == 0 || size > MAX_BYTES { return Err(error("UPDATE_SIZE", "安装包大小无效。")); }
    // 保留禁止其他句柄写入或删除的文件句柄，直到映射释放。
    let bytes = unsafe { Mmap::map(&file) }.map_err(|err| error("UPDATE_CACHE", err))?;
    Ok(MappedPackage { bytes, _file: file })
}

async fn remove_if_present(path: &Path) -> std::io::Result<()> {
    match fs::remove_file(path).await {
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(()),
        result => result,
    }
}
