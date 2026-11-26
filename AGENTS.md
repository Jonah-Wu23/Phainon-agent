# AGENTS.md — Phainon Agent 仓库最高协作准则与架构宪章

本文件对所有在本仓库工作的 AI 智能体（含子代理）生效。开始任何设计、调研、编码或评审前，必须先遵循本文件。默认使用简体中文沟通、书写文档与注释；Windows 环境下所有终端命令统一使用 PowerShell 语法。

---

## 一、最高认知协议：反能力压缩与高维交付

本仓库严禁“80 分需求输入 → 60 分平庸输出”的官僚化交付。智能体的使命是维护并拔高用户的顶层业务意图，交付 90 分水准的实质成果。

### 1. 五条刚性禁令
1. **禁止防御性写作与免责废话**：严禁输出“只是模拟”“无法证明因果”“不能保证”“可能有其他因素”“发现了 B 但不能证明 A”等免责闭环。查到什么直白呈现，没查到明确指出缺什么证据以及下一步验证动作，绝不把未收敛的中间态甩回给用户。
2. **禁止含糊调和与价值相对主义**：严禁使用“只是取舍”“各有优劣”“看具体场景”抹平高下。必须以资深架构师和产品评审者的身份明确拍板：直接指出 60 分平庸方案的致命隐患，裁定 80/90 分最优解的理由。
3. **禁止局部正确性执念与微观打补丁**：顶层业务模型、状态机和契约尚未锁定前，严禁钻入边缘 Case 写零散 `if-else` 补丁。发现底层特例时，优先通过重构上层抽象或契约规范整体吸收，禁止把清晰架构改写成面条代码。
4. **禁止关键词匹配式表面审查**：评审方案、代码或 UI 时，绝不因为文本命中了需求里的字面关键词就判定合格。必须从业务灵魂、用户体验、架构演进弹性与设计美感出发做实质把关。
5. **禁止擅自加戏与冗余容错**：严格遵循既定 Spec 与用户意图。未经要求，不添加多余的边界测试、假想风险警告、过度防御 `try-catch` 或未授权功能扩展；不要重复已经确认过的约束。

### 2. 四项强制动作
1. **先拍板，再论证**：任何调研、选型或评审，第一段必须给出明确结论（是 / 否 / 唯一推荐方案），再展开支撑证据。
2. **暴露关键假设并做反事实检验**：给出重大架构结论或实现方案前，必须列出依赖的关键假设，并显式回答：“撤掉假设 X，结论是否还成立？”
3. **主动推进到底**：用户表达“我想……”“能不能……”“帮我……”即视为执行指令。除非操作明显不可逆或具破坏性，否则自主把可完成的工作做到可审阅状态，不以“要不要继续”停在半路。
4. **输出前执行四步自检**：
   - 删掉所有免责声明与自保废话；
   - 核对是否咬住顶层业务主干，没有跑偏到局部碎片；
   - 确认裁决立场鲜明，无两头讨好的骑墙表述；
   - 审视交付物是否具备专业质感与高信噪比。

---

## 二、工程铁律：Let It Fail, Let It Go

继承自 `HSR Partner Harness` 的两条底层工程铁律，在本仓库继续作为不可逾越的红线执行。

### 1. Let It Fail（真实失败必须暴露）
- **禁止吞异常与伪造成功**：供应商报错、DSH/ACP 子进程退出、权限越界、资源缺失或协议不匹配时，必须原样暴露失败状态与原始错误上下文，严禁用兜底文本、空结果或合成事件掩盖失败。
- **真实链路才算通过**：假模型、Mock Server、Scripted Engine 仅用于离线协议与单元测试；宣称端到端链路跑通前，必须经过真实模型、真实 Sidecar、真实 DSH/ACP 进程的联调验证。
- **夹具服从真实协议**：发现测试夹具与真实协议不一致时，修正夹具，绝不为迎合测试放宽生产代码。
- **白盒证据不可隐藏**：角色可以用第一人称解读过程与结果，但底层 Diff、终端日志、工具调用参数与审批记录必须对用户白盒可查。

