use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, State, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

use crate::MAIN_WINDOW;
use crate::sidecar::{Bridge, RpcError, Status};
use crate::sidecar_log::SidecarLog;

pub(crate) const LABEL: &str = "safe-mode";
const REPEAT_WINDOW: Duration = Duration::from_secs(30);
const BOOT_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(PartialEq, Eq, Clone, Copy)]
enum Phase { Idle, Checking, Opening, Running, Installing, Safe, Stopped }

struct Current {
    generation: u64,
    phase: Phase,
    bridge: Option<Arc<Bridge>>,
    last_exit: Option<Instant>,
}

pub(crate) struct Recovery {
    data_dir: PathBuf,
    log: Arc<SidecarLog>,
    current: Mutex<Current>,
}

impl Recovery {
    pub(crate) fn new(data_dir: PathBuf) -> Self {
        Self {
            log: Arc::new(SidecarLog::new(&data_dir)),
            data_dir,
            current: Mutex::new(Current { generation: 0, phase: Phase::Idle, bridge: None, last_exit: None }),
        }
    }

    pub(crate) fn bridge(&self) -> Option<Arc<Bridge>> {
        let current = self.current.lock().unwrap();
        if current.phase == Phase::Installing { return None; }
        current.bridge.clone()
    }

    pub(crate) fn begin_install(&self) -> Result<Arc<Bridge>, RpcError> {
        let mut current = self.current.lock().unwrap();
        if current.phase != Phase::Running {
            return Err(RpcError::new("UPDATE_BUSY", "白厄尚未就绪，请稍后再安装。"));
        }
        let bridge = current.bridge.clone().ok_or_else(|| RpcError::new("SIDECAR_DISCONNECTED", "Sidecar 尚未连接。"))?;
        current.phase = Phase::Installing;
        Ok(bridge)
    }

    pub(crate) fn installing(&self) -> bool {
        self.current.lock().unwrap().phase == Phase::Installing
    }

    pub(crate) fn stop(&self) {
        let bridge = {
            let mut current = self.current.lock().unwrap();
            current.phase = Phase::Stopped;
            current.bridge.take()
        };
        if let Some(bridge) = bridge { bridge.shutdown(); }
    }
}

pub(crate) fn cancel_install(app: &AppHandle, restart: bool) {
    let state = app.state::<Recovery>();
    {
        let mut current = state.current.lock().unwrap();
        if current.phase != Phase::Installing { return; }
        let restart = restart || !current.bridge.as_ref().is_some_and(|bridge| bridge.status().connected);
        if !restart {
            current.phase = Phase::Running;
            return;
        }
        current.phase = Phase::Idle;
    }
    on_main(app.clone(), start);
}

pub(crate) fn start(app: &AppHandle) {
    let state = app.state::<Recovery>();
    let (generation, old) = {
        let mut current = state.current.lock().unwrap();
        if !matches!(current.phase, Phase::Idle | Phase::Running | Phase::Safe) { return; }
        if current.phase == Phase::Safe { current.last_exit = None; }
        current.generation += 1;
        current.phase = Phase::Checking;
        (current.generation, current.bridge.take())
    };
    if let Some(old) = old { old.shutdown(); }
    let bridge = Arc::new(Bridge::start(app.clone(), &state.data_dir, generation, Arc::clone(&state.log)));
    state.current.lock().unwrap().bridge = Some(Arc::clone(&bridge));
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let result = tokio::time::timeout(BOOT_TIMEOUT, check(&bridge)).await
            .unwrap_or(Err("SIDECAR_START_TIMEOUT"));
        on_main(app, move |app| checked(app, generation, result));
    });
}

async fn check(bridge: &Bridge) -> Result<(), &'static str> {
    if !bridge.status().connected { return Err("SIDECAR_START_FAILED"); }
    for method in ["conversation.list", "settings.desktop.get", "settings.connections.get"] {
        if let Err(error) = bridge.request(method, serde_json::json!({})).await {
            return Err(match error.code.as_str() {
                Some("DatabaseError" | "OperationalError") => "SIDECAR_DATABASE: SQLite 读取失败",
                Some("ValidationError" | "JSONDecodeError") => "SIDECAR_CONFIG: 应用配置无法读取",
                Some("SIDECAR_DISCONNECTED" | "SIDECAR_PROTOCOL") => "SIDECAR_START_FAILED",
                _ => "SIDECAR_START_CHECK: 初始化请求失败",
            });
        }
    }
    Ok(())
}

