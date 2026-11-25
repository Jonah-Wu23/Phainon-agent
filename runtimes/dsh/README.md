# DSH 运行时隔离区 (`runtimes/dsh/`)

本目录是 Phainon Agent 与 **桌面版 DSH（DeepSeek Harness）** 交互的唯一边界之一（另一处为 `src/phainon_agent/drivers/execution/dsh_sdk.py`）。

## 运行模式

1. **`desktop_reuse`（默认优先）**：探测用户本机桌面版 DSH 的 `$DSH_HOME`（默认 `%USERPROFILE%\.dsh`）与 `profiles/desktop`，在**不改动用户原 `desktop/cordis.patch.yml`**、**不启动桌面版 Electron UI** 的前提下，复用其已安装的 Provider 插件（如 `@eddyskywalker/dsh-chatgpt-subscription`）与已登录账号池，仅挂载 `@deepseek-ai/dsh-sdk-jsonrpc-server` 供 Python Sidecar 驱动。
2. **`bundled`（独立兜底）**：未安装桌面版 DSH 或版本握手不兼容时，运行隔离在 `%LOCALAPPDATA%\PhainonAgent\dsh-home` 下的锁定版无头 DSH Runtime。

## 子目录职责

- `manifest.json`：锁定已验证通过的 DSH 版本、SDK 协议能力与兼容区间（由 Phase 0 Spike 校验并更新）。
- `profiles/`：派生的 `phainon-sdk` 组合 Profile 与 `--patch` 叠加配置。
- `plugins/phainon-chat-bridge/`：Phase 5 的极简 ~150 行无工具聊天转发桥插件（仅限 `127.0.0.1` + 一次性 Token），用于让纯订阅用户无需 API Key 即可进行低延迟角色对话。
