# Phainon Agent 完整执行计划（Execution Plan）

本计划覆盖从 **Phase 0 关键假设实机验证** 到 **Phase 6 Windows 安装包、Android 远程端与官网交付** 的全生命周期。每个阶段均锁定唯一目标、源码迁移映射、明确产出物与**不可绕过的真实联调验收门禁**。

---

## 全局阶段总览

| 阶段 | 代号 | 完成状态与交付内容 | 解锁前提 |
| :--- | :--- | :--- | :--- |
| **Phase 0** | 关键假设验证（Spike） | ✅ **已实机验收通过**（桌面 DSH `0.2.2-rc.3` + 订阅插件 `0.80.4` + SDK 握手 `0.0.1` + 真实工具/子代理/审批闭环） | 仓库初始化完成 |
| **Phase 1** | 底座净化、白厄人格内核与 DSH SDK 换心 | ✅ **已实机验收通过**（主窗三套白厄原生主题 + 双时间线与原声办事语感 + SQLite 长期记忆与关键词世界书 + 桌面 DSH 四档权限/`/steer`/`followup`/`/cancel` + 目录授权卡片重放；并已提前拉通 DSH 无工具订阅对白桥与本地 PTT/VAD/DashScope 语音） | Phase 0 Spike 通过 |
| **Phase 2** | 画架信笺主窗口、统一角色包与双通道配置中心 | **已签收**（`8d223f7`）：画架信笺主窗、统一角色包、双通道设置与真实委派工作流 | Phase 1 真机验收通过 |
| **Phase 2.5** | 白厄双轨对白与桌面体验打磨 | **已签收**（`ba6e33b`）：主模型流式对白与结构化旁路、画架与工作笺、连续对话 | Phase 2 整包终审通过 |
| **Phase 3** | 陪伴 3D 舞台与桌面伙伴窗 | **已签收**（`bf7c962`）：两条时间线的 3D 舞台、通用 PMX、换装、触摸与透明伙伴窗 | Phase 2 画架与角色资产协议就绪 |
| **Phase 4** | 并肩像素工坊「麦田小屋」 | **已签收**（`306c337`）：PixiJS 工坊跟随真实执行事件，支持授权、失败查看与铜枭子代理 | Phase 2 画架与资产协议就绪 |
| **Phase 4.5** | 画架视觉与语音更新 | **已完成**（`e47100f`）：舞台视觉打磨与 Qwen Audio 3.1 更新 | Phase 3 与 Phase 4 合入 |
| **Phase 5** | 本地离线语音、舞台省电与手机远程 | **已按 LAN 范围签收**（`d4567a1`）：本地语音、舞台切换与手机局域网配对、对话和审批；公网隧道未验收 | Phase 3 与 Phase 4 贯通 |
| **Phase 6** | 稳定化、安全模式、合规收口与打包发布 | **已交付**：Windows x64 NSIS 安装包、首次运行与安全模式；当前本地发版为 **0.1.2**（`ec04fc0`） | Phase 5 按 LAN 范围签收 |

---

## Phase 0：桌面版 DSH 集成实机 Spike（✅ 已实机验收通过）

> **结论**：头号假设 **H1 已在真机实网证成**。Python 经 `ELECTRON_RUN_AS_NODE=1` 拉起桌面版 `DeepSeek Harness.exe` 内嵌 `0.2.2-rc.3` SDK 运行时，零重复登录列举 8 个 Provider 共 33 个模型（含 `codex-chatgpt: 5`、`relayone: 2`、`factory-g: 17` 等），完成真实 `read/write/pwsh/subagent` 与原生 `approval/request` 拒绝/放行闭环，桌面 `cordis.patch.yml` 前后 SHA-256 一致（取证见本地 `evidence/phase-0/`，版本锁定见 `runtimes/dsh/manifest.json`）。

### Phase 0 → Phase 1 交接清单（4 项生产收口）
1. 移除临时试验插件 `runtimes/dsh/spike-approval/`，改在 `phainon-sdk` 中使用 DSH 原生权限预设与常驻挂载 `@deepseek-ai/dsh-experimental-auto-review`（`0.2.2-rc.3`，已内嵌于桌面版 `app.asar`）。
2. 修复 `runtimes/dsh/desktop-sdk.mjs` 配置透传截断（保留原 `subscriptionOverride?.config` 代理/区域字段），并对 `dsh-chatgpt-subscription` 改为最低兼容版本 + 运行期注册校验。
3. 增强 `runtimes/dsh/__init__.py` 路径探测，持久化并读取便携安装路径（`PHAINON_DSH_EXE`）。
4. 生产 `DshSdkDriver` 禁止把 `stderr` 重定向到 `DEVNULL`，必须接入脱敏环形诊断缓冲并补齐流式 delta 与 `cancel_turn` 验证。

