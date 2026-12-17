import argparse
import json
from itertools import groupby, pairwise, product
from pathlib import Path

import numpy as np
from PIL import Image, ImageChops, ImageDraw, ImageOps

from build_atlases import Frame, keyed_rgba, pack_atlas, palette_image, quantize, resize_binary


ROOT = Path(__file__).resolve().parents[2]
ASSETS = ROOT / 'assets' / 'characters' / 'phainon' / 'workshop'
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
    room = remap_sections(
        keyed,
        (0, 184, 427, source.width),
        (0, 215, 318, 540, 775, source.height),
        (0, x, x + w, size[0]),
        (0, 48, y, y + h, 176, size[1]),
    )
    floor = ImageDraw.Draw(room)
    wood = ('#995f39', '#a86c43', '#b47648')
    for row, y in enumerate(range(176, room.height, 8)):
        floor.rectangle((0, y, room.width - 1, y + 7), fill=wood[(row * 7 + row // 3) % 3])
        floor.line((0, y, room.width - 1, y), fill='#805236')
        for x in range(22 + 21 * (row % 4), room.width, 93):
            floor.line((x, y + 1, x, y + 7), fill='#6b4430')
        for x in range(14 + 13 * (row % 5), room.width, 67):
            floor.line((x, y + 2 + x % 4, x + 3 + row % 3, y + 2 + x % 4),
                       fill='#c48654' if (row + x) % 3 == 0 else wood[1])
    return room


def room_extensions(room, specs):
    width, height = room.size
    for side, spec in specs.items():
        w, h = spec['tileWidth'], spec['tileHeight']
        if side in ('top', 'bottom'):
            sample_y = 0 if side == 'top' else height - 1
            rgb = np.median(np.asarray(room)[sample_y, :w, :3], axis=0)
            dusk = tuple(int(v * .75) for v in rgb)
            shade = tuple(int(v * .70) for v in rgb)
            image = Image.new('RGBA', (w, h), (*dusk, 255))
            bars = ImageDraw.Draw(image)
            for y, depth in ((4, 3), (22, 6), (37, 2)):
                bars.rectangle((0, y, w - 1, min(h - 1, y + depth)), fill=(*shade, 255))
        else:
            image = side_extension(room, w, h, side)
        yield Frame(spec['frame'], image)


def side_extension(room, width, height, side):
    colors = np.asarray(room)[124:174, 122:159, :3]
    plaster = np.percentile(colors.reshape(-1, 3), 72, axis=0)
    plaster = plaster * .48 + np.array((227, 220, 204)) * .52

    def shade(level):
        return tuple(round(channel * level) for channel in plaster) + (255,)

    image = Image.new('RGBA', (width, height), shade(0.875))
    image.paste(ImageOps.colorize(room.crop((0, 0, width, 48)).convert('L'), '#2d211b', '#835430'), (0, 0))
    floor_x = 0 if side == 'left' else room.width - width
    image.paste(room.crop((floor_x, 176, floor_x + width, height)), (0, 176))
    draw = ImageDraw.Draw(image)
    for x, y, grain in ((4, 68, 3), (24, 83, 3), (21, 108, 2), (6, 137, 4), (25, 158, 3)):
        draw.line((x, y, x + grain, y), fill=shade(.845))
        draw.point((x + 1, y + 1), fill=shade(.91))
    draw.rectangle((0, 169, width - 1, 175), fill='#aa9075')
    draw.line((0, 169, width - 1, 169), fill='#b49c80')
    column = 10 if side == 'left' else 18
    draw.rectangle((column, 34, column + 4, 170), fill='#70503b')
    draw.line((column + 1, 37, column + 1, 167), fill='#896348')
    draw.line((column + 4, 33, column + 4, 171), fill='#5f4434')
    return image


def rug_frame(canvas):
    width, height = canvas.size
    draw = ImageDraw.Draw(canvas)
    outline = ((5, 1), (width - 6, 1), (width - 2, height - 2), (1, height - 2))
    draw.polygon(outline, fill='#a98252')
    draw.line((*outline, outline[0]), fill='#343b48', width=2)
    for y in range(4, height - 3, 2):
        draw.line((6, y, width - 7, y), fill='#a27a4c')
        for x in range(8 + y % 3, width - 7, 7):
            draw.line((x, y, x + 1, y), fill='#b18c5a')
    for x in range(10, width - 9, 9):
        for y in (5, height - 6):
            draw.point((x, y), fill='#b88e5d')
            draw.line((x - 1, y + 1, x + 1, y + 1), fill='#8a6849')
    for x in (6, width - 7):
        draw.ellipse((x - 1, height // 2 - 2, x + 2, height // 2 + 1), outline='#8a6849')
    return canvas



def desk_without_chair(desk):
    # 切去旧座椅，保留各行的桌沿及灯具；新椅子由独立图层绘制。
    erase = ImageDraw.Draw(desk)
    for y in range(desk.height):
        edge = 31 if y < 21 else max(15, 25 - (y - 21)) if y < 34 else 17
        erase.line((0, y, edge - 1, y), fill=(0, 0, 0, 0))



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
        if name == 'rug':
            yield Frame(name, rug_frame(canvas))
            continue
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
        if name == 'desk':
            desk_without_chair(canvas)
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
            cell = resize_binary(cell, size)
            if timeline == 'v36_khaslana':
                # 保留云和崖的明度层次，亮部推向熔金，背光崖壁留深紫。
                cell = ImageOps.colorize(cell.convert('L'), '#271d36', '#ffe6a6', '#bc5139',
                                         blackpoint=25, midpoint=128, whitepoint=221).convert('RGBA')
            frames.append(Frame(f'{name}_{index:02d}', cell))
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
        key = f'{timeline}_{time}'
        if timeline == 'pre34' and time != 'night':
            rgb = tuple(bytes.fromhex(LIGHT_COLORS[timeline][index]))
            shape = PATCH_SHAPES[index]
            beam_image = window_beam(shape, beam, patch, rgb, patch_alpha[index] // 4)
            patch_image = floor_patch(shape, cell_size(patch), rgb, patch_alpha[index])
        else:
            beam_image = Image.new('RGBA', cell_size(beam))
            patch_image = Image.new('RGBA', cell_size(patch))
            draw = ImageDraw.Draw(patch_image)
            if timeline == 'v36_khaslana':
                draw.polygon(((10, 11), (22, 9), (56, 40), (45, 42)), fill=(255, 169, 67, 43))
                draw.polygon(((15, 11), (19, 10), (53, 40), (49, 41)), fill=(255, 203, 104, 54))
            else:
                draw.polygon(((18, 18), (43, 14), (56, 25), (46, 32), (25, 32), (13, 26)),
                             fill=(157, 187, 235, 22))
        yield Frame(f'light_beam_{key}', beam_image)
        yield Frame(f'sun_patch_{key}', patch_image)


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
    (output / 'room-atlas.json').write_text('\n'.join(manifest) + '\n', encoding='utf-8', newline='\n')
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
    chair = load_source(args.source_dir, sources['desk_chair'])
    silhouette = chair.getchannel('A').point([0] * 128 + [255] * 128).getbbox()
    if not silhouette:
        raise ValueError('椅子原图没有不透明像素')
    chair = resize_binary(chair.crop(silhouette), cell_size(specs['desk_chair']))
    fixed.append(Frame('desk_chair', chair))
    animations = {}
    for timeline in TIMELINES:
        source = load_source(args.source_dir, sources[timeline])
        for name, cells in window_frames(source, timeline, cell_size(specs['window_view'])):
            fixed.extend(cells)
            animations[name] = [frame.name for frame in cells]
    ember_entries = ('271d36', '443049', '633844', '884039', 'ae4b35', 'cc6540',
                     'e28247', 'f6a658', 'ffc875', 'ffe6a6')
    ember_palette = Image.new('P', (1, 1))
    ember_palette.putpalette(bytes.fromhex(''.join(ember_entries + (ember_entries[-1],) * (256 - len(ember_entries)))))
    frames = {}
    for frame in fixed:
        image = frame.image
        if frame.name == 'room':
            colored = quantize(image, palette)
            colored.paste(image.crop((0, 176, image.width, image.height)), (0, 176))
        elif frame.name.startswith('extension_') or frame.name == 'rug':
            colored = image
        else:
            colored = quantize(image, ember_palette if frame.name.startswith('window_view_v36_khaslana_') else palette)
        frames[frame.name] = Frame(frame.name, colored)
    for timeline in TIMELINES:
        frames.update((frame.name, frame) for frame in light_frames(timeline, specs))
    save_atlas(frames, animations, args.output)
    if args.preview:
        room_preview(args.preview, frames, animations, room)


if __name__ == '__main__':
    main()
