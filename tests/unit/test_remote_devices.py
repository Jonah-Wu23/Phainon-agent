import hashlib
import json
from datetime import datetime, timedelta, timezone
from io import BytesIO
from pathlib import Path
from uuid import uuid4

import pytest
from aiohttp.test_utils import TestClient, TestServer
from PIL import Image

from phainon_agent.backend.connections import ConnectionService
from phainon_agent.backend.remote_devices import PROFILE_ID, PairingError, RemoteDevices
from phainon_agent.backend.remote_events import RemoteEventView
from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore


def test_pair_once_and_keep_only_digest_across_restart(tmp_path: Path) -> None:
    database = tmp_path / "remote.sqlite3"
    with SQLiteStore(database) as store:
        devices = RemoteDevices(store)
        issued = devices.issue()
        assert len(issued["code"]) == 6 and issued["code"].isascii()
        assert issued["code"].isdigit()
        remaining = datetime.fromisoformat(issued["expires_at"]).timestamp()
        assert abs(remaining - datetime.now(timezone.utc).timestamp() - 300) < 1
        token, device = devices.claim(issued["code"], "手机")
        assert set(device) == {"device_id", "name", "paired_at", "last_seen_at"}
        assert datetime.fromisoformat(device["paired_at"]).tzinfo is not None
        assert devices.list() == [device]
        with pytest.raises(ValueError):
            devices.claim(issued["code"], "另一台手机")
        persisted = json.dumps(store.get_driver_profile(PROFILE_ID))
        assert (token in persisted) is False
        assert (hashlib.sha256(token.encode()).hexdigest() in persisted) is True
    assert (token.encode() in database.read_bytes()) is False
    with SQLiteStore(database) as store:
        devices = RemoteDevices(store)
        assert (devices.authorize(token) == device["device_id"]) is True
        assert devices.revoke(device["device_id"]) is True
        assert devices.revoke(device["device_id"]) is False
        assert (devices.authorize(token) is None) is True
        assert devices.list() == []
    with SQLiteStore(database) as store:
        assert (RemoteDevices(store).authorize(token) is None) is True


def test_five_wrong_attempts_exhaust_one_global_code(tmp_path: Path) -> None:
    with SQLiteStore(tmp_path / "remote.sqlite3") as store:
        devices = RemoteDevices(store)
        code = devices.issue()["code"]
        wrong = str((int(code) + 1) % 1_000_000).zfill(6)
        for attempt in range(5):
            with pytest.raises(PairingError) as error:
                devices.claim(wrong, f"设备 {attempt}")
            assert (code in str(error.value)) is False
            assert error.value.code == ("code_exhausted" if attempt == 4 else "invalid_code")
        with pytest.raises(PairingError):
            devices.claim(code, "手机")
        assert devices.list() == []
        token, device = devices.claim(devices.issue()["code"], "手机")
        assert (devices.authorize(token) == device["device_id"]) is True


def test_clear_code_and_restart_drop_pending_code(tmp_path: Path) -> None:
    database = tmp_path / "remote.sqlite3"
    with SQLiteStore(database) as store:
        devices = RemoteDevices(store)
        code = devices.issue()["code"]
        devices.clear_code()
        with pytest.raises(PairingError):
            devices.claim(code, "手机")
        code = devices.issue()["code"]
    with SQLiteStore(database) as store:
        with pytest.raises(PairingError):
            RemoteDevices(store).claim(code, "手机")


def test_authorization_refresh_is_throttled_and_public_metadata_is_detached(tmp_path: Path) -> None:
    with SQLiteStore(tmp_path / "remote.sqlite3") as store:
        devices = RemoteDevices(store)
        token, device = devices.claim(devices.issue()["code"], "手机")
        persisted = store.get_driver_profile(PROFILE_ID)
        for _ in range(10):
            assert (devices.authorize(token) == device["device_id"]) is True
        assert store.get_driver_profile(PROFILE_ID) == persisted
        assert devices.list()[0]["last_seen_at"] >= device["last_seen_at"]
        device["name"] = "改名"
        listed = devices.list()[0]
        assert listed["name"] == "手机"
        listed["name"] = "再次改名"
        assert devices.list()[0]["name"] == "手机"


def test_event_stream_passive_checks_do_not_extend_device_authorization(tmp_path: Path) -> None:
    with SQLiteStore(tmp_path / 'remote.sqlite3') as store:
        initial = RemoteDevices(store)
        token, device = initial.claim(initial.issue()['code'], '远程信笺')
        active = initial.list()[0]['last_seen_at']
        assert initial.authorize(token, touch=False) == device['device_id']
        assert initial.list()[0]['last_seen_at'] == active

        state = store.get_driver_profile(PROFILE_ID)
        assert state is not None
        record = state['devices'][device['device_id']]
        recent = datetime.now(timezone.utc)
        record['paired_at'] = (recent - timedelta(days=10)).isoformat()
        record['last_seen_at'] = (recent - timedelta(days=8)).isoformat()
        store.save_driver_profile(PROFILE_ID, state)
        assert RemoteDevices(store).authorize(token, touch=False) is None

        record['paired_at'] = (recent - timedelta(days=31)).isoformat()
        record['last_seen_at'] = recent.isoformat()
        store.save_driver_profile(PROFILE_ID, state)
        assert RemoteDevices(store).authorize(token, touch=False) is None