---

## Phase 1：底座净化、白厄人格内核与 DSH SDK 换心（核心主干，预计 4–5 天）

> **目标**：把 `HSR Partner Harness` 净化迁移为 `Phainon Agent` 独立底座，执行层全面收口到「桌面版 DSH SDK + Subscription Hub」唯一主力路线（暂缓不支持中途插入的外部 ACP v1），权限对齐 DSH 原生四档（含 `auto-review`），补齐 `/steer` 真·中途插入与 `/cancel` 优雅取消，跑通“白厄双时间线对话 + 委派执行 + 中途纠偏 + 原生审批条”全链路。

### 1.1 源码净化迁移映射（来自 `E:\AI\HSR Partner Harness`）
| 源路径 (`HSR Partner Harness`) | 目标路径 (`Phainon agent`) | 净化与改造要点 |
| :--- | :--- | :--- |
| `src/pair_harness/core/*` | `src/phainon_agent/core/*` | 命名空间重命名；`CodingEngine` 升级为 `ExecutionDriver`（新增 `steer_turn`）；**废除旧 HSR 三档 `ApprovalMode` 与自研 `DialogueModelReviewer`，权限统一对齐 DSH 原生四档 `PermissionPreset`（`read-only`/`workspace-write`/`danger-full-access`/`auto`）**；`CharacterTurn` 增加 `EmbodimentCue`；新增 `visual_state_machine.py` |
| `src/pair_harness/storage/*` | `src/phainon_agent/storage/*` | 保留 SQLite + 多维长期记忆；新增 `character_bundles` 与 `driver_profiles` 表；表/数据目录迁移为 `%LOCALAPPDATA%\PhainonAgent` |
| `src/pair_harness/character_cards/*` | `src/phainon_agent/characters/*` | 保留 SillyTavern v2/v3 PNG/JSON 双向无损编解码；扩展 `extensions.phainon_agent` 读写 |
| `src/pair_harness/adapters/dialogue/*` | `src/phainon_agent/drivers/dialogue/*` | 保留 `OpenAICompatibleDialogueModel` 与 `incremental_json.py`，增加 `embodiment` 增量解析 |
| `src/pair_harness/adapters/acp/engine.py` | *(暂缓迁移，仅保留 `ExecutionDriver` 抽象口)* | 官方 ACP v1 不支持标准中途插入式发送，Phase 1 不再投入外部 ACP 适配；待 ACP v2 标准化 `session/inject` 或有明确需求时作为可选插件接入 |
| `src/pair_harness/adapters/audio/*` | `src/phainon_agent/voice/*` | 保留 PTT + Silero VAD + DashScope ASR/TTS + 音色复刻与 `VoicePolicy` |
| `src/pair_harness/desktop_backend/*` | `src/phainon_agent/backend/*` | 升级 `EventFanout` 支持多窗口订阅（`main` / `stage-3d` / `stage-pixel`）与本地一次性鉴权 Token；保留手机远程配对与 Cloudflare Tunnel |
| `config/pairs/phainon_ancient_machine.yaml` + `config/prompts/*/phainon.md` / `ancient_machine.md` | `config/characters/phainon/` | **彻底删除流萤/萨姆、三月七/第四面镜内置配置**；接入已定稿的 `character.yaml`、`persona_pre34.md`（默认）、`persona_36_khaslana.md`（可选互斥）、高权重 `anti_slop_phi.md` 与 `worldbook_tier1_public.yaml` / `worldbook_tier2_truth.yaml` 物理分层世界书 |
| `desktop/` (Tauri v2 + React 19) | `desktop/` | 重命名为 `phainon-agent`，`tauri.conf.json` 配置多窗口权限与 `phainon-asset://` 协议；Rust 保留 Windows Job Object 强托管；清理旧版流萤/三月七主题与立绘引用 |

### 1.2 全新核心模块开发
1. **`runtimes/dsh/plugins/phainon-sdk-control/`（~35 行轻量 Cordis 控制插件，常驻挂载进 `phainon-sdk`）**：
   - 注册 `/steer <text>`：调用 `agent.steer(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }))`，实现真·中途插入式纠偏（`next-step` 立即生效且保留 `auto-review` 用户授权语义）；
   - 注册 `/cancel`：调用 `agent.cancel({ kind: 'user' })`，优雅终止在途回合。
