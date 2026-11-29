import argparse
import json
from itertools import groupby, pairwise, product
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageOps

from build_atlases import Frame, keyed_rgba, pack_atlas, palette_image, quantize, resize_binary


ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'assets' / 'pixel-room'
TIMES = ('dawn', 'noon', 'afternoon', 'dusk', 'night')
TIMELINES = ('pre34', 'v36_khaslana')
FURNITURE = ('bed', 'desk', 'lyre', 'rug', 'shelf', 'tablet', 'jars', 'fence', 'olive')

# 每条记录是光斑左上、右上、右下、左下四个角，坐标相对于 sun_patch。
PATCH_SHAPES = (
    ((11, 8), (56, 4), (69, 27), (29, 35)),
    ((0, 16), (49, 12), (61, 34), (12, 40)),
    ((4, 14), (51, 7), (69, 37), (25, 47)),
    ((0, 20), (45, 10), (69, 22), (27, 33)),
    ((6, 16), (48, 9), (66, 30), (25, 41)),
)
LIGHT_COLORS = {
    'pre34': ('efe6d2', 'fff1b8', 'f7d77a', 'e3ac45', 'a9d0e2'),
    'v36_khaslana': ('f7d77a', 'f7d77a', 'f7d77a', 'e3ac45', 'd39b4a'),
}


def load_source(folder, record):
    name = record['attachment']
    with Image.open(folder / name[:2] / name) as image:
        return image.convert('RGBA')


def cell_size(spec):
    return spec['width'], spec['height']


def remap_sections(source, source_x, source_y, target_x, target_y):
    result = Image.new('RGBA', (target_x[-1], target_y[-1]))
    for xs, ys in product(
        zip(pairwise(source_x), pairwise(target_x), strict=True),
        zip(pairwise(source_y), pairwise(target_y), strict=True),
    ):
        (left, right), (x, x2) = xs
        (top, bottom), (y, y2) = ys
        tile = source.crop((left, top, right, bottom))
        result.paste(resize_binary(tile, (x2 - x, y2 - y)), (x, y))
    return result


def room_frame(source, window, size):
    # 品红窗洞实际落在 x=184..426、y=318..539；第 775 行是地板边缘。
    keyed = keyed_rgba(source, 85)
    x, y = window['x'], window['y']
    w, h = cell_size(window)
    return remap_sections(
        keyed,
        (0, 184, 427, source.width),
        (0, 215, 318, 540, 775, source.height),
        (0, x, x + w, size[0]),
        (0, 48, y, y + h, 176, size[1]),
    )


