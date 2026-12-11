from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

PermissionPreset = Literal["read-only", "workspace-write", "danger-full-access", "auto"]
SandboxMode = Literal["read-only", "workspace-write", "danger-full-access"]
ApprovalOutcome = Literal["allowed-once", "rejected", "cancelled"]
ApprovalPolicy = Literal["ask", "never"]
AmendSource = Literal["user", "character"]
EngineEventType = Literal[
    "turn.started", "assistant.thinking", "assistant.delta", "tool.started", "tool.output",
    "tool.completed", "subagent.spawned", "subagent.completed", "approval.requested",
    "approval.resolved", "permission.changed", "usage.updated", "turn.completed",
    "turn.failed", "turn.cancelled",
]


@dataclass(frozen=True, slots=True)
class ProjectRef:
    cwd: Path


@dataclass(frozen=True, slots=True)
class ModelSelection:
    provider: str
    model: str
    reasoning_effort: str | None = None


@dataclass(frozen=True, slots=True)
class EngineSessionRef:
    driver_id: str
    session_id: str
    project_cwd: Path
    model: ModelSelection


@dataclass(frozen=True, slots=True)
class TaskRequest:
    task_id: str
    turn_id: str
    prompt: str


@dataclass(frozen=True, slots=True)
class WorkspaceToolReplay:
    task_id: str
    turn_id: str
    original_native_turn: int
    original_call_id: str


@dataclass(frozen=True, slots=True)
class TaskAmendment:
    turn_id: str
    text: str
    # 编排器根据发送者填写来源；只有未经改写的真人消息可标为 user。
    source: AmendSource


@dataclass(frozen=True, slots=True)
class ProviderModelInfo:
    provider: str
    model: str
    name: str | None = None
    description: str | None = None
    badge: str | None = None
    input_modalities: tuple[str, ...] = ()
    display_name: str | None = None
    source: str = "native"
    source_version: str | None = None
    registered: bool = True
    status: str = "ok"
    tools: str = "unknown"
    error: str | None = None


@dataclass(frozen=True, slots=True)
class DriverCapabilities:
    permission_presets: tuple[PermissionPreset, ...]
    supports_resume: bool
    supports_cancel: bool
    streams_assistant: bool
    streams_tool_output: bool
    native_approvals: bool
    supports_steer: bool = False
    supports_queued_followup: bool = False


@dataclass(frozen=True, slots=True)
class PermissionState:
    preset: PermissionPreset
    sandbox: SandboxMode
    approval: ApprovalPolicy


@dataclass(frozen=True, slots=True)
class NormalizedEngineEvent:
    event_type: EngineEventType
    turn_id: str
    payload: dict[str, Any]


class ExecutionDriver(ABC):
    driver_id: str

    @abstractmethod
    async def probe_capabilities(self) -> DriverCapabilities: ...

    @abstractmethod
    async def list_models(self) -> list[ProviderModelInfo]: ...

    @abstractmethod
    async def open_session(
        self,
        project: ProjectRef,
        stored_ref: EngineSessionRef | None = None,
        *,
        permission_preset: PermissionPreset | None = None,
        developer_instructions: str | None = None,
        model_override: ModelSelection | None = None,
    ) -> EngineSessionRef: ...

    @abstractmethod
    async def set_permission_preset(
        self, session_ref: EngineSessionRef, preset: PermissionPreset
    ) -> PermissionState: ...

    @abstractmethod
    def run_turn(
        self, session_ref: EngineSessionRef, request: TaskRequest
    ) -> AsyncIterator[NormalizedEngineEvent]: ...

    @abstractmethod
    def replay_workspace_tool(
        self, session_ref: EngineSessionRef, request: WorkspaceToolReplay,
    ) -> AsyncIterator[NormalizedEngineEvent]: ...

    @abstractmethod
    async def steer_turn(self, session_ref: EngineSessionRef, amendment: TaskAmendment) -> None: ...

    @abstractmethod
    def queue_followup(
        self, session_ref: EngineSessionRef, active_turn_id: str, request: TaskRequest,
    ) -> AsyncIterator[NormalizedEngineEvent]: ...

    @abstractmethod
    async def resolve_approval(
        self, session_ref: EngineSessionRef, approval_id: str, outcome: ApprovalOutcome
    ) -> None: ...

    @abstractmethod
    async def cancel_turn(self, session_ref: EngineSessionRef, turn_id: str) -> None: ...

    @abstractmethod
    async def aclose(self) -> None: ...