2. **`src/phainon_agent/drivers/execution/dsh_sdk.py`**：
   - 基于 Phase 0 验证协议实现完整 `DshSdkDriver`；实现 `desktop_reuse`（含 `PHAINON_DSH_EXE` 持久化路径），`bundled` 隔离运行时尚未随安装包交付；
   - 默认以 `workspace-write` 启动并在 `phainon-sdk` 常驻挂载 `@deepseek-ai/dsh-experimental-auto-review`，经 `session/query` 执行 `/permission <preset>` 切换四档权限、`/steer` 执行中途纠偏、`/cancel` 执行优雅打断；
   - 原生透传 `approval/request`（`allowed-once` / `rejected` / `cancelled`）、`AUTO_REVIEW_DENIED` / `AUTO_REVIEW_FAILED` / `SANDBOX_PREPARATION_FAILED`、子代理事件、流式 delta 与**仅脱敏凭据而保留可读报错栈**的 `stderr` 环形诊断缓冲；
   - **Windows 沙箱工作区一键授权能力**：结构化识别 `SANDBOX_PREPARATION_FAILED`（`workspace grant` 缺 `WRITE_OWNER`），在 Sidecar 提供需用户显式确认的定向项目目录 ACL 授权命令（仅给绑定项目目录补充当前账户 `FullControl`，保留原有 ACE 与继承），供主窗展示友好一键授权卡片并重试；
   - 白厄委派给 DSH 的指令保留用户明确授权的动作、目标路径与范围，配合 `auto-review` 授权语义。
3. **`src/phainon_agent/core/visual_state_machine.py`**：
   - 纯函数式 + 状态机实现，将全部编排/语音/执行事件归一为 `VisualStageEvent`，严格满足三项不变量（`turn.started` 直入工作态、`approval.resolved(rejected)` 恢复工作态而非跳 `IDLE`、`character.turn.completed` 回 `IDLE`），带单元测试覆盖完整状态转换矩阵。
4. **内置白厄双时间线与分层世界书装配器 (`src/phainon_agent/characters/phainon_loader.py`)**：
   - 依据会话选定的 `timeline_id`（`pre34` | `v36_khaslana`）严格互斥加载对应人格提示词、`anti_slop_phi.md`（置于最高权重 PHI 槽位）与对应层级世界书，确保 `pre34` 模式下 Tier 2 深层真相零加载。

### 1.3 验收门禁
- Python 单测（契约、状态机、酒馆卡编解码、分层世界书隔离、权限预设映射）全绿；
- Rust `cargo test` 与前端 `npm run typecheck && npm run build` 全绿；
- **真实联调**：启动 Tauri 主窗 → 在 `pre34` 模式下验证白厄纯口语无旁白/无 AI 八股/不剧透 → 在默认 `workspace-write` 与 `/permission auto` 下经 **桌面版 DSH SDK** 执行真实编程任务（验证低风险自动放行、未授权高危触发原生审批条允许/拒绝、重启后 `session/resume` 恢复 `auto` 会话成功）→ **在耗时工具运行中实测 `/steer` 中途插入修改指令并在下一步生效、实测 `/cancel` 干净终止回合** → 白厄基于 Diff 给出独立裁决。

---

## Phase 2：画架信笺主窗口、统一角色包与模型/订阅中心（预计 5–6 天）

Phase 2 已通过整包终审。六页设置、第三方角色卡与 PMX 往返、双通道热切换及四档视口已验通。真实 Codex 首轮对话、委派审批、Diff 和裁决均已通过；裁决可在原回合单独重试，重复启动同目录只唤起原窗口。完整 3D 舞台与 PixiJS 演出分别进入 Phase 3、Phase 4。

> **目标**：按 [画架信笺主窗口设计稿](../design/easel-letters-main-window.md) 与 [画架舞台](../design/easel-letters-stages.md) 重做主窗口：左侧信纸在同一段对话里完成委派、授权、Diff 核查与裁决，右侧画架先以静息官图运行并为 Phase 3、Phase 4 的舞台留好挂载与转场；同时打通统一角色包与「标准 API + 第三方订阅适配」模型配置界面。

