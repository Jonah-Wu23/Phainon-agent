# Phainon Agent 完整执行计划（Execution Plan）

本计划覆盖从 **Phase 0 关键假设实机验证** 到 **Phase 6 Windows 安装包交付** 的全生命周期。每个阶段均锁定唯一目标、源码迁移映射、明确产出物与**不可绕过的真实联调验收门禁**。

---

## 全局阶段总览

| 阶段 | 代号 | 核心目标 | 解锁前提 |
| :--- | :--- | :--- | :--- |
| **Phase 0** | 关键假设验证（Spike） | ✅ **已实机验收通过**（桌面 DSH `0.2.2-rc.3` + 订阅插件 `0.80.4` + SDK 握手 `0.0.1` + 真实工具/子代理/审批闭环） | 仓库初始化完成 |
| **Phase 1** | 底座净化、白厄人格内核与 DSH SDK 换心 | ✅ **已实机验收通过**（主窗三套白厄原生主题 + 双时间线与原声办事语感 + SQLite 长期记忆与关键词世界书 + 桌面 DSH 四档权限/`/steer`/`followup`/`/cancel` + 目录授权卡片重放；并已提前拉通 DSH 无工具订阅对白桥与本地 PTT/VAD/DashScope 语音） | Phase 0 Spike 通过 |
| **Phase 2** | 统一角色包、双通道配置中心与多窗口底座 | 落地统一 `CharacterBundle`（解除硬编码白厄，让任意导入酒馆卡进会话与换色）、双通道「标准 API + 桌面版 DSH 订阅中心」与语音设置 UI、Tauri 多窗口控制与 `phainon-asset://` 协议（当前暂缓，待用户下令启动） | Phase 1 真机验收通过 |
| **Phase 3** | 聊天模式 3D 视觉窗 (`stage-3d`) | 抽离 Anima Three.js/R3F MMD 引擎进无边框独立窗，打通三大光影预设、通用 PMX 自动取景、触摸/注视/口型与换装（可用 `git worktree` 与 Phase 4 并行） | Phase 2 角色资产协议就绪 |
| **Phase 4** | 协作模式像素工坊 (`stage-pixel`) | 构建 PixiJS「奥赫玛阳光工坊」像素室，实现白厄与古代机械状态演出、生活彩蛋（麦穗/吉他/鉴宝）、子代理分身与审批举牌（可用 `git worktree` 与 Phase 3 并行） | Phase 2 多窗口与资产协议就绪 |
| **Phase 5** | 本地离线语音扩展、双窗省电与手机远程闭环 | 补齐可选本地 SenseVoice/GPT-SoVITS、聊天/协作双窗显存互斥优化与手机远程 Cloudflare Tunnel 全链路回归（DSH 无工具订阅聊天桥与 DashScope 主语音已在 Phase 1 提前完成） | Phase 3 & Phase 4 贯通 |
| **Phase 6** | 稳定化、安全模式、合规收口与打包发布 | 端到端实网回归、首次运行数据重置、桌面端崩溃安全模式弹窗、发版脚本硬校验、DSH 版本锁定与 NSIS Windows 安装包 | Phase 5 全部验收通过 |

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
   - 基于 Phase 0 验证协议实现完整 `DshSdkDriver`；支持 `desktop_reuse`（含 `PHAINON_DSH_EXE` 持久化路径）与 `bundled` 双模式；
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

## Phase 2：白厄前端视觉重塑、统一角色包与模型/订阅中心（预计 4–5 天）

> **目标**：按 [frontend-phainon-identity.md](../design/frontend-phainon-identity.md) 将传统主工作台彻底升级为具备白厄专属视觉辨识度的桌面端，并打通统一角色包与「标准 API + 桌面版 DSH 订阅中心」模型配置界面。

### 核心任务
1. **白厄专属前端设计系统与主壳改造 (`desktop/src/shared/theme/` & `desktop/src/windows/main/`)**：
   - 重写 `tokens.css`，落地三套原生白厄主题令牌：**「圣城晴昼 · 奥赫玛」（浅色默认）**、**「永夜逐火 · 黎明云崖」（深色默认）**、**「炽阳破晓 · 卡厄斯兰那」（深色高能可选）**，同步实现自定义导入角色卡的动态语义色覆盖层；
   - 实现核心 SVG 视觉母题组件：**黎明太阳光轮（品牌徽记 / 旋转加载器 / 审批印章）**、**奥赫玛极细 `1px` 回纹与金线分割**、**哀丽秘榭麦穗水印**；
   - 重构顶栏（TopBar）为「角色身份与时间线胶囊 + 陪伴聊天/并肩协作模式切换 + `stage-3d`/`stage-pixel` 独立视觉窗一键唤出开关 + 主题与语音胶囊」；
   - 重构空白新会话欢迎页（「哀丽秘榭与奥赫玛的一隅」）、白厄蓝金微光气泡（纯口语 + 单句重播 + 记忆溯源角标 + 气泡左侧动态情绪头像挂载位）、底部输入框右上角工作态动画小宠物挂载位（接入 7 状态 9 枚 GIF 包）、古代机械青铜金工作台标头、四档权限切换器（含 `auto [EXP]` 风险弹窗）与日轮印章审批条。
