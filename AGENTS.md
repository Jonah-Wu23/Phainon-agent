# Phainon Agent 仓库协作准则

本文件适用于在本仓库工作的所有代理。用户当前指令优先于仓库约定；专题规范和技能按任务读取。默认用简体中文沟通、写文档与注释，Windows 命令使用 PowerShell 语法。

## 按任务读取

| 任务 | 规范入口 |
| --- | --- |
| 接手仓库、了解产品与当前阶段 | [仓库 README](README.md)、[文档索引](docs/README.md)、[设计哲学](PHILOSOPHY.md)、[执行计划](docs/plans/EXECUTION-PLAN.md) |
| 调整分层、进程、窗口或导入角色包 | [架构决策](docs/architecture/ADR-001-architecture-decision.md)、[系统总架构](docs/architecture/system-architecture.md) |
| 修改对话协议、执行事件或视觉状态 | [事件与视觉契约](docs/architecture/event-and-visual-contract.md) |
| 调整 DSH 启动、订阅路由或权限控制 | [DSH 运行时说明](runtimes/dsh/README.md)、[系统总架构](docs/architecture/system-architecture.md#三桌面版-dsh-复用与隔离机制) |
| 修改桌面界面与动效 | [视觉身份规范](docs/design/frontend-phainon-identity.md)、[印象派界面设计](docs/design/frontend-impressionist-phainon.md) |
| 核对白厄人格、时间线与世界书 | [人格与世界观规范](docs/design/phainon-persona-and-lore-spec.md)、[台词规范](config/characters/phainon/anti_slop_phi.md) |
| 分工、并行工作树、验证与阶段治理 | [开发工作流](docs/workflow/dev-workflow.md)、[分级审查](REVIEW.md) |

Python Sidecar 在 [src/phainon_agent](src/phainon_agent/)：`core/` 管领域契约与编排，`backend/` 管通信，`drivers/` 管对话与执行适配，`characters/`、`voice/`、`storage/` 各管角色包、语音与 SQLite。桌面前端位于 [desktop/src](desktop/src/)，`windows/` 区分主工作台、3D 窗与像素窗，`shared/` 存放跨窗协议与状态；原生宿主位于 [desktop/src-tauri](desktop/src-tauri/)。工具脚本见 [scripts](scripts/)，测试见 [tests](tests/)。

## 全局红线

- **Let It Fail**：保留权限拒绝、供应商异常、子进程退出和协议违规的真实状态与原始诊断。禁止吞异常、伪造成功或用空结果与合成事件掩盖失败。测试服从真实协议，端到端验收使用真实模型、Sidecar 和相关运行时。Diff、终端输出、工具参数和审批记录须让用户可查；凭据按敏感信息规则隔离。
- **Let It Go**：委派、记忆、情绪动作和角色台词由模型决定。代码负责协议校验、沙箱、审批及进程管理，禁止用关键词词典、正则或句式模板猜测意图与改写台词。
- **角色与会话**：白厄是唯一内置角色；「神秘的古代机械」始终是编程助手。默认 `pre34` 与可选 `v36_khaslana` 在单会话内互斥，`pre34` 不加载 Tier 2 真相世界书。`speech` 只放说出口的话，神态与动作走 `embodiment`。导入角色卡的未知第三方扩展须无损回写，项目字段归入 `extensions.phainon_agent`。
- **状态与窗口**：Python Sidecar 管会话、记忆、任务和审批状态，以 SQLite 持久化。`main`、`stage-3d`、`stage-pixel` 各有独立职责；两个视觉窗不得共用同一重型 WebGL 场景，按模式挂起或降帧非活跃渲染。语音只读角色自然语言，工具、终端和助手保持静音；远程使用时，密钥和执行留在 PC。
- **双脑边界**：角色对话与编程执行各自通过 `DialogueModel`、`ExecutionDriver` 接入。执行稳定入口是 [DshSdkDriver](src/phainon_agent/drivers/execution/dsh_sdk.py)，其内部实现在 `drivers/execution/`，运行时在 [runtimes/dsh](runtimes/dsh/)；订阅对话走独立的 [DshBridgeDialogueModel](src/phainon_agent/drivers/dialogue/dsh_bridge.py)。禁止把应用界面、语音或角色业务移入 DSH 前端插件。沿用 DSH 原生四档权限（默认 `workspace-write`）；禁止叠加重复审批层，禁止隐藏原生拒审和审查失败。界面和文档须区分标准 API 与第三方订阅适配，不得把非公开线路宣传为官方授权 API。
- **协作与发布**：先核对业务契约，再从根因修复；禁止绕过协议或扩展未授权范围。提交时显式暂存文件，禁止 `git add -A` 和 `git add .`，禁止用 Git 回滚代码。原创代码采用 Apache-2.0，白厄同人素材不在代码许可范围内，严禁商用。禁止提交未获再分发授权的资产、凭据和大体积原始二进制。

## 常用入口

- Python 开发安装：`python -m pip install -e '.[dev]'`；安装默认语音链路依赖时使用 `python -m pip install -e '.[dev,voice]'`。
- Sidecar：安装后运行 `phainon-agent`；桌面前端开发：`npm --prefix desktop run dev`。
- DSH 启动及模型清单查询见 [运行时入口](runtimes/dsh/README.md#python-启动)。检验改动时先用下列快测，再按 [开发工作流](docs/workflow/dev-workflow.md#6-测试分层定期治理与发版硬约束) 选择联调、构建和审查范围。

## 开发约定（oil-dev）

- 快测：`python -m pytest tests/unit/{target} -q`
- 快测预算：单次目标 ≤ 30 秒，按改动选择模块或文件；持续超时的用例迁入重测或缩小验证范围。
- 重测：`python -m pytest tests/integration -q`
- 门禁：`python -m pytest tests/unit -q && ruff check src tests && npm --prefix desktop run build && cargo check --manifest-path desktop/src-tauri/Cargo.toml --locked`
- 高风险：`src/phainon_agent/core/`、`src/phainon_agent/drivers/execution/`、`src/phainon_agent/storage/`、`desktop/src-tauri/src/`
- 禁改：`config/characters/phainon/`、`docs/design/phainon-persona-and-lore-spec.md`
- 重构建：`desktop/src-tauri/`
- 文件上限：`500`
