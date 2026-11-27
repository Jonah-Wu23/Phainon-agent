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
| `usage.updated` | 回合与会话累计 Token 用量更新（规划） | `turn_id`, `input_tokens`, `output_tokens`, `session_total_tokens`（Sidecar 持久化已庆祝里程碑） |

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

`speech` 只存放台词。`embodiment` 必填，`emotion` 没有默认值。`delegation` 也必须出现；未委派时填 `null`，委派时只填非空 `summary`（10–25 字简短任务标题）。`memories` 可省略，条目由 `scope`（`character`、`project` 或 `global`）、`key` 和 `content` 组成；后两者会去除首尾空白，长度分别为 1 至 80 和 1 至 500。模型拒绝额外字段。

#### 无模式委派与执行期并发对话约定（规划改造）
- 界面不设陪伴/协作模式开关：Sidecar 规划移除 `conversation.send`、`voice.ptt.stop`、`voice.vad.start` 中的 `mode` 参数与 `Mode` 类型，每一轮对话均允许角色自主决定是否委派（仅裁决轮 `character.verdict.*` 在代码层禁止二次委派）。
- 拆离角色回话锁与执行回合锁：执行期间用户可继续经 `conversation.send` 对白厄说话而不中断当前任务，若该轮新产生 `delegation` 则经 `execution.followup` 排在当前回合之后（也可主动选「直接补充给古代机械」走 `execution.steer`）。执行期间的并发闲聊照常发出 `character.*` 与 `visual.3d.embodiment`，不得将正在执行中的 `pixel_state` 重置回 `IDLE` 或 `DISCUSSING`。

---

## 二、统一视觉状态机（`VisualStageEvent`）

Sidecar 的 [VisualStateMachine](../../src/phainon_agent/core/visual_state_machine.py) 处理会话和执行事件。编排器在状态变化时发布 `visual.pixel.state_changed`，载荷包含 `conversation_id`、十种 `pixel_state` 之一、最多三个 `active_subagents` 以及可空的 `approval`。`visual.3d.embodiment` 由编排器根据角色回合单独发出。视觉事件复用 Sidecar 的 `stream_id` 与单调递增的 `sequence`。

### 1. 画架像素工坊状态机（`stage-pixel` 模块）

下图列出 Sidecar 的主要状态转换。四种工作态可随 `tool.started` 的类别切换；`turn.cancelled` 清理现场状态并回到 `IDLE`。像素工坊作为主窗右侧画架模块挂载，不再单独开窗；状态归零到 `IDLE` 后，前端画架停留 8 秒（开朗读时从裁决语音播完算起，鼠标停在画架上时等移开再计时）再覆笔回到 3D 白厄。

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
> 1. `turn.started` 必须能从 `IDLE` / `DISCUSSING` 直接进入工作态，覆盖直接发起或追发任务的场景；
> 2. `approval.resolved` 在 `rejected` 时绝不直接退回 `IDLE`（DSH 拒绝单个工具后回合仍继续运行，模型会调整方案或给出解释），须恢复到审批前的工作态，仅由 `turn.completed` / `turn.failed` / `turn.cancelled` 终结工作态；
> 3. 非委派纯对话结束后经 `character.turn.completed` 回到 `IDLE`；
> 4. 执行回合进行期间若发生并发闲聊，不得把活跃中的 `pixel_state` 冲回 `IDLE` 或 `DISCUSSING`。

#### 像素工坊双角色演出（规划）
竖幅场景（160×220 逻辑像素整数倍放大）内固定包含**角色主位（白厄 / 用户导入角色，非白厄角色需由用户自行提供动态像素素材，未提供时默认使用白厄像素素材）**、**协处理器位（固定为「神秘的古代机械」，无论切换何种角色均不可更换）**、**书架（代码库）**、**书桌与青铜星盘终端**、**审批位**与**子代理工作垫（最多展示 3 个小分身）**。**场景内不放置文字**，台词只在信纸上呈现，摘要、文件名与命令通过悬停提示显示：

