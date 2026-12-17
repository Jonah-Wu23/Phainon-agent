#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(windows)]
mod asset_files;
#[cfg(windows)]
mod asset_stream;
#[cfg(windows)]
mod asset_webview;
#[cfg(windows)]
mod assets;
mod instance;
mod partner;
mod recovery;
mod recovery_data;
mod sidecar;
mod sidecar_log;
mod updater;

use serde_json::Value;
use recovery::Recovery;
use sidecar::{RpcError, Status};
use tauri::{Manager, State, utils::config::WindowConfig};

const MAIN_WINDOW: &str = "main";

fn window_config<'a>(
    app: &'a impl Manager<tauri::Wry>,
    label: &str,
) -> Result<&'a WindowConfig, Box<dyn std::error::Error>> {
    app.config()
        .app
        .windows
        .iter()
        .find(|window| window.label == label)
        .ok_or_else(|| format!("缺少窗口 {label} 的配置").into())
}

#[tauri::command]
fn sidecar_status(recovery: State<'_, Recovery>) -> Status {
    recovery.bridge().map_or_else(recovery::disconnected_status, |bridge| bridge.status())
}

#[tauri::command]
async fn sidecar_request(
    recovery: State<'_, Recovery>,
    method: String,
    params: Value,
) -> Result<Value, RpcError> {
    match method.as_str() {
        "conversation.open"
        | "conversation.list"
        | "conversation.delete"
        | "conversation.send"
        | "interaction.3d.touch"
        | "conversation.verdict.retry"
        | "library.cards.list"
        | "library.characters.list"
        | "library.cards.import"
        | "library.cards.export"
        | "library.models.list"
        | "events.list"
        | "library.stage.assets"
        | "library.theme.set"
        | "library.outfits.import"
        | "library.outfits.select"
        | "library.avatar.bind"
        | "library.pixel.bind"
        | "library.pet.bind"
        | "settings.desktop.get"
        | "settings.desktop.save"
        | "settings.voice.bind"
        | "settings.voice.preview"
        | "settings.voice.probe_local"
        | "settings.voice.probe_cloud"
        | "settings.voice.enroll"
        | "remote.status"
        | "remote.configure"
        | "remote.issue"
        | "remote.revoke"
        | "remote.select"
        | "settings.connections.get"
        | "settings.connections.save"
        | "settings.connections.test"
        | "settings.connections.models"
        | "settings.connections.probe"
        | "settings.connections.open_destination"
        | "execution.steer"
        | "execution.followup"
        | "execution.cancel"
        | "execution.permission"
        | "approval.resolve"
        | "workspace.permission.repair"
        | "voice.ptt.start"
        | "voice.ptt.stop"
        | "voice.ptt.cancel"
        | "voice.vad.start"
        | "voice.vad.stop"
        | "voice.tts.set"
        | "voice.playback.stop" => {}
        _ => {
            return Err(RpcError::new(
                "METHOD_NOT_AVAILABLE",
                "这个桌面命令不可用。",
            ));
        }
    }
    let bridge = recovery.bridge().ok_or_else(|| RpcError::new("SIDECAR_DISCONNECTED", "Sidecar 尚未连接。"))?;
    bridge.request(&method, params).await
}

#[cfg(windows)]
use assets::{configure_gallery, inspect_gallery, list_backdrops};

#[cfg(not(windows))]
#[tauri::command]
fn list_backdrops() -> Result<Vec<String>, RpcError> {
    Err(RpcError::new(
        "BACKDROPS_UNAVAILABLE",
        "原生素材服务需要 Windows 和 WebView2。",
    ))
}

#[cfg(not(windows))]
#[tauri::command]
fn configure_gallery(directory: String, validate_only: bool) -> Result<(), RpcError> {
    let _ = (directory, validate_only);
    Err(RpcError::new("BACKDROPS_UNAVAILABLE", "原生素材服务需要 Windows 和 WebView2。"))
}

#[cfg(not(windows))]
#[tauri::command]
fn inspect_gallery() -> Result<serde_json::Value, RpcError> {
    Err(RpcError::new("BACKDROPS_UNAVAILABLE", "原生素材服务需要 Windows 和 WebView2。"))
}

fn main() {
    let Some(primary) = instance::Instance::enter().expect("无法取得 Phainon 数据目录的实例锁") else {
        return;
    };
    let primary = std::sync::Arc::new(primary);
    let setup = std::sync::Arc::clone(&primary);
    let handler: fn(tauri::ipc::Invoke<tauri::Wry>) -> bool = tauri::generate_handler![
        sidecar_status, sidecar_request, list_backdrops, configure_gallery, inspect_gallery,
        partner::stage_partner_open, partner::stage_partner_context, partner::stage_partner_update,
        partner::stage_partner_close, partner::stage_partner_pin, recovery::safe_logs,
        recovery::safe_reset, recovery::safe_open_logs, recovery::safe_retry, recovery::safe_update,
        recovery::main_window_ready, recovery::main_window_failed,
        updater::update_version, updater::update_check, updater::update_download, updater::update_install,
        updater::update_restore_drafts, updater::update_pause,
    ];
    let app = tauri::Builder::default()
        .register_uri_scheme_protocol("phainon-recovery", |_, request| recovery::page(request))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(move |app| {
            app.manage(Recovery::new(setup.data_dir.clone()));
            app.manage(partner::PartnerState::new(&setup.data_dir));
            app.manage(updater::DesktopUpdater::new(&setup.data_dir));
            #[cfg(windows)]
            setup.activation.listen(app.handle().clone());
            recovery::start(app.handle());
            Ok(())
        })
        .invoke_handler(move |invoke| {
            if recovery::permitted(invoke.message.webview().label(), invoke.message.command()) {
                handler(invoke)
            } else {
                invoke.resolver.reject("这个窗口不能调用该命令。");
                true
            }
        })
        .build(tauri::generate_context!())
        .expect("桌面主窗初始化失败");

    app.run(|handle, event| match event {
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::CloseRequested { api, .. },
            ..
        } if label == MAIN_WINDOW || label == recovery::LABEL => {
            api.prevent_close();
            if !handle.state::<Recovery>().installing() { handle.exit(0); }
        }
        tauri::RunEvent::WindowEvent {
            label,
            event: tauri::WindowEvent::Destroyed,
            ..
        } => {
            partner::window_destroyed(handle, &label);
        }
        tauri::RunEvent::Exit => handle.state::<Recovery>().stop(),
        _ => {}
    });
}
