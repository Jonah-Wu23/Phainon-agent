import hmac
import json
import os
import secrets
from pathlib import Path

_FIELDS = {
    'user.message': ('message_id', 'text'),
    'character.delta': ('message_id', 'delta'),
    'character.completed': ('message_id', 'text', 'embodiment'),
    'character.verdict.started': ('turn_id',),
    'character.verdict.completed': ('turn_id', 'text'),
    'character.verdict.failed': ('turn_id', 'code', 'message'),
    'visual.3d.embodiment': ('message_id', 'turn_id', 'emotion', 'motion_tag', 'gaze_target'),
    'visual.pixel.state_changed': ('pixel_state', 'active_subagents', 'approval'),
    'conversation.failed': ('turn_id', 'code', 'message'),
    'delegation.dispatched': ('turn_id', 'task_id', 'summary', 'source_turn_id'),
    'turn.started': ('turn_id', 'task_id', 'model', 'permission_preset'),
    'turn.completed': ('turn_id', 'task_id', 'summary', 'changed_files'),
    'turn.cancelled': ('turn_id', 'task_id'),
    'turn.failed': ('turn_id', 'task_id', 'error_code'),
    'tool.started': ('turn_id', 'tool_call_id', 'tool_name', 'category', 'summary'),
    'tool.completed': ('turn_id', 'tool_call_id', 'ok', 'error_code', 'exit_code'),
    'approval.requested': ('approval_id', 'turn_id', 'call_id', 'tool_name', 'summary', 'reason', 'command_or_path'),
    'approval.resolved': ('approval_id', 'turn_id', 'outcome'),
    'permission.changed': ('preset',),
    'execution.followup.failed': ('turn_id', 'source_turn_id', 'code', 'message'),
    'subagent.spawned': ('turn_id', 'subagent_id', 'role', 'task_summary'),
    'subagent.completed': ('turn_id', 'subagent_id', 'ok', 'summary'),
}
_PRIVATE_PARTS = {'credentials', 'secrets', 'config', 'appdata', 'id_rsa', 'id_ed25519'}
_PRIVATE_SUFFIXES = {'.key', '.pem', '.p12', '.pfx', '.kdbx'}


def safe_project_path(workspace: Path, value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    candidate = (workspace / value).resolve()
    if not candidate.is_relative_to(workspace):
        return None
    path = candidate.relative_to(workspace)
    if not path.parts or path.suffix.lower() in _PRIVATE_SUFFIXES or any(
        part.startswith('.') or part.lower() in _PRIVATE_PARTS for part in path.parts
    ):
        return None
    return path.as_posix()


def _changes(workspace: Path, value: object) -> list[dict]:
    if not isinstance(value, list):
        return []
    changes = []
    for item in value:
        if not isinstance(item, dict) or not (path := safe_project_path(workspace, item.get('path'))):
            continue
        old, new = item.get('oldText'), item.get('newText')
        if (old is None or isinstance(old, str)) and isinstance(new, str):
            changes.append({'path': path, 'oldText': old, 'newText': new})
    return changes


class RemoteEventView:
    def __init__(self, connections) -> None:
        self.connections = connections
        self._operation_secret = secrets.token_bytes(32)
        self._env_secrets = tuple(sorted({value for key, value in os.environ.items()
                                         if value and ('API_KEY' in key.upper()
                                                       or key.upper() == 'ANTHROPIC_AUTH_TOKEN')},
                                         key=len, reverse=True))

    def clean(self, value):
        if isinstance(value, str):
            value = self.connections.redact_error(value)
            for secret in self._env_secrets:
                value = value.replace(secret, '[凭据已保护]')
            return value
        if isinstance(value, list):
            return [self.clean(item) for item in value]
        if isinstance(value, dict):
            return {key: self.clean(item) for key, item in value.items()}
        return value

    def frame(self, frame: dict, cid: str, workspace: Path) -> dict | None:
        payload = frame['payload']
        event = frame['event']
        fields = _FIELDS.get(event)
        if fields is None or payload.get('conversation_id') != cid:
            return None
        selected = {key: payload[key] for key in fields if key in payload}
        if event == 'turn.completed':
            selected['changed_files'] = [path for item in payload.get('changed_files', [])
                                         if (path := safe_project_path(workspace, item))]
        if event == 'tool.started' and isinstance(args := payload.get('args'), dict):
            # 保留操作关联，工具参数和授权理由继续留在电脑。
            operation = {key: value for key, value in args.items() if key not in ('sandbox_permissions', 'justification')}
            encoded = json.dumps([payload['tool_name'], operation], sort_keys=True, separators=(',', ':')).encode()
            selected['operation_id'] = hmac.digest(self._operation_secret, encoded, 'sha256').hex()
            selected['requested_elevation'] = args.get('sandbox_permissions') in ('workspace-write', 'danger-full-access')
        if event == 'tool.completed' and (diff := _changes(workspace, payload.get('diff_summary'))):
            selected['diff_summary'] = diff
        return {**frame, 'payload': self.clean({**selected, 'conversation_id': cid})}