2. **`CharacterBundle` 导入导出与工作室升级**：
   - 角色库首页置顶「白厄」专属横幅卡（内置切换 `3.4 前常态` / `3.6 顶点态`、直达 3D 换装与音色管理）；下方网格展示用户自建与导入角色；
   - 创作工作室新增 **「3D 外观与动作」** 与 **「像素形象」** 标签页：支持导入 PMX 目录/压缩包（贴图校验 + 自动生成 `rig.json` 骨骼映射与缩略图）、多套服装管理、角色分情绪动态头像包（导入角色未提供时回退角色卡静态头像），以及用户自备的动态像素素材导入（覆盖像素工坊小人与输入框右上角工作态小宠物，未提供时默认沿用白厄/内置像素素材）；所有角色统一固定对接「神秘的古代机械」；
   - 酒馆卡 v2/v3 PNG/JSON 双向导入导出 100% 无损保留第三方未知扩展。
3. **双通道模型与订阅中心 UI (`desktop/src/windows/main/settings/models/`)**：
   - **通道 1：标准 API / 本地模型**（DeepSeek / OpenAI / Anthropic / Gemini / OpenRouter / Ollama），支持“角色对话模型”与“编程执行模型”独立或共用绑定。
   - **通道 2：桌面版 DSH 订阅中心（Subscription Hub）**，展示本机桌面版 DSH 探测与路径设置（支持便携目录）、已加载的 `dsh-chatgpt-subscription` 15 条订阅线路与可用模型列表；未安装或使用 `bundled` 模式时提供一键安装/打开受保护本地配置页入口，并对每条线路明确区分官方 API 与第三方订阅协议风险等级。

### 验收门禁
- 视觉验收：三套白厄原生主题在浅/深色下对比度与代码/Diff 可读性达标，无通用冷灰 SaaS 违和感；切换自定义导入角色时主题平滑切色不冲突；
- 导入一张全新的第三方酒馆 v3 PNG 卡 + 一个任意第三方 PMX 模型文件夹 → 持久化后重启应用无丢失 → 重新导出 PNG 卡字段校验 100% 无损；
- 在 UI 中切换标准 API 与桌面版 DSH 订阅线路均可成功触发连通性测试并正常发消息。

---

## Phase 3：聊天模式 3D 视觉窗 `stage-3d`（预计 4–6 天）

> **目标**：将 `E:\AI\二次元情感陪伴助手` 的 3D MMD 互动体验无损移植并重构为通用、去 Next.js 化、符合白厄官图光影质感且支持任意导入 PMX 的 Tauri 无边框独立窗口。

### 3.1 源码迁移与去耦合映射（来自 `E:\AI\二次元情感陪伴助手`）
| 源路径 (`二次元情感陪伴助手`) | 目标路径 (`Phainon agent`) | 重构要点 |
| :--- | :--- | :--- |
| `web/src/lib/vendor/mmd/*` + `assets/vendor/ammo.wasm.*` | `desktop/src/windows/stage-3d/vendor/mmd/` + `assets/vendor/` | 保留 MMDLoader / MMDAnimationHelper / MMDPhysics / 补丁；改为本地 `phainon-asset://` 加载 `ammo.wasm` |
| `web/src/lib/mmd/*` (`mmd-loader`, `motion-driver`, `motion-state-machine`, `expression-driver`, `lipsync`, `motion-cache`, `memory-monitor`) | `desktop/src/windows/stage-3d/engine/` | 剥离 Next.js 路径与白厄/洛天依硬编码；改为读取 `CharacterBundle` 的 `rig.json` 与 `motion-manifest.json` |
| `web/src/lib/interaction/RaycastManager.ts` + `TouchInteractionProvider.tsx` | `desktop/src/windows/stage-3d/interaction/` | 接入共享事件总线，上报 `interaction.3d.touch`（head/face/eyes/hand/shoulder/body × tap/double_tap/long_press/drag） |
| `web/src/components/Viewport3D.tsx` + `MMDCharacter.tsx` + `TouchFeedback.tsx` | `desktop/src/windows/stage-3d/scene/` | 去 `"use client"` 与 Next.js Store；实现基于 BoundingBox 的通用 PMX 自动取景；支持窗口活跃态渲染挂起 |
| `web/src/components/wardrobe/*` | `desktop/src/windows/stage-3d/wardrobe/` | 对接 `CharacterBundle` 的多服装列表，支持换装即时热切换与缓存回收 |