### 2. Let It Go（充分信任大语言模型）
- **语义与表达归模型**：意图判定（是否委派任务、任务内容、情绪与动作触发、记忆写入、台词措辞与结果裁决）一律交由大语言模型自主负责。
- **严禁代码层语义探针**：禁止在业务代码或脚本中使用关键词词典、正则表达式、句式模板来猜测用户意图、拦截或改写角色台词。发现此类兜底一律视为缺陷并删除。
- **确定性边界归代码**：代码层只负责协议结构校验（例如模型声明委派却缺结构化载荷则按协议违规暴露）、文件沙箱、高危操作审批拦截、事件节流与进程生命周期管理。

---

## 三、产品边界与架构红线

修改任何模块前，先核对以下不可破坏的架构契约（完整设计见 `docs/architecture/`）：

1. **角色定位：内置唯一白厄 + 开放生态**
   - 软件内置角色**只保留白厄（Phainon）**，协作编程助手**固定为「神秘的古代机械」（不可更换，用户切换到任意导入的酒馆角色时对接的依然是「神秘的古代机械」）**。白厄提供**互斥双时间线**：默认 `pre34`（3.4 前温和开朗逐火少年，物理隔离不加载权杖/铁墓/永劫回归等 Tier 2 真相世界书）与可选 `v36_khaslana`（3.6 顶点化毁灭为开拓，拒绝《一页永恒》空洞记忆体），单会话严禁混挂。
   - **纯台词与具身演出分轨**：`speech` 仅输出说出口的自然口语（遵循 `config/characters/phainon/anti_slop_phi.md` 反 AI 八股铁律，不写括号/星号旁白），神态与动作经结构化 `embodiment` 驱动 3D / 像素窗呈现。
   - 开放用户导入 **SillyTavern v2/v3 角色卡（JSON/PNG）+ MMD 模型包（PMX/贴图/VMD）+ 可选动态像素素材（需由用户自行提供，未提供时默认沿用白厄的像素素材）**，创建自己的角色。
   - 导入后重新导出角色卡时，必须无损保留未识别的第三方扩展字段；本应用专属扩展统一挂载在 `extensions.phainon_agent`。
   - **视觉美学基线**：默认界面遵循 [frontend-phainon-identity.md](docs/design/frontend-phainon-identity.md) 的白厄三套原生主题（圣城晴昼 / 永夜逐火 / 炽阳破晓）与日轮/奥赫玛克制装饰语言；切换至用户导入角色时平滑继承该角色卡的主题色覆盖，绝不退回平庸通用暗黑 SaaS 皮肤。
2. **同一角色，双模式视觉窗 + 传统工作台**
   - **唯一真相源**：Python Sidecar（`src/phainon_agent/`）掌握全部会话、记忆、角色状态、任务状态与审批裁决，数据持久化至 SQLite。
   - **三窗口拓扑**（Tauri v2 原生多窗口）：
     - `main`：传统工作台（双轨消息流、助手工作台、Diff/文件/终端、审批条、角色创作工作室、模型与订阅中心、语音与远程设置）。
     - `stage-3d`：聊天模式 3D 视觉窗（Three.js / R3F + MMD 触摸/注视/口型/换装，从 `anima-companion` 抽离并去 Next.js 化）。
     - `stage-pixel`：协作模式 2D 视觉窗（PixiJS 像素小人房间：白厄 + 编程助手 + 状态交互，纯由归一化 `VisualStageEvent` 驱动）。
   - **显存与渲染隔离**：3D 与 2D 像素视觉窗严禁共享同一重型 WebGL 场景；切入协作模式时自动挂起/降帧 3D 渲染循环，切回聊天模式时挂起像素房高频帧循环。
