# Desktop Shell（Tauri v2 + React 19 + Vite）

本目录承载 Phainon Agent 的 Windows 桌面壳。主窗通过 Rust 管理真实 Python Sidecar，读取 SQLite 会话并消费 JSONL 事件。

## 开发启动

先在仓库根安装 Python 项目及依赖，然后在本目录运行：

```powershell
npm ci
npm run tauri -- dev
```

Tauri 优先使用仓库 `.venv` 中的 Python。使用其他解释器时可设置 `PHAINON_PYTHON`；若从独立源码目录启动，可设置 `PHAINON_ROOT`。对话和执行模型沿用 Python Sidecar 配置。`npm run build` 构建前端，`cargo test --manifest-path src-tauri/Cargo.toml --locked` 运行 Rust 宿主测试。

## 窗口与模块划分

主窗左侧是信纸，右侧是画架。画架在静息官图、3D 舞台与像素工坊之间切换；委派发生时自动切入工坊。3D 舞台也可以弹出为透明桌面伙伴窗。

- `src/windows/main/`：对话、工作笺与审批、Diff 与终端、画架和设置。主窗以 React `useReducer` 处理会话事件。
- `src/windows/stage-3d/`：主窗画架与桌面伙伴窗共用的 Three.js / MMD 场景，支持全身取景、触摸、注视、口型同步与换装。
- `src/windows/stage-pixel/`：内嵌画架的 PixiJS 麦田小屋，呈现古代机械的执行状态、子代理和审批交互。
- `src/shared/`：Sidecar 协议类型、Tauri 调用与事件订阅、窗口可见性及字体。
- `src/mobile/`：手机远程 PWA 入口
- `src-tauri/`：Tauri v2 Rust 宿主（多窗口管理、Windows Job Object 进程树托管、`phainon-asset://` 零拷贝本地资产协议）
