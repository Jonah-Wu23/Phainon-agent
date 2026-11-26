# 统一事件总线、驱动接口与视觉状态机契约

本契约是连接 **Python Sidecar**、**双驱动执行层（DSH SDK / ACP）**、**聊天 3D 窗 (`stage-3d`)** 与 **协作像素窗 (`stage-pixel`)** 的唯一边界规范。顶层契约一旦冻结，所有跨模块开发均以此为准。

---

## 一、核心端口契约（Python 侧）

### 1. `ExecutionDriver`（编程执行大脑统一端口）
演进自 `HSR Partner Harness` 的 `CodingEngine`，`DshSdkDriver` 与 `AcpDriver` 必须实现完全一致的异步接口与事件语义；**权限模型全面对齐桌面版 DSH 原生四档（`PermissionPreset`）**：

```python
PermissionPreset = Literal[
    "read-only",           # 只读：sandbox=read-only, approval=ask
    "workspace-write",     # 工作区可写（默认）：sandbox=workspace-write, approval=ask
    "danger-full-access",  # 完全访问：sandbox=danger-full-access, approval=never
    "auto",                # 自动审查 [EXP]：sandbox=danger-full-access, approval=ask，由 @deepseek-ai/dsh-experimental-auto-review 逐调用审查，被拒或高风险回落原生 approval/request
]

ApprovalOutcome = Literal["allowed-once", "rejected", "cancelled"]

class ExecutionDriver(ABC):
    driver_id: str  # "dsh_sdk"（唯一主力）；保留扩展口供未来可选驱动接入

    async def probe_capabilities(self) -> DriverCapabilities: ...
    async def list_models(self) -> list[ProviderModelInfo]: ...
    async def open_session(
        self,
        project: ProjectRef,
        stored_ref: EngineSessionRef | None = None,
        *,
        permission_preset: PermissionPreset = "workspace-write",
        developer_instructions: str | None = None,
        model_override: ModelSelection | None = None,
    ) -> EngineSessionRef: ...

    async def set_permission_preset(
        self, session_ref: EngineSessionRef, preset: PermissionPreset
    ) -> PermissionState: ...

    async def run_turn(
        self, session_ref: EngineSessionRef, request: TaskRequest
    ) -> AsyncIterator[NormalizedEngineEvent]: ...

    async def steer_turn(
        self, session_ref: EngineSessionRef, amendment: TaskAmendment
    ) -> None: ...  # 真·中途插入纠偏（DSH 走 /steer -> agent.steer(next-step)）

    async def resolve_approval(
        self, session_ref: EngineSessionRef, approval_id: str, outcome: ApprovalOutcome
    ) -> None: ...

    async def cancel_turn(self, session_ref: EngineSessionRef, turn_id: str) -> None: ...
    async def aclose(self) -> None: ...
```

#### 权限对齐、控制通道与驱动边界约定
- **`DshSdkDriver`（唯一主力路线）**：
  - 权限与审查：直接使用桌面版 DSH 原生 `@deepseek-ai/dsh-sandbox-local`、`@deepseek-ai/dsh-permission-presets`、`@deepseek-ai/dsh-user-approval` 与常驻挂载于 `phainon-sdk` 的 `@deepseek-ai/dsh-experimental-auto-review`；运行时经 `session/query` 执行 `/permission <preset>` 切换会话预设（默认 `workspace-write`，切入 `auto` 前 UI 弹出实验风险确认），禁止在 DSH 上叠造重复的 Python 沙箱或自研 LLM Reviewer。
  - 三种回合控制语义（由 `runtimes/dsh/plugins/phainon-sdk-control/` ~35 行轻量插件补齐，零魔改 `app.asar`）：
    1. **常规任务 / 回合末排队** → 原生 `session/prompt`（DSH 内部走 `agent.followup`，当前回合结束后运行）；
    2. **中途插入式纠偏（`steer_turn`）** → `session/query` 执行 `/steer <text>`（调用 `agent.steer(createUserMessage(..., source: { kind: 'user' }))`，当前工具步结束后立刻插队生效，保留 `auto-review` 用户授权权威，不砍断在途上下文）；
    3. **优雅取消（`cancel_turn`）** → `session/query` 执行 `/cancel`（调用 `agent.cancel({ kind: 'user' })`）。
