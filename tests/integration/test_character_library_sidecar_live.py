import asyncio
import base64
import json
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path, PureWindowsPath
from tempfile import TemporaryDirectory
from urllib.parse import unquote, urlsplit
from zipfile import ZipFile

import pytest
from PIL import Image, ImageOps
from pymeshio.pmx import reader

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.storage.sqlite import SQLiteStore

ROOT = Path(__file__).resolve().parents[2]
ARTIFACTS = ROOT / 'desktop' / '.artifacts' / 'phase2'
PREFIX = 'PHAINON_LIVE_LIBRARY_'
pytestmark = pytest.mark.skipif(os.getenv(PREFIX + 'RUN') != '1', reason='需要本机真实卡和素材')


def check(ok, label):
    if not ok:
        raise AssertionError(label)


def source(key):
    value = os.getenv(PREFIX + key)
    check(value and Path(value).exists(), f'缺少本机输入类别：{key}')
    return Path(value).resolve()


@asynccontextmanager
async def sidecar(state):
    env = dict(os.environ, PHAINON_APP_DATA=str(state), PYTHONDONTWRITEBYTECODE='1')
    process = await asyncio.create_subprocess_exec(
        sys.executable, '-m', 'phainon_agent.backend.sidecar', cwd=ROOT, env=env,
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stderr = asyncio.create_task(process.stderr.read())
    request_id = 0

    async def call(method, *, expected_error=None, **params):
        nonlocal request_id
        request_id += 1
        request = {'id': request_id, 'method': method, 'params': params}
        process.stdin.write(json.dumps(request).encode() + b'\n')
        await process.stdin.drain()
        line = await asyncio.wait_for(process.stdout.readline(), timeout=90)
        check(bool(line), f'{method}：Sidecar 未返回响应（退出码：{process.returncode}）')
        response = json.loads(line)
        check(response.get('id') == request_id, f'{method}：响应 ID 不符')
        if expected_error:
            error = response.get('error', {})
            code, message = expected_error
            check(error.get('code') == code and message in error.get('message', ''),
                  f'{method}：未返回预期的拒绝（实际类别：{error.get("code")}）')
            return None
        if 'error' in response:
            raise AssertionError(f'{method}：Sidecar {response["error"]["code"]}')
        return response['result']

    try:
        yield call
        closing = await call('app.shutdown')
        check(closing.get('status') == 'closing', 'Sidecar 未确认关闭')
        check(await asyncio.wait_for(process.wait(), 10) == 0, 'Sidecar 异常退出')
    finally:
        if process.returncode is None:
            process.kill()
            await process.wait()
        await stderr


def card_payload(path):
    if path.suffix.lower() == '.json':
        return json.loads(path.read_bytes())
    with Image.open(path) as image:
        image.load()
        text = image.text
    return json.loads(base64.b64decode(text['ccv3'] if 'ccv3' in text else text['chara']))


def installed_asset(state, url):
    uri = urlsplit(url)
    scope, relative = unquote(uri.path).lstrip('/').split('/', 1)
    check((uri.scheme, uri.netloc, scope) == ('phainon-asset', 'localhost', 'characters'),
          '素材链接没有指向隔离角色库')
    root = state / scope
    path = (root / relative).resolve()
    check(path.is_relative_to(root) and path.is_file(), '素材链接未解析到隔离目录内的文件')
    return path


def verify_outfit(state, stage, outfit_id, read_source):
    item = next(outfit for outfit in stage['outfits'] if outfit['outfit_id'] == outfit_id)
    pmx = installed_asset(state, item['pmx_url'])
    check(pmx.read_bytes() == read_source(None), 'PMX 内容有变化')
    model = reader.read_from_file(str(pmx))
    textures = {PureWindowsPath(name).as_posix() for name in model.textures if name}
    check(bool(textures), '真实 PMX 没有贴图引用，无法验证复制')
    for ref in textures:
        check((pmx.parent / ref).read_bytes() == read_source(ref), 'PMX 贴图内容有变化')
    rig = json.loads(installed_asset(state, item['rig_url']).read_bytes())
    check(rig == item['rig'] and bool(rig['bone_aliases']) and len(rig['bounds']['min']) == 3,
          '骨骼或边界清单未生成')
    with Image.open(installed_asset(state, item['preview_url'])) as image:
        check(image.getbbox() is not None, 'PMX 预览为空')
    return len(textures)


def verify_package(state, stage, key, directory, manifest_name):
    pack = stage[key]
    manifest = directory / manifest_name
    check(installed_asset(state, pack['manifest_url']).read_bytes() == manifest.read_bytes(),
          f'{key} 清单内容有变化')
    data = json.loads(manifest.read_bytes())
    if key == 'pixel':
        pairs = [(pack['sheet_url'], data.get('sheet', 'sheet.png'))]
    else:
        check(pack['states'].keys() == data['states'].keys(), '宠物状态集合有变化')
        pairs = [(url, file) for name, state_data in data['states'].items()
                 for url, file in zip(pack['states'][name], state_data['files'], strict=True)]
    for url, file in pairs:
        check(installed_asset(state, url).read_bytes() == (directory / file).read_bytes(),
              f'{key} 图片内容有变化')
    return len(pairs)


async def test_uploaded_avatar_crop_through_restarted_sidecar():
    avatar = source('AVATAR')
    raw = avatar.read_bytes()
    upload = {'name': avatar.name, 'base64': base64.b64encode(raw).decode('ascii')}
    with Image.open(avatar) as image:
        oriented = ImageOps.exif_transpose(image).convert('RGBA')
    side = min(oriented.size) // 2
    x, y = oriented.width // 5, oriented.height // 5
    crop = (x, y, x + side, y + side)
    expected = oriented.crop(crop)
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='avatar-upload-', dir=ARTIFACTS) as temporary:
        state = Path(temporary).resolve()
        role = {'character_id': 'phainon', 'timeline_id': 'pre34'}
        params = {'character_id': 'phainon', 'emotion': 'neutral'}
        async with sidecar(state) as call:
            before = await call('library.stage.assets', **role)
            await call('library.avatar.bind', **params, path=str(avatar), image=upload,
                       expected_error=('ValueError', '请选择一个头像图片来源'))
            check(await call('library.stage.assets', **role) == before, '拒绝后头像绑定有变化')
            await call('library.avatar.bind', **params, image=upload, crop=crop)
            stage = await call('library.stage.assets', **role)
        async with sidecar(state) as call:
            check(await call('library.stage.assets', **role) == stage, '重启后上传的头像绑定有变化')
        emotion = stage['avatar']['emotions']['neutral']
        check(installed_asset(state, emotion['url']).read_bytes() == raw, '头像原图内容有变化')
        for size in (44, 96):
            with Image.open(installed_asset(state, emotion[f'preview_{size}_url'])) as preview:
                pixels = ImageOps.fit(expected, (size, size), Image.Resampling.LANCZOS).tobytes()
                check(preview.size == (size, size) and preview.tobytes() == pixels, '头像裁切或预览不符')


