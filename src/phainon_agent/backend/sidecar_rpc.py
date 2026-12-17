import asyncio
from dataclasses import asdict
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import TYPE_CHECKING
from uuid import UUID

from phainon_agent.characters.registry import DEFAULT_CHARACTER_ID
from phainon_agent.voice.contracts import voice_diagnostic

if TYPE_CHECKING:
    from phainon_agent.backend.sidecar import Sidecar
    from phainon_agent.core.orchestrator import ConversationContext, Emit, Orchestrator, TouchBatch


async def dispatch(sidecar: 'Sidecar', method, p, *, guard=None):
    sidecar.require_running()
    if method == 'conversation.open':
        opened = sidecar.open(p)
        await sidecar.recover_verdicts(sidecar.contexts[opened['conversation_id']], opened['messages'])
        return opened
    if method == 'library.models.list':
        return await sidecar.connections.list_models({'channel': 'dsh_subscription'})
    if method == 'remote.status':
        return sidecar.remote_service().status()
    if method == 'remote.configure':
        return await sidecar.remote_service().configure(p['mode'], p.get('lan_ip'))
    if method == 'remote.issue':
        return sidecar.remote_service().issue()
    if method == 'remote.revoke':
        return await sidecar.remote_service().revoke(p['device_id'])
    if method == 'remote.select':
        await sidecar.remote_service().select(p.get('conversation_id'), p.get('artwork'), p.get('portraits'))
        return {'selected': True}
    if method == 'settings.desktop.get':
        return sidecar.desktop_preferences.read().public()
    if method == 'settings.desktop.save':
        saved = sidecar.desktop_preferences.save(p)
        if sidecar.voice is not None:
            sidecar.voice.invalidate_cloud()
        return saved.public()
    if method == 'settings.voice.probe_cloud':
        await sidecar.voice_session().cloud().probe()
        return {'reachable': True}
    if method == 'settings.voice.probe_local':
        await sidecar.voice_session().probe_local()
        return {'reachable': True}
    if method == 'settings.voice.preview.stop':
        task = sidecar.voice_session().stop_preview(str(UUID(p['playback_id'])))
        return {'accepted': task is not None}
    if method in ('settings.voice.bind', 'settings.voice.preview', 'settings.voice.enroll'):
        character = sidecar.library.resolve_character(p['character_id'], p.get('timeline_id'))
        character_id, timeline = p['character_id'], character.timeline_id
        if method == 'settings.voice.enroll':
            if p['source'] == 'bundled_phainon':
                if character_id != DEFAULT_CHARACTER_ID:
                    raise ValueError('内置白厄样本仅可用于白厄。')
                path = sidecar.desktop_preferences.bundled_phainon_voice_path
                if path is None or not path.is_file():
                    raise FileNotFoundError('未找到内置白厄参考音频 phainon_concat.wav。')
            elif p['source'] == 'bundled_character':
                path = sidecar.library.reference_voice(character_id)
                if path is None or not path.is_file():
                    raise FileNotFoundError(f'{character.name}的内置参考音频不可用。')
            elif p['source'] == 'file':
                if not p.get('path'):
                    raise ValueError('请选择 WAV 格式参考音频')
                path = Path(p['path'])
            else:
                raise ValueError('请选择内置角色样本或本地 WAV 音频。')
            voice_id = await sidecar.voice_session().cloud().enroll(path)
            saved = sidecar.desktop_preferences.set_voice(
                character_id, timeline, voice_id, apply_both_timelines=p.get('apply_both_timelines', True),
            )
            return {'preferences': saved.public(), 'voice_id': voice_id}
        if method == 'settings.voice.bind':
            return sidecar.desktop_preferences.set_voice(character_id, timeline, p['voice']).public()
        playback_id = str(UUID(p['playback_id']))

        def notify(state, error):
            signal = {'state': state, 'playback_id': playback_id}
            if error is not None:
                signal['error'] = {key: sidecar.redact_error(value)
                                   for key, value in voice_diagnostic('preview', error).items()}
            sidecar.events.preview(signal)

        sidecar.voice_session().start_preview(character_id, timeline, playback_id, notify)
        return {'playback_id': playback_id}
    if method == 'settings.connections.get':
        return sidecar.connections.get_settings()
    if method == 'settings.connections.save':
        saved = sidecar.connections.save_settings(p)
        sidecar.route_pending = True
        await sidecar.refresh_route()
        return {**saved, 'effective_after_active_turn': sidecar.route_pending}
    if method == 'settings.connections.models':
        return await sidecar.connections.list_models(p)
    if method == 'settings.connections.test':
        return await sidecar.connections.test_connection(p)
    if method == 'settings.connections.probe':
        return await sidecar.connections.probe_dsh(p)
    if method == 'settings.connections.open_destination':
        from .connection_destinations import open_connection_destination

        configured = p.get('dsh_exe', '').strip()
        open_connection_destination(p['destination'], configured)
        return {'opened': True}
    if method == 'library.outfits.import':
        return sidecar.library.import_outfit(p['character_id'], Path(p['path']), p.get('outfit_id'))
    if method == 'library.outfits.select':
        return sidecar.library.select_outfit(p['character_id'], p['outfit_id'], p.get('timeline_id'))
    if method == 'library.pixel.bind':
        return sidecar.library.bind_pixel(p['character_id'], Path(p['path']))
    if method == 'library.pet.bind':
        return sidecar.library.bind_pet(p['character_id'], Path(p['path']))
    if method == 'library.avatar.bind':
        if ('image' in p) == ('path' in p):
            raise ValueError('请选择一个头像图片来源。')
        if 'image' in p:
            if not isinstance(p['image'], dict):
                raise ValueError('头像图片需要文件名和图片内容。')
            return sidecar.library.bind_avatar_upload(p['character_id'], p['emotion'], p['image'], crop=p.get('crop'))
        return sidecar.library.bind_avatar(p['character_id'], p['emotion'], Path(p['path']), crop=p.get('crop'))
    if method == 'library.stage.assets':
        return sidecar.library.stage_assets(p.get('character_id', DEFAULT_CHARACTER_ID), p.get('timeline_id'))
    if method == 'library.theme.set':
        return sidecar.library.set_theme(p['character_id'], p['theme'])
    if method == 'library.cards.list':
        return sidecar.library.list_cards()
    if method == 'library.characters.list':
        return sidecar.library.list_characters()
    if method == 'library.cards.import':
        return sidecar.library.import_card(Path(p['path']))
    if method == 'library.cards.export':
        return sidecar.library.export_card(p['card_id'], Path(p['path']))
    if method == 'conversation.list':
        return sidecar.store.list_conversations()
    if method == 'conversation.delete':
        return await sidecar.delete_conversation(p['conversation_id'])

    cid = p['conversation_id']
    ctx = sidecar.contexts[cid]
    if cid in sidecar.repairing and method != 'events.list':
        raise ValueError('正在为原工具调用修复权限')
    if method == 'events.list':
        return sidecar.store.list_events(cid, after=p.get('after', 0))
    if method == 'conversation.send':
        return await sidecar.enqueue(ctx, p['text'])
    if method == 'interaction.3d.touch':
        return await touch(sidecar, ctx, p)
    if method.startswith('voice.'):
        return await sidecar.voice_session().dispatch(ctx, method, p)
    await sidecar.refresh_route()
    async with sidecar.route_lock:
        if guard is not None:
            guard()
        if method == 'conversation.verdict.retry':
            return await sidecar.retry_verdict(ctx, p['turn_id'])
        if method == 'workspace.permission.repair':
            return await sidecar.repair_permission(ctx, p)
        return await control_execution(sidecar, ctx, method, p)


