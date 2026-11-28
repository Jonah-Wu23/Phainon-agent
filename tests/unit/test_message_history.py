from pathlib import Path

import pytest

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.dialogue import AssistantReply, CharacterTurn
from phainon_agent.storage.sqlite import SQLiteStore


@pytest.mark.asyncio
async def test_reopen_preserves_expression_and_leaves_old_messages_unchanged(tmp_path: Path):
    database = tmp_path / 'history.sqlite3'
    events = []
    legacy = {'message_id': 'old', 'role': 'character', 'text': '早。'}
    cue = {'emotion': 'worried', 'gaze_target': 'user'}
    with SQLiteStore(database) as store:
        app = Sidecar(store, events.append, tmp_path)
        opened = await app.dispatch('conversation.open', {'project_path': str(tmp_path)})
        cid = opened['conversation_id']
        store.append_message(cid, legacy)
        reply = CharacterTurn.model_validate({'speech': '路上小心。', 'embodiment': cue, 'delegation': None})
        app.completed_replies['new'] = reply
        await app.emit(app.contexts[cid], 'character.completed', {
            'message_id': 'new', 'text': '路上小心。', 'embodiment': cue,
        })
    with SQLiteStore(database) as store:
        reopened = await Sidecar(store, events.append, tmp_path).dispatch(
            'conversation.open', {'conversation_id': cid},
        )
        old, new = reopened['messages']
        history = store.dialogue_history(cid)
        assert history == [('assistant', old['text']), ('assistant', new['text'])]
        assert isinstance(history[-1][1], AssistantReply)
        assert CharacterTurn.model_validate_json(history[-1][1].dialogue_json) == reply
        assert 'dialogue_json' not in new and 'dialogue_json' not in events[0]['payload']
        assert old == legacy
        assert new['embodiment'] == cue
        assert new['timestamp'] == events[0]['timestamp']