| 状态 (`pixel_state`) | 白厄（角色）动作 | 编程助手（古代机械）动作 | 环境与交互反馈 |
| :--- | :--- | :--- | :--- |
| `IDLE` | 书桌旁待机；空闲彩蛋随机轮换（轻拨吉他 `strum_guitar`、放大镜鉴宝 `appraise_antique`、望窗外麦穗 `watch_wheat`，间隔 40–90 秒） | 充电座低频呼吸待机 | 拱窗随本地时辰变化天色（晨曦/晴昼/暮金/星夜）；3.4 前窗外麦田，3.4 后燃烧云崖 |
| `DISCUSSING` | 转身面向画外，头顶三点省略号随语音能量起伏 | 指示灯亮起，待机倾听 | 无文字气泡 |
| `DELEGATING` | 把任务卷轴递给古代机械 | 走到书桌前接过卷轴 | 悬停卷轴显示委派摘要原文 |
| `READING` | 在旁翻看笔记 | 走到书架前翻找 | 悬停书架显示最近读取的文件 |
| `CODING` | 偶尔探头看屏幕 | 在青铜终端前敲打 | 屏幕像素代码滚动 |
| `RUNNING_CMD` | 看向终端方向 | 转动星盘齿轮 | 指示灯闪烁；悬停终端显示命令原文；`subagent.spawned` 时在工作垫召唤 1–3 个机械小分身 |
| `WAITING_APPROVAL` | 转向画外 | 停工，在审批位**高举日轮感叹号审批牌** | 牌子缓慢摆动；点击举牌的古代机械，信纸滚到对应授权笺并聚焦「允许这一次」 |
| `CELEBRATE` | 举手微笑 | 胸口亮起绿色对勾，把成果卷轴递回 | 一次性麦穗飘落 |
| `ERROR_ALERT` | 皱眉靠近终端 | 头顶冒烟 + 红色告警灯闪烁 | **严格对应真实失败（Let It Fail）**；点击冒烟的古代机械或终端，打开细节纸对应原始错误 |
| `VERDICT_SPEAKING` | 面向画外说话，头顶三点省略号随语音能量起伏 | 站在一旁 | 台词只在信纸上出现 |

#### 主窗情绪头像与输入框小奇美拉（规划，UI 尚未接入）