async def touch(sidecar: 'Sidecar', ctx: 'ConversationContext', p):
    if p['character_id'] != ctx.character_id:
        raise ValueError('触摸的角色与当前会话不一致')
    hit_zone, gesture = p['hit_zone'], p['gesture']
    if hit_zone not in ('head', 'face', 'eyes', 'hand', 'shoulder', 'body'):
        raise ValueError('未知触摸部位')
    if gesture not in ('tap', 'double_tap', 'long_press', 'drag'):
        raise ValueError('未知触摸手势')
    timestamp = p['timestamp']
    if isinstance(timestamp, str):
        at = datetime.fromisoformat(timestamp)
    elif type(timestamp) is int:
        at = datetime(1970, 1, 1, tzinfo=UTC) + timedelta(milliseconds=timestamp)
    else:
        raise ValueError('触摸时间须为 ISO 8601 或 Unix 毫秒整数')
    if at.tzinfo is None:
        raise ValueError('触摸时间需要时区')
    record, batch = ctx.prepare_touch(hit_zone, gesture, at.astimezone(UTC).isoformat(timespec='milliseconds'))
    await sidecar.emit(ctx, 'user.touch', record.payload())
    batch.records[record.message_id] = record
    if ctx._touch_batch is not batch:
        ctx._touch_batch = batch
        try:
            await sidecar.refresh_route()
            engine: Orchestrator | Exception = sidecar.orchestrator(ctx)
        except Exception as exc:
            engine = exc
        sidecar.turn_tasks.start(ctx, ('touch', batch.turn_id), reply_to_touch, sidecar, batch, engine)
    return {'accepted': True, 'message_id': record.message_id, 'count': record.count}


async def reply_to_touch(
    ctx: 'ConversationContext', sidecar: 'Sidecar', batch: 'TouchBatch', engine: 'Orchestrator | Exception', *, emit: 'Emit',
) -> None:
    clock = asyncio.get_running_loop().time
    while (remaining := batch.deadline - clock()) > 0:
        await asyncio.sleep(remaining)
    try:
        if isinstance(engine, Exception):
            raise engine
        await engine.reply_to_touch(ctx, batch, emit, history=lambda: sidecar.history(ctx))
    except Exception as exc:
        exc.phainon_turn_id = batch.turn_id
        raise


async def control_execution(sidecar: 'Sidecar', ctx: 'ConversationContext', method, p):
    engine = sidecar.orchestrator(ctx)
    if method == 'execution.followup':
        await sidecar.followup(ctx, engine, p['turn_id'], p['text'])
    elif method == 'execution.steer':
        await engine.steer(ctx, p['turn_id'], p['text'])
    elif method == 'execution.cancel':
        await engine.cancel(ctx, p['turn_id'])
    elif method == 'execution.permission':
        state = await engine.set_permission(ctx, p['preset'])
        await sidecar.emit(ctx, 'permission.changed', asdict(state))
        return {'preset': state.preset}
    elif method == 'approval.resolve':
        await engine.resolve_approval(ctx, p['approval_id'], p['outcome'])
    else:
        raise ValueError('未知 Sidecar 方法')
    return {'accepted': True}