### 3.2 新增白厄专属 3D 舞台能力
- **无边框沉浸窗口壳 + 日轮磨砂浮层 HUD**：鼠标移入才渐显置顶 Pin、光照预设切换、换装抽屉与收起控制，默认 100% 展示角色本体。
- **三大白厄光影预设**：
  - `elysiae_afternoon`（默认）：哀丽秘榭午后暖金斜阳 + 柔和浮尘；
  - `okhema_morning`：奥赫玛白石晨光 + 晴空天蓝补光；
  - `minimal_eco`：纯净渐变背景，关闭 Bloom/DoF 后处理，核显低功耗流畅运行。
- **语音与具身互动闭环**：底部悬浮极简 PTT/VAD 声波环与同步台词字幕条；触摸 6 个部位触发即兴动作与白厄纯口语回应，TTS 能量实时驱动口型 Morph。
- **内置白厄资产规范化**：整理白厄默认 PMX/VMD 动作清单与本地场景配置为 `config/characters/phainon/` 模板（大体积模型二进制放本地开发资源目录或发布资产包，不污损 Git 历史）。

### 验收门禁
- 聊天模式下独立打开 `stage-3d`：白厄在三种光影预设下加载流畅、注视跟随鼠标、单击/双击/长按 6 个部位均触发动作反馈与真实语音回复、口型同步准确；
- 切换到 Phase 2 导入的自建角色 + 第三方 PMX：无报错加载、自动取景正确、触摸与换装正常工作；
- 内存监控验证：连续换装 5 次后 WebGL Geometry/Texture 正确释放，无显存泄漏。

---

## Phase 4：协作模式像素工坊 `stage-pixel`（可与 Phase 3 并行，预计 4–5 天）

> **目标**：用 **PixiJS v8** 打造极具白厄生活烟火气与辨识度的 **「奥赫玛阳光工坊」** 2D 像素小人协作窗，将枯燥的 Coding Agent 执行流转化为鲜活、有情绪、且 100% 忠实于真实事件的视觉演出。

### 核心任务
1. **像素工坊引擎搭建 (`desktop/src/windows/stage-pixel/`)**：
   - 引入 `pixi.js`（启用 `scaleMode: 'nearest'` 保持像素锐利边缘）；
   - 构建分层场景：古希腊拱窗昼夜天色背景层（随本地时间在晨曦/晴昼/暮金/星夜流转）→ 家具与白厄生活摆件层（哀丽秘榭金色麦穗花瓶、木吉他、西塔罗斯“纯新”古玩赝品架、剑架、奥赫玛档案书架、青铜星盘终端工作台、充电基座）→ 角色与子代理 Sprite 层 → 气泡/粒子/日轮审批举牌 UI 层。
2. **像素资产与导入角色回退规则 (`assets/pixel-room/`)**：
   - 制作/接入内置白厄像素小人 Sprite Sheet（含待机、行走、说话、递卷轴、开心、担忧，以及 3 个生活彩蛋帧：轻拨吉他、放大镜鉴宝、望窗外麦穗）与「神秘的古代机械」像素 Sprite Sheet（待机、行走、书架查文件、敲代码、终端齿轮运转、举日轮审批牌、成功对勾、故障冒烟）；
   - **非白厄动态像素素材与固定助手规则**：除白厄外，其他酒馆角色的各种动态像素素材需由用户自行提供；若用户未提供，像素工坊默认直接使用白厄的像素素材（不再另造通用染色模板）。无论用户绑定何种酒馆角色，像素工坊与底层协作对接的编程助手始终固定为「神秘的古代机械」，不可更换。
