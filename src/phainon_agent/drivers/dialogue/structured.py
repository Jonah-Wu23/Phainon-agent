import json
import logging
import re
from collections.abc import AsyncIterable, AsyncIterator
from typing import Literal

from pydantic import ValidationError
from pydantic_core import from_json

from phainon_agent.core.dialogue import TurnControls


_LOG = logging.getLogger(__name__)
_JSON = json.JSONDecoder()
_CODE_FENCE = re.compile(r'(?:`{3,}|~{3,})[ \t]*(?:json|xml)?[ \t]*\r?\n', re.IGNORECASE)
_SPEECH = '<speech>'
_CONTROLS = ('<embodiment>', '<delegation>', '<memories>')
_XML_START = (_SPEECH, *_CONTROLS)
_XML_END = ('</speech>', *_CONTROLS)
_XML_END_PATTERN = re.compile('|'.join(map(re.escape, _XML_END)))


def parse_controls(raw: str) -> TurnControls:
    for opening in re.finditer(r'\{', raw):
        try:
            payload, _ = _JSON.raw_decode(raw, opening.start())
        except json.JSONDecodeError:
            continue
        break
    else:
        _LOG.warning('对话控制字段 %s 校验失败：%s', '<root>', 'json_invalid')
        return TurnControls()

    try:
        return TurnControls.model_validate(payload)
    except ValidationError as exc:
        invalid = {}
        for error in exc.errors(include_input=False, include_context=False, include_url=False):
            invalid.setdefault(error['loc'][0], error['type'])
        for field, reason in invalid.items():
            _LOG.warning('对话控制字段 %s 校验失败：%s', field, reason)
        return TurnControls.model_validate({key: value for key, value in payload.items()
                                            if key not in invalid})


def _speech_prefix(text: str) -> tuple[Literal['plain', 'xml', 'json'] | None, str]:
    payload = text.lstrip()
    if fence := _CODE_FENCE.match(payload):
        payload = payload[fence.end():].lstrip()
    elif payload in ('`', '``', '~', '~~') or (
        payload.startswith(('```', '~~~')) and '\n' not in payload
    ):
        return None, payload

    if payload.startswith(_XML_START):
        return 'xml', payload
    if any(tag.startswith(payload) for tag in _XML_START):
        return None, payload
    if payload.startswith('{'):
        after_brace = payload[1:].lstrip()
        if not after_brace:
            return None, payload
        if after_brace.startswith(('"', '}')):
            return 'json', payload
    return 'plain', text


async def _with_head(head: str, stream: AsyncIterator[str]) -> AsyncIterator[str]:
    yield head
    async for chunk in stream:
        yield chunk


async def _json_speech(stream: AsyncIterable[str]) -> AsyncIterator[str]:
    raw = rendered = ''
    async for chunk in stream:
        raw += chunk
        try:
            payload = from_json(raw, allow_partial='trailing-strings')
        except ValueError:
            continue
        speech = payload.get('speech') if isinstance(payload, dict) else None
        if isinstance(speech, str) and speech.startswith(rendered) and speech != rendered:
            yield speech[len(rendered):]
            rendered = speech


async def _text_speech(stream: AsyncIterable[str], *, xml: bool) -> AsyncIterator[str]:
    waiting_for_speech, finished = xml, False
    pending = ''
    async for chunk in stream:
        if finished:
            continue
        pending += chunk
        if waiting_for_speech:
            _, opened, speech = pending.partition(_SPEECH)
            if not opened:
                pending = pending[-(len(_SPEECH) - 1):]
                continue
            pending, waiting_for_speech = speech, False

        if end := _XML_END_PATTERN.search(pending):
            ready, pending, finished = pending[:end.start()], '', True
        else:
            last_tag = pending.rfind('<')
            if last_tag >= 0 and any(tag.startswith(pending[last_tag:]) for tag in _XML_END):
                ready, pending = pending[:last_tag], pending[last_tag:]
            else:
                ready, pending = pending, ''
        if ready:
            yield ready
    if pending and not xml:
        yield pending


async def spoken_chunks(raw_stream: AsyncIterable[str]) -> AsyncIterator[str]:
    stream = aiter(raw_stream)
    head = ''
    async for chunk in stream:
        head += chunk
        kind, payload = _speech_prefix(head)
        if kind is not None:
            break
    else:
        if head:
            yield head
        return

    remaining = _with_head(payload, stream)
    speech = _json_speech(remaining) if kind == 'json' else _text_speech(remaining, xml=kind == 'xml')
    async for chunk in speech:
        yield chunk
