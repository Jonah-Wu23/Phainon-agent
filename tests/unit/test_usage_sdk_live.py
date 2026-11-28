import os
from pathlib import Path
from uuid import uuid4

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.execution import ModelSelection, ProjectRef, TaskRequest
from phainon_agent.drivers.execution.dsh_sdk import DshSdkDriver
from phainon_agent.storage.sqlite import SQLiteStore

pytestmark = [
    pytest.mark.live_dsh,
    pytest.mark.skipif(os.getenv("PHAINON_LIVE_USAGE_TEST") != "1", reason="需已登录的桌面 DSH"),
]


async def test_real_sdk_usage_is_persisted_and_deduplicated_on_reopen(tmp_path: Path) -> None:
    database = tmp_path / "usage.sqlite3"
    workspace = tmp_path / "workspace"
    workspace.mkdir()
    library = tmp_path / "app" / "library"
    conversation_id = uuid4().hex
    request = TaskRequest(uuid4().hex, uuid4().hex, "Reply with exactly PHASE2-USAGE. Do not use tools.")
    route = ModelSelection("codex-chatgpt", "gpt-6.2-sol", "low")
    output = []
    stream = []
    with SQLiteStore(database) as store:
        sidecar = Sidecar(store, output.append, library)
        sidecar.open({"conversation_id": conversation_id, "project_path": str(workspace)})
        ctx = sidecar.contexts[conversation_id]
        async with DshSdkDriver(default_model=route) as driver:
            session = await driver.open_session(ProjectRef(workspace), permission_preset="read-only")
            async for event in driver.run_turn(session, request):
                stream.append(event)
                if event.event_type == "usage.updated":
                    await sidecar.emit(ctx, event.event_type, {**event.payload, "turn_id": event.turn_id})
        assert stream[-1].event_type == "turn.completed", stream[-1].payload
        usage, = [event for event in stream if event.event_type == "usage.updated"]
        assert usage.turn_id == request.turn_id
        persisted, = output
        assert store.list_events(conversation_id) == [persisted]
        payload = persisted["payload"]
        total = payload["input_tokens"] + payload["output_tokens"]
        assert total == payload["session_total_tokens"] > 0
    with SQLiteStore(database) as store:
        sidecar = Sidecar(store, output.append, library)
        sidecar.open({"conversation_id": conversation_id})
        ctx = sidecar.contexts[conversation_id]
        await sidecar.emit(ctx, usage.event_type, {**usage.payload, "turn_id": usage.turn_id})
        assert store.get_usage_total(conversation_id) == total
        assert store.list_events(conversation_id) == output == [persisted]
    print(f"真实 SDK: {payload['input_tokens']=}, {payload['output_tokens']=}, {total=}, "
          f"{persisted['storage_cursor']=}; 重开后事件数={len(output)}，累计={total}")