3. **事件驱动演出器与快捷交互**：
   - 严格订阅 `event-and-visual-contract.md` 定义的 9 种 `pixel_state` 与空闲生活彩蛋调度；
   - 实现点位寻路（书桌 ↔ 书架 ↔ 青铜终端 ↔ 审批位）；DSH `subagent.spawned` 时在右侧工作垫召唤 1–3 个迷你机械小分身并行干活；
   - 实现**双向快捷交互**：
     - 点击高举日轮感叹号审批牌的古代机械 → 立即弹出像素房快捷审批浮层（单次允许 / 拒绝 / 取消）并同步主窗审批条；
     - 点击冒烟告警的古代机械或终端屏 → 立即聚焦主窗对应工具卡片与真实终端报错。

4. **主工作台动态头像与轻像素微件落地**：
   - **气泡左侧动态情绪头像**：接入每条角色回复持久化的 `embodiment.emotion` 与 `motion_tag`，按情绪展示不同神态与微动作（动态头像而非像素小人）；仅最新回复/悬停/朗读中循环播放，更早历史定格在对应情绪关键帧；导入角色未提供分情绪动态头像包时回退显示角色卡静态头像。
   - **聊天输入框右上角工作态动画小宠物（7 状态 9 枚 GIF 资产包）**：默认资产包已落位至 `assets/characters/phainon/pixel/composer_pet/`（含 `manifest.json` 与 9 枚透明底 GIF），直接以轻量 `<img>` 渲染（不引入主窗 WebGL，也不在外部硬编码叠画文字/图标气泡，沿用 GIF 原生自带的 `Zz`/太阳纹笔记本/`!`/星芒/爱心演出），按 `manifest.json` 的 `bottom_pad_ratio` 对齐脚底稳立于最顶层停靠条顶边右上角，按以下 7 种状态消费现有事件与本地互动：
     - `sleep`（`sleep.gif`）：睡觉，休眠或 Sidecar 未连接时播放；
     - `idle`（`idle_1.gif` / `idle_2.gif` / `idle_3.gif`）：待机，已连接且无执行任务时多套随机轮播；
     - `busy`（`busy.gif`）：工作，编程助手 / 桌面版 DSH 正在执行任务（`DELEGATING` / `READING` / `CODING` / `RUNNING_CMD`）；
     - `attention`（`attention.gif`）：警觉，命中高危操作等待用户授权（`WAITING_APPROVAL`），点击直达审批条；
     - `celebrate`（`celebrate.gif`）：庆祝，回合完成（`CELEBRATE`）或达成 Token 消耗里程碑；
     - `dizzy`（`dizzy.gif`）：眩晕，互动摇晃小宠物或执行失败告警（`ERROR_ALERT`，点击定位错误卡片）；
     - `heart`（`heart.gif`）：示爱，用户快速批准授权或本地轻点互动触发。
     导入角色如未在 `pixel/composer_pet/` 提供自定义宠物包，默认回退沿用该内置白厄宠物 GIF 包。

### 验收门禁
- 在协作模式下运行一个包含“空闲彩蛋 → 读文件 → 改代码 → 派生子代理 → 触发高危审批 → 执行测试 → 成功/故意报错”的真实编码任务；
- 「奥赫玛阳光工坊」与主窗输入框右上角像素小宠物 100% 同步展示全部工作状态跃迁，无卡死、无虚假庆祝（失败时必须冒烟告警），点击审批牌或小宠物可真实放行、阻断或定位错误；角色回复气泡左侧动态头像随不同回复情绪切换对应动作且长对话无掉帧。

---

## Phase 5：本地离线语音扩展、双窗显存优化与手机远程闭环（预计 2–3 天）

> **目标**：在 Phase 1 已提前跑通的 DSH 无工具订阅对白桥（`dsh_bridge.py`）与 DashScope 语音主链路基础上，补齐离线语音需求、双窗 GPU 省电策略与手机远程全链路。

### 核心任务
1. **DSH 订阅聊天桥收尾与设置接入**（核心转发链路已在 Phase 1 完成）：
   - 核验长上下文、语音低延迟与错误透传稳定性，确保无标准 API Key 时聊天模式全流程顺畅可用。
2. **可选本地离线语音 Provider**：
   - 移植 `anima-companion` 的 SenseVoice ASR 与 GPT-SoVITS TTS 适配逻辑至 `src/phainon_agent/voice/local_providers.py`，与默认 DashScope 链路通过统一端口热切换。
3. **模式联动与 GPU 省电策略打磨**：
   - 主窗一键切换 `聊天模式 ↔ 协作模式` 时，自动协同拉起/聚焦对应视觉窗并挂起另一视觉窗渲染循环；由 AI 采集核显占用指标验证显著回落。
4. **手机远程完整回归**：
   - 验证手机经 Cloudflare Quick Tunnel 发起语音对话、查看协作进度、远程点击审批时，PC 端的 `stage-3d` 或 `stage-pixel` 同步演出对应状态。

