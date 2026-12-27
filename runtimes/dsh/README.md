# DSH 运行时隔离区 (`runtimes/dsh/`)

本目录封装桌面版 DSH（DeepSeek Harness）的启动、配置和传输入口。Python 执行驱动的稳定入口是 [DshSdkDriver](../../src/phainon_agent/drivers/execution/dsh_sdk.py)，执行包内还包含 RPC、回合与诊断模块；角色对话由独立的 [DshBridgeDialogueModel](../../src/phainon_agent/drivers/dialogue/dsh_bridge.py) 接入。

## 运行模式

1. **`desktop_reuse`（默认优先）**：在独立的 `phainon-sdk` profile 加载 `dsh-base`、`dsh-sdk-app` 和官方 `dsh-experimental-auto-review`。DSH 在进程内复用 `DSH_HOME` 下的凭据、桌面订阅插件及 Provider 配置（包括 Loader 表达式）。Phainon 管理自己的预设，阻止订阅插件同步预设。独立 profile、会话和存储默认位于 `%LOCALAPPDATA%\PhainonAgent\dsh-sdk`，指定 `PHAINON_APP_DATA` 时随应用数据一起隔离。订阅插件使用绑定 `127.0.0.1` 临时端口的原生 HTTP 服务，Python 通过 stdio 使用 SDK。
2. **标准 API**：角色对话可直连服务商接口；编程执行仍复用兼容的桌面版 DSH，并可为其指定标准 API 模型。Phainon 安装包只附带本目录的开源桥接脚本和控制插件，不附带 DSH 或第三方订阅插件。

## Python 启动

```python
import subprocess
from runtimes.dsh import desktop_sdk_launch

argv, env = desktop_sdk_launch()
process = subprocess.Popen(argv, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
```

`initialize` 传入 `cwd`、`provider`、`model` 和 `approvalRequests`。关闭时发送 `shutdown` 并等待子进程退出。`desktop_sdk_launch(list_models=True)` 使用同一组 Provider 启动一次性清单进程，stdout 返回一行 schema 2 JSON：`{"schema":2,"providers":[{"provider":"…","displayName":"…","source":"native|configurable|plugin-catalog","sourceVersion":"…","registered":true,"status":"ok|empty|error|not-registered","error":null,"models":[{"id":"…","tools":"unknown","name":"…","description":"…","badge":"…","inputModalities":["…"]}]}],"plugin":{…}}`。每个 Provider 单独隔离超时和失败；空目录、未注册与读取失败项仍保留。`pluginCatalog` 只补足公开预期项并标明来源，不表示已注册成功。`patch_files` 可附加调用方的有序叠加配置。

只用版本、profile 与插件状态做探针（不启动运行时、不加载账号）：

```powershell
python -c 'import json, subprocess; from runtimes.dsh import desktop_sdk_launch; argv, env = desktop_sdk_launch(probe=True); result = subprocess.run(argv, env=env, capture_output=True); print(json.loads(result.stdout))'
```

在仓库根目录查询模型数量，无需提交模型任务：

```powershell
python -c 'import json, subprocess; from runtimes.dsh import desktop_sdk_launch; argv, env = desktop_sdk_launch(list_models=True); result = subprocess.run(argv, env=env, capture_output=True, check=True); payload = json.loads(result.stdout); print({row["provider"]: len(row["models"]) for row in payload["providers"]})'
```

启动器按 [manifest.json](manifest.json) 核对六个核心包和所选 EXE 内置的 Node。六个包必须同版，范围内偏离基线的版本会给出 `version-unverified` 提示。Python 客户端核对握手中的 `serverInfo` 和运行时能力。

| 组件 | 支持范围（含两端） |
| --- | --- |
| 桌面 DSH | 0.3.0-rc.4 至 0.4.0-rc.1，仅 RC 版。内置 Node 须同时满足清单和宿主声明。 |
| 订阅插件 | 1.55.0 至 2.9.1，仅限与所选 DSH 兼容的正式版。 |

使用 DSH 0.4.0-rc.1 时请选择插件 2.9.1。插件 1.55.0 声明的 DSH 版本上限为 `<0.3.1-0`，保留它时可在「设置 → 连接」选择 0.3.0-rc.4 的程序。更换版本后点击「重新检测」，再读取本机线路。插件不兼容时仍可使用标准 API。

插件还需满足自身声明的 DSH 和 Node 范围。中间版本会提示未完整验证。白厄、景元和流萤共用这套运行时，助手名称由角色清单决定。

在连接设置中读取本机线路后，用空格分开线路名和模型名可以组合搜索。目录读取出错时，可单独查看失败的线路。「一键检测对话与工具」先请求文字回复，再独立打开只读执行会话。会话检测通过后会额外请求模型调用只读工具。使用标准 API 无需安装订阅插件。更换兼容的 DSH 路径时清空订阅模型目录，保留执行会话引用，恢复后读取实际权限。