fn on_main(app: AppHandle, f: impl FnOnce(&AppHandle) + Send + 'static) {
    let handle = app.clone();
    if let Err(error) = app.run_on_main_thread(move || f(&handle)) {
        eprintln!("无法把恢复操作送到主线程：{error}");
    }
}

fn checked(app: &AppHandle, generation: u64, result: Result<(), &'static str>) {
    let state = app.state::<Recovery>();
    {
        let mut current = state.current.lock().unwrap();
        if current.generation != generation || current.phase != Phase::Checking { return; }
        if result.is_ok() { current.phase = Phase::Opening; }
    }
    if let Err(reason) = result { enter_safe(app, reason); return; }
    state.log.record("SIDECAR_READY: 会话库与本地设置已读取");
    if app.get_webview_window(MAIN_WINDOW).is_some() {
        finish_open(app);
        return;
    }
    if let Err(error) = open_main(app, &state.data_dir) {
        // WebView 错误可能包含系统路径，恢复页只显示失败阶段。
        eprintln!("主窗口初始化失败：{error}");
        enter_safe(app, "MAIN_WINDOW_INIT: 主窗口创建失败");
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(BOOT_TIMEOUT).await;
        on_main(app, move |app| {
            let state = app.state::<Recovery>();
            let timed_out = {
                let current = state.current.lock().unwrap();
                current.generation == generation && current.phase == Phase::Opening
            };
            if timed_out { enter_safe(app, "MAIN_WINDOW_TIMEOUT: 主窗口页面未完成初始化"); }
        });
    });
}

fn open_main(app: &AppHandle, data_dir: &std::path::Path) -> Result<(), Box<dyn std::error::Error>> {
    #[cfg(windows)]
    crate::asset_webview::start(app, data_dir)?;
    #[cfg(not(windows))]
    WebviewWindowBuilder::from_config(app, crate::window_config(app, MAIN_WINDOW)?)?
        .data_directory(data_dir.join("webview2")).build()?;
    Ok(())
}

fn finish_open(app: &AppHandle) {
    let state = app.state::<Recovery>();
    let status = {
        let mut current = state.current.lock().unwrap();
        if current.phase != Phase::Opening { return; }
        let status = current.bridge.as_ref().unwrap().status();
        if status.connected { current.phase = Phase::Running; }
        status
    };
    if !status.connected { enter_safe(app, "SIDECAR_START_FAILED"); return; }
    let _ = app.emit("sidecar-status", status);
    if let Some(safe) = app.get_webview_window(LABEL) {
        if let Err(error) = safe.destroy() { eprintln!("关闭恢复窗口失败：{error}"); }
    }
}

pub(crate) fn sidecar_ended(app: AppHandle, generation: u64) {
    on_main(app, move |app| {
        let state = app.state::<Recovery>();
        let phase = {
            let mut current = state.current.lock().unwrap();
            if current.generation != generation { return; }
            match current.phase {
                Phase::Running if current.last_exit.is_none_or(|last| last.elapsed() >= REPEAT_WINDOW) => {
                    current.last_exit = Some(Instant::now());
                    Phase::Running
                }
                Phase::Running => Phase::Safe,
                phase => phase,
            }
        };
        match phase {
            Phase::Running => { state.log.record("SIDECAR_RESTART: 异常退出，重试一次"); start(app); }
            Phase::Opening => enter_safe(app, "SIDECAR_START_FAILED"),
            Phase::Safe => enter_safe(app, "SIDECAR_CRASH_LOOP: Sidecar 短时重复退出"),
            _ => {}
        }
    });
}

fn enter_safe(app: &AppHandle, reason: &'static str) {
    let state = app.state::<Recovery>();
    let bridge = {
        let mut current = state.current.lock().unwrap();
        if matches!(current.phase, Phase::Safe | Phase::Stopped) { return; }
        current.phase = Phase::Safe;
        current.bridge.take()
    };
    state.log.record(reason);
    if let Some(bridge) = bridge { bridge.shutdown(); }
    if let Err(error) = show_safe(app, &state.data_dir) {
        eprintln!("安全模式窗口无法打开：{error}");
        return;
    }
    for label in [MAIN_WINDOW, "stage-3d"] {
        if let Some(window) = app.get_webview_window(label) {
            if let Err(error) = window.destroy() { eprintln!("关闭窗口 {label} 失败：{error}"); }
        }
    }
}

fn show_safe(app: &AppHandle, data_dir: &std::path::Path) -> tauri::Result<()> {
    if let Some(window) = app.get_webview_window(LABEL) { return window.set_focus(); }
    WebviewWindowBuilder::new(app, LABEL, WebviewUrl::CustomProtocol(Url::parse("phainon-recovery://localhost/").unwrap()))
        .title("白厄 · 安全模式").inner_size(760., 600.).min_inner_size(490., 430.)
        .background_color(tauri::window::Color(244, 239, 227, 255))
        .data_directory(data_dir.join("webview2"))
        .on_navigation(recovery_url)
        .on_new_window(|_, _| tauri::webview::NewWindowResponse::Deny)
        .build()?;
    Ok(())
}