def room_extensions(room, specs):
    width, height = room.size
    for side, spec in specs.items():
        w, h = spec['tileWidth'], spec['tileHeight']
        if side == 'top':
            image = ImageOps.flip(room.crop((0, 0, w, h)))
        elif side == 'bottom':
            image = ImageOps.flip(room.crop((0, height - h, w, height)))
        else:
            # 左边只取窗洞以外的窄条，镜像拼接使两端都接到原墙面。
            left = 0 if side == 'left' else width - w // 2
            band = room.crop((left, 0, left + w // 2, h))
            parts = (band, ImageOps.mirror(band))
            if side == 'right':
                parts = parts[::-1]
            image = Image.new('RGBA', (w, h))
            for index, part in enumerate(parts):
                image.paste(part, (index * (w // 2), 0))
        yield Frame(spec['frame'], image)


def furniture_frames(source, specs):
    # 分隔线取自原图中未覆盖家具的透明行与透明列。
    x = (0, 412, 821, source.width)
    y = (0, 435, 844, source.height)
    source = keyed_rgba(source, 105)
    for index, name in enumerate(FURNITURE):
        row, col = divmod(index, 3)
        item = source.crop((x[col], y[row], x[col + 1], y[row + 1]))
        item = item.crop(item.getchannel('A').point([0] * 128 + [255] * 128).getbbox())
        width, height = cell_size(specs[name])
        canvas = Image.new('RGBA', (width, height))
        if name == 'fence':
            # 保留两端柱子的粗细，只拉长中间横档。
            post = round(item.width * 0.21)
            size = (width, 29)
            art = remap_sections(
                item, (0, post, item.width - post, item.width), (0, item.height),
                (0, 16, width - 16, width), (0, size[1]),
            )
        else:
            size = {
                'desk': (60, 50),
                'lyre': (20, 35),
                'jars': (42, 47),
                'olive': (38, 52),
            }.get(name, (width, height))
            art = resize_binary(item, size)
        canvas.paste(art, ((width - size[0]) // 2, height - size[1]))
        yield Frame(name, canvas)


def landscape_spans(gutters, count, inset):
    runs = []
    for separated, group in groupby(enumerate(gutters), key=lambda pair: pair[1]):
        if separated:
            indices = [index for index, _ in group]
            runs.append((indices[0], indices[-1] + 1))
    if len(runs) != count + 1:
        raise ValueError(f'Expected {count + 1} landscape gutters, got {runs}')
    return [(end + inset, start - inset) for (_, end), (start, _) in pairwise(runs)]


def window_frames(source, timeline, size):
    rgb = np.asarray(source.convert('RGB'), dtype=np.float32)
    red, green, blue = rgb.transpose(2, 0, 1)
    # 麦田分隔线实际偏紫，燃烧云崖使用接近纯品红的窄线。
    gutter = (red >= 110) & (blue >= 115) & (green * 1.35 < np.minimum(red, blue))
    inset = 2 if timeline == 'pre34' else 1
    cols = landscape_spans(gutter.mean(axis=0) > 0.8, 4, inset)
    rows = landscape_spans(gutter.mean(axis=1) > 0.8, 5, inset)
    for time, (top, bottom) in zip(TIMES, rows, strict=True):
        name = f'window_view_{timeline}_{time}'
        frames = []
        for index, (left, right) in enumerate(cols):
            cell = source.crop((left, top, right, bottom)).convert('RGB').convert('RGBA')
            frames.append(Frame(f'{name}_{index:02d}', resize_binary(cell, size)))
        yield name, frames


def projected_point(corners, x, y):
    top_left, top_right, bottom_right, bottom_left = corners
    return tuple(
        round((a * (1 - x) + b * x) * (1 - y) + (d * (1 - x) + c * x) * y)
        for a, b, c, d in zip(top_left, top_right, bottom_right, bottom_left, strict=True)
    )


def floor_patch(shape, size, rgb, opacity):
    image = Image.new('RGBA', size)
    draw = ImageDraw.Draw(image)
    for left, right in ((0, 0.47), (0.54, 1)):
        for top, bottom in ((0, 0.44), (0.58, 1)):
            corners = ((left, top), (right, top), (right, bottom), (left, bottom))
            draw.polygon([projected_point(shape, *corner) for corner in corners], fill=(*rgb, opacity))
    return image


def window_beam(shape, beam, patch, rgb, opacity):
    image = Image.new('RGBA', cell_size(beam))
    draw = ImageDraw.Draw(image)
    x, y = patch['x'] - beam['x'], patch['y'] - beam['y']
    left, right = shape[0], shape[1]
    # 两侧百叶挡住边缘，只保留从窗口下沿斜射至地板的薄光。
    draw.polygon(
        [(18, 54), (71, 54), (x + right[0], y + right[1]), (x + left[0], y + left[1])],
        fill=(*rgb, opacity),
    )
    return image


def light_frames(timeline, specs):
    beam, patch = specs['light_beam'], specs['sun_patch']
    patch_alpha = (40, 58, 56, 47, 28)
    for index, time in enumerate(TIMES):
        rgb = tuple(bytes.fromhex(LIGHT_COLORS[timeline][index]))
        shape = PATCH_SHAPES[index]
        key = f'{timeline}_{time}'
        beam_image = window_beam(shape, beam, patch, rgb, patch_alpha[index] // 4)
        yield Frame(f'light_beam_{key}', beam_image)
        yield Frame(f'sun_patch_{key}', floor_patch(shape, cell_size(patch), rgb, patch_alpha[index]))


def save_atlas(frames, animations, output):
    atlas, data = pack_atlas(frames.values(), animations, 'room-atlas.png', (1024, 1024))
    boxes = {key: value['frame'] for key, value in data['frames'].items()}
    boxes['window_view'] = boxes[animations['window_view_pre34_noon'][0]]
    for key in ('light_beam', 'sun_patch'):
        boxes[key] = boxes[f'{key}_pre34_noon']
    # 房间帧均未旋转、未裁边，也不带角色脚底锚点；Pixi 只需矩形。
    manifest = ['{', '  "frames": {']
    for index, (name, box) in enumerate(boxes.items(), 1):
        comma = ',' if index < len(boxes) else ''
        manifest.extend([
            f'    {json.dumps(name)}: {{',
            f'      "frame": {json.dumps(box)}',
            f'    }}{comma}',
        ])
    manifest.append('  },')
    for key, value in (('animations', animations), ('meta', data['meta'])):
        indented = json.dumps(value, indent=2).replace('\n', '\n  ')
        comma = ',' if key == 'animations' else ''
        manifest.append(f'  "{key}": {indented}{comma}')
    manifest.append('}')
    output.mkdir(parents=True, exist_ok=True)
    atlas.save(output / 'room-atlas.png')
    (output / 'room-atlas.json').write_text('\n'.join(manifest) + '\n', encoding='utf-8')
    print(f'room-atlas: {atlas.width}x{atlas.height}, {len(boxes)} frames, {len(animations)} animations')


def room_preview(path, frames, animations, room):
    width, height = room['world']['width'], room['world']['height']
    sample = (('pre34', 'noon'), ('pre34', 'night'), ('v36_khaslana', 'dusk'))
    preview = Image.new('RGB', (width * len(sample), height))
    for index, (timeline, time) in enumerate(sample):
        scene = Image.new('RGBA', (width, height))
        for layer in room['layers']:
            sprites = sorted(layer.get('sprites', ()), key=lambda spec: spec.get('sortY', 0))
            for spec in sprites:
                name = spec['frame']
                if name == 'machine':
                    # 机械使用独立图集，此处只预览房间图集的图层。
                    continue
                if name == 'window_view':
                    name = animations[f'{name}_{timeline}_{time}'][0]
                if layer['id'] == 'lighting':
                    name = f'{name}_{timeline}_{time}'
                image = frames[name].image
                position = spec['x'], spec['y']
                if layer.get('blendMode') == 'add':
                    light = Image.new('RGBA', scene.size, (0, 0, 0, 255))
                    light.alpha_composite(image, position)
                    scene = ImageChops.add(scene, light)
                else:
                    scene.alpha_composite(image, position)
        preview.paste(scene.convert('RGB'), (index * width, 0))
    preview.save(path)


def main():
    parser = argparse.ArgumentParser(description='合成麦田小屋房间图集')
    attachment_root = Path.home() / '.dsh' / 'attachments' / 'v1' / 'objects'
    parser.add_argument('--source-dir', type=Path, default=attachment_root)
    parser.add_argument('--output', type=Path, default=ASSETS)
    parser.add_argument('--preview', type=Path)
    args = parser.parse_args()
    room = json.loads((ASSETS / 'room.json').read_text(encoding='utf-8'))
    sources = json.loads((ASSETS / 'room-sources.json').read_text(encoding='utf-8'))['sources']
    specs = {spec['frame']: spec for layer in room['layers'] for spec in layer.get('sprites', ())}
    palette = palette_image()
    base = room_frame(load_source(args.source_dir, sources['room']), specs['window_view'], cell_size(specs['room']))
    fixed = [Frame('room', base), *room_extensions(base, room['camera']['extensions'])]
    fixed.extend(furniture_frames(load_source(args.source_dir, sources['furniture']), specs))
    animations = {}
    for timeline in TIMELINES:
        source = load_source(args.source_dir, sources[timeline])
        for name, cells in window_frames(source, timeline, cell_size(specs['window_view'])):
            fixed.extend(cells)
            animations[name] = [frame.name for frame in cells]
    frames = {frame.name: Frame(frame.name, quantize(frame.image, palette)) for frame in fixed}
    for timeline in TIMELINES:
        frames.update((frame.name, frame) for frame in light_frames(timeline, specs))
    save_atlas(frames, animations, args.output)
    if args.preview:
        room_preview(args.preview, frames, animations, room)


if __name__ == '__main__':
    main()
