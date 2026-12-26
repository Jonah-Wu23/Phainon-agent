# Phainon Agent 仓库协作准则

本文件适用于在本仓库工作的所有代理。用户当前指令优先于仓库约定；专题规范和技能按任务读取。默认用简体中文沟通、写文档与注释，Windows 命令使用 PowerShell 语法。

## 产品与体验北极星

所有设计与工程决策优先服务以下三项核心目标：

1. **每位角色有自己的美学**。白厄保留印象派外光与官图表现力，两段时间线有鲜明的光影反差，小奇美拉陪在信笺旁。景元的「浮生棋局」用工笔线条与青绿设色，机巧鸟飞过云庭棋室，白狮咪咪守在案旁。流萤的秘密基地在筑梦边境的天台，暮霞与流光映在银发上，萤火无人机陪在信笺旁。共用组件从角色包读取表达所需的数据。
2. **在聊天的过程中就把事情做完**。每轮由当前角色自主决定是否委派，画架随之切入像素工坊。用户在原会话里跟进进度、处理权限审批，查看 Diff、终端输出与角色裁决。界面不设陪伴或协作模式开关。
3. **日常聊天下的近距离互动与陪伴感**。画架以近距离 3D 舞台呈现当前角色，也可按需弹出为桌面伙伴窗。触摸与注视反馈、语音口型和神态响应都应符合角色本人的表达习惯。

## 按任务读取