fn recovery_url(url: &Url) -> bool {
    ((url.scheme() == "phainon-recovery" && url.host_str() == Some("localhost"))
        || (matches!(url.scheme(), "http" | "https") && url.host_str() == Some("phainon-recovery.localhost")))
        && url.path() == "/" && url.query().is_none() && url.fragment().is_none()
}

pub(crate) fn page(request: tauri::http::Request<Vec<u8>>) -> tauri::http::Response<Vec<u8>> {
    let response = tauri::http::Response::builder();
    if request.method() != tauri::http::Method::GET || request.uri().path_and_query().map(|p| p.as_str()) != Some("/") {
        return response.status(404).body(Vec::new()).unwrap();
    }
    response.header("Content-Type", "text/html; charset=utf-8")
        .header("Content-Security-Policy", "default-src 'none'; script-src 'nonce-phainon-safe-mode'; style-src 'unsafe-inline'; connect-src ipc: http://ipc.localhost https://ipc.localhost; base-uri 'none'")
        .body(include_bytes!("recovery.html").to_vec()).unwrap()
}

pub(crate) fn permitted(label: &str, command: &str) -> bool {
    match command {
        "safe_logs" | "safe_reset" | "safe_open_logs" | "safe_retry" | "safe_update" => label == LABEL,
        "main_window_ready" | "main_window_failed" | "update_version" | "update_check"
        | "update_download" | "update_pause" | "update_install" | "update_restore_drafts" => label == MAIN_WINDOW,
        _ => label != LABEL,
    }
}

fn require_safe(state: &Recovery) -> Result<(), String> {
    if state.current.lock().unwrap().phase != Phase::Safe { return Err("当前未处于安全模式。".into()); }
    Ok(())
}

#[tauri::command]
pub(crate) fn safe_logs(state: State<'_, Recovery>) -> Result<String, String> {
    require_safe(&state)?;
    Ok(state.log.snapshot())
}

#[tauri::command]
pub(crate) fn safe_update(state: State<'_, Recovery>) -> Result<(), String> {
    require_safe(&state)?;
    std::process::Command::new("explorer.exe")
        .arg("https://github.com/Jonah-Wu23/Phainon-agent/releases")
        .spawn().map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub(crate) fn safe_open_logs(state: State<'_, Recovery>) -> Result<(), String> {
    require_safe(&state)?;
    std::fs::create_dir_all(&state.log.directory).map_err(|error| error.to_string())?;
    #[cfg(windows)]
    {
        let directory = state.log.directory.to_string_lossy();
        let directory = directory.strip_prefix(r"\\?\").unwrap_or(&directory);
        std::process::Command::new("explorer.exe").arg(directory).spawn().map_err(|error| error.to_string())?;
        Ok(())
    }
    #[cfg(not(windows))]
    Err("日志目录操作当前仅支持 Windows。".into())
}

#[tauri::command]
pub(crate) fn safe_reset(state: State<'_, Recovery>) -> Result<String, String> {
    require_safe(&state)?;
    crate::recovery_data::backup_database(&state.data_dir).map_err(|error| format!("备份失败：{error}"))
        .map(|path| match path {
            Some(path) => format!("备份已移入 {}，可以重新启动。", path.file_name().unwrap().to_string_lossy()),
            None => "当前没有需要备份的设置或会话库。".into(),
        })
}

#[tauri::command]
pub(crate) fn safe_retry(window: WebviewWindow, state: State<'_, Recovery>) -> Result<(), String> {
    require_safe(&state)?;
    let app = window.app_handle().clone();
    let handle = app.clone();
    app.run_on_main_thread(move || start(&handle)).map_err(|error| error.to_string())
}

#[tauri::command]
pub(crate) fn main_window_ready(window: WebviewWindow) {
    on_main(window.app_handle().clone(), finish_open);
}

#[tauri::command]
pub(crate) fn main_window_failed(window: WebviewWindow) {
    on_main(window.app_handle().clone(), |app| enter_safe(app, "MAIN_WINDOW_RENDER: 主窗口渲染失败"));
}

pub(crate) fn disconnected_status() -> Status {
    Status { connected: false, error: Some(RpcError::new("SIDECAR_DISCONNECTED", "Sidecar 尚未连接。")) }
}