- **外部 `AcpDriver`（降级为未来可选扩展）**：官方 ACP v1 规范不支持标准中途插入式发送且不支持 DSH Auto Review，Phase 1 不实施；保留 `ExecutionDriver` 抽象口供未来 ACP v2 标准化 `session/inject` 后按需接入。
- **错误透传与 Windows 沙箱目录授权体验（Let It Fail + 产品级引导）**：
  - `AUTO_REVIEW_DENIED`、`AUTO_REVIEW_FAILED`、`APPROVAL_REJECTED`、`SANDBOX_DENIED`、`SANDBOX_PREPARATION_FAILED` 均须原样映射至 `tool.completed(ok=false, error_code=...)` 暴露给用户与白厄裁决。
  - **Windows 项目目录授权**：当 DSH 在 `workspace grant` 步骤返回 `SANDBOX_PREPARATION_FAILED`，主窗显示 `workspace_permission_required` 卡片，列出绑定目录、原生错误和授权范围。用户确认后，Sidecar 为当前账户补充该目录可继承的完全控制权限，保留 Owner 与其他 ACE，在原会话中请求重试该工具。子进程已启动后出现的非零退出码单独显示，不触发目录授权。

### 2. `NormalizedEngineEvent`（执行层归一化事件）
无论底层来自 DSH SDK 的 JSON-RPC 事件还是外部官方 CLI 的 ACP 通知，进入编排器前必须映射为以下有限枚举：

| `event_type` | 语义 | 关键载荷字段 |
| :--- | :--- | :--- |
| `turn.started` | 执行回合开始 | `task_id`, `driver_id`, `model`, `permission_preset` |
| `assistant.thinking` | 助手思考/规划片段 | `delta` |
| `assistant.delta` | 助手自然语言输出增量 | `delta` |
| `tool.started` | 工具调用启动 | `tool_call_id`, `tool_name`, `category` (`read` \| `write` \| `shell` \| `search` \| `web` \| `mcp` \| `other`), `summary`, `args` |
| `tool.output` | 工具流式输出（终端/日志） | `tool_call_id`, `stream` (`stdout` \| `stderr`), `chunk` |
| `tool.completed` | 工具调用结束 | `tool_call_id`, `ok`, `error_code?` (`APPROVAL_REJECTED` \| `SANDBOX_DENIED` \| `AUTO_REVIEW_DENIED` \| `AUTO_REVIEW_FAILED` \| ...), `exit_code`, `diff_summary`, `result` |
| `subagent.spawned` | 派生子代理（DSH `spawn` / `dispatch`） | `subagent_id`, `role`, `task_summary` |
| `subagent.completed` | 子代理完成或失败 | `subagent_id`, `ok`, `summary` |
| `approval.requested` | 原生沙箱越界或 Auto Review 拒审后等待用户审批 | `approval_id`, `call_id`, `tool_name`, `reason`, `summary`, `command_or_path` |
| `approval.resolved` | 审批已裁决 | `approval_id`, `outcome` (`allowed-once` \| `rejected` \| `cancelled`) |
| `permission.changed` | 会话权限预设变更 | `preset` (`read-only` \| `workspace-write` \| `danger-full-access` \| `auto`), `sandbox`, `approval` |
| `turn.completed` | 回合正常完成 | `task_id`, `summary`, `changed_files` |
| `turn.failed` | 回合异常失败（Let It Fail） | `task_id`, `error_code`, `raw_error` |
| `turn.cancelled` | 回合被用户取消 | `task_id` |

### 3. `DialogueModel`（角色大脑统一端口）
保留 `HSR Partner Harness` 现有的 `stream_reply` / `generate_title` / `generate_summary` / `complete_json`，并在 `CharacterTurn` 中正式纳入**具身表达元数据**（由模型按结构化输出自主决定，代码严禁做关键词猜测）：

```python
class EmbodimentCue(FrozenModel):
    emotion: Literal["neutral", "happy", "gentle", "focused", "surprised", "sad", "shy", "proud", "worried"] = "neutral"
    motion_tag: str | None = None      # 如 "nod", "wave", "think", "cheer"，映射到角色 motion-manifest
    gaze_target: Literal["user", "desk", "assistant", "away"] = "user"

class CharacterTurn(FrozenModel):
    speech: str
    embodiment: EmbodimentCue = Field(default_factory=EmbodimentCue)
    delegation: DelegationDraft | None = None
    memory: tuple[MemoryDraft, ...] = ()
    reasoning: str = ""
    delegation_missed: bool = False
```

---

## 二、统一视觉状态机（`VisualStageEvent`）