- 便携安装可在仓库根 `.env` 中保存 `PHAINON_DSH_EXE=E:\AI\dsh-harness\DeepSeek Harness.exe`，也可通过进程环境覆盖。`dotenv_path` 可指定应用自己的持久化文件。留空时探测 `DSH_NODE_EXECUTABLE`、PATH 和 Windows 安装目录；启动器根据可执行文件定位 ASAR，并设置 `ELECTRON_RUN_AS_NODE=1`。
- 同一设置文件可提供 `DSH_HOME`、`PHAINON_DSH_STATE_DIR` 和 `PHAINON_DEFAULT_PERMISSION_PRESET`。有值的进程环境优先。`DSH_HOME` 默认 `%USERPROFILE%\.dsh`，应用状态目录与它分开。
- 新会话默认 `workspace-write`；`PHAINON_DEFAULT_PERMISSION_PRESET` 也可指定 `read-only` 或 `danger-full-access`。DSH 通过 `session/query` 的 `/permission <preset>` 切换当前会话，可选 `read-only`、`workspace-write`、`danger-full-access` 和 `auto`。`auto` 由官方插件注册，属于会话选择。
- [Phainon SDK 控制插件](plugins/phainon-sdk-control/index.mjs) 沿用原生 SDK 服务端和传输。`session/permission` 返回当前预设及选项，`session/turn-state` 返回 `lastTurn`、`openTurnStartSeq` 和 `status`。
- 在 `session/query` 的唯一文本块中发 `/steer <原文>` 或 `/cancel`，并提交 `expectedTurn`，命令只作用于对应的打开回合。`/steer` 还须提交 `source: 'user'`（真人）或 `'character'`（角色），成功回执含 `messageId`，用于关联原生消息事件。角色纠偏使用独立来源，Auto Review 将其作为事实。
- `session/prompt` 按原生方式排队到下一回合；追发可带 `expectedTurn` 做提交时的回合校验。子代理工具公开 `provider`、`model` 和 `reasoning_effort`，选型仍由 DSH 的 Session 策略裁决。
- Windows 的 `workspace-write` 需要当前账户能修改工作区 DACL 和完整性标签。安装版 DSH 在 `workspace grant` 阶段无法设置这些权限时返回 `SANDBOX_PREPARATION_FAILED`，PowerShell 命令不会启动。
- 启动失败时，`stderr` 增加一条 `PHAINON_DSH_DIAGNOSTIC ` JSON 行，包含启动阶段、错误代码和适用的公开包版本。客户端只展示通过白名单的字段，原始异常沿 DSH 的 stderr 保留。

## 角色订阅对话桥

Sidecar 选择 `PHAINON_DIALOGUE_BACKEND=dsh_subscription` 时使用 `DshBridgeDialogueModel`。设置 `PHAINON_DIALOGUE_DSH_PROVIDER` 和 `PHAINON_DIALOGUE_DSH_MODEL` 指定路由，可选 `PHAINON_DIALOGUE_DSH_REASONING_EFFORT`；标准 API 对话仍是默认线路。进程环境优先，默认读取工作目录的 `.env`，也可用 `PHAINON_DIALOGUE_ENV_FILE` 指定对话配置文件。

Python 驱动通过 [desktop_sdk_launch](__init__.py) 的 `dialogue=True` 模式调用 [desktop-sdk.mjs](desktop-sdk.mjs)，启动同一桌面运行时，使用单独的 `profiles/phainon-dialogue` 状态目录。此模式停用 SDK JSON-RPC 服务，由 [dialogue-bridge.mjs](dialogue-bridge.mjs) 经 stdio JSONL 接收 `provider`、`model`、`messages` 和可选的 `reasoningEffort`，调用 `ctx.llm.stream` 时固定传入空工具列表。桥接进程发出 `ready`、`delta`、`finish` 或 `error`；所选线路未注册时返回 `PROVIDER_UNREGISTERED` 和中文提示，认证、网络、限流与工具边界仍使用 DSH 原生错误码和 HTTP 状态。桥接不打开执行会话，也不监听对话 HTTP 端口。DSH 订阅插件自身使用的回环 HTTP 服务仍属于运行时内部。

## Windows `workspace-write` PowerShell 启动对照

2026-11-25 在同一机器、同一独立工作区 `.tmp/desktop-probe/workspace`，分别从 Explorer 直接启动的诊断进程和当前 DSH 工具入口运行同一条 `workspace-write` 探针。两次均使用同一套已安装的 x64 `DeepSeek Harness.exe`、官方 `dsh-sandbox-windows-acl/lib/runner.js` 的独立入口，以及官方解析器选中的 64 位 `E:\Powershell\7\pwsh.exe`。PowerShell 参数和固定标记与 [Spike 探针](../../scripts/spike_scenario.py#L17-L19)一致。

| 入口 | 诊断进程的桌面和会话 | 启动环境 | 结果 |
| --- | --- | --- | --- |
| Explorer 直接启动 | `WinSta0\Default`，Console，Session 1 | 0 个 `DSH_*` 环境变量 | `0x0`，输出 `phainon-spike-shell-ok`，stderr 为空 |
| 当前 DSH 工具入口 | `WinSta0\Default`，Console，Session 1 | 8 个 `DSH_*` 环境变量 | `0x0`，输出相同，stderr 为空 |
| 历史 SDK 正式 `pwsh` 工具调用 | 未记录失败子进程的桌面 | 正式 SDK 工具链 | 原始退出码 `3221225794`（`0xC0000142`），工具回执 `ok=true`，未输出标记 |

当前入口与 Explorer 入口都能启动相同的独立 runner。差异目前限定在 SDK 正式工具路径与独立入口之间；独立 runner 自行准备权限，正式路径经沙箱提供方和子进程服务。历史失败尚缺最终子进程的映像路径以及创建时的桌面、令牌、环境块和标准句柄记录，具体触发条件未定位。对照仅在独立目录内使用 DSH 原生权限准备，系统 ACL 和服务配置保持不变。

## 运行时文件与目录

- [manifest.json](manifest.json)：声明 DSH 核心包支持范围、已验证基线与 SDK 协议能力。
- [profiles](profiles/)：派生的 `phainon-sdk` 配置和 `--patch` 叠加配置。
- [执行控制插件](plugins/phainon-sdk-control/)：在 SDK 执行模式提供原生会话的权限与回合控制入口。
- [dialogue-bridge.mjs](dialogue-bridge.mjs)：订阅对话模式的无工具流式转发入口。
