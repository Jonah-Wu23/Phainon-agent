import hashlib
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from phainon_agent.backend.remote_devices import PROFILE_ID, PairingError, RemoteDevices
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
