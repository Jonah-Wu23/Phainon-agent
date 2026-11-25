# ADR-001：白厄 Agent 桌面端底层架构选型裁决书

- **状态**：已拍板（Accepted）
- **决策对象**：融合 `HSR Partner Harness` 与 `anima-companion`，构建内置唯一白厄、开放酒馆卡 + MMD 模型导入、具备聊天 3D 视觉窗 + 协作像素视觉窗 + 传统工作台的 Windows 桌面端应用。

---

## 一、明确裁决（结论先行）

**采用「自控 Tauri v2 主壳 + Python Sidecar 双脑解耦 + 桌面版 DSH SDK 与通用 ACP 双驱动执行网关」架构。**

- **否决「全量重构为桌面版 DSH 插件整合包」**：平庸 60 分方案。桌面版 DSH 的 Electron 外壳与封闭 UI Slot（`root/sidebar/main/rightbar/details/shell.overlay`）结构性排斥多独立 3D MMD 视觉窗、像素房间与透明桌宠态，且 DSH 处于 Developer Preview，强耦合前端会导致上游每次小版本破坏性更新连坐整个产品。
- **否决「Fork `t3code` 重构底座」**：方向性错配 50 分方案。`t3code` 是纯编码控制面（无 LLM 直连层、无角色卡/记忆/语音/3D、国内订阅支持薄弱），用编码 CLI 跑 VAD 语音角色聊天会造成高首字延迟与系统提示词冲突（OOC），且 1.37 万+ commit 的 Effect-TS Electron Monorepo 会吞噬 90% 的开发精力。
- **确立唯一最优解（90 分架构）**：
  1. 以 `HSR Partner Harness` 的 **Tauri v2 + React 19 + Python Sidecar + SQLite** 为桌面主壳，保留成熟的双轨编排、酒馆 v2/v3 卡引擎、审批条、语音主链路与手机远程能力，将内置角色精简为**仅留白厄**。
  2. 抽离 `anima-companion` 的 Three.js / R3F MMD 3D 渲染、触摸射线、注视跟随、表情/口型同步与换装能力，剥离 Next.js 后运行在独立 Tauri 窗口 `stage-3d`。
  3. 用 **PixiJS** 构建独立的协作模式像素小人房间窗口 `stage-pixel`，完全由归一化语义事件流驱动。
  4. 执行层替换为**双引擎网关（`ExecutionDriver`）**：
     - **默认主力 `DshSdkDriver`**：对接**桌面版 DSH** 运行时（优先复用用户本机桌面版 DSH 的 `$DSH_HOME` / `desktop` profile 中已安装的 `dsh-chatgpt-subscription` 与已登录账号池，零重复登录；未装桌面版 DSH 时回退内置锁定版 DSH SDK Sidecar）。
     - **合规扩展 `AcpDriver`**：通用 ACP v1 客户端，直连用户本机官方登录的 Claude Code、Codex、OpenCode、Copilot、Gemini CLI、Antigravity，零逆向、低封号风险。
  5. 对话层保持独立 **`DialogueModel`** 端口：默认直连标准 LLM API 保障极低语音延迟与不 OOC，同时提供极简 **DSH 订阅无工具转发桥（`DshBridgeDialogueModel`）**，覆盖“只有订阅套餐、没有额外 API Key”的用户。

---

## 二、三份前置方案的求同存异与分歧拍板

三份前置评审（方案一偏重 DSH Python SDK + 统一运行时，方案二提出 Tauri 自控壳 + 双脑解耦 + DSH SDK & ACP 双驱动，方案三主张全部走 ACP 含 `dsh --profile acp`）在**主壳选型、主体—协处理器模型、PixiJS 像素房、剥离 Anima 3D、版本锁定**五大基础点上完全一致。真正决定成败的是以下 **4 处核心分歧**，在此逐项拍板：

### 分歧 1：对接桌面版 DSH 走 `SDK JSON-RPC` 还是 `dsh --profile acp`？
- **裁决：连 DSH 必须走 SDK JSON-RPC（`@deepseek-ai/dsh-sdk-jsonrpc-server`），外部官方 CLI 才走 `AcpDriver`。否决方案三“全部经 `dsh --profile acp` 一锅端”的偷懒方案。**
- **依据**：
  - `dsh --profile acp` 是为外部自动化裁剪的最小接口，丢弃了 DSH 的子代理派生树（`dispatch`）、完整 Preset 控制与细粒度会话投影——直接削弱像素房间“召唤小分身并行干活”与丰富状态演出的核心体验。
  - 在 Python Sidecar 侧用 `ExecutionDriver` 统一接口向上收敛，向下分别接 `DshSdkDriver` 和 `AcpDriver`，既吃满桌面版 DSH 全部运行时能力，又无缝拥抱官方 ACP 40+ 生态，没有任何多余复杂度。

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