### 核心任务
1. **画架信笺主窗口 (`desktop/src/windows/main/`)**：
   - 主题变量：写在 `desktop/src/windows/main/easel.css`，3.4 前「正午麦田」与 3.4 后「重逢的黎明」两种光，导入角色按 `extensions.phainon_agent.theme` 覆盖强调色并校验对比度；
   - 信纸：竖向细线、白厄气泡与情绪头像挂载位、工作笺与过程记录、授权笺与落印、成果区、失败笺、细节纸、触摸记录位；
   - 委派交给白厄决定：Sidecar 去掉 `mode` 参数，每一轮都允许委派，执行期间也能和白厄说话（这一轮若带委派则作为追发排队）；界面没有模式开关；
   - 输入台：常驻的 DSH 原生四档权限标记（「自动」前弹出实验风险说明）、执行中的「说给白厄 / 直接补充给古代机械」、按住说话、自动聆听与白厄朗读；顶栏只有时间线名牌、项目与会话标题、连接状态、模型菜单与设置；
   - 画架：跟着执行是否在进行自动换舞台、画签手动换舞台、状态选择规则、未完成边缘、覆笔转场 Worker、静息官图轮换与画签、无素材库时的程序生成外光风景、读取失败如实显示；
   - 设置整页：画室、素材、连接、声音、远程、舞台六页，采用上画下台构图。
2. **`CharacterBundle` 导入导出与画室设置页**：
   - 设置整页「画室」置顶「白厄」专属横幅卡（两条时间线、默认服装与音色管理）；下方网格展示用户自建与导入角色；
   - 每个角色支持 **「3D 外观」**（导入 PMX 目录/压缩包、校验贴图、自动生成 `rig.json` 与缩略图、服装管理）、**「像素形象」**（导入用户自备的像素小人与宠物包，未提供时沿用白厄/内置素材）与 **「情绪头像」**（来源裁切并现场出 96px 与 44px 样张，导入角色未提供时回退静态头像）；所有角色统一固定对接「神秘的古代机械」；
   - 酒馆卡 v2/v3 PNG/JSON 双向导入导出 100% 无损保留第三方未知扩展。
3. **双通道模型与订阅连接页（设置整页「连接」）**：
   - **通道 1：标准 API / 本地模型**（DeepSeek / OpenAI / Anthropic / Gemini / OpenRouter / Ollama），支持“角色对话模型”与“编程执行模型”独立或共用绑定。
   - **通道 2：第三方订阅适配（桌面版 DSH 订阅中心）**，展示本机桌面版 DSH 探测与路径设置（支持便携目录）、已加载的 `dsh-chatgpt-subscription` 15 条订阅线路与可用模型列表；未安装或使用 `bundled` 模式时提供一键安装/打开受保护本地配置页入口，并对每条线路明确区分官方 API 与第三方订阅协议风险等级。

### 验收门禁
- 视觉验收：两种光在 1440×900、1280×800、960 宽与 390×844 下对比度与代码/Diff 可读性达标，无通用冷灰 SaaS 违和感；在同一段对话里跑通委派、授权、成果与故意失败；切换自定义导入角色时主题平滑切色不冲突；
- 导入一张全新的第三方酒馆 v3 PNG 卡 + 一个任意第三方 PMX 模型文件夹 → 持久化后重启应用无丢失 → 重新导出 PNG 卡字段校验 100% 无损；
- 在 UI 中切换标准 API 与桌面版 DSH 订阅线路均可成功触发连通性测试并正常发消息。

---

## Phase 2.5：白厄双轨对白与桌面体验打磨

角色双轨分工：主模型以流式方式输出白厄说出口的纯口语；独立旁路输出结构化数据，处理动作、委派和记忆。