Python Sidecar 内的 `VisualStateMachine` 消费所有会话事件、语音事件、3D 触摸事件与 `NormalizedEngineEvent`，向外输出统一的 `VisualStageEvent` 信封（复用 `stream_id + sequence` 单调序列）。

### 1. 协作模式像素房间状态机 (`stage-pixel`)

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> DISCUSSING : user.message / character.speaking
    DISCUSSING --> IDLE : character.turn.completed (no delegation)
    DISCUSSING --> DELEGATING : delegation.dispatched
    IDLE --> DELEGATING : turn.started (direct workbench task)
    DELEGATING --> READING : tool.started(read/search)
    DELEGATING --> CODING : tool.started(write)
    DELEGATING --> RUNNING_CMD : tool.started(shell)
    READING --> CODING : tool.started(write)
    CODING --> RUNNING_CMD : tool.started(shell)
    RUNNING_CMD --> READING : tool.started(read/search)
    DELEGATING --> WAITING_APPROVAL : approval.requested
    READING --> WAITING_APPROVAL : approval.requested
    CODING --> WAITING_APPROVAL : approval.requested
    RUNNING_CMD --> WAITING_APPROVAL : approval.requested
    WAITING_APPROVAL --> CODING : approval.resolved(allowed-once / rejected -> restore working state)
    DELEGATING --> CELEBRATE : turn.completed(ok=true)
    READING --> CELEBRATE : turn.completed(ok=true)
    CODING --> CELEBRATE : turn.completed(ok=true)
    RUNNING_CMD --> CELEBRATE : turn.completed(ok=true)
    DELEGATING --> ERROR_ALERT : turn.failed
    READING --> ERROR_ALERT : turn.failed
    CODING --> ERROR_ALERT : turn.failed
    RUNNING_CMD --> ERROR_ALERT : turn.failed
    WAITING_APPROVAL --> ERROR_ALERT : turn.failed
    CELEBRATE --> VERDICT_SPEAKING : character.verdict.started
    ERROR_ALERT --> VERDICT_SPEAKING : character.verdict.started
    VERDICT_SPEAKING --> IDLE : character.verdict.completed
