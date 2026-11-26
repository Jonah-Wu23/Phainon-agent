#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sidecar;

use serde_json::Value;
use sidecar::{Bridge, RpcError, Status};
use tauri::{Manager, State};

#[tauri::command]
fn sidecar_status(bridge: State<'_, Bridge>) -> Status {
    bridge.status()
}

#[tauri::command]
async fn sidecar_request(
    bridge: State<'_, Bridge>,
    method: String,
    params: Value,
) -> Result<Value, RpcError> {
    match method.as_str() {
        "conversation.open"
        | "conversation.list"
        | "conversation.send"
        | "library.cards.list"
        | "library.cards.import"
        | "library.cards.export"
        | "library.models.list"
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
    bridge.request(&method, params).await
}

fn main() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            app.manage(Bridge::start(app.handle().clone()));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![sidecar_status, sidecar_request])
        .build(tauri::generate_context!())
        .expect("桌面主窗初始化失败");

    app.run(|handle, event| {
        if matches!(event, tauri::RunEvent::Exit) {
            handle.state::<Bridge>().shutdown();
        }
    });
}