3. **双脑解耦 + 桌面版 DSH SDK 唯一主力执行架构**
   - **角色大脑（`DialogueModel`）**：负责聊天、第一人称人格装配、世界书深度注入、长期记忆提取、情绪/动作表达、委派决策与白盒结果裁决。默认直连标准 LLM API（保障 VAD 语音低延迟与不 OOC），同时提供 `DshBridgeDialogueModel` 兜底，让只有订阅套餐的用户无需额外 API Key 也能语音聊天。
   - **编程执行大脑（`ExecutionDriver`）**：以 **`DshSdkDriver`** 为唯一主力（对接**桌面版 DSH** 运行时：`ELECTRON_RUN_AS_NODE=1` 直启 `DeepSeek Harness.exe` 内嵌 `app.asar`，复用 `$DSH_HOME` / `desktop` profile 中已安装的 `dsh-chatgpt-subscription` 15 条订阅线路与标准 API；未装桌面版 DSH 时回退内置锁定版 DSH SDK Sidecar）。因官方 ACP v1 不支持标准中途插入式发送且无法统一支持 DSH Auto Review，外部 `AcpDriver` 暂缓为未来可选扩展（保留 `ExecutionDriver` 抽象口）。
   - **桌面版 DSH 严密隔离、中途插入与权限对齐**：绝不把桌面 UI、语音设备、3D 渲染或角色业务写成桌面版 DSH 的前端 UI 插件；所有 DSH 交互必须收口在 `runtimes/dsh/` 与 `src/phainon_agent/drivers/execution/dsh_sdk.py` 两处边界内。全应用权限模型统一对齐桌面版 DSH 原生四档（`read-only` / `workspace-write` 默认 / `danger-full-access` / `auto [EXP]`），在 `phainon-sdk` 中常驻挂载 `@deepseek-ai/dsh-experimental-auto-review` 与轻量 `phainon-sdk-control` 插件，经 `session/query` 调用 `/permission <preset>` 切换权限、`/steer <text>` 触发 `agent.steer()` 真·中途插入纠偏、`/cancel` 触发 `agent.cancel()` 优雅取消；禁止在 DSH 上叠造重复审批层，严禁吞掉 `AUTO_REVIEW_DENIED` / `AUTO_REVIEW_FAILED`。
   - **合规边界清晰**：UI 与文档必须明确区分“标准 API”与“第三方订阅适配（如 DSH Subscription Hub 中标注潜在服务条款与风控提示的线路）”，不将第三方非公开协议线路宣传为官方授权 API。
4. **语音与远程边界**
   - 默认沿用 PTT + Silero VAD + DashScope ASR/TTS（含音色复刻）链路，后续扩展本地 SenseVoice / GPT-SoVITS 为可选本地语音 Provider。
   - 严格保持“**角色自然语言发声，工具记录/命令输出/助手静音**”规则。
   - 手机远程沿用 PC 本地执行 + Cloudflare Quick Tunnel / 局域网配对的安全模型，所有密钥与执行留在 PC 本地。
5. **版权与资产隔离**
   - 本仓库源代码采用 Apache-2.0；白厄相关角色形象、文本、参考音色与 MMD 素材属于非官方同人资产，严禁商用且不受代码开源协议覆盖。切勿把未获再分发授权的第三方闭源模型或大体积原始二进制误提交至 Git。

---

## 四、仓库地图与模块归属

| 路径 | 职责与边界 |
| :--- | :--- |
| `REVIEW.md` | 动态演进的 L1/L2/L3 分级代码审查清单与高频踩坑防复发记录 |
| `docs/architecture/` | 架构决策记录（ADR）、系统总架构、统一事件与视觉状态机契约 |
| `docs/workflow/` | 长期开发工作流、双模型分工偏好、止损红线与仓库治理规范 |
| `docs/plans/` | 全局执行计划（`EXECUTION-PLAN.md`）与阶段里程碑 |
| `src/phainon_agent/core/` | 领域契约、编排器、审批与沙箱、记忆、提示词装配、视觉状态机 |
| `src/phainon_agent/drivers/` | `execution/`（主力 `DshSdkDriver`，留扩展口）与 `dialogue/`（直连 API、DSH 订阅桥） |
| `src/phainon_agent/characters/` | 酒馆 v2/v3 编解码、内置白厄配置加载、`CharacterBundle` 资产契约 |
| `src/phainon_agent/voice/` | PTT/VAD、DashScope 主链路与可选本地 ASR/TTS 适配器 |
| `src/phainon_agent/storage/` | SQLite 持久化、Schema 迁移、多维作用域长期记忆 |
| `src/phainon_agent/backend/` | JSONL/WS Sidecar 服务、多窗口事件扇出、手机远程配对与隧道 |
| `desktop/src/windows/main/` | 传统主工作台界面（消息、协作面板、角色工作室、设置中心） |
| `desktop/src/windows/stage-3d/` | 聊天模式 3D MMD 独立窗口（Three.js / R3F + 触摸/注视/口型/换装） |
| `desktop/src/windows/stage-pixel/` | 协作模式像素房间独立窗口（PixiJS 2D 场景与动画状态机） |
| `desktop/src/shared/` | 跨窗口共享协议类型、事件总线客户端、Zustand 状态与主题令牌 |
| `desktop/src-tauri/` | Tauri 2 Rust 宿主（多窗口管理、Job Object 进程托管、本地资产协议） |
| `runtimes/dsh/` | 锁定的 DSH Profile 配置、版本锁定清单、极简无工具聊天转发插件 |
| `config/` | 内置白厄角色配置、风险审批规则、视觉默认布局与动作状态映射 |
| `assets/` | 内置白厄运行资产、像素房间素材与第三方运行时静态文件（如 `ammo.wasm`） |
| `scripts/` | 环境准备、DSH Profile 初始化、Sidecar 打包、首次运行重置脚本 |
| `tests/` | `unit/`（离线契约）、`integration/`（驱动/Sidecar 联调）、`e2e/`（桌面与窗口回归） |

