from dataclasses import asdict, dataclass, replace
from datetime import datetime
from typing import Any, Literal

from phainon_agent.core.execution import NormalizedEngineEvent

PixelState = Literal[
    "IDLE", "DISCUSSING", "DELEGATING", "READING", "CODING", "RUNNING_CMD",
    "WAITING_APPROVAL", "CELEBRATE", "ERROR_ALERT", "VERDICT_SPEAKING",
]
ConversationVisualEvent = Literal[
    "user.message", "character.speaking", "character.turn.completed",
    "delegation.dispatched", "character.verdict.started", "character.verdict.completed",
]
VisualEventType = Literal[
    "visual.pixel.state_changed", "visual.3d.load_character", "visual.3d.scene_preset",
    "visual.3d.pipeline_stage", "visual.3d.embodiment", "visual.3d.lip_sync",
    "visual.3d.render_lifecycle",
]
_WORKING = {"DELEGATING", "READING", "CODING", "RUNNING_CMD"}
_TOOL_STATES: dict[str, PixelState] = {
    "read": "READING", "search": "READING", "write": "CODING", "shell": "RUNNING_CMD",
}
_CONVERSATION_TRANSITIONS: dict[tuple[PixelState, ConversationVisualEvent], PixelState] = {
    ("IDLE", "user.message"): "DISCUSSING",
    ("IDLE", "character.speaking"): "DISCUSSING",
    ("DISCUSSING", "character.turn.completed"): "IDLE",
    ("DISCUSSING", "delegation.dispatched"): "DELEGATING",
    ("CELEBRATE", "character.verdict.started"): "VERDICT_SPEAKING",
    ("ERROR_ALERT", "character.verdict.started"): "VERDICT_SPEAKING",
    ("VERDICT_SPEAKING", "character.verdict.completed"): "IDLE",
}


@dataclass(frozen=True, slots=True)
class VisualStageEvent:
    stream_id: str
    sequence: int
    event: VisualEventType
    timestamp: datetime
    payload: dict[str, Any]
    channel: Literal["visual"] = "visual"
    kind: Literal["event"] = "event"

    def to_wire(self) -> dict[str, Any]:
        timestamp = self.timestamp.isoformat(timespec="milliseconds")
        if timestamp.endswith("+00:00"):
            timestamp = timestamp[:-6] + "Z"
        return {**asdict(self), "timestamp": timestamp}


@dataclass(frozen=True, slots=True)
class PixelApproval:
    approval_id: str
    tool_name: str
    summary: str


@dataclass(frozen=True, slots=True)
class VisualStateMachine:
    pixel_state: PixelState = "IDLE"
    approval: PixelApproval | None = None
    active_subagents: tuple[str, ...] = ()
    resume_state: PixelState | None = None

    def on_conversation(self, event: ConversationVisualEvent) -> "VisualStateMachine":
        state = _CONVERSATION_TRANSITIONS.get((self.pixel_state, event), self.pixel_state)
        return replace(self, pixel_state=state)

    def on_execution(self, event: NormalizedEngineEvent) -> "VisualStateMachine":
        payload = event.payload
        match event.event_type:
            case "turn.started" if self.pixel_state in {"IDLE", "DISCUSSING"}:
                return replace(self, pixel_state="DELEGATING")
            case "approval.requested" if self.pixel_state in _WORKING:
                return replace(
                    self,
                    pixel_state="WAITING_APPROVAL",
                    approval=PixelApproval(
                        payload["approval_id"], payload["tool_name"], payload["summary"]
                    ),
                    resume_state=self.pixel_state,
                )
            case "approval.resolved" if self.approval is not None:
                if payload["approval_id"] == self.approval.approval_id:
                    # 单个工具审批无论放行还是被拒，原生回合仍继续运行，恢复至审批前工作态；
                    # 仅由 turn.completed / turn.failed / turn.cancelled 终结工作态。
                    restored = self.resume_state if self.resume_state in _WORKING else "CODING"
                    return replace(self, pixel_state=restored, approval=None, resume_state=None)
            case "tool.started" if self.pixel_state in _WORKING:
                state = _TOOL_STATES.get(payload["category"], self.pixel_state)
                return replace(self, pixel_state=state)
            case "subagent.spawned":
                subagent_id = payload["subagent_id"]
                if subagent_id not in self.active_subagents:
                    return replace(self, active_subagents=(*self.active_subagents, subagent_id))
            case "subagent.completed":
                return replace(
                    self,
                    active_subagents=tuple(
                        agent for agent in self.active_subagents if agent != payload["subagent_id"]
                    ),
                )
            case "turn.completed" if self.pixel_state in _WORKING:
                return VisualStateMachine(pixel_state="CELEBRATE")
            case "turn.failed" if self.pixel_state in _WORKING or self.approval is not None:
                return VisualStateMachine(pixel_state="ERROR_ALERT")
            case "turn.cancelled":
                return VisualStateMachine()
        return self

    def pixel_event(
        self, *, conversation_id: str, stream_id: str, sequence: int, timestamp: datetime
    ) -> VisualStageEvent:
        return VisualStageEvent(
            stream_id=stream_id,
            sequence=sequence,
            event="visual.pixel.state_changed",
            timestamp=timestamp,
            payload={
                "conversation_id": conversation_id,
                "pixel_state": self.pixel_state,
                "active_subagents": list(self.active_subagents[:3]),
                "approval": asdict(self.approval) if self.approval else None,
            },
        )