### 验收门禁
- 仅配置桌面版 DSH 订阅账号（清空标准 API Key）时，白厄聊天模式文字与语音对话流畅可用；
- 连续进行 10 次聊天↔协作模式切换，双视觉窗同步无漂移、无内存/显存持续上涨。

---

## Phase 6：稳定化、安全模式、合规检查与 Windows 安装包发布（预计 2–3 天）

> **目标**：完成真机首次运行闭环、发版硬校验、桌面端崩溃安全模式与合规声明，产出可直接分发的 Windows x64 安装包。

### 核心任务
1. **打包、发版硬校验与资源装配 (`scripts/`)**：
   - `scripts/build-sidecar.ps1`：使用 PyInstaller 打包 Python Sidecar（含 Silero VAD ONNX）；
   - `scripts/prepare-dsh-bundle.ps1`：按 `runtimes/dsh/manifest.json` 锁定版本准备兜底的无头 DSH Runtime（不含未授权第三方逆向插件源码，由用户运行期按需安装）；
   - `scripts/tauri-with-first-run-reset.ps1`：沿用 HSR 最佳实践，每次打包验收前彻底清理 `%LOCALAPPDATA%\PhainonAgent` 与 WebView 存储，确保全新用户首次启动引导完整可测；
   - **程序化发版硬限制**：打包脚本强制校验本地全量测试通过、版本号与更新日志已同步更新，未满足则直接拦截构建，并保留上一版发布配置支持快速回滚。
2. **桌面端启动安全模式（Safe Mode）**：
   - 当 Sidecar 启动失败、本地配置损坏或 WebGL 初始化异常时，Tauri 宿主自动退回零外部依赖的极简安全模式恢复弹窗（提供查看崩溃日志、一键重置配置、跳转下载新版入口），避免用户陷入白屏死局。
3. **全量真机回归与 Playwright E2E**：
   - 首次启动引导（项目绑定 + 模型/桌面版 DSH 自动探测 + 语音配置）→ 聊天 3D 触摸语音 → 协作像素房真实编程与审批 → 导入自定义酒馆卡+MMD → 手机扫码配对。
4. **版权与合规终审**：
   - 补全 `LICENSE`（Apache-2.0）、`THIRD_PARTY_NOTICES.md`（逐项列明 HSR、Anima、Three.js MMD、PixiJS、Ammo.js、DeepSeek Harness、模型/动作原作者与 HoYoverse 非商用同人声明）。
   - 核查代码与打包产物中零硬编码密钥、零日志泄露 API Key、第三方订阅通道均有明确风险标识。

### 验收门禁
- 在干净 Windows 环境下安装生成的 NSIS `.exe` 安装包，无开发者工具依赖即可完成上述全流程真机验收。

---

## 风险登记表与预案

| 风险 | 概率 | 影响 | 确定性应对方案 |
| :--- | :---: | :---: | :--- |
| 桌面版 DSH 升级导致 SDK 协议或 Profile 加载破坏性变更 | 高 | 高 | Phase 0 已加入版本握手检查；DSH 执行由 `drivers/execution/` 和 `runtimes/dsh/` 负责，`dsh_sdk.py` 保留 `DshSdkDriver` 导入入口。不兼容时直接报错，内置锁定版 `bundled` 仍在规划。 |
| `dsh-chatgpt-subscription` 部分非公开订阅线路被上游封禁或失效 | 高 | 中 | 外部按需加载且各线路彼此隔离，单条失效不影响主程序与其他线路；标准官方 API 线路（DeepSeek / OpenAI / Anthropic / Gemini / 中转）随时保底。 |
| 第三方导入 PMX 骨骼命名混乱、贴图路径编码（Shift-JIS/GBK）乱码导致渲染失败 | 中 | 中 | `mmd-loader` 内置路径编码兼容、标准骨骼别名表与缺骨骼安全降级，加载失败按 Let It Fail 给出明确缺失文件清单而非黑屏。 |
| 双 WebGL 窗口同时高帧率渲染导致集显本风扇狂转或 WebView 崩溃 | 中 | 高 | 默认按模式互斥挂起未激活视觉窗渲染循环，并提供“省电/降动画”开关。 |
| 大体积 MMD / 音频 / 本地权重误提交污染 Git 仓库 | 中 | 中 | `.gitignore` 已预置屏蔽规则，`AGENTS.md` 严禁 `git add -A`，所有大二进制通过外部资源目录或打包脚本管理。 |