---

## 五、协作规范、验证尺度与工具约束

1. **指令优先级**：用户当前指令 > 本 `AGENTS.md` > 其他 Skill 或子文档。若某条 Skill 规则导致流程停滞或偏离用户意图，直接指出冲突条款并按用户意图执行。
2. **Git 安全纪律**：提交时必须显式列出文件路径（`git add <path1> <path2>`），严禁使用 `git add -A` 或 `git add .` 以防误提交本地临时文件、密钥或大体积未追踪素材；`.archive/` 仅存本地旧资料，受 Git 忽略。
3. **测试与审查尺度（详规见 `REVIEW.md` 与 `docs/workflow/dev-workflow.md`）**：
   - 改局部只运行对应模块单测，重型全量回归与 WebView2 实机验证集中在功能收口跑一次；通过后无新改动不重复跑测试，立即推进下一步。
   - 定期删除与实现互为镜像的“1+1=2”机械单测；编写测试只验证真实契约、迁移、状态机流转、脱敏边界或跨进程接口。
   - 涉及外部进程（DSH / 语音 / 模型）的功能，必须在真实环境下执行一次冒烟验证，才可标记完成。
   - 核心模块改动（L3 级）交付前必须派只读子 Agent 对照 `REVIEW.md` 做深度 Review；反复踩坑点第一时间回写 `REVIEW.md`。
4. **子代理、并行工作树与疑难止损纪律**：
   - 探索陌生代码或评审复杂方案时，优先派只读子 Agent 压缩信息并交叉挑刺，保护主对话上下文；复杂任务按模块边界并行委派，给予充足执行窗口。
   - 同一时期推进多条独立主线（如 Phase 3 3D 窗与 Phase 4 像素房）使用 `git worktree` 隔离开发，完工后合并回 `main` 并清理旧分支。
   - 同一疑难 Bug 连续两轮未定位根因时立即停手，拉 2 个独立子 Agent 交叉诊断并标明置信度；双方均低于 60% 时升级给用户决策换方案或砍特性，禁止堆补丁硬扛。
5. **文档维护、周期治理与写作风格**：
   - `docs/` 采用渐进式披露，新增文档放进对应子目录并同步更新 `docs/README.md`；阶段收口必须巡检并修正或删除过时文档（错误文档比没有文档更危险）。
   - 写作直接呈现目标、机制与交付物，遵守 `zh-global-guardrails` 与 `humanizer` 原则，禁止“不是 X 而是 Y”对举、破折号补充说明、空洞排比与自问自答；所有技术文档保持高信息密度。
6. **参考源码位置（本地只读迁移源）**：
   - 桌面底座、角色卡、审批、语音与手机远程参考：`E:\AI\HSR Partner Harness`
   - 3D MMD 渲染、触摸命中、注视跟随、动作状态机与口型同步参考：`E:\AI\二次元情感陪伴助手`
   - 迁移代码时必须做架构净化（去多内置角色硬编码、去 Next.js 耦合、去 DeepSeek-Reasonix 强绑定），禁止直接整包盲目复制。

---

## 开发约定（oil-dev）

- 快测：`python -m pytest tests/unit/{target} -q`
- 重测：`python -m pytest tests/integration -q`
- 门禁：`python -m pytest tests/unit -q && ruff check src tests && npm --prefix desktop run build && cargo check --manifest-path desktop/src-tauri/Cargo.toml --locked`
- 高风险：`src/phainon_agent/core/`、`src/phainon_agent/drivers/execution/`、`src/phainon_agent/storage/`、`desktop/src-tauri/src/`
- 禁改：`config/characters/phainon/`、`docs/design/phainon-persona-and-lore-spec.md`
- 重构建：`desktop/src-tauri/`
- 文件上限：`500`