| 任务 | 规范入口 |
| --- | --- |
| 接手仓库、了解产品与当前阶段 | [仓库 README](README.md)、[文档索引](docs/README.md)、[设计哲学](PHILOSOPHY.md)、[执行计划](docs/plans/EXECUTION-PLAN.md) |
| 调整分层、进程、窗口或导入角色包 | [架构决策](docs/architecture/ADR-001-architecture-decision.md)、[系统总架构](docs/architecture/system-architecture.md) |
| 修改对话协议、执行事件或视觉状态 | [事件与视觉契约](docs/architecture/event-and-visual-contract.md) |
| 调整 DSH 启动、订阅路由或权限控制 | [DSH 运行时说明](runtimes/dsh/README.md)、[系统总架构](docs/architecture/system-architecture.md#三桌面版-dsh-复用与隔离机制) |
| 修改桌面界面与动效 | [画架信笺主窗口设计稿](docs/design/easel-letters-main-window.md)、[画架舞台](docs/design/easel-letters-stages.md)（其余前稿索引见 [文档索引](docs/README.md#设计规范-docsdesign)） |
| 核对白厄人格、时间线与世界书 | [人格与世界观规范](docs/design/phainon-persona-and-lore-spec.md)、[台词规范](config/characters/phainon/anti_slop_phi.md) |
| 分工、并行工作树、验证与阶段治理 | [开发工作流](docs/workflow/dev-workflow.md)、[分级审查](REVIEW.md) |

Python Sidecar 在 [src/phainon_agent](src/phainon_agent/)：`core/` 管领域契约与编排，`backend/` 管通信，`drivers/` 管对话与执行适配，`characters/`、`voice/`、`storage/` 各管角色包、语音与 SQLite。桌面前端位于 [desktop/src](desktop/src/)，`windows/` 存放窗口与舞台入口，`shared/` 存放共享协议、状态与主题；原生宿主位于 [desktop/src-tauri](desktop/src-tauri/)；Android 远程端见 [android](android/README.md)，项目官网见 [site](site/)。工具脚本见 [scripts](scripts/)，测试见 [tests](tests/)。

## 核心底线（仅限不可妥协项）

- **执行与诊断诚实（Let It Fail）**：工具读写、命令执行、权限审批、模型调用与子进程失败必须保留真实状态、错误码与原始诊断；禁止吞异常、伪造成功或用合成事件掩盖失败。Diff、终端输出、工具参数和审批记录须让用户可查；端到端验收使用真实模型、Sidecar 与运行时。*边界*：本条约束执行与协议诊断，不阻止前端在未配置本地图库/素材时提供优雅默认底面与设置引导（已配置素材实际加载失败时如实提示即可）。
- **角色与意图归模型（Let It Go）**：委派决策、记忆、情绪动作与角色台词由模型决定；禁止用关键词词典、正则或模板猜测意图、改写或代写角色台词。`speech` 只放说出口的话，神态与动作走 `embodiment`。
- **角色与时间线**。白厄是默认角色与产品门面。助手由各自的角色清单声明，白厄对接「神秘的古代机械」，景元对接「工造司机巧」，流萤对接「萤火无人机」。导入其他角色卡时对接古代机械。白厄的 `pre34`（默认）与 `v36_khaslana` 在单会话内互斥，`pre34` 不加载 Tier 2 真相世界书。流萤的暮霞与流光共用 `penacony` 时间线。导入角色卡的未知第三方扩展须无损回写，项目字段归入 `extensions.phainon_agent`。语音只读角色自然语言，工具、终端和助手保持静音。
- **双脑与合规边界**：角色对话与编程执行分别经 `DialogueModel`、`ExecutionDriver` 接入。执行稳定入口是 [DshSdkDriver](src/phainon_agent/drivers/execution/dsh_sdk.py)，运行时在 [runtimes/dsh](runtimes/dsh/)；订阅对话走独立的 [DshBridgeDialogueModel](src/phainon_agent/drivers/dialogue/dsh_bridge.py)。禁止把应用界面、语音或角色业务移入 DSH 前端插件；沿用 DSH 原生四档权限（默认 `workspace-write`），不叠加重复审批层，不隐藏原生拒审与审查失败。界面和文档须区分标准 API 与第三方订阅适配，不将非公开线路宣传为官方授权 API；远程使用时密钥和执行留在 PC。
- **状态、协作与版权**：Python Sidecar 负责会话、记忆、任务和审批状态并以 SQLite 持久化。提交时显式暂存文件，禁止 `git add -A`、`git add .` 与用 Git 回滚代码。原创代码采用 Apache-2.0，白厄同人素材不在代码许可范围内且严禁商用；禁止提交未获再分发授权的资产、凭据和大体积原始二进制。

## 开放探索空间（非红线，优先服务体验）

- **体验优先于旧约定**：架构与设计文档记录的是阶段性方案。若现有约束阻碍了更自然的陪伴或协作体验，直接提出更优方案并在用户确认后同步更新文档，不必为迁就旧条款硬做迂回变通。
- **窗口形态与主窗渲染解绑**：不再强制将 3D 舞台（Three.js/MMD）与 2D 像素工坊（PixiJS）拆为独立窗口，也**不禁止在主窗口中直接内嵌 Canvas / WebGL 舞台**。现行方案采用主窗右侧画架按状态内嵌同框（平时 3D 白厄、委派执行自动切入像素工坊、静息或降级为清晰官图），并支持将 3D 白厄按需弹出为独立桌面伙伴窗，只需守住两条工程结果约束：
  1. 3D 与像素工坊保持模块解耦且同一时刻默认仅活跃一套舞台（切换、隐藏、细节纸遮挡或省电时挂起或释放非活跃渲染，避免同时满载争抢显存）；
  2. 舞台渲染异常须就地隔离降级，不得影响对话、Diff 核查与权限审批。
- **前端视觉与交互方案演进**：当前以 [画架信笺主窗口设计稿](docs/design/easel-letters-main-window.md) 与 [画架舞台](docs/design/easel-letters-stages.md) 为现行依据；如需继续打磨，可在用户确认后迭代更新，不以已取代的历史旧稿限制设计发挥。
- **依赖自主安装与声明**：开发和验证过程中缺少 Python、npm 或 Cargo 依赖（含常规工具库与 OFL 字体包）时，核对为宽松开源许可（MIT / Apache-2.0 / BSD / zlib / OFL 等，避开 GPL/AGPL）后直接安装并写入 `pyproject.toml`、`desktop/package.json` 或 `desktop/src-tauri/Cargo.toml`，无需停下等用户批准。

## 常用入口

- Python 开发安装：`python -m pip install -e '.[dev]'`；安装默认语音链路依赖时使用 `python -m pip install -e '.[dev,voice]'`。
- Sidecar：安装后运行 `phainon-agent`；桌面前端开发：`npm --prefix desktop run dev`。
- DSH 启动及模型清单查询见 [运行时入口](runtimes/dsh/README.md#python-启动)。检验改动时先用下列快测，再按 [开发工作流](docs/workflow/dev-workflow.md#6-测试分层定期治理与发版硬约束) 选择联调、构建和审查范围。

## 开发约定（oil-dev）

- 快测：`python -m pytest tests/unit/{target} -q`
- 快测预算：单次目标 ≤ 30 秒，按改动选择模块或文件；持续超时的用例迁入重测或缩小验证范围。
- 重测：`python -m pytest tests/integration -q`
- 门禁：`python -m pytest tests/unit -q && ruff check src tests && npm --prefix desktop run build && cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked`
- 高风险：`src/phainon_agent/core/`、`src/phainon_agent/drivers/execution/`、`src/phainon_agent/storage/`、`desktop/src-tauri/src/`
- 禁改：`config/characters/phainon/`、`docs/design/phainon-persona-and-lore-spec.md`
- 重构建：`desktop/src-tauri/`
- 文件上限：`500`