```

> **状态机不变量（防卡死硬约束）**：
> 1. `turn.started` 必须能从 `IDLE` / `DISCUSSING` 直接进入工作态，覆盖用户直接在助手工作台发任务的场景；
> 2. `approval.resolved` 在 `rejected` 时绝不直接退回 `IDLE`（DSH 拒绝单个工具后回合仍继续运行，模型会调整方案或给出解释），须恢复到审批前的工作态，仅由 `turn.completed` / `turn.failed` / `turn.cancelled` 终结工作态；
> 3. 非委派纯对话结束后经 `character.turn.completed` 回到 `IDLE`。

#### 像素房间状态 → 双角色演出映射表
房间内固定包含**角色主位（白厄 / 用户导入角色，非白厄角色需由用户自行提供动态像素素材，未提供时默认使用白厄像素素材）**、**协处理器位（固定为「神秘的古代机械」，无论切换何种角色均不可更换）**、**书架（代码库）**、**电脑工作台（编辑/终端）**与**子代理工作垫（最多展示 3 个小分身）**：

| 状态 (`pixel_state`) | 白厄（角色）动作 | 编程助手（古代机械）动作 | 环境与交互反馈 |
| :--- | :--- | :--- | :--- |
| `IDLE` | 书桌旁休闲待机 / 喝茶 / 眨眼；白厄空闲彩蛋随机轮换（轻拨吉他 `strum_guitar`、放大镜鉴宝 `appraise_antique`、望窗外麦穗 `watch_wheat`） | 充电座低频呼吸待机 | 拱窗随本地昼夜切换天色（晨曦/晴昼/暮金/星夜），鼠标悬停显示当前项目名 |
| `DISCUSSING` | 转身面向屏幕、说话气泡与情绪表情 | 待机倾听，指示灯亮起 | 聊天语音播放时同步气泡脉冲 |
| `DELEGATING` | 递出任务卷轴/挥手示意 | 走向工作台接取任务 | 简短展示任务摘要气泡（来自真实委派文本） |
| `READING` | 在旁观察或翻看笔记 | 走到书架/文件柜检索代码 | 浮现当前读取的文件名徽章 |
| `CODING` | 偶尔触发在场节拍短台词 | 在电脑桌前高速敲代码 | 屏幕像素代码滚动，显示修改文件计数 |
| `RUNNING_CMD` | 关注终端方向 | 操纵齿轮/测试控制台运转 | 运行中指示灯闪烁；`subagent.spawned` 时额外召唤像素小分身并行工作 |
| `WAITING_APPROVAL` | 转向用户提示注意风险 | 停工并**高举感叹号审批牌** | 像素房内可直接点击审批牌弹出或同步触发主窗审批条 |
| `CELEBRATE` | 露出微笑/举手庆祝 | 弹出绿色完成对勾 / 递交成果 | 短暂粒子庆祝动效，切入白厄白盒裁决 |
| `ERROR_ALERT` | 皱眉/靠近排查 | 头顶冒烟 + 红色告警灯 | **严格对应真实失败（Let It Fail）**，点击直达工作台错误详情 |

#### 主窗动态头像与轻像素微件事件复用（零新增后端状态机）
主工作台 (`main`) 内嵌的两处视觉微件不新增独立后端协议，严格按“情绪”与“工作状态”两条独立轨道消费现有事件：
1. **角色回复气泡左侧动态情绪头像（情绪驱动）**：直接读取每条角色消息在 `character.completed` 中已持久化的 `embodiment.emotion` 与 `motion_tag`，按情绪切换动态头像表现；导入角色未提供分情绪动态头像包时，回退显示该角色卡自身头像。
2. **聊天输入框右上角像素小宠物（工作状态驱动 + 本地点击互动）**：直接订阅同一份 `visual.pixel.state_changed`（`pixel_state`）与语音管线态事件，严格反映当前工作状态而非角色情绪。常规状态单击/连点仅触发前端本地互动动作（不上报对话模型、不打断执行任务）；`WAITING_APPROVAL` 或 `ERROR_ALERT` 态点击时直接滚动聚焦主窗审批条或对应错误卡片。主窗微件使用轻量 CSS Sprite 或微型 2D Canvas 渲染，不引入重型 WebGL 上下文。

### 2. 聊天模式 3D 视觉窗事件契约 (`stage-3d`)

#### 下行事件（Sidecar → `stage-3d`）
- `visual.3d.load_character`: `{ character_id, timeline_id?, outfit_id, pmx_url, rig, motion_manifest_url }`
- `visual.3d.scene_preset`: `{ lighting_preset: "elysiae_afternoon" | "okhema_morning" | "minimal_eco", theme_id: "okhema_daylight" | "dawncloud_night" | "khaslana_blaze" }`
- `visual.3d.pipeline_stage`: `{ stage: "idle" | "listening" | "vad_active" | "thinking" | "speaking" | "error" }`
- `visual.3d.embodiment`: `{ emotion, motion_tag, gaze_target }`（`speech` 保持纯口语文本，动作与微表情全部通过该字段驱动视觉演出）
- `visual.3d.lip_sync`: `{ active: bool, energy: float, viseme?: string }`（高频帧通道，走轻量事件不写 SQLite）
- `visual.3d.render_lifecycle`: `{ active: bool, reduced_motion: bool }`（模式切换时挂起/恢复渲染循环）

#### 上行事件（`stage-3d` → Sidecar）
- `interaction.3d.touch`: `{ character_id, hit_zone: "head" | "face" | "eyes" | "hand" | "shoulder" | "body", gesture: "tap" | "double_tap" | "long_press" | "drag", timestamp }`
  - 编排器接收后可触发：① 本地立即反馈微动作与表情（零延迟）；② 按防抖冷却规则将触摸事实作为上下文事件交给角色大脑，让白厄自主生成有记忆、有情绪的语音与台词反应（遵循 Let It Go，不写死固定台词表）。
- `interaction.3d.outfit_changed`: `{ character_id, outfit_id }`
- `interaction.3d.snapshot_captured`: `{ character_id, image_path }`（可选回忆截图保存）

---

## 三、跨窗口事件信封格式

沿用并统一 `HSR Partner Harness` 的强序号信封，确保多窗口顺序一致、断线可补同步：

```json
{
  "kind": "event",
  "stream_id": "sidecar-boot-uuid",
  "sequence": 42,
  "channel": "conversation | execution | visual | voice | system",
  "event": "visual.pixel.state_changed",
  "timestamp": "2026-11-25T13:20:00.123Z",
  "payload": {
    "conversation_id": "conv-001",
    "pixel_state": "WAITING_APPROVAL",
    "active_subagents": [],
    "approval": {
      "approval_id": "apr-009",
      "tool_name": "run_command",
      "summary": "rm -rf ./dist && npm run build"
    }
  }
}
```
