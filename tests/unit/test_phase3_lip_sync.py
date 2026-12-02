from pathlib import Path

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore


async def test_lip_sync_does_not_enter_history(tmp_path: Path) -> None:
    live = []
    with SQLiteStore(tmp_path / 'lip_sync.sqlite3') as store:
        sidecar = Sidecar(store, live.append, tmp_path / 'library')
        opened = await sidecar.dispatch('conversation.open', {'project_path': str(tmp_path)})
        cid = opened['conversation_id']
        ctx = sidecar.contexts[cid]
        message = {'message_id': 'm1'}
        await sidecar.emit(ctx, 'voice.playback.state', {**message, 'state': 'playing'})
        await sidecar.emit(ctx, 'visual.3d.lip_sync', {**message, 'energy': 0.5})
        await sidecar.emit(ctx, 'visual.3d.lip_sync', {**message, 'energy': 0.0})
        await sidecar.emit(ctx, 'voice.playback.state', {**message, 'state': 'idle'})
        playing, lip, zero, idle = live[-4:]
        assert [f['sequence'] for f in (playing, lip, zero, idle)] == list(
            range(playing['sequence'], playing['sequence'] + 4),
        )
        assert lip['event'] == zero['event'] == 'visual.3d.lip_sync'
        assert lip['channel'] == zero['channel'] == 'visual'
        assert 'storage_cursor' not in lip and 'storage_cursor' not in zero
        assert lip['payload'] == {**message, 'conversation_id': cid, 'energy': 0.5}
        assert zero['payload'] == {**message, 'conversation_id': cid, 'energy': 0.0}
        assert store.list_events(cid)[-2:] == [playing, idle]