### 分歧 4：多视觉窗口的桌面形态与 GPU 资源策略
- **裁决：采用 Tauri v2 原生三窗口（`main` 传统工作台 + `stage-3d` 聊天 3D 窗 + `stage-pixel` 协作像素窗），视觉窗按模式互斥渲染。**
- **依据**：
  - Tauri 原生多窗口允许聊天 3D 窗独立拖拽、缩放乃至后续开启透明置顶桌宠态，同时让传统工作台保持专业可读性。
  - 切入协作模式时自动挂起 `stage-3d` 的 Three.js 渲染循环（并按配置释放高频物理步进），切回聊天模式时暂停 `stage-pixel` 高帧率循环，避免双 WebGL 窗口挤爆集成显卡显存。

---

## 三、关键假设与反事实检验

任何架构决策必须暴露底层假设，禁止隐蔽前提：

| 编号 | 关键假设 | 反事实检验：撤掉该假设，结论是否还成立？ | 应对与验证门禁 |
| :--- | :--- | :--- | :--- |
| **H1** | 桌面版 DSH 所在 `$DSH_HOME` 的 `desktop` profile 插件（尤其是 `dsh-chatgpt-subscription`）与凭据，可以通过同 `$DSH_HOME` 下叠加 `@deepseek-ai/dsh-sdk-jsonrpc-server` 的自定义启动配置被 Python Sidecar 稳定拉起、列举模型并执行带 `approvalRequests` 审批回调的完整 Turn。 | **撤掉 H1，具体集成路径需降级，但“Tauri 主壳 + 双驱动”顶层架构仍成立。** 若 SDK profile 无法直接共享 `desktop` profile 的 `node_modules` 或订阅适配器，则改由专用复合 Profile（只包含 `dsh-base` + `dsh-sdk-app` + 指向同一 `dsh-chatgpt-subscription` + 共享 `$DSH_HOME` 凭据）或桥接桌面版 DSH 本地 HTTP/WS API 解决。 | **Phase 0 最高优先级实机 Spike 验证**，跑通真实模型列表 + 工具执行 + 审批回调后，才解锁 Phase 1 编码。 |
| **H2** | 存在两类核心用户：一类使用标准 API（追求极致语音低延迟），另一类仅持有 ChatGPT/Claude/Kimi/GLM/MiniMax 订阅套餐不愿额外充 API。 | **撤掉 H2（假设全部用户都有独立标准 API Key）**，则 `DshBridgeDialogueModel` 不再必要，可砍掉 ~150 行聊天转发桥，聊天模式纯走 `DirectApiDialogueModel`，整体架构更简洁。 | `DshBridgeDialogueModel` 放在 Phase 5 实现，不阻塞主干交付。 |
| **H3** | 用户机器为 Windows x64，拥有基本 DX11/WebGL2 显卡支持，且能接受 3D 聊天窗与像素协作窗互斥活跃以控制显存占用。 | **撤掉 H3（要求 3D MMD 与像素房 60fps 同屏常驻）**，则需在 `stage-3d` 增加低画质/关闭后处理（Bloom/DoF）档位与按需暂停物理计算（Ammo.js），否则核显本将出现明显掉帧。 | 在 Phase 3/4 默认提供“互斥活跃”与“省电/降动画”开关，避免核显过载。 |
| **H4** | 第三方订阅插件（`dsh-chatgpt-subscription`）的逆向/非公开协议线路会随上游平台风控随时变动或失效。 | **该假设极高概率为真。** 若将其硬编码进主程序或当唯一通道，主程序将随之瘫痪且背负合规风险。 | 严格执行双通道隔离：`AcpDriver` 保底官方合规接入；`dsh-chatgpt-subscription` 外部按需加载且可独立升级，UI 明确标注风险等级。 |

---

## 四、方案综合评级对照

| 维度 | 路子一：全量桌面版 DSH 插件整合包 | 路子二：Fork `t3code` | 路子三：纯 ACP（含 `dsh --profile acp`） | **最终裁决：Tauri 自控壳 + 双脑 + 桌面版 DSH SDK & ACP 双驱动** |
| :--- | :---: | :---: | :---: | :---: |
| 多视觉窗口（3D MMD + 像素房） | 不可行（封闭 Slot + Electron 不透明壳） | 极差（重度 IDE 布局改造） | 优 | **优（Tauri 原生三窗 + 互斥省显存）** |
| 桌面版 DSH 订阅与插件零重复配置 | 优 | 无 | 未验证且丢子代理树 | **优（复用桌面版 DSH `$DSH_HOME` + SDK 完整事件）** |
| 官方合规低封号风险渠道 | 弱 | 优 | 优 | **优（内置通用 ACP Driver 直连官方 CLI）** |
| VAD 语音聊天低延迟 + 酒馆卡不 OOC | 一般 | 差（编码 CLI 冲突） | 一般（绕 DSH 增延迟） | **优（独立 `DialogueModel` 直连 API + 订阅桥兜底）** |
| 复用现有两仓库资产 | < 20% | < 10% | ~75% | **85%+（HSR 主壳/后端 + Anima 3D 核心）** |
| 上游破坏性更新隔离度 | 极差 | 极差（1.37万+ commit） | 良 | **优（双边协议边界完全收口）** |
| **综合定级** | **60 分（不采纳）** | **50 分（否决）** | **78 分（次优）** | **90 分（唯一拍板方案）** |
