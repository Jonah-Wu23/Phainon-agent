import asyncio
from datetime import UTC, datetime
from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core import orchestrator
from phainon_agent.storage.sqlite import SQLiteStore


@pytest.mark.asyncio
async def test_touch_counts_follow_gestures_and_replay_after_reopen(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(orchestrator, '_TOUCH_WINDOW', 0.5)
    database = tmp_path / 'touch.sqlite3'
    published = []
    with SQLiteStore(database) as store:
        app = Sidecar(store, published.append, tmp_path)
        opened = await app.dispatch('conversation.open', {'project_path': str(tmp_path)})
        cid = opened['conversation_id']
        await app.dispatch('settings.connections.save', {'dialogue': {
            'channel': 'dsh_subscription', 'provider': 'deepseek-account', 'model': 'deepseek-chat',
        }})
        request = {'conversation_id': cid, 'character_id': 'phainon', 'hit_zone': 'head', 'gesture': 'tap'}
        dispatch = app.dispatch
        for changes in ({'character_id': 'unknown'}, {'hit_zone': 'feet'}, {'gesture': 'press'},
                        {'timestamp': False}, {'timestamp': '2026-11-25T13:20:00'}):
            with pytest.raises(ValueError):
                await dispatch('interaction.3d.touch', {**request, 'timestamp': datetime.now(UTC).isoformat(),
                                                       **changes})

        # 保持会话回复锁，验证触摸先产生记录、排队等待同一个角色回复槽。
        async with app.contexts[cid]._speech_lock:
            try:
                first = await dispatch('interaction.3d.touch', {**request, 'timestamp': datetime.now(UTC).isoformat()})
                second = await dispatch('interaction.3d.touch', {
                    **request, 'timestamp': int(datetime.now(UTC).timestamp() * 1000),
                })
                await asyncio.sleep(0.2)
                third = await dispatch('interaction.3d.touch', {
                    **request, 'timestamp': datetime.now(UTC).isoformat(),
                })
                assert second == {**first, 'count': 2}
                assert third == {**first, 'count': 3}
                assert len(app.tasks[cid]) == 1

                # 越过首次触摸的截止时间，并留在按第三次触摸重算的窗口内。
                await asyncio.sleep(0.4)
                fourth = await dispatch('interaction.3d.touch', {
                    **request, 'timestamp': datetime.now(UTC).isoformat(),
                })
                fifth = await dispatch('interaction.3d.touch', {
                    **request, 'hit_zone': 'hand', 'gesture': 'long_press', 'timestamp': datetime.now(UTC).isoformat(),
                })
                assert fourth['message_id'] != first['message_id']
                assert fourth['count'] == 1
                assert fifth['message_id'] != fourth['message_id']
                assert len(app.tasks[cid]) == 2
            finally:
                await app.turn_tasks.aclose()
                await app.connections.aclose()

        assert [frame['event'] for frame in published] == ['user.touch'] * 5
        assert [frame['payload']['count'] for frame in published] == [1, 2, 3, 1, 1]
        assert published[1]['payload']['message_id'] == first['message_id']
        assert all(frame['channel'] == 'conversation' for frame in published)
        assert store.dialogue_history(cid) == []

    with SQLiteStore(database) as store:
        reopened = Sidecar(store, published.append, tmp_path)
        await reopened.dispatch('conversation.open', {'conversation_id': cid})
        assert await reopened.dispatch('events.list', {'conversation_id': cid}) == published


@pytest.mark.asyncio
async def test_unconfigured_touch_is_accepted_and_failure_identifies_record(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(orchestrator, '_TOUCH_WINDOW', 0.05)
    published = []
    with SQLiteStore(tmp_path / 'touch.sqlite3') as store:
        app = Sidecar(store, published.append, tmp_path)
        opened = await app.dispatch('conversation.open', {'project_path': str(tmp_path)})
        cid = opened['conversation_id']
        try:
            response = await app.dispatch('interaction.3d.touch', {
                'conversation_id': cid, 'character_id': 'phainon', 'hit_zone': 'head', 'gesture': 'tap',
                'timestamp': datetime.now(UTC).isoformat(),
            })
            assert response['accepted'] is True
            assert [frame['event'] for frame in published] == ['user.touch']
            assert published[0]['payload']['message_id'] == response['message_id']
            await asyncio.gather(*app.tasks[cid].values())
        finally:
            await app.turn_tasks.aclose()
            await app.connections.aclose()

        assert [frame['event'] for frame in published] == ['user.touch', 'conversation.failed']
        failure = published[-1]['payload']
        assert failure['turn_id'] == response['message_id']
        assert failure['code'] == 'ValueError'
        assert failure['message']
        assert await app.dispatch('events.list', {'conversation_id': cid}) == published
