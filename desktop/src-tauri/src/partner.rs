use std::path::Path;
#[cfg(windows)]
use std::path::PathBuf;
use std::sync::{Mutex, MutexGuard};

use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

use crate::MAIN_WINDOW;
use crate::sidecar::RpcError;

const LABEL: &str = "stage-3d";

pub(crate) struct PartnerState {
    context: Mutex<Option<Value>>,
    operation: tokio::sync::Mutex<()>,
    #[cfg(windows)]
    data_dir: PathBuf,
}

impl PartnerState {
    pub(crate) fn new(data_dir: &Path) -> Self {
        #[cfg(not(windows))]
        let _ = data_dir;
        Self {
            context: Mutex::new(None),
            operation: tokio::sync::Mutex::new(()),
            #[cfg(windows)]
            data_dir: data_dir.to_owned(),
        }
    }

    fn snapshot(&self) -> MutexGuard<'_, Option<Value>> {
        self.context.lock().expect("伙伴窗上下文锁已损坏")
    }
}

fn allow(window: &WebviewWindow, labels: &[&str]) -> Result<(), RpcError> {
    if labels.contains(&window.label()) {
        Ok(())
    } else {
        Err(RpcError::new(
            "PARTNER_WINDOW_FORBIDDEN",
            "此窗口不能调用伙伴窗命令。",
        ))
    }
}

#[tauri::command]
pub(crate) async fn stage_partner_open(
    app: AppHandle,
    caller: WebviewWindow,
    state: State<'_, PartnerState>,
    context: Value,
) -> Result<(), RpcError> {
    allow(&caller, &[MAIN_WINDOW])?;
    let _operation = state.operation.lock().await;
    if app.get_webview_window(MAIN_WINDOW).is_none() {
        return Err(RpcError::new("PARTNER_MAIN_CLOSED", "主窗口已关闭。"));
    }
    if update_context(&app, &state, &context)? {
        return Ok(());
    }
    {
        let mut snapshot = state.snapshot();
        if snapshot.is_some() {
            return Err(RpcError::new("PARTNER_CLOSING", "伙伴窗正在关闭。"));
        }
        *snapshot = Some(context);
    }

    // Windows 的 WebView2 建窗和资源钩子需要主线程响应，不能在同步 IPC 回调里等待。
    #[cfg(windows)]
    let data_dir = state.data_dir.clone();
    let builder_app = app.clone();
    let created = tauri::async_runtime::spawn_blocking(move || {
        #[cfg(windows)]
        let result = crate::asset_webview::build(&builder_app, LABEL, &data_dir);
        #[cfg(not(windows))]
        let result = crate::window_config(&builder_app, LABEL).and_then(|config| {
            Ok(tauri::WebviewWindowBuilder::from_config(&builder_app, config)?.build()?)
        });
        result.map_err(|error| RpcError::new("PARTNER_OPEN_FAILED", error.to_string()))
    })
    .await
    .map_err(|error| RpcError::new("PARTNER_OPEN_FAILED", error.to_string()))
    .and_then(|result| result);

    let window = match created {
        Ok(window) => window,
        Err(error) => {
            if app.get_webview_window(LABEL).is_none() {
                *state.snapshot() = None;
            }
            return Err(error);
        }
    };
    let ready = if app.get_webview_window(MAIN_WINDOW).is_some() {
        window
            .show()
            .map_err(|error| RpcError::new("PARTNER_OPEN_FAILED", error.to_string()))
    } else {
        Err(RpcError::new("PARTNER_MAIN_CLOSED", "主窗口已关闭。"))
    };
    if ready.is_err() {
        destroy_and_log(&window);
    }
    ready
}

#[tauri::command]
pub(crate) fn stage_partner_context(
    caller: WebviewWindow,
    state: State<'_, PartnerState>,
) -> Result<Value, RpcError> {
    allow(&caller, &[LABEL])?;
    state
        .snapshot()
        .clone()
        .ok_or_else(|| RpcError::new("PARTNER_CONTEXT_MISSING", "伙伴窗没有上下文。"))
}

fn update_context(
    app: &AppHandle,
    state: &PartnerState,
    context: &Value,
) -> Result<bool, RpcError> {
    {
        let mut snapshot = state.snapshot();
        if app.get_webview_window(LABEL).is_none() {
            return Ok(false);
        }
        *snapshot = Some(context.clone());
    }
    app.emit_to(LABEL, "stage-partner-context", context)
        .map_err(|error| RpcError::new("PARTNER_CONTEXT_EMIT", error.to_string()))?;
    Ok(true)
}

#[tauri::command]
pub(crate) async fn stage_partner_update(
    app: AppHandle,
    caller: WebviewWindow,
    state: State<'_, PartnerState>,
    context: Value,
) -> Result<(), RpcError> {
    allow(&caller, &[MAIN_WINDOW])?;
    let _operation = state.operation.lock().await;
    update_context(&app, &state, &context)?;
    Ok(())
}

#[tauri::command]
pub(crate) async fn stage_partner_close(
    app: AppHandle,
    caller: WebviewWindow,
    state: State<'_, PartnerState>,
) -> Result<(), RpcError> {
    allow(&caller, &[MAIN_WINDOW, LABEL])?;
    let _operation = state.operation.lock().await;
    if let Some(window) = app.get_webview_window(LABEL) {
        window
            .destroy()
            .map_err(|error| RpcError::new("PARTNER_CLOSE_FAILED", error.to_string()))?;
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn stage_partner_pin(
    app: AppHandle,
    caller: WebviewWindow,
    state: State<'_, PartnerState>,
    pinned: bool,
) -> Result<(), RpcError> {
    allow(&caller, &[MAIN_WINDOW, LABEL])?;
    let _operation = state.operation.lock().await;
    app.get_webview_window(LABEL)
        .ok_or_else(|| RpcError::new("PARTNER_WINDOW_MISSING", "伙伴窗未打开。"))?
        .set_always_on_top(pinned)
        .map_err(|error| RpcError::new("PARTNER_PIN_FAILED", error.to_string()))
}

fn destroy_and_log(window: &WebviewWindow) {
    if let Err(error) = window.destroy() {
        eprintln!("关闭桌面伙伴窗失败：{error}");
    }
}

pub(crate) fn window_destroyed(app: &AppHandle, label: &str) {
    match label {
        MAIN_WINDOW => {
            if let Some(window) = app.get_webview_window(LABEL) {
                destroy_and_log(&window);
            }
        }
        LABEL => {
            *app.state::<PartnerState>().snapshot() = None;
            if app.get_webview_window(MAIN_WINDOW).is_some() {
                if let Err(error) = app.emit_to(MAIN_WINDOW, "stage-partner-closed", ()) {
                    eprintln!("通知主窗口伙伴窗已关闭时发生错误：{error}");
                }
            }
        }
        _ => {}
    }
}