async def test_library_roundtrip_through_restarted_sidecar():
    cards = [source(key) for key in ('CARD_JSON', 'CARD_PNG_V3')]
    legacy = source('CARD_PNG_LEGACY') if os.getenv(PREFIX + 'CARD_PNG_LEGACY') else None
    payloads = [card_payload(path) for path in cards]
    specs = [payload['spec'] for payload in payloads]
    check(specs == ['chara_card_v3', 'chara_card_v3'], '卡样本格式不符')
    check(any(set(p['data'].get('extensions', {})) - {'phainon_agent'} for p in payloads),
          '真实样本没有第三方扩展')
    pmx, archive, avatar, pet = (source(key) for key in ('PMX', 'ZIP', 'AVATAR', 'PET'))
    pixel = source('PIXEL') if os.getenv(PREFIX + 'PIXEL') else None
    legacy_zip = source('ZIP_LEGACY') if os.getenv(PREFIX + 'ZIP_LEGACY') else None
    with Image.open(avatar) as image:
        crop = (0, 0, min(image.width, image.height), min(image.width, image.height))
    ARTIFACTS.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix='m21-library-', dir=ARTIFACTS) as temporary:
        state = Path(temporary).resolve()
        async with sidecar(state) as call:
            check(await call('library.cards.list') == [], '隔离图库并非空库')
            if legacy:
                await call('library.cards.import', path=str(legacy),
                           expected_error=('ValueError', 'PNG card keyword does not match spec'))
                check(await call('library.cards.list') == [], '拒绝后留下了无效条目')
            ids = [(await call('library.cards.import', path=str(path)))['card_id'] for path in cards]
            primary = ids[0]
            builtin = await call('conversation.open', project_path=str(state))
            imported = await call('conversation.open', project_path=str(state), character_id=primary,
                                  timeline_id='default')
            back = await call('conversation.open', conversation_id=builtin['conversation_id'])
            check((builtin['character_id'], builtin['timeline_id']) == ('phainon', 'pre34'),
                  '内置人格或默认时间线不符')
            check((imported['character_id'], imported['timeline_id']) == (primary, 'default')
                  and imported['conversation_id'] != builtin['conversation_id'] and back == builtin,
                  '角色切换未保留两个独立会话')
            base_stage = await call('library.stage.assets', character_id='phainon', timeline_id='pre34')
            raw = await call('library.outfits.import', character_id=primary, path=str(pmx),
                             outfit_id='raw')
            if legacy_zip:
                await call('library.outfits.import', character_id=primary, path=str(legacy_zip),
                           outfit_id='archive', expected_error=('FileNotFoundError', '缺少 PMX 贴图'))
            zipped = await call('library.outfits.import', character_id=primary, path=str(archive),
                                outfit_id='archive')
            check((raw, zipped) == ('raw', 'archive'), '服装 ID 不符')
            for outfit in (raw, zipped):
                active = await call('library.outfits.select', character_id=primary, outfit_id=outfit,
                                    timeline_id='default')
                check(active['outfit_id'] == outfit, '服装切换未生效')
            await call('library.avatar.bind', character_id=primary, path=str(avatar),
                       emotion='neutral', crop=crop)
            stage = await call('library.pet.bind', character_id=primary, path=str(pet))
            if pixel:
                stage = await call('library.pixel.bind', character_id=primary, path=str(pixel))
            check(stage['outfit_id'] == zipped, '绑定其他素材后所选服装丢失')
            check(await call('library.stage.assets', character_id='phainon', timeline_id='pre34')
                  == base_stage, '导入角色的绑定串入内置角色')
        async with sidecar(state) as call:
            check({row['card_id'] for row in await call('library.cards.list')} == set(ids),
                  '重启后图库条目有变化')
            for previous in (builtin, imported):
                reopened = await call('conversation.open', conversation_id=previous['conversation_id'])
                check(reopened.pop('event_stream_id') != previous['event_stream_id'] and reopened == {
                    key: value for key, value in previous.items() if key != 'event_stream_id'
                }, '重开没有读回原会话，或 Sidecar 没有重启')
            check(await call('library.stage.assets', character_id=primary, timeline_id='default')
                  == stage, '重启后素材绑定有变化')
            counts = [verify_outfit(state, stage, raw, lambda ref: (
                pmx.parent / ref if ref else pmx).read_bytes())]
            with ZipFile(archive) as model_zip:
                model_path, = (p for p in model_zip.namelist() if p.lower().endswith('.pmx'))
                parent = Path(model_path).parent
                names = {name.casefold(): name for name in model_zip.namelist()}
                counts.append(verify_outfit(state, stage, zipped, lambda ref: model_zip.read(
                    names[(parent / ref).as_posix().casefold()] if ref else model_path)))
            emotion = stage['avatar']['emotions']['neutral']
            check(installed_asset(state, emotion['url']).read_bytes() == avatar.read_bytes(),
                  '情绪头像源图有变化')
            for size in (44, 96):
                with Image.open(installed_asset(state, emotion[f'preview_{size}_url'])) as image:
                    check(image.size == (size, size) and image.getbbox() is not None, '头像预览无效')
            pet_images = verify_package(state, stage, 'composer_pet', pet, 'manifest.json')
            pixel_images = verify_package(state, stage, 'pixel', pixel, 'sprite.json') if pixel else 0
            for index, (path, card_id, payload) in enumerate(zip(cards, ids, payloads, strict=True)):
                target = state / f'export-{index}{path.suffix.lower()}'
                await call('library.cards.export', card_id=card_id, path=str(target))
                check(target.read_bytes() == path.read_bytes(), '同格式导出字节有变化')
                if path.suffix.lower() == '.png':
                    assets = await call('library.stage.assets', character_id=card_id)
                    static = installed_asset(state, assets['avatar']['static_url'])
                    check(static.read_bytes() == path.read_bytes(), 'PNG 卡的静态头像有变化')
                    target = target.with_suffix('.json')
                    await call('library.cards.export', card_id=card_id, path=str(target))
                    check(card_payload(target) == payload, 'PNG 转 JSON 丢失字段')
        # 人格提示词没有 RPC 读取接口，从同一数据库真实重开后只比较内存值。
        with SQLiteStore(state / 'phainon.sqlite3') as store:
            engine = Sidecar(store, lambda _: None, state / 'library')
            for previous in (builtin, imported):
                await engine.dispatch('conversation.open', {'conversation_id': previous['conversation_id']})
            a, b = (engine.contexts[row['conversation_id']].profile for row in (builtin, imported))
            card = payloads[0]['data']
            description = card['description'].replace('{{char}}', card['name'])
            check(bool(description) and b.name == card['name'] and description in b.persona_prompt
                  and description not in a.persona_prompt and a.persona_prompt != b.persona_prompt,
                  '两方人格提示词未分离')
            check(bool(a.assistant_prompt) and a.assistant_prompt == b.assistant_prompt,
                  '导入角色没有沿用古代机械提示词')
            await engine.connections.aclose()
        evidence = {
            'sidecar_process_exits': [0, 0], 'cold_reopen': True, 'personas_distinct': True,
            'shared_ancient_machine': True, 'card_inputs': dict(zip(
                ('JSON', 'PNG'), specs, strict=True)),
            'legacy_v3_png_without_ccv3': 'rejected_without_entry' if legacy else 'not_exercised',
            'legacy_zip_texture_paths': 'rejected_without_outfit' if legacy_zip else 'not_exercised',
            'same_format_byte_identical': len(cards), 'png_to_json_payload_identical': len(cards) - 1,
            'pmx_texture_files_identical': dict(zip(('PMX', 'ZIP'), counts, strict=True)),
            'outfit_selection_persisted': True, 'neutral_avatar_cropped_sizes': [44, 96],
            'pet_images_identical': pet_images, 'pixel_images_identical': pixel_images,
            'pixel_input_available': pixel is not None, 'cross_role_binding_isolated': True,
        }
    print(json.dumps(evidence, ensure_ascii=False, sort_keys=True))
