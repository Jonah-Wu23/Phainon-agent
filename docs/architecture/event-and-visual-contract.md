# 统一事件总线、驱动接口与视觉状态机契约

本文件定义 Python Sidecar 与 DSH 执行驱动、角色对话驱动和桌面窗口之间的契约。视觉章节分别标出已经由 Sidecar 发出的事件和待接入的界面。

---

## 一、核心端口契约（Python 侧）

### 1. `ExecutionDriver`（编程执行大脑统一端口）
当前编程执行驱动是 [DshSdkDriver](../../src/phainon_agent/drivers/execution/dsh_sdk.py)。会话、回合控制和事件迭代器签名见 [ExecutionDriver](../../src/phainon_agent/core/execution.py#L94)。`open_session` 省略 `permission_preset` 时沿用 DSH 会话预设，运行时新会话默认使用 `workspace-write`。`run_turn`、`queue_followup` 和 `replay_workspace_tool` 都返回归一化事件的异步迭代器。

#### 权限对齐、控制通道与驱动边界约定
- **`DshSdkDriver`（唯一主力路线）**：
  - 权限与审查：直接使用桌面版 DSH 原生 `@deepseek-ai/dsh-sandbox-local`、`@deepseek-ai/dsh-permission-presets`、`@deepseek-ai/dsh-user-approval` 与常驻挂载于 `phainon-sdk` 的 `@deepseek-ai/dsh-experimental-auto-review`；运行时经 `session/query` 执行 `/permission <preset>` 切换会话预设（默认 `workspace-write`，切入 `auto` 前 UI 弹出实验风险确认），禁止在 DSH 上叠造重复的 Python 沙箱或自研 LLM Reviewer。
  - 常规任务和回合末追发使用原生 `session/prompt`，追发绑定预期回合。
  - [SDK 控制插件](../../runtimes/dsh/plugins/phainon-sdk-control/index.mjs) 通过 `session/query` 接收 `/steer <text>` 和 `/cancel`，校验 `expectedTurn`。纠偏调用 `agent.steer()`，区分用户和角色来源；取消调用 `agent.cancel()` 并保留排队消息。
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
[对话端口与 Pydantic 模型](../../src/phainon_agent/core/dialogue.py) 定义 `stream_reply(messages) -> AsyncIterator[str | CharacterTurn]` 和 `aclose()`。流先输出台词增量，结束时输出完整的 `CharacterTurn`；具身表达由模型填入结构化字段。

```python
class EmbodimentCue(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    emotion: Literal["neutral", "happy", "gentle", "focused", "surprised", "sad", "worried"]
    motion_tag: str | None = None
    gaze_target: Literal["user", "desk", "assistant", "away"] = "user"

class CharacterTurn(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)
    speech: str = Field(min_length=1)
    embodiment: EmbodimentCue
    delegation: DelegationDraft | None
    memories: tuple[MemoryDraft, ...] = Field(default=(), max_length=8)
```

`speech` 只存放台词。`embodiment` 必填，`emotion` 没有默认值。`delegation` 也必须出现；未委派时填 `null`，委派时只填非空 `summary`。`memories` 可省略，条目由 `scope`（`character`、`project` 或 `global`）、`key` 和 `content` 组成；后两者会去除首尾空白，长度分别为 1 至 80 和 1 至 500。模型拒绝额外字段。

---

## 二、统一视觉状态机（`VisualStageEvent`）

Sidecar 的 [VisualStateMachine](../../src/phainon_agent/core/visual_state_machine.py) 处理会话和执行事件。编排器在状态变化时发布 `visual.pixel.state_changed`，载荷包含 `conversation_id`、十种 `pixel_state` 之一、最多三个 `active_subagents` 以及可空的 `approval`。`visual.3d.embodiment` 由编排器根据角色回合单独发出。视觉事件复用 Sidecar 的 `stream_id` 与单调递增的 `sequence`。

### 1. 协作模式像素房间状态机 (`stage-pixel`)

下图列出 Sidecar 的主要状态转换。四种工作态可随 `tool.started` 的类别切换；`turn.cancelled` 清理现场状态并回到 `IDLE`。

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> DISCUSSING : user.message / character.speaking
    DISCUSSING --> IDLE : character.turn.completed (no delegation)
    DISCUSSING --> DELEGATING : delegation.dispatched
    IDLE --> DELEGATING : turn.started
    DISCUSSING --> DELEGATING : turn.started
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
    WAITING_APPROVAL --> DELEGATING : matching approval.resolved
    WAITING_APPROVAL --> READING : matching approval.resolved
    WAITING_APPROVAL --> CODING : matching approval.resolved
    WAITING_APPROVAL --> RUNNING_CMD : matching approval.resolved
    DELEGATING --> CELEBRATE : turn.completed
    READING --> CELEBRATE : turn.completed
    CODING --> CELEBRATE : turn.completed
    RUNNING_CMD --> CELEBRATE : turn.completed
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

#### 像素房间双角色演出（规划）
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

#### 主窗动态头像与输入框宠物（规划，UI 尚未接入）

- 动态头像使用 `character.completed` 事件的 `embodiment.emotion` 与 `motion_tag` 表达角色情绪；Sidecar 已发出并保存此事件，当前历史消息记录只保存文本等消息基础字段。导入角色未提供动态头像素材时，展示角色卡静态头像。
- 输入框宠物用 7 种前端显示状态映射 9 枚 GIF，复用 `visual.pixel.state_changed` 并读取连接状态。表内触发和点击行为属于前端规划，后端仍使用十种 `pixel_state`，不新增宠物事件或状态机。

| 宠物显示状态 | GIF | 计划触发 |
| --- | --- | --- |
| `sleep` | `sleep.gif` | Sidecar 断开或进入休眠。 |
| `idle` | `idle_1.gif`、`idle_2.gif`、`idle_3.gif` | 已连接且处于 `IDLE` 或 `DISCUSSING`，三枚轮换。 |
| `busy` | `busy.gif` | `DELEGATING`、`READING`、`CODING` 或 `RUNNING_CMD`。 |
| `attention` | `attention.gif` | `WAITING_APPROVAL`；点击定位主窗审批条。 |
| `celebrate` | `celebrate.gif` | `CELEBRATE`；Token 里程碑也是规划触发条件。 |
| `dizzy` | `dizzy.gif` | `ERROR_ALERT` 或本地连点、拖拽；处于错误态时点击定位错误卡片。 |
| `heart` | `heart.gif` | 本地轻点或用户快速批准。 |

常规点击与拖拽留在前端，不通知对话模型或中断执行。宠物按 [GIF 资产清单](../../assets/characters/phainon/pixel/composer_pet/manifest.json) 选择文件，以 `<img>` 播放，沿用 GIF 内绘制的内容。停靠定位及显示细节见 [主窗宠物渲染规范](../design/frontend-impressionist-phainon.md#七真实-7-状态-9-枚白厄小奇美拉宠物-gif-渲染规范)。

### 2. 聊天模式 3D 视觉窗事件契约 (`stage-3d`)

Sidecar 已发布 `visual.3d.embodiment`；其他下行与上行事件列为规划，3D 窗接入见 [执行计划](../plans/EXECUTION-PLAN.md)。

#### 下行事件（Sidecar → `stage-3d`）
- `visual.3d.load_character`: `{ character_id, timeline_id?, outfit_id, pmx_url, rig, motion_manifest_url }`
- `visual.3d.scene_preset`: `{ lighting_preset: "elysiae_afternoon" | "okhema_morning" | "minimal_eco", theme_id: "okhema_daylight" | "dawncloud_night" | "khaslana_blaze" }`
- `visual.3d.pipeline_stage`: `{ stage: "idle" | "listening" | "vad_active" | "thinking" | "speaking" | "error" }`
- `visual.3d.embodiment`: `{ conversation_id, message_id, turn_id?, emotion, motion_tag, gaze_target }`（已发布；`speech` 仍走对话轨道）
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