- **情绪头像**：接入每条白厄消息的 `visual.3d.embodiment`（规划由 Sidecar 持久化随历史消息返回）；`emotion` 与 `gaze_target` 驱动头像裁切切换与视线微移，`motion_tag` 主窗不解析、只转交 3D 舞台。导入角色未提供情绪头像包时展示角色卡静态头像。
- **输入框小奇美拉**：用 7 种前端显示状态映射 9 枚 GIF，复用 `visual.pixel.state_changed`、`workspace.permission.required`、`usage.updated` 与顶栏共用的连接状态。后端不新增宠物状态机，详细停靠与播放规则见 [画架信笺主窗口设计稿 · 小奇美拉](../design/easel-letters-main-window.md#十小奇美拉)。

| 宠物显示状态 | GIF | 计划触发 |
| --- | --- | --- |
| `sleep` | `sleep.gif` | 底层最高优先级：`sidecar-status` 给出 `connected: false`；点击弹出连接错误原文小纸片。 |
| `idle` | `idle_1.gif`、`idle_2.gif`、`idle_3.gif` | 底层：已连接且处于 `IDLE`、`DISCUSSING` 或 `VERDICT_SPEAKING`，三枚各播 3–5 轮随机切换。 |
| `busy` | `busy.gif` | 底层：`DELEGATING`、`READING`、`CODING` 或 `RUNNING_CMD`。 |
| `attention` | `attention.gif` | 底层：`WAITING_APPROVAL` 或未处理的 `workspace.permission.required`；点击滚到授权笺并聚焦「允许这一次」。 |
| `celebrate` | `celebrate.gif` | 瞬时 2 轮：进入 `CELEBRATE`，或 `usage.updated` 会话累计用量越过 10 万/50 万/100 万及此后每 100 万。 |
| `dizzy` | `dizzy.gif` | `ERROR_ALERT` 期间循环（点击打开对应失败笺原始错误）；摇晃主窗（`onMoved`）或手机（`devicemotion`）播放 3 轮并冷却 4 秒。 |
| `heart` | `heart.gif` | 瞬时 2 轮：本窗口 3 秒内点击「允许这一次」，或非特殊状态下轻点宠物。 |

宠物交互留在前端，不通知对话模型或中断执行。播放按 [GIF 资产清单](../../assets/characters/phainon/pixel/composer_pet/manifest.json) 由 WebCodecs `ImageDecoder` 解帧画到 canvas，沿用 GIF 原生符号不叠文字气泡。

### 2. 陪伴 3D 舞台与桌面伙伴窗事件契约（`stage-3d` 模块）

Sidecar 已发布 `visual.3d.embodiment`；其余下行事件与上行请求列为规划，实施步骤见 [画架信笺主窗口设计稿](../design/easel-letters-main-window.md#十八接口依赖) 与 [执行计划](../plans/EXECUTION-PLAN.md)。3D 语音管线状态（`idle` / `listening` / `vad_active` / `thinking` / `speaking` / `error`）由前端直接从已有事件 `voice.input.state`、`voice.playback.state`、`voice.failed` 与 `character.delta` 推出，不新增后端 `visual.3d.pipeline_stage` 事件。

#### 舞台资产查询与下行事件（Sidecar → 主窗画架 / `stage-3d` 伙伴窗）
- `library.stage.assets`（请求方法，规划）：返回当前角色的 PMX、`rig.json`、`motion-manifest.json`、服装列表、像素素材、宠物包与情绪头像资产地址。
- `visual.3d.load_character`: `{ character_id, timeline_id?, outfit_id, pmx_url, rig, motion_manifest_url }`
- `visual.3d.scene_preset`: `{ lighting_preset: "elysiae_noon" | "dawncloud_blaze" | "minimal_eco" }`（已移除旧 `theme_id` 枚举）
- `visual.3d.embodiment`: `{ conversation_id, message_id, turn_id?, emotion, motion_tag, gaze_target }`（已发布；`speech` 仍走对话轨道）
- `visual.3d.lip_sync`: `{ message_id: string, energy: float (0~1), viseme?: string }`（约 30Hz 高频帧通道，走轻量事件不写 SQLite）
- `visual.3d.render_lifecycle`: `{ active: bool, reduced_motion: bool }`（画架切走、细节纸遮挡、窗口隐藏或伙伴窗挂起时协调渲染生命周期）

#### 上行请求与事件（3D 舞台 → Sidecar）
- `interaction.3d.touch`（请求方法，规划）：`{ conversation_id, character_id, hit_zone: "head" | "face" | "eyes" | "hand" | "shoulder" | "body", gesture: "tap" | "double_tap" | "long_press" | "drag", timestamp }`
  - 3D 舞台先在本地零延迟播放动作清单里的触摸反馈并在信纸写入触摸记录，手势结束后发送本请求；Sidecar 执行冷却与合并后将触摸事实作为上下文交给角色大脑，台词与神态照常经 `character.*` 与 `visual.3d.embodiment` 返回（遵循 Let It Go，不写死固定台词表）。
- `interaction.3d.outfit_changed`: `{ character_id, outfit_id }`
- `interaction.3d.snapshot_captured`: `{ character_id, image_path }`（可选回忆截图保存）

---

## 三、跨窗口事件信封格式

沿用并统一 `HSR Partner Harness` 的强序号信封，确保主窗、可选 `stage-3d` 伙伴窗与手机远程端顺序一致、断线可补同步：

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
