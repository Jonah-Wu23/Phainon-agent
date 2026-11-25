# Desktop Shell（Tauri v2 + React 19 + Vite）

本目录承载 Phainon Agent 的 Windows 桌面壳与三窗口前端，在 Phase 1 起由 `HSR Partner Harness/desktop` 净化迁移并逐步集成 3D 视觉窗与像素协作窗。

## 窗口与模块划分

- `src/windows/main/`：传统主工作台（双轨消息流、助手工作台、Diff/文件/终端、审批条、角色创作工作室、模型与订阅中心、语音与手机远程设置）
- `src/windows/stage-3d/`：聊天模式 3D 视觉窗（抽离自 `anima-companion` 的 Three.js / R3F + MMD 渲染、触摸命中、注视跟随、口型同步、换装）
- `src/windows/stage-pixel/`：协作模式 2D 像素房间（PixiJS 场景、白厄 + 神秘的古代机械 + 子代理分身 + 审批举牌互动）
- `src/shared/`：跨窗口共享事件总线客户端、协议契约类型、Zustand 状态与主题令牌
- `src/mobile/`：手机远程 PWA 入口
- `src-tauri/`：Tauri v2 Rust 宿主（多窗口管理、Windows Job Object 进程树托管、`phainon-asset://` 零拷贝本地资产协议）