def test_remote_diff_keeps_normal_project_files_and_filters_credential_paths(tmp_path):
    allowed = ['config/settings.json', '.gitignore', '.github/workflows/ci.yml']
    blocked = ['.env', 'config/.env.local', 'config/worker.pem', '.git/config', 'id_ed25519']
    with SQLiteStore(tmp_path / 'remote.sqlite3') as store:
        view = RemoteEventView(ConnectionService(store))
        files = allowed + blocked
        completed = view.frame({'event': 'turn.completed', 'payload': {
            'conversation_id': 'letter', 'changed_files': files,
        }}, 'letter', tmp_path)
        assert completed['payload']['changed_files'] == allowed
        changes = [{'path': path, 'oldText': '前', 'newText': '后'} for path in files]
        tool = view.frame({'event': 'tool.completed', 'payload': {
            'conversation_id': 'letter', 'diff_summary': changes,
        }}, 'letter', tmp_path)
        assert tool['payload']['diff_summary'] == changes[:len(allowed)]


def test_remote_tool_diagnostics_keep_shape_and_redact_credentials(tmp_path, monkeypatch):
    credential = uuid4().hex
    monkeypatch.setenv('PHAINON_TEST_API_KEY', credential)
    hidden = '[凭据已保护]'
    examples = [
        ('tool.started', 'args', {'command': f'read {credential}', 'nested': [f'env={credential}']},
         {'command': f'read {hidden}', 'nested': [f'env={hidden}']}),
        ('tool.output', 'chunk', f'stdout {credential}\n', f'stdout {hidden}\n'),
        ('tool.completed', 'result', [f'内容 {credential}', 12], [f'内容 {hidden}', 12]),
        ('tool.completed', 'raw_error', {'message': f'tool failed: {credential}'},
         {'message': f'tool failed: {hidden}'}),
        ('turn.failed', 'raw_error', f'turn failed: {credential}', f'turn failed: {hidden}'),
    ]
    with SQLiteStore(tmp_path / 'remote.sqlite3') as store:
        view = RemoteEventView(ConnectionService(store))
        for event, field, original, expected in examples:
            frame = {'event': event, 'payload': {'conversation_id': 'letter', field: original}}
            assert view.frame(frame, 'letter', tmp_path)['payload'][field] == expected
            assert view.frame(frame, 'another-letter', tmp_path) is None


@pytest.mark.asyncio
async def test_paired_avatar_uses_custom_gallery_and_request_origin(tmp_path):
    gallery = tmp_path / 'gallery'
    gallery.mkdir()
    Image.new('RGB', (320, 240), (40, 88, 164)).save(gallery / 'portrait.png')
    with SQLiteStore(tmp_path / 'remote.sqlite3') as store:
        sidecar = Sidecar(store, lambda _frame: None, tmp_path / 'library')
        sidecar.desktop_preferences.save({'gallery_dir': str(gallery)})
        cid = sidecar.open({'project_path': str(tmp_path), 'character_id': 'phainon', 'timeline_id': 'pre34'})[
            'conversation_id']
        remote = sidecar.remote_service()
        await remote.select(cid, None, {'neutral': ['portrait.png', [.5, .5, .85]]})
        async with TestClient(TestServer(remote._app())) as client:
            remote._url = str(client.make_url('/')).rstrip('/')
            code = remote.issue()['pairing']['code']
            proxy = {'Host': 'letters.example.test', 'X-Forwarded-Proto': 'https',
                     'Origin': 'https://letters.example.test'}
            pair = await client.post('/remote/pair', json={'code': code, 'name': '手机'}, headers=proxy)
            assert pair.status == 200
            async with client.ws_connect('/remote/events', headers=proxy) as socket:
                assert (await socket.receive_json(timeout=2))['kind'] == 'ready'
                assert (await socket.receive_json(timeout=2))['kind'] == 'replay-complete'
            avatar = await client.get(f'/remote/avatar/neutral?conversation_id={cid}', headers=proxy)
            assert avatar.status == 200
            with Image.open(BytesIO(await avatar.read())) as portrait:
                assert portrait.size == (160, 160)
                assert all(abs(a - b) < 3 for a, b in zip(portrait.getpixel((80, 80)), (40, 88, 164), strict=True))
            for origin in ('https://other.example.test', 'http://letters.example.test'):
                wrong = await client.get('/remote/session', headers={**proxy, 'Origin': origin})
                assert wrong.status == 403
            selected = sidecar.open({'project_path': str(tmp_path), 'character_id': 'jingyuan'})
            await remote.select(selected['conversation_id'], None)
            session = await client.get('/remote/session', headers=proxy)
            assert session.status == 200
            role = (await session.json())['conversation']
            assert (role['character_name'], role['assistant_name'], role['theme_skin'], role['theme_mode']) == (
                '景元', '工造司机巧', 'jingyuan', 'light',
            )
            assert role['theme_tokens'] == sidecar.library.remote_presentation(
                sidecar.contexts[selected['conversation_id']].character_profile(),
            )['tokens']
