import asyncio
import os
import wave
from contextlib import aclosing
from io import BytesIO
from pathlib import Path, PurePosixPath
from urllib.parse import unquote, urlsplit

from aiohttp import web
from PIL import Image, ImageEnhance, ImageOps

from phainon_agent.voice.contracts import INPUT_RATE, OUTPUT_RATE, VoicePolicy

_IMAGES = {'.png', '.jpg', '.jpeg', '.webp', '.bmp', '.gif', '.avif'}
DEFAULT_GALLERY = Path('E:/Photo/白厄/官图')
MAX_WAV_BYTES = INPUT_RATE * 2 * 120 + 4096


def _scoped_image(root: Path, name: str) -> Path:
    parts = PurePosixPath(name).parts
    if not parts or any(part.startswith('.') or any(ch in part for ch in '\\:?#') for part in parts):
        raise ValueError('图像地址不在素材库内')
    root = root.resolve()
    path = root.joinpath(*parts).resolve()
    if not path.is_relative_to(root) or path.suffix.lower() not in _IMAGES or not path.is_file():
        raise FileNotFoundError('素材库中没有这张图像')
    return path


def _artwork_file(gallery: str, name: str) -> Path:
    if gallery:
        return _scoped_image(Path(gallery), name)
    if override := os.environ.get('PHAINON_BACKDROPS_FILE'):
        path = Path(override).resolve()
        if Path(override).name != name or path.suffix.lower() not in _IMAGES or not path.is_file():
            raise FileNotFoundError('未找到设置的静息官图')
        return path
    if override := os.environ.get('PHAINON_BACKDROPS_DIR'):
        return _scoped_image(Path(override), name)
    if assets := os.environ.get('PHAINON_BUNDLED_ASSETS'):
        bundled = Path(assets) / 'backdrops'
        if bundled.is_dir():
            return _scoped_image(bundled, name)
    return _scoped_image(DEFAULT_GALLERY, name)


def _thumbnail(path: Path, limit: int) -> bytes:
    destination = BytesIO()
    with Image.open(path) as opened:
        image = ImageOps.exif_transpose(opened)
        image.thumbnail((limit, limit), Image.Resampling.LANCZOS)
        image.convert('RGB').save(destination, 'JPEG', quality=89, optimize=True)
    return destination.getvalue()


async def artwork(gallery: str, name: str) -> web.Response:
    data = await asyncio.to_thread(lambda: _thumbnail(_artwork_file(gallery, name), 1080))
    return web.Response(body=data, content_type='image/jpeg')


def _portrait(gallery_dir: str, recipe) -> bytes:
    file, (x, y, scale), *gain = recipe
    with Image.open(_artwork_file(gallery_dir, file)) as opened:
        image = ImageOps.exif_transpose(opened).convert('RGB')
        width, height = image.size
        length = min(width, height, height * scale)
        left = max(0, min(width - length, width * x - length / 2))
        top = max(0, min(height - length, height * y - length / 2))
        image = image.crop((left, top, left + length, top + length)).resize((160, 160), Image.Resampling.LANCZOS)
        if gain:
            image = ImageEnhance.Brightness(image).enhance(gain[0])
        result = BytesIO()
        image.save(result, 'JPEG', quality=89)
        return result.getvalue()


async def avatar(library, character_id: str, timeline: str, emotion: str, recipe, gallery_dir: str) -> web.Response:
    source = library.stage_assets(character_id, timeline)['avatar']
    entry = source['emotions'].get(emotion, {})
    uri = entry.get('preview_96_url') or entry.get('url') or source['static_url']
    if not uri:
        if character_id == 'phainon' and recipe:
            return web.Response(body=await asyncio.to_thread(_portrait, gallery_dir, recipe), content_type='image/jpeg')
        raise FileNotFoundError('当前角色没有配置远程头像')
    scope, _, file = unquote(urlsplit(uri).path.lstrip('/')).partition('/')
    if scope == 'characters':
        root = library.root
    elif scope == 'bundled':
        root = library.bundled_root
    else:
        raise ValueError('头像地址不在角色素材库内')
    data = await asyncio.to_thread(lambda: _thumbnail(_scoped_image(root, file), 160))
    return web.Response(body=data, content_type='image/jpeg')


async def accept_recording(request, runtime) -> str:
    if request.content_type != 'audio/wav':
        raise web.HTTPUnsupportedMediaType(text='上传需要 audio/wav')
    body = await request.read()
    with wave.open(BytesIO(body), 'rb') as audio:
        if (audio.getframerate(), audio.getnchannels(), audio.getsampwidth()) != (INPUT_RATE, 1, 2):
            raise ValueError('录音需要 16 kHz 单声道 PCM16 WAV')
        if not 0 < audio.getnframes() <= INPUT_RATE * 120:
            raise ValueError('请上传不超过 120 秒的录音')
        pcm = audio.readframes(audio.getnframes())
        if len(pcm) != audio.getnframes() * 2:
            raise ValueError('录音 WAV 数据不完整')

    async def chunks():
        for offset in range(0, len(pcm), INPUT_RATE // 5 * 2):
            yield pcm[offset:offset + INPUT_RATE // 5 * 2]

    return await runtime(chunks())


async def stream_speech(request, text: str, chunks, still_authorized) -> web.StreamResponse:
    if not VoicePolicy.audible(text):
        raise ValueError('这封回信没有可朗读的文字')
    async with aclosing(chunks) as source:
        first = await anext(source, None)
        if first is None:
            raise RuntimeError('语音服务没有返回音频')
        still_authorized()
        response = web.StreamResponse(headers={
            'Content-Type': 'application/octet-stream', 'X-Phainon-Audio': f'pcm-s16le;rate={OUTPUT_RATE};channels=1',
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
        })
        await response.prepare(request)
        try:
            await response.write(first.pcm)
            async for chunk in source:
                still_authorized()
                await response.write(chunk.pcm)
            await response.write_eof()
        except BaseException:
            # 响应头已提交。中断连接可以让客户端识别流失败。
            if request.transport is not None:
                request.transport.close()
            raise
        return response
