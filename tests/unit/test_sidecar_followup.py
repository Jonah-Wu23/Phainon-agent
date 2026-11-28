import asyncio
from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore


class ControlledOperations:
    def __init__(self):
        self.original_started = asyncio.Event()
        self.followup_started = asyncio.Event()
        self.finish_original = asyncio.Event()
        self.finish_followup = asyncio.Event()
        self.followups = []

    async def send(self, ctx, text, *, emit, history):
        ctx.active_turn_id = "source-turn"
        self.original_started.set()
        await self.finish_original.wait()
        if ctx.active_turn_id == "source-turn":
            ctx.active_turn_id = None

    async def followup(self, ctx, turn_id, text, *, emit, history):
        self.followups.append((turn_id, text))
        self.followup_started.set()
        await self.finish_followup.wait()
        raise RuntimeError("追发执行失败")


@pytest.mark.asyncio
@pytest.mark.parametrize("original_finishes_first", [True, False])
async def test_followup_and_original_release_only_their_own_slots(
    tmp_path: Path, original_finishes_first: bool
) -> None:
    operations = ControlledOperations()
    output = []
    running = []
    with SQLiteStore(tmp_path / "sidecar.sqlite3") as store:
        sidecar = Sidecar(store, output.append, tmp_path / "library")
        sidecar.engine = operations
        opened = await sidecar.dispatch("conversation.open", {"project_path": str(tmp_path)})
        cid = opened["conversation_id"]
        send = {"conversation_id": cid, "text": "检查项目"}
        followup = {"conversation_id": cid, "turn_id": "source-turn", "text": "继续检查"}
        try:
            async with asyncio.timeout(5):
                assert await sidecar.dispatch("conversation.send", send) == {"accepted": True}
                original = sidecar.tasks[cid][None]
                running.append(original)
                await operations.original_started.wait()
                assert await sidecar.dispatch("execution.followup", followup) == {"accepted": True}
                queued = sidecar.tasks[cid]["source-turn"]
                running.append(queued)
                await operations.followup_started.wait()

                with pytest.raises(ValueError, match="只可排队一条"):
                    await sidecar.dispatch("execution.followup", followup)
                assert sidecar.tasks[cid] == {None: original, "source-turn": queued}

                if original_finishes_first:
                    operations.finish_original.set()
                    await original
                    assert sidecar.tasks[cid] == {"source-turn": queued}
                    sidecar.contexts[cid].active_turn_id = "new-turn"
                else:
                    operations.finish_followup.set()
                    await queued
                    assert sidecar.tasks[cid] == {None: original}

                assert await sidecar.dispatch("conversation.send", send) == {"accepted": True}
                concurrent = next(task for key, task in sidecar.tasks[cid].items() if isinstance(key, tuple))
                running.append(concurrent)
                operations.finish_original.set()
                operations.finish_followup.set()
                await asyncio.gather(original, queued, concurrent)
                assert cid not in sidecar.tasks
                assert operations.followups == [("source-turn", "继续检查")]

                events = await sidecar.dispatch("events.list", {"conversation_id": cid})
                assert events == output
                assert [event["event"] for event in events] == ["execution.followup.failed"] * 2
                assert events[0]["payload"]["code"] == "FollowupAlreadyQueued"
                assert events[1]["payload"] == {
                    "conversation_id": cid,
                    "source_turn_id": "source-turn",
                    "code": "RuntimeError",
                    "message": "追发执行失败",
                }

                assert await sidecar.dispatch("conversation.send", send) == {"accepted": True}
                next_task = sidecar.tasks[cid][None]
                running.append(next_task)
                await next_task
                assert cid not in sidecar.tasks
        finally:
            for task in running:
                if not task.done():
                    task.cancel()
            await asyncio.gather(*running, return_exceptions=True)
