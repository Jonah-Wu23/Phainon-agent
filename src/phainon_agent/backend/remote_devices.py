from __future__ import annotations

import hashlib
import hmac
import secrets
import time
from datetime import datetime, timezone

from phainon_agent.storage.sqlite import SQLiteStore


PROFILE_ID = "remote_devices"
CODE_TTL_SECONDS = 300
MAX_PAIRING_FAILURES = 5
TOKEN_ABSOLUTE_TTL_SECONDS = 30 * 86400
TOKEN_IDLE_TTL_SECONDS = 7 * 86400
TOKEN_REFRESH_PERSIST_INTERVAL = 300


def _iso(timestamp: float) -> str:
    return datetime.fromtimestamp(timestamp, timezone.utc).isoformat()


def _timestamp(value: str) -> float:
    return datetime.fromisoformat(value).timestamp()


def _digest(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


class PairingError(ValueError):
    def __init__(self, message: str, *, code: str) -> None:
        super().__init__(message)
        self.code = code


class RemoteDevices:
    def __init__(self, store: SQLiteStore) -> None:
        self._store = store
        profile = store.get_driver_profile(PROFILE_ID)
        self._devices: dict[str, dict] = {} if profile is None else profile["devices"]
        self._code_digest: str | None = None
        self._code_deadline = 0.0
        self._failures = 0
        self._persisted_at = time.monotonic()

    def _persist(self) -> None:
        self._store.save_driver_profile(PROFILE_ID, {"devices": self._devices})
        self._persisted_at = time.monotonic()

    @staticmethod
    def _public(device: dict) -> dict:
        return {key: device[key] for key in ("device_id", "name", "paired_at", "last_seen_at")}

    def issue(self) -> dict:
        code = f"{secrets.randbelow(1_000_000):06d}"
        self._code_digest = _digest(code)
        self._code_deadline = time.monotonic() + CODE_TTL_SECONDS
        self._failures = 0
        return {"code": code, "expires_at": _iso(time.time() + CODE_TTL_SECONDS)}

    def clear_code(self) -> None:
        self._code_digest = None
        self._code_deadline = 0.0
        self._failures = 0

    def claim(self, code: str, name: str) -> tuple[str, dict]:
        if self._code_digest is None:
            raise PairingError("配对码无效", code="invalid_code")
        if time.monotonic() >= self._code_deadline:
            self.clear_code()
            raise PairingError("配对码已过期", code="expired_code")
        if not hmac.compare_digest(_digest(code), self._code_digest):
            self._failures += 1
            if self._failures >= MAX_PAIRING_FAILURES:
                self.clear_code()
                raise PairingError("配对码错误次数已用尽", code="code_exhausted")
            raise PairingError("配对码无效", code="invalid_code")
        self.clear_code()
        token = secrets.token_urlsafe(32)
        now = _iso(time.time())
        device = {
            "device_id": secrets.token_hex(16),
            "name": name,
            "paired_at": now,
            "last_seen_at": now,
            "token_digest": _digest(token),
        }
        self._devices[device["device_id"]] = device
        self._persist()
        return token, self._public(device)

    def authorize(self, token: str, *, touch: bool = True) -> str | None:
        digest = _digest(token)
        for device in self._devices.values():
            if not hmac.compare_digest(digest, device["token_digest"]):
                continue
            now = time.time()
            expires = min(
                _timestamp(device["paired_at"]) + TOKEN_ABSOLUTE_TTL_SECONDS,
                _timestamp(device["last_seen_at"]) + TOKEN_IDLE_TTL_SECONDS,
            )
            if now >= expires:
                return None
            if touch:
                device["last_seen_at"] = _iso(now)
                if time.monotonic() - self._persisted_at >= TOKEN_REFRESH_PERSIST_INTERVAL:
                    self._persist()
            return device["device_id"]
        return None

    def list(self) -> list[dict]:
        return [self._public(device) for device in self._devices.values()]

    def revoke(self, device_id: str) -> bool:
        if device_id not in self._devices:
            return False
        del self._devices[device_id]
        self._persist()
        return True
