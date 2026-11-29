from dataclasses import asdict
from pathlib import Path
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from phainon_agent.backend.sidecar import Sidecar
    from phainon_agent.core.orchestrator import ConversationContext


async def dispatch(sidecar: 'Sidecar', method, p):
    if method == 'conversation.open':
        opened = sidecar.open(p)
        await sidecar.recover_verdicts(sidecar.contexts[opened['conversation_id']], opened['messages'])
        return opened
    if method == 'library.models.list':
        return await sidecar.connections.list_models({'channel': 'dsh_subscription'})
    if method == 'settings.desktop.get':
        return sidecar.desktop_preferences.read().public()
    if method == 'settings.desktop.save':
        return sidecar.desktop_preferences.save(p).public()
    if method in ('settings.voice.bind', 'settings.voice.preview'):
        character = sidecar.library.resolve_character(p['character_id'], p.get('timeline_id'))
        character_id, timeline = p['character_id'], character.timeline_id
        if method == 'settings.voice.bind':
            return sidecar.desktop_preferences.set_voice(character_id, timeline, p['voice']).public()
        await sidecar.voice_session().preview(character_id, timeline)
        return {'played': True}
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
        return sidecar.connections.probe_dsh(p)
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
        return sidecar.library.stage_assets(p.get('character_id', 'phainon'), p.get('timeline_id'))
    if method == 'library.theme.set':
        return sidecar.library.set_theme(p['character_id'], p['theme'])
    if method == 'library.cards.list':
        return sidecar.library.list_cards()
    if method == 'library.cards.import':
        return sidecar.library.import_card(Path(p['path']))
    if method == 'library.cards.export':
        return sidecar.library.export_card(p['card_id'], Path(p['path']))
    if method == 'conversation.list':
        return sidecar.store.list_conversations()
    if method == 'events.connect':
        return sidecar.events.connect(sidecar.port)

    cid = p['conversation_id']
    ctx = sidecar.contexts[cid]
    if cid in sidecar.repairing and method != 'events.list':
        raise ValueError('正在为原工具调用修复权限')
    if method == 'events.list':
        return sidecar.store.list_events(cid, after=p.get('after', 0))
    if method == 'conversation.send':
        return await sidecar.enqueue(ctx, p['text'])
    if method.startswith('voice.'):
        return await sidecar.voice_session().dispatch(ctx, method, p)
    await sidecar.refresh_route()
    async with sidecar.route_lock:
        if method == 'conversation.verdict.retry':
            return await sidecar.retry_verdict(ctx, p['turn_id'])
        if method == 'workspace.permission.repair':
            return await sidecar.repair_permission(ctx, p)
        return await control_execution(sidecar, ctx, method, p)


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
