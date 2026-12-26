# 统一事件总线、驱动接口与视觉状态机契约

本文件定义 Python Sidecar、执行驱动、角色对话驱动和桌面窗口之间的现行契约。手机端通过远程事件接口接收当前会话的部分事件。

## 一、核心端口（Python 侧）

### 1. 编程执行端口

当前驱动是 [DshSdkDriver](../../src/phainon_agent/drivers/execution/dsh_sdk.py)。会话与回合控制签名见 [ExecutionDriver](../../src/phainon_agent/core/execution.py#L95)。`open_session` 省略 `permission_preset` 时沿用 DSH 会话预设，运行时新会话默认使用 `workspace-write`。`run_turn`、`queue_followup` 和 `replay_workspace_tool` 返回归一化事件的异步迭代器。

- 权限与审查沿用 DSH 原生沙箱、权限预设、用户审批与自动审查插件，经 `session/query` 发送 `/permission <preset>` 切换预设。桌面切入实验性的 `auto` 前会要求确认。
- 常规任务和回合末追发使用原生 `session/prompt`，追发绑定预期回合。[SDK 控制插件](../../runtimes/dsh/plugins/phainon-sdk-control/index.mjs) 经 `session/query` 接收 `/steer <text>` 和 `/cancel`，校验 `expectedTurn`。纠偏调用 `agent.steer()` 并区分用户和角色来源；取消调用 `agent.cancel()` 并保留排队消息。
- 工具结算保留原生错误码和诊断，例如 `AUTO_REVIEW_DENIED`、`AUTO_REVIEW_FAILED`、`APPROVAL_REJECTED` 和 `SANDBOX_PREPARATION_FAILED`。Windows 工作区授权步骤失败且能定位原会话和工具时，Sidecar 发布目录授权诊断。用户确认后，Sidecar 为当前账户补充绑定目录上可继承的完全控制权限，保留 Owner 与其他 ACE，再在原会话中重放该工具。已启动的子进程返回非零退出码时，工作笺单独显示退出码。

### 2. 执行归一化事件

[NormalizedEngineEvent](../../src/phainon_agent/core/execution.py#L89) 包含 `event_type`、`turn_id` 和 `payload`。[DSH 回合适配](../../src/phainon_agent/drivers/execution/dsh_turn.py#L118)在载荷中附上 `engine_session_id`、`native_turn`，原工具重放时附上 `replay_of`。编排器在发布载荷时加入 `turn_id`，执行终态还附 `work_result`，供裁决和恢复使用。公共信封见第三节。

| 事件 | 关键载荷 | 消费效果 |
| --- | --- | --- |
| `turn.started` | `task_id`, `driver_id`, `model`, `permission_preset` | 工作笺进入运行态，编排器登记活动回合，画架进入工坊。 |
| `assistant.thinking` | `delta` | DSH 思考增量随事件保存，桌面无独立展示。 |
| `assistant.delta` | `delta` | 工作笺累加古代机械的输出。 |
| `tool.started` | `tool_call_id`, `tool_name`, `category`（`read`、`write`、`shell`、`search`、`web`、`mcp`、`other`）, `summary`, `args` | 打开工具记录，画架按类别切换工作动作。 |
| `tool.completed` | `tool_call_id`, `ok`；按结果携带 `error_code`、`exit_code`、`diff_summary`、`result`、`raw_error` 或 `diagnostic` | 工作笺展示工具结果、终端输出、改动或原始失败信息；目录授权诊断可触发授权笺。 |
| `subagent.spawned` | `subagent_id`, `parent_session_id`, `role`, `task_summary` | 新增子代理记录与工坊铜枭。 |
| `subagent.completed` | `subagent_id`, `parent_session_id`, `ok`, `summary` | 更新子代理结果，并从活动铜枭中移除。 |
| `approval.requested` | `approval_id`, `call_id`, `tool_name`, `reason`, `summary`, `command_or_path` | 展示原生审批笺，画架等待审批。 |
| `approval.resolved` | `approval_id`, `call_id`, `outcome`（`allowed-once`、`rejected`、`cancelled`） | 关闭待审批项并留存结果；匹配的审批恢复到审批前工作态。 |
| `permission.changed` | `preset`（`read-only`、`workspace-write`、`danger-full-access`、`auto`）, `sandbox`, `approval` | 保存会话预设，刷新权限显示；`execution.permission` 也可直接发布该事件。 |
| `usage.updated` | `turn_id`, `input_tokens`, `output_tokens`；持久化时追加 `session_total_tokens`、`new_milestones: number[]` | 刷新会话累计用量，实时跨阈值时触发里程碑庆祝。 |
| `turn.completed` | `task_id`, `summary`, `changed_files` | 工作笺显示结果与改动；工坊庆祝，角色随后转述结果。 |
| `turn.failed` | `task_id`, `error_code`, `raw_error` | 工作笺显示失败详情，工坊进入失败态，角色随后转述结果。 |
| `turn.cancelled` | `task_id` | 标记工作笺取消，清理活动状态并结束回合。 |

[DSH 回合结算](../../src/phainon_agent/drivers/execution/dsh_turn.py#L308)有用量记录时，先发 `usage.updated`，再发回合终态。[SQLite](../../src/phainon_agent/storage/sqlite.py#L270)按 `(conversation_id, turn_id)` 去重，在同一事务内累加输入与输出 Token 并保存事件。`new_milestones` 为本次跨过的阈值，按升序排列；例如从 9 万升到 52 万时为 `[100000, 500000]`，未跨阈值时为 `[]`。阈值为 10 万、50 万、100 万及之后每个 100 万。实时里程碑与任务完成共用一个庆祝提示，后到的触发会更新它。提示对应里程碑时显示本次最高阈值，有宠物素材时播放庆祝动画。历史回放恢复累计数值，不重播庆祝。

现行 DSH 驱动随工具结算返回输出。[归一化类型](../../src/phainon_agent/core/execution.py#L12)与[工作笺](../../desktop/src/windows/main/state.ts#L199)支持 `tool.output`（`tool_call_id`、`stream` 取 `stdout` 或 `stderr`、`chunk`），用于读取已有记录；当前 DSH 不实时发出分片。

### 3. 角色对话端口与双轨

[DialogueModel](../../src/phainon_agent/core/dialogue.py#L54) 的签名为 `stream_reply(messages: Sequence[DialogueMessage], *, structured: bool = False) -> AsyncIterator[str]` 和 `async aclose() -> None`。每条消息是 `(role, text)`，`role` 可为 `user`、`assistant` 或 `system`。[编排器](../../src/phainon_agent/core/orchestrator.py#L187)为普通对话与结果转述依次发起两次请求：

1. **台词轨**省略 `structured`。编排器从字符串增量中提取台词，发布 `character.delta`，拼合后发布 `character.completed`。信纸与朗读使用台词。
2. **控制轨**以用户刚说的话与角色已发出的台词为上下文，另行调用 `structured=True`。返回值仍是字符串增量，拼合后解析为 `TurnControls`；编排器用台词与控制字段构造 `CharacterTurn`，发布具身事件，再按控制结果保存记忆或发起委派。执行结果转述不会发起委派。

[TurnControls](../../src/phainon_agent/core/dialogue.py#L43) 默认使用中性神态（`emotion: neutral`、`motion_tag: null`、`gaze_target: user`）、无委派（`delegation: null`）及空记忆。提供 `embodiment` 时需填写 `emotion`（`neutral`、`happy`、`gentle`、`focused`、`surprised`、`sad`、`worried`），`motion_tag` 为可选动作名，`gaze_target` 可为 `user`、`desk`、`assistant` 或 `away`。提供 `delegation` 时需填写非空 `summary`，工作笺将其用作标题，实际执行提示为用户原文。`memories` 最多八条，每条含 `scope`（`character`、`project` 或 `global`）、`key`（1–80 字符）与 `content`（1–500 字符），后两项会去除首尾空白。`CharacterTurn` 在上述字段之外要求非空 `speech`。

[控制解析器](../../src/phainon_agent/drivers/dialogue/structured.py#L23)对无效 JSON 使用默认控制值；单项校验失败时记录字段和原因，该项使用默认值，其余有效项保留。[触摸回复](../../src/phainon_agent/core/orchestrator.py#L224)走一次结构化请求，只返回可空台词与具身表达；角色可以只用神态回应。

### 4. 对话、任务编排与语音事件

`conversation.send`、`voice.ptt.stop` 和 `voice.vad.start` 已使用无模式接口。角色台词锁与执行回合分离，执行中可继续聊天。活动回合中的新委派按当前回合追发，一个活动回合只排队一条；用户也可直接调用 `execution.followup` 排队，或调用 `execution.steer` 纠偏。执行中的闲聊照常发布对话与具身事件，保留工坊活动状态。

| 事件 | 关键载荷 | 消费效果 |
| --- | --- | --- |
| `user.message` | `message_id`, `text` | 存储并展示用户信纸，舞台收到对话信号。 |
| `user.touch` | `message_id`, `character_id`, `hit_zone`, `gesture`, `timestamp`, `count` | 主窗显示触摸记录，Sidecar 将同批触摸事实交给角色。 |
| `character.delta` | `message_id`, `delta`，按需带 `turn_id`、`attempt_id` | 增量更新角色信纸，舞台切换交谈动作。 |
| `character.completed` | `message_id`, `text`，按需带 `turn_id`、`attempt_id` | 保存完整信纸；启用朗读时交给语音播放。 |
| `character.verdict.started` | `turn_id`, `attempt_id` | 标记正在转述结果，工坊进入结果报告状态。 |
| `character.verdict.completed` | `turn_id`, `attempt_id`, `text` | 标记结果转述完成。 |
| `character.verdict.failed` | `turn_id`, `attempt_id`, `code`, `message` | 信纸显示转述失败，可按回合重试。 |
| `conversation.failed` | `message`，可带 `code`、`turn_id` | 在信纸上显示对话或触摸回复错误。 |
| `memory.saved` | 已写入的记忆记录，含 `memory_id`、`scope`、`key`、`content` 和来源会话、消息，可带 `turn_id` | 记录实际新增或改写的记忆，供后续对话从 SQLite 读取。桌面无独立展示。 |
| `delegation.dispatched` | `turn_id`, `task_id`, `summary`，追发时带 `source_turn_id` | 创建待执行工作笺，首轮委派让画架进入工作状态。 |
| `execution.followup.failed` | `source_turn_id`, `code`, `message`，可带 `turn_id` | 提示追发错误，并按失败阶段更新对应工作笺或结果转述。 |
| `workspace.permission.required` | `diagnostic_id`, `turn_id`, `tool_call_id`, `code`, `project_path`, `summary`, `detail` 等 | 实时事件显示 Windows 目录授权笺；历史记录没有当前进程的重试句柄。 |
| `voice.input.state` | `state` | 更新录音或 VAD 状态，舞台显示聆听。 |
| `voice.asr.partial` | `text` | 更新当前识别片段。 |
| `voice.asr.final` | `text` | 更新最终识别文字，是否提交由语音会话控制。 |
| `voice.playback.state` | `state`, `message_id` | 更新朗读状态与正在播放的信纸，供舞台同步口型和动作。 |
| `voice.failed` | `phase`, `code`, `message` | 显示语音错误，舞台清理相应的聆听或口型状态。 |

## 二、视觉状态与舞台

### 1. 画架像素工坊（`stage-pixel`）

[VisualStateMachine](../../src/phainon_agent/core/visual_state_machine.py#L60) 处理对话与执行状态。状态变化时，编排器发布 `visual.pixel.state_changed`，载荷包含 `pixel_state`、最多三个 `active_subagents` 和可空的 `approval`（`approval_id`、`tool_name`、`summary`）。普通对话开始和结束属于内部状态转换。

| 起始状态 | 触发 | 新状态 |
| --- | --- | --- |
| `IDLE` | 用户开口 | `DISCUSSING` |
| `DISCUSSING` | 未委派的对话完成 | `IDLE` |
| `IDLE` / `DISCUSSING` | `turn.started`；首轮 `delegation.dispatched` 也可从 `DISCUSSING` 进入 | `DELEGATING` |
| 四种工作态 | `tool.started` | `read`、`search` 对应 `READING`；`write` 对应 `CODING`；`shell` 对应 `RUNNING_CMD`；其他类别保留原状态 |
| 四种工作态 | `approval.requested` | `WAITING_APPROVAL` |
| `WAITING_APPROVAL` | 匹配的 `approval.resolved`，包括拒绝 | 恢复审批前工作态 |
| 四种工作态 | `turn.completed` | `CELEBRATE` |
| 四种工作态或正在审批 | `turn.failed` | `ERROR_ALERT` |
| `CELEBRATE` / `ERROR_ALERT` | `character.verdict.started` | `VERDICT_SPEAKING` |
| 任意状态 | `turn.cancelled`，或活动执行流程完成收尾 | `IDLE` |

工坊导演把真实事件转换为角色包的语义节拍。`WAITING_APPROVAL` 触发 `approval.wait`，委派触发 `delegate.collect` 和 `delegate.deliver`，日常工作待机触发 `work.supervise`。`CELEBRATE` 和 `ERROR_ALERT` 对应 `result.celebrate` 和 `result.error`。对话进度与具身事件选择 `dialogue.listen`、`dialogue.think`、`dialogue.reply` 或 `dialogue.gaze.<target>`，日程与招呼使用 `life.sleep` 和 `greet.wave`。

角色包的 `choreography.json` 为节拍声明站位、动作和时长，`room.json` 声明导航、热区与环境变体，`routines.json` 描述生活和工作日程。白厄的古代机械沿用程序化实现，景元的工造司机巧和流萤的萤火无人机使用各自的助手图集。缺失的节拍映射在加载阶段报错，由画架隔离该舞台。审批与失败热区打开会话中对应的真实记录。

### 2. 情绪头像与输入框宠物

`visual.3d.embodiment` 按 `message_id` 更新对应信纸的情绪与视线。Sidecar 将具身数据随消息存储。内置角色使用对应角色包的头像，导入角色缺少情绪素材时使用角色卡的静态头像。

前端根据连接、工坊状态与审批记录选择当前角色包中的宠物动画。白厄的小奇美拉、景元的咪咪和流萤的[萤火无人机](../../assets/characters/firefly/pixel/composer_pet/manifest.json)使用同一组状态。

| 状态 | 触发与交互 |
| --- | --- |
| `sleep` | 失去 Sidecar 连接时优先显示；点击查看连接错误。 |
| `idle` | 在线且无工作、审批或错误时待机；有多枚待机 GIF 时按 3–5 轮随机切换。 |
| `busy` | `DELEGATING`、`READING`、`CODING`、`RUNNING_CMD`。 |
| `attention` | 等待审批，或存在未处理的目录授权诊断；有审批项时点击定位审批笺。 |
| `celebrate` | 收到新的任务完成状态或 Token 里程碑提示，播放两轮。 |
| `dizzy` | `ERROR_ALERT` 时循环，点击查看失败详情；前端检测到摇晃时可播放三轮，随后冷却 4 秒。 |
| `heart` | 本窗口在审批请求后的 3 秒内允许一次，或点击宠物且未触发其他专用操作，播放两轮。 |

宠物交互留在前端。GIF 由 [WebCodecs 解帧代码](../../desktop/src/windows/main/pet-frames.ts) 读取，播放器将帧绘到 Canvas。

### 3. 陪伴 3D 舞台与桌面伙伴窗（`stage-3d`）

- `library.characters.list` 返回内置角色与导入角色的名称、默认时间线、时间线列表和委派对象。`library.stage.assets` 按角色与时间线返回模型、动作、服装、静息画、像素角色、宠物和头像。返回的 `pack.theme` 提供皮肤、默认模式和明暗变量，`pack.workshop` 提供房间、编舞与日程的资源地址和助手实现。
- `visual.3d.embodiment` 携带 `message_id`、`emotion`、`motion_tag`、`gaze_target`，可带 `turn_id`、`attempt_id`。3D 舞台据此更新动作、情绪与注视方向，主窗按消息更新头像。
- `visual.3d.lip_sync` 携带 `message_id`、`energy`（0–1 的语音能量）。朗读开始后发布，3D 舞台只让当前播放的消息驱动口型；能量帧不写 SQLite。
- `interaction.3d.touch` 已接入主窗画架与伙伴窗。请求携带 `conversation_id`、`character_id`、`hit_zone`（`head`、`face`、`eyes`、`hand`、`shoulder`、`body`）、`gesture`（`tap`、`double_tap`、`long_press`、`drag`）和 `timestamp`（带时区的 ISO 8601 或 Unix 毫秒整数）。舞台先在本地反馈；Sidecar 发布 `user.touch`，合并同批触摸，由角色决定是否出声以及如何表达神态。

[舞台信号处理](../../desktop/src/windows/stage-3d/easel/useStageSignals.ts#L46)结合对话进度、语音输入与播放状态，推导 `idle`、`listening`、`vad_active`、`thinking` 或 `speaking`。

## 三、事件信封与订阅

[Sidecar 事件发布器](../../src/phainon_agent/backend/sidecar_events.py#L18)统一生成信封。`stream_id` 标识 Sidecar 本次运行，`sequence` 在进程内递增。`storage_cursor` 是 SQLite 持久事件游标，用于重连补齐。会话事件均带 `payload.conversation_id`。通道包括 `conversation`、`execution`、`visual`、`voice` 和 `remote`。实时口型与远程控制信号没有 `storage_cursor`。

```json
{
  "kind": "event",
  "stream_id": "sidecar-boot-uuid",
  "sequence": 42,
  "storage_cursor": 116,
  "channel": "visual",
  "event": "visual.pixel.state_changed",
  "timestamp": "2026-11-25T13:20:00.123+00:00",
  "payload": {
    "conversation_id": "conv-001",
    "pixel_state": "WAITING_APPROVAL",
    "active_subagents": [],
    "approval": {
      "approval_id": "apr-009",
      "tool_name": "run_command",
      "summary": "npm run build"
    }
  }
}
```

- **桌面**：Sidecar 用 stdio JSONL 收发 RPC 和事件。Tauri 将 stdout 上的事件转发为 `sidecar-event`，主窗和伙伴窗监听；历史通过 `events.list` 查询。`sidecar-status` 是 Tauri 的独立连接状态通知。`remote.status.changed` 提醒桌面远程设置重新查询状态。
- **手机远程端**：认证后的 WebSocket `/remote/events` 按当前授权会话和 `after` 游标回放，然后推送实时事件。`ready` 和 `replay-complete` 分别标记回放起点与完成游标。[远程事件投影](../../src/phainon_agent/backend/remote_events.py#L4)只投递白名单内的事件与字段，并保护凭据和不可见路径。例如用量、记忆、触摸和语音事件不投递。`remote.artwork.changed` 是带 `revision` 的实时信号，没有持久游标，手机据此刷新当前会话的画作。
- **共享会话**：认证后的 `/remote/session` 携带当前角色名、委派对象名称、主题皮肤 `theme_skin`、默认明暗模式 `theme_mode` 和明暗变量表 `theme_tokens`。切换共享会话后，手机重新读取会话与角色主题。
