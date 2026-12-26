# ADR-001：白厄 Agent 桌面端底层架构选型裁决书

- **状态**：已拍板（Accepted，2026-11-28 修订窗口形态为「画架内嵌互斥舞台 + 可选 `stage-3d` 桌面伙伴窗」）
- **决策对象**。融合 `HSR Partner Harness` 与 `anima-companion`，构建以白厄为默认角色的 Windows 桌面端应用。主窗左侧为信纸，右侧画架承载静息画、3D 陪伴和像素工坊。用户可弹出桌面伙伴窗，也可导入酒馆角色卡与 MMD 模型。

---

## 一、明确裁决（结论先行）

**采用「自控 Tauri v2 主壳 + Python Sidecar 双脑解耦 + 桌面版 DSH SDK & Subscription Hub 唯一主力执行架构（保留 `ExecutionDriver` 抽象端口，外部 ACP 降级为未来可选扩展）」。**

- **否决「全量重构为桌面版 DSH 插件整合包」**：平庸 60 分方案。桌面版 DSH 的 Electron 外壳与封闭 UI Slot（`root/sidebar/main/rightbar/details/shell.overlay`）结构性排斥多独立 3D MMD 视觉窗、像素房间与透明桌宠态，且 DSH 处于 Developer Preview，强耦合前端会导致上游每次小版本破坏性更新连坐整个产品。
- **否决「Fork `t3code` 重构底座」**：方向性错配 50 分方案。`t3code` 是纯编码控制面（无 LLM 直连层、无角色卡/记忆/语音/3D、国内订阅支持薄弱），用编码 CLI 跑 VAD 语音角色聊天会造成高首字延迟与系统提示词冲突（OOC），且 1.37 万+ commit 的 Effect-TS Electron Monorepo 会吞噬 90% 的开发精力。
- **否决「Phase 1 并行直连外部官方 ACP v1」**：官方 ACP v1 规范明确不支持中途插入式发送（`session/prompt` 单回合阻塞，运行中并发请求直接报错，仅靠暴力 `session/cancel` 砍回合重发无法实现无损纠偏），且各家外部 CLI 无法统一支持 DSH 原生四档权限与 `auto-review`。
- **确立唯一最优解（95 分架构）**：
  1. 以 `HSR Partner Harness` 的 **Tauri v2 + React 19 + Python Sidecar + SQLite** 为桌面主壳，保留双轨编排、酒馆 v2/v3 卡引擎、审批、语音与手机远程能力。最初以白厄验证的桌面架构现由景元和流萤共用，角色差异见[角色体验包](system-architecture.md#四角色体验包与导入角色)。
  2. 抽离 `anima-companion` 的 Three.js MMD 3D 渲染、触摸射线、注视跟随、表情/口型同步与换装能力，剥离 Next.js 后封装为独立舞台模块，默认挂载在主窗右侧画架上，并支持一键弹出为无边框透明桌面伙伴窗 `stage-3d`。
  3. 用 **PixiJS** 构建协作像素工坊模块 `stage-pixel`，挂载于主窗右侧画架，由白厄委派事件自动覆笔切入、完全由归一化语义事件流驱动（不再单独开窗）。
  4. 执行层收口为 **`DshSdkDriver`（唯一主力，基于 `ExecutionDriver` 抽象端口）**：
     - 对接**桌面版 DSH** 运行时（通过 `ELECTRON_RUN_AS_NODE=1` 直启 `DeepSeek Harness.exe` 内嵌 `app.asar`，复用 `$DSH_HOME` / `desktop` profile 中已安装的 `dsh-chatgpt-subscription` 15 条国内外订阅线路与标准 API，零重复登录；未装桌面版 DSH 时回退内置锁定版 DSH SDK Sidecar）；
     - 全面对齐 DSH 原生四档权限（含常驻挂载 `@deepseek-ai/dsh-experimental-auto-review`），并通过极简 `phainon-sdk-control` 插件暴露 DSH 原生 `agent.steer()`（`/steer` 真·中途插入纠偏）与 `agent.cancel()`（`/cancel` 优雅取消）；
     - 外部官方 `AcpDriver` 降级为未来可选扩展（待 ACP v2 标准化 `session/inject` 或存在明确外部直连需求时接入）。
  5. 对话层保持独立 **`DialogueModel`** 端口：默认直连标准 LLM API 保障极低语音延迟与不 OOC，同时提供极简 **DSH 订阅无工具转发桥（`DshBridgeDialogueModel`）**，覆盖“只有订阅套餐、没有额外 API Key”的用户。

---

## 二、三份前置方案的求同存异与分歧拍板

三份前置评审（方案一偏重 DSH Python SDK + 统一运行时，方案二提出 Tauri 自控壳 + 双脑解耦 + DSH SDK & ACP 双驱动，方案三主张全部走 ACP 含 `dsh --profile acp`）在**主壳选型、主体—协处理器模型、PixiJS 像素房、剥离 Anima 3D、版本锁定**五大基础点上完全一致。真正决定成败的是以下 **4 处核心分歧**，在此逐项拍板：

### 分歧 1：对接桌面版 DSH 走 `SDK JSON-RPC` 还是 `ACP v1`？外部官方 ACP 是否纳入 Phase 1？
- **裁决：全面收口到「桌面版 DSH SDK + Subscription Hub（`dsh-chatgpt-subscription`）」唯一主力路线，外部 `AcpDriver` 暂缓为未来可选扩展。否决方案三“全部经 ACP v1 一锅端”的做法。**
- **实机与协议铁证**：
  - 官方 ACP v1 的 `session/prompt` 为单回合同步阻塞（`dsh-acp` 运行中直接拒绝并发 prompt），无法实现标准**中途插入式发送（Mid-turn Steering）**；强行 `session/cancel` 重发会丢失上下文；同时 `dsh --profile acp` 会丢失 DSH 子代理树与细粒度事件。
  - Subscription Hub（`dsh-chatgpt-subscription`）已将 15 条国内外订阅与中转线路（含 Codex、Claude、Kimi、MiniMax、GLM、RelayOne 及 `antigravity-acp`）统一收编为 DSH LLM Adapter，上方统一跑在 **`dsh-agent-loop`** 上——原生具备 `agent.steer()`（当前步结束即插队纠偏）、`agent.followup()`（回合末排队）、`agent.cancel()`（优雅打断）以及完整的 DSH 四档权限（含 `@deepseek-ai/dsh-experimental-auto-review`）。
  - 仅需在 `phainon-sdk` 挂载 ~35 行的轻量 `phainon-sdk-control` 命令插件（`/steer`、`/cancel`），即可经现有 `session/query` JSON-RPC 通道完整解锁中途插入与打断能力。

### 分歧 2：角色聊天模式走「独立直连 API + DSH 订阅兜底」还是「全部强走 DSH Chat Preset」？
- **裁决：采纳方案二的双通道 `DialogueModel`（直连 API 为默认主力，DSH 无工具转发桥为订阅兜底）。否决方案一/三“聊天必须绕道 DSH Preset”的做法。**
- **依据**：
  - 聊天模式的核心体验是 **VAD 实时语音低 TTFT、酒馆 v2/v3 世界书精准 `atDepth` 注入、结构化 JSON 流式输出（台词 + 情绪动作 + 记忆 + 委派）与零 OOC**。
  - `HSR Partner Harness` 的 `OpenAICompatibleDialogueModel` + `incremental_json.py` + `CharacterPromptAssembler` 已高度成熟。若全部强塞进 DSH Chat Preset，会凭空增加一层跨进程 JSON-RPC 跳数与 Prompt 封装黑盒。
  - 增加 ~150 行的极简 DSH 无工具推理桥，即可让只买了 ChatGPT Plus / Claude / Kimi Code / GLM Coding Plan 订阅的用户无缝语音聊白厄，两类用户体验全部拉满。

### 分歧 3：如何处理“桌面版 DSH”的生态复用与隔离？
- **裁决：确立「桌面版 DSH 生态复用优先 + 内置锁定 Runtime 兜底」双模式，严禁把应用 UI 做成桌面版 DSH 插件，也不要求用户重复配置 18 家订阅账号。**
- **依据**：
  - 实测本机桌面版 DSH 将用户插件安装在 `%USERPROFILE%\.dsh\profiles\desktop\package.json`（含 `@eddyskywalker/dsh-chatgpt-subscription`、`dsh-factory-provider`、`dsh-mcp-manager` 等），凭据与配置持久化在 `$DSH_HOME`（`%USERPROFILE%\.dsh` 与 Windows DPAPI 密钥环）。
  - 通过读取桌面版 DSH 的 `desktop` profile 依赖与 `$DSH_HOME` 凭据（用叠加 `--patch` 或派生 SDK 启动配置挂载 `@deepseek-ai/dsh-sdk-jsonrpc-server`，不启动桌面版 Electron UI 壳），用户只需在桌面版 DSH 登录一次，白厄 Agent 即可直接调用其全部已配置模型、订阅线路与号池。
  - 对未安装桌面版 DSH 的用户，提供内置锁定版本的无头 DSH Runtime + 按需引导安装 `dsh-chatgpt-subscription` 与复用其原生订阅配置页面，彻底免去自研 18 家 OAuth/号池前端的巨额维护成本。

### 分歧 4：多视觉舞台的桌面形态与 GPU 资源策略（2026-11-28 修订）
- **裁决：采用「主窗画架内嵌 3D / 像素互斥舞台 + 可选 `stage-3d` 无边框透明桌面伙伴窗」（`stage-pixel` 不再单独开窗），同一时刻默认只允许一套舞台提交绘制。**
- **演进依据**：
  - 早期方案把 3D 舞台与像素工坊拆成两个常驻独立窗，实际体验会割裂「聊天近距离陪伴」与「边聊边把事做完」的同框感受；同时在主窗内直接挂载解耦的 Canvas/React 舞台模块，避免了 Tauri 实验性子 WebView 盖住主窗细节纸、菜单与未完成边缘的原生合成冲突。
  - 日常对话时画架展示 3D 白厄，白厄委派给古代机械后画架覆笔切入像素工坊并暂停 3D 渲染，裁决收尾停留 8 秒后回 3D 并停掉像素工坊 Ticker；细节纸滑出、窗口隐藏或非活跃满 10 分钟时暂停/释放显存，同时保留一键弹出 `stage-3d` 透明伙伴窗（弹出时主窗释放 3D），兼顾近距离同框与集显保护。

---

## 三、关键假设与反事实检验

任何架构决策必须暴露底层假设，禁止隐蔽前提：

| 编号 | 关键假设 | 反事实检验：撤掉该假设，结论是否还成立？ | 应对与验证门禁 |
| :--- | :--- | :--- | :--- |
| **H1** | 桌面版 DSH 所在 `$DSH_HOME` 的 `desktop` profile 插件与凭据，可经同 `$DSH_HOME` 下的 `phainon-sdk` 被 Python Sidecar 稳定拉起、列举模型并执行完整工具/子代理/审批闭环。 | **✅ Phase 0 已实机证成**（`ELECTRON_RUN_AS_NODE=1` 直启 `DeepSeek Harness.exe` 内嵌 `0.2.2-rc.3`，列出 8 Provider 33 模型，桌面配置零改动）。 | 已通过 Phase 0 门禁，版本锁定于 `runtimes/dsh/manifest.json`。 |
| **H2** | 存在两类核心用户：一类使用标准 API（追求极致语音低延迟），另一类仅持有 ChatGPT/Claude/Kimi/GLM/MiniMax 订阅套餐不愿额外充 API。 | **撤掉 H2（假设全部用户都有独立标准 API Key）**，则 `DshBridgeDialogueModel` 不再必要，可砍掉聊天转发桥，聊天纯走 `DirectApiDialogueModel`，整体架构更简洁。 | **✅ 已在 Phase 1 提前实现**（`dsh_bridge.py`），Phase 5 收尾设置与稳定性回归。 |
| **H3** | 用户机器为 Windows x64，拥有基本 DX11/WebGL2 显卡支持，且能接受主窗画架的 3D 舞台与像素工坊单活跃互斥渲染以控制显存占用。 | **撤掉 H3（要求 3D MMD 与像素工坊 60fps 同屏常驻）**，则需在 `stage-3d` 开启 `minimal_eco` 省电光线与降帧档位（伙伴窗可按需开 20fps 并行），否则核显本将出现明显掉帧。 | 在 Phase 3/4 默认实行单活跃互斥与非活跃 10 分钟释放，并提供「只看画」与省电开关。 |
| **H4** | 第三方订阅插件（`dsh-chatgpt-subscription`）中部分非公开协议线路会随上游平台风控随时变动或失效；同时用户明确接受以桌面版 DSH + Subscription Hub（含标准 API 路线 + 15 条订阅路线）作为主力执行架构。 | **若撤掉该假设**（未来必须脱离 DSH 直连某个官方外部 ACP CLI，且可接受不支持中途插入与不支持 DSH Auto Review），由于保留了 `ExecutionDriver` 抽象接口，届时可作为可选扩展挂回 `AcpDriver`，主架构零返工。 | 外部按需加载且可独立升级，UI 对每条线路明确区分标准 API 与第三方订阅风险等级；DSH 内标准 API 路线随时保底。 |

---

## 四、方案综合评级对照

| 维度 | 路子一：全量桌面版 DSH 插件整合包 | 路子二：Fork `t3code` | 路子三：纯 ACP v1 | **最终裁决：Tauri 自控壳 + 双脑 + 桌面版 DSH SDK & Subscription Hub 主力路线** |
| :--- | :---: | :---: | :---: | :---: |
| 多视觉舞台（3D MMD + 像素工坊） | 不可行（封闭 Slot + Electron 不透明壳） | 极差（重度 IDE 布局改造） | 优 | **优（主窗画架内嵌互斥舞台 + 可选 `stage-3d` 透明伙伴窗）** |
| 中途插入式发送（Mid-turn Steering） | 优 | 视外部 CLI 而定 | **不可行（ACP v1 单回合阻塞）** | **优（`dsh-agent-loop` 原生 `agent.steer()` + `/steer` 插件）** |
| 权限四档与自动审查对齐 | 优 | 无 DSH Auto Review | 碎片化不支持 | **优（100% 对齐 DSH 原生四档 + 常驻 `auto-review`）** |
| 桌面版 DSH 订阅与插件零重复配置 | 优 | 无 | 未验证且丢子代理树 | **优（Phase 0 已验证复用 `$DSH_HOME` 15 条线路 + 标准 API）** |
| VAD 语音聊天低延迟 + 酒馆卡不 OOC | 一般 | 差（编码 CLI 冲突） | 一般（绕 DSH 增延迟） | **优（独立 `DialogueModel` 直连 API + 订阅桥兜底）** |
| 复用现有两仓库资产 | < 20% | < 10% | ~75% | **85%+（HSR 主壳/后端 + Anima 3D 核心）** |
| 上游破坏性更新隔离度 | 极差 | 极差（1.37万+ commit） | 良 | **优（双边协议边界完全收口 + `ExecutionDriver` 留扩展口）** |
| **综合定级** | **60 分（不采纳）** | **50 分（否决）** | **72 分（中途插入硬伤）** | **95 分（唯一拍板方案）** |