1. 批次一：整理角色双轨与对白上下文，用主力真实模型按 [开发工作流](../workflow/dev-workflow.md#6-测试分层定期治理与发版硬约束) 自然对话六轮，核对白厄在闲聊、委派、等待审批和裁决时的言谈。
2. 批次二：打磨主窗光线和工作笺，按职责拆分主窗 `App` 与 Sidecar。
3. 批次三：打磨设置操作和 `sad` 情绪头像。
4. 批次四：清理冗余，按 [审查标准](../../REVIEW.md#二代码审查六项必查维度) 同步工作流与审查条例。沿用现有验证入口，不增设脚本、测试、模板、分层打分或检查框架。
5. 批次五：集中运行门禁，复核原生实图和真实对白。集中门禁结果：Python 单测 `58 passed, 1 skipped`，Ruff、前端构建及 Cargo 检查退出码均为 `0`。原生工坊在真实编辑请求等待审批时完成实拍，拒绝后文件保持原样。

---

## Phase 3：陪伴 3D 舞台与桌面伙伴窗 `stage-3d`

> **目标**：将 `E:\AI\二次元情感陪伴助手` 的 3D MMD 互动体验无损移植并重构为通用、去 Next.js 化、支持任意导入 PMX 的舞台模块，挂在主窗画架上作为平时的画面，并可弹出为无边框透明的桌面伙伴窗；设计依据见 [画架舞台](../design/easel-letters-stages.md)第三节。

### 3.1 源码迁移与去耦合映射（来自 `E:\AI\二次元情感陪伴助手`）
| 源路径 (`二次元情感陪伴助手`) | 目标路径 (`Phainon agent`) | 重构要点 |
| :--- | :--- | :--- |
| `web/src/lib/vendor/mmd/*` + `assets/vendor/ammo.wasm.*` | `desktop/src/windows/stage-3d/model/` + `assets/vendor/` | 保留 MMDLoader / MMDAnimationHelper / MMDPhysics / 补丁；改为本地 `phainon-asset://localhost/bundled/vendor/ammo.wasm.wasm` 加载 |
| `web/src/lib/mmd/*` (`mmd-loader`, `motion-driver`, `motion-state-machine`, `expression-driver`, `lipsync`, `motion-cache`, `memory-monitor`) | `desktop/src/windows/stage-3d/model/` + `desktop/src/windows/stage-3d/scene/` | 剥离 Next.js 路径与白厄/洛天依硬编码；改为读取 `CharacterBundle` 的 `rig.json` 与 `motion-manifest.json` |
| `web/src/lib/interaction/RaycastManager.ts` + `TouchInteractionProvider.tsx` | `desktop/src/windows/stage-3d/scene/` + `desktop/src/windows/stage-3d/easel/` | 命中与触摸在 `scene/touch.ts`，画架浮层和伙伴窗接入共享事件总线，上报 `interaction.3d.touch`（head/face/eyes/hand/shoulder/body × tap/double_tap/long_press/drag） |
| `web/src/components/Viewport3D.tsx` + `MMDCharacter.tsx` + `TouchFeedback.tsx` | `desktop/src/windows/stage-3d/scene/` | 去 `"use client"` 与 Next.js Store；实现基于 BoundingBox 的通用 PMX 自动取景；支持窗口活跃态渲染挂起 |
| `web/src/components/wardrobe/*` | `desktop/src/windows/stage-3d/easel/` | 由 `Wardrobe.tsx` 与 `outfit-preview.worker.ts` 对接 `CharacterBundle` 的多服装列表，支持换装即时热切换与缓存回收 |

### 3.2 新增白厄专属 3D 舞台能力
- **画架舞台与伙伴窗**：舞台模块挂在主窗画架上，悬停出现服装、光线与「请他到桌面上」浮层；弹出时主窗先释放渲染器，再由 `stage-3d` 伙伴窗加载同一模块，屏幕上同时只有一个 3D 白厄。
- **两套时间线光线与外光背景**：`elysiae_noon`（3.4 前正午麦田）、`dawncloud_blaze`（3.4 后黎明云崖）与省电的 `minimal_eco`；背景层做笔触滤波，角色保持卡通着色与描边。
- **语音与具身互动闭环**：胸像、半身、全身三种取景；语音状态由前端从 `voice.*` 与 `character.delta` 推出；`visual.3d.lip_sync` 能量驱动口型；`embodiment` 的情绪、视线与 `motion_tag` 按角色动作清单播放；触摸 6 个部位先播放本地反馈，再上报 `interaction.3d.touch` 由白厄自己回应，台词写在信纸上。
- **渲染与隔离**：空闲 30fps、互动 60fps、非活跃时暂停、10 分钟后释放；PMX 解析放进 Worker；错误边界与上下文丢失时画架回到静息官图并写出原始错误。
- **内置白厄资产规范化**：整理白厄默认 PMX/VMD 动作清单与本地场景配置为 `config/characters/phainon/` 模板（大体积模型二进制放本地开发资源目录或发布资产包，不污损 Git 历史）。

### 验收门禁
- 画架从静息官图覆笔转到 3D 白厄：两套光线加载流畅、注视跟随鼠标、单击/双击/长按 6 个部位均触发本地反馈与白厄的真实回应、口型同步准确；弹出伙伴窗再收回后状态连续；
- 切换到 Phase 2 导入的自建角色 + 第三方 PMX：无报错加载、自动取景正确、触摸与换装正常工作；
- 内存监控验证：连续换装 5 次后 WebGL Geometry/Texture 正确释放，无显存泄漏。

---

Phase 3 原生验收：[实拍与测量记录](../../desktop/.artifacts/phase3/summary.md)。两套白厄默认显示全身，卡厄斯兰那使用 normal 模型。画架被遮挡十分钟后收到资源释放回执，关闭遮挡后重新载入。语音用 Windows 声卡播放真实 PCM 验证；未配置在线 TTS，未测量在线播报到画面闭口的延迟。

## Phase 4：并肩像素工坊（画架内嵌）

Phase 4 已在 Tauri 主窗通过真实 DSH 验收。十种机械状态均已实测，授权、铜枭悬停和失败工具记录可从画架直接操作。视口截图与性能数据见[麦田小屋实机记录](../../desktop/.artifacts/phase4/summary.md)。

主窗画架共用官图、3D 和麦田小屋三个视图。委派开始时可自动切入麦田小屋，收尾后回到 3D，也可从画签手动往返。像素工坊绘制首帧前等待主窗 3D 释放，或等待桌面伙伴确认停帧；细节纸遮挡和窗口最小化时停止当前舞台的连续绘制。

> **目标**：用 **PixiJS v8** 在主窗画架上打造哀丽秘榭的 **「麦田小屋」**，白厄在屋里生活、在传信石板前回信，与左侧信纸同步演出真实执行事件，让用户在同一段对话里看着白厄和古代机械把事情做完；设计依据见 [像素工坊「麦田小屋」](../design/pixel-workshop-wheat-cottage.md)。

### 核心任务
1. **像素工坊引擎搭建 (`desktop/src/windows/stage-pixel/`)**：
   - 引入 `pixi.js`、`pixi-filters` 与 `easystarjs`，按设计稿第五节搭建整数倍放大、相机跟随、调色查找表与按脚下 y 排序的分层场景（窗景 → 房间底图 → 光束光斑 → 角色层 → 前景 → 延伸带），场景内不放文字；
   - 实现演出分层导演、生活日程、石板读信回信与站位寻路。
2. **像素资产与导入角色回退规则 (`assets/pixel-room/`)**：
   - 按设计稿第六节用生图模型生成并量化房间、古代机械、石板、铜枭、奇美拉与白厄小人素材，处理脚本放在 `scripts/pixel_assets/`，生成记录写入 `assets/pixel-room/sources.json`；
   - **非白厄动态像素素材与固定助手规则**：除白厄外，其他酒馆角色的各种动态像素素材需由用户自行提供；若用户未提供，像素工坊默认直接使用白厄的像素素材（不再另造通用染色模板）。无论用户绑定何种酒馆角色，像素工坊与底层协作对接的编程助手始终固定为「神秘的古代机械」，不可更换。
3. **事件驱动演出器与快捷交互**：
   - 严格订阅 `event-and-visual-contract.md` 定义的十种 `pixel_state` 与空闲生活彩蛋调度；场景内不放文字，摘要、文件名与命令通过悬停提示显示；
   - DSH `subagent.spawned` 时从浑天环飞出 1–3 只铜枭停在横梁上干活；
   - 实现**双向快捷交互**：
     - 点击高举日轮感叹号审批牌的古代机械 → 信纸滚到对应授权笺并聚焦「允许这一次」；
     - 点击冒烟告警的古代机械 → 打开细节纸里对应的原始错误；
     - 点击传信石板 → 聚焦输入框。

4. **主工作台动态头像与轻像素微件落地**：
   - **气泡左侧动态情绪头像**：按 [画架信笺主窗口设计稿](../design/easel-letters-main-window.md)第十一节，接入每条角色回复持久化的 `embodiment`，七种情绪各取官图裁切并做半径 2px 笔触重画；只有最新一条头像呼吸；导入角色未提供分情绪头像包时显示角色卡静态头像。
   - **聊天输入框右上角工作态动画小宠物（7 状态 9 枚 GIF 资产包）**：默认资产包已落位至 `assets/characters/phainon/pixel/composer_pet/`（含 `manifest.json` 与 9 枚透明底 GIF），用 WebCodecs `ImageDecoder` 逐帧画到 canvas（不在外部叠画文字或图标气泡，沿用 GIF 原生自带的 `Zz`/太阳纹笔记本/`!`/星芒/爱心演出），按 `manifest.json` 的 `union_bbox` 让脚底站在输入台上沿右端，停靠与状态细则见 [画架信笺主窗口设计稿](../design/easel-letters-main-window.md)第十节，按以下 7 种状态消费现有事件与本地互动：
     - `sleep`（`sleep.gif`）：睡觉，休眠或 Sidecar 未连接时播放（点击弹出连接错误原文小纸片）；
     - `idle`（`idle_1.gif` / `idle_2.gif` / `idle_3.gif`）：待机，已连接且处于 `IDLE`、`DISCUSSING` 或 `VERDICT_SPEAKING` 时每枚播 3–5 轮随机切换；
     - `busy`（`busy.gif`）：工作，编程助手 / 桌面版 DSH 正在执行任务（`DELEGATING` / `READING` / `CODING` / `RUNNING_CMD`）；
     - `attention`（`attention.gif`）：警觉，命中高危操作等待用户授权（`WAITING_APPROVAL` 或未处理的 `workspace.permission.required`），点击滚到授权笺并聚焦「允许这一次」；
     - `celebrate`（`celebrate.gif`）：庆祝，回合完成（`CELEBRATE`）或达成 Token 消耗里程碑；
     - `dizzy`（`dizzy.gif`）：眩晕，摇晃主窗/设备（播 3 轮冷却 4 秒）或执行失败告警（`ERROR_ALERT` 循环，点击打开对应失败笺原始错误）；
     - `heart`（`heart.gif`）：示爱，本窗口 3 秒内点击「允许这一次」或本地轻点互动触发。
     导入角色如未在 `pixel/composer_pet/` 提供自定义宠物包，默认回退沿用该内置白厄宠物 GIF 包。

### 验收门禁
- 运行一个包含“空闲彩蛋 → 读文件 → 改代码 → 派生子代理 → 触发高危审批 → 执行测试 → 成功/故意报错”的真实编码任务；
- 「麦田小屋」像素工坊与主窗输入框右上角像素小宠物 100% 同步展示全部工作状态跃迁，无卡死、无虚假庆祝（失败时必须冒烟告警），点击审批牌或小宠物可真实放行、阻断或定位错误；角色回复气泡左侧动态头像随不同回复情绪经笔刷遮罩切换对应肖像与视线偏移且长对话无掉帧。

---

## Phase 5：本地离线语音扩展、舞台显存优化与手机远程闭环（预计 2–3 天）

> **目标**：在 Phase 1 已提前跑通的 DSH 无工具订阅对白桥（`dsh_bridge.py`）与 DashScope 语音主链路基础上，补齐离线语音需求、舞台 GPU 省电策略与手机远程全链路。
>
> **验收状态：已按 LAN 范围结项。** 舞台十轮切换、纯订阅和本地语音已通过实测。原生 PC 与 390 × 844 浏览器经 LAN 完成配对、对话、语音、真实审批与设备吊销。本机 HTTPS 麦克风也验证到真实订阅回信。Cloudflare Quick Tunnel 接入保留；官方开通接口实测返回 HTTP 429（错误 1015），公网配对未验收。实体手机的摇晃传感器未实测。

### 核心任务
1. **DSH 订阅聊天桥收尾与设置接入**（核心转发链路已在 Phase 1 完成）：
   - 核验长上下文、语音低延迟与错误透传稳定性，确保无标准 API Key 时和白厄聊天的全流程顺畅可用。
2. **可选本地离线语音 Provider**：
   - 移植 `anima-companion` 的 SenseVoice ASR 与 GPT-SoVITS TTS 适配逻辑至 `src/phainon_agent/voice/local_providers.py`，与默认 DashScope 链路通过统一端口热切换。
3. **舞台联动与 GPU 省电策略打磨**：
   - 原生 WebView2 连续切换十轮，非活跃舞台零绘制；回到 3D 的第十轮 JS 堆为首轮的 106.31%，Three.js 始终为 3 个几何体和 12 张纹理。工坊工作期间，桌面伙伴默认停帧；打开对应设置后实测约 20 FPS。
4. **手机远程 LAN 回归**：
   - 390 × 844 浏览器经 LAN 实测配对、语音和远程审批。原生 PC 从 3D 切到工坊等待授权，手机允许一次后实际修改文件；两端显示同一份 Diff 和裁决，PC 随后返回 3D。手机顶部仅显示鉴权下发的静息官图，设备吊销时立即返回配对页。

### 验收门禁
- 仅配置桌面版 DSH 订阅账号（清空标准 API Key）时，和白厄的文字与语音对话流畅可用；
- 连续进行 10 次 3D 白厄与像素工坊之间的切换，舞台状态无漂移；JS 堆、Three.js 几何体与纹理计数均在首轮的 110% 以内。

---

## Phase 6：安全模式、合规检查、Windows 安装包、Android 远程端与官网

> **发版状态**：Windows x64 NSIS 安装包与 Android 远程端均为 **0.1.2**（Windows 安装包对应提交 `ec04fc0`，见[变更记录](../../CHANGELOG.md)）。隔离安装已验证百炼语音配置、内置白厄样本复刻、试听及重启后的配置保留。Windows 安装包的提交、校验和与隔离安装结果随本地发版记录保存；Android APK 的版本与 SHA-256 见[安装说明](../../README.md#安装与首次运行)；官网已发布同一版本的下载入口。

- [Sidecar 构建](../../scripts/build-sidecar.ps1)冻结运行依赖、角色资源、DSH 桥接与 Silero VAD。安装版宿主直接启动内置程序；双时间线官图、头像原图、内置服装与动作和像素工坊、奇美拉、Ammo.js、手机页面一并安装。原始大素材在本地暂存，独立于 Git。
- [Android 远程端](../../android/README.md)复用同一手机页面并单独构建 APK；配对、回信、语音与远程审批仍由 PC 端 Sidecar 处理，密钥和执行不离开电脑。
- [DSH 桥接检查](../../scripts/prepare-dsh-bundle.ps1)按清单核对精确包版本与文件校验值。执行复用兼容的桌面版 DSH；标准 API 是模型连接的保底路径。安装包不附带 DSH 二进制或第三方订阅插件，订阅适配独立于服务商官方 API。
- 首次运行直接打开画架信笺，准备卡连到项目目录和各项设置。可用[隔离启动脚本](../../scripts/tauri-with-first-run-reset.ps1)检查空数据目录。Sidecar 或主窗启动失败时，安全模式提供脱敏日志、备份并重置应用数据库、打开日志目录与重启；舞台渲染错误仍就地切回静画。
- [发版脚本](../../scripts/release.ps1)验证版本、全量测试、合规资源和干净的本地提交，再构建 Windows x64 NSIS 安装包。脚本自动把可双击的安装包放到 `desktop/src-tauri/target/phase6-medium/`，交付时使用发布清单的 `deliveryPath`。[代码许可](../../LICENSE)和[第三方声明](../../THIRD_PARTY_NOTICES.md)随包提供。
- [官网](../../site/)独立构建并部署到 GitHub Pages，展示与安装包一致的版本、Windows 与 Android 下载链接和功能说明。

### 验收门禁

Windows 安装包在隔离安装和隔离数据目录下验证首次运行、损坏数据库恢复、真实模型对话与委派审批、LAN 手机配对、关闭进程和卸载；Android APK 验证扫码配对、回信、语音与远程审批；官网执行 `npm --prefix site run build` 并核对 Windows、Android 下载链接。

---

## 风险登记表与预案

| 风险 | 概率 | 影响 | 确定性应对方案 |
| :--- | :---: | :---: | :--- |
| 桌面版 DSH 升级导致 SDK 协议或 Profile 加载破坏性变更 | 高 | 高 | Phase 0 已加入版本握手检查；DSH 执行由 `drivers/execution/` 和 `runtimes/dsh/` 负责，`dsh_sdk.py` 保留 `DshSdkDriver` 导入入口。不兼容时直接报出版本差异。角色对话可选标准 API，编程执行需要本机兼容的桌面版 DSH。 |
| `dsh-chatgpt-subscription` 部分非公开订阅线路被上游封禁或失效 | 高 | 中 | 外部按需加载且各线路彼此隔离，单条失效不影响主程序与其他线路；标准官方 API 线路（DeepSeek / OpenAI / Anthropic / Gemini / 中转）随时保底。 |
| 第三方导入 PMX 骨骼命名混乱、贴图路径编码（Shift-JIS/GBK）乱码导致渲染失败 | 中 | 中 | `mmd-loader` 内置路径编码兼容、标准骨骼别名表与缺骨骼安全降级，加载失败按 Let It Fail 给出明确缺失文件清单而非黑屏。 |
| 3D 与像素两套舞台同时高帧率渲染导致集显本风扇狂转或 WebView 崩溃 | 中 | 高 | 3D 与像素工坊两套舞台默认单活跃互斥，暂停未显示舞台的渲染循环，非活跃 10 分钟释放资源，并提供「只看画」与省电开关。 |
| 大体积 MMD / 音频 / 本地权重误提交污染 Git 仓库 | 中 | 中 | `.gitignore` 已预置屏蔽规则，`AGENTS.md` 严禁 `git add -A`，所有大二进制通过外部资源目录或打包脚本管理。 |
