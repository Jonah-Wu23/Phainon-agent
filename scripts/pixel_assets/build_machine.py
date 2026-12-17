import argparse
import json
from pathlib import Path

import numpy as np
from PIL import Image

from build_atlases import (
    Frame,
    pack_atlas,
    palette_image,
    quantize,
    resize_binary,
    silhouette_frames,
    source_cells,
)


MACHINE_SOURCE = 'f4042408513fc6c0779d4ef03fa03c27c1f9fd400a528e6017e3b64de7d3399a'
COMPANION_SOURCE = '791afc56d2ea28c2fd292086f58ff2c66d9f37217a59893157f74fe7b185b16b'
MACHINE_POSES = ('machine', 'machine_reading', 'machine_coding', 'machine_approval')
RING_SEAM = 54
GEAR_CENTER = (22, 71)
GEAR_RADII = (11, 13)
DIAL_CENTER = (36, 102)
DIAL_RADII = (21, 26)
MASK_COLOR = '#e9fffb'


def sheet_cells(objects, digest, grid):
    with Image.open(objects / digest[:2] / digest) as original:
        # 原图已有透明底；清除低透明度底噪后再取轮廓。
        sheet = original.convert('RGBA')
        sheet.putalpha(sheet.getchannel('A').point([0] * 128 + [255] * 128))
    return list(source_cells(sheet, {'grid': grid}))


def masked(image, selected):
    return Image.composite(image, Image.new('RGBA', image.size), Image.fromarray(selected))


def rune_mask(image):
    rgba = np.asarray(image).astype(np.int16)
    red, green, blue, alpha = np.moveaxis(rgba, 2, 0)
    # 冷青色符文分布在环体和下部齿轮；避开石座的冷色反光。
    selected = (green - red >= 7) & (blue - red >= 4) & (alpha == 255)
    selected[125:] = False
    return masked(Image.new('RGBA', image.size, MASK_COLOR), selected)


def ellipse_mask(size, center, radii):
    width, height = size
    y, x = np.ogrid[:height, :width]
    cx, cy = center
    rx, ry = radii
    return ((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1


def mechanism_frames(cells, size):
    for index, cell in cells:
        name = MACHINE_POSES[index]
        # 右列机身在原图左移 16 像素。用同一裁切尺寸补偿，保留姿势间的真实部件位移。
        shift = 16 * (index % 2)
        sprite = resize_binary(cell.crop((85 - shift, 24, 478 - shift, 720)), size)
        yield Frame(name, sprite, size[1])
        yield Frame(f'{name}_runes', rune_mask(sprite), size[1])
        if index == 0:
            width, height = size
            ring = np.broadcast_to(np.arange(height)[:, None] < RING_SEAM, (height, width))
            yield Frame('machine_ring', masked(sprite, ring), height)
            yield Frame('machine_body', masked(sprite, ~ring), height)
            gear = ellipse_mask(size, GEAR_CENTER, GEAR_RADII)
            yield Frame('machine_gear', masked(sprite, gear), height)
        elif index == 1:
            dial = ellipse_mask(size, DIAL_CENTER, DIAL_RADII)
            selected = dial & (np.asarray(sprite.getchannel('A')) == 255)
            yield Frame('machine_dial_mask', masked(Image.new('RGBA', size, MASK_COLOR), selected), size[1])


def companion_frames(cells, name, size):
    pose = {'height': size[1], 'baseline': size[1]}
    images = silhouette_frames(name, cells, size, pose)
    return [Frame(f'{name}_{index:02d}', image, size[1]) for index, image in enumerate(images)]


def write_atlas_json(path, data):
    rows = [f'    {json.dumps(name)}: {json.dumps(frame)}' for name, frame in data['frames'].items()]
    sections = [
        '  "frames": {\n' + ',\n'.join(rows) + '\n  }',
        f'  "animations": {json.dumps(data["animations"])}',
        f'  "meta": {json.dumps(data["meta"])}',
    ]
    path.write_text('{\n' + ',\n'.join(sections) + '\n}\n', encoding='utf-8')


def main():
    parser = argparse.ArgumentParser(description='从原图切出古代机械与动物的像素图集')
    parser.add_argument('--objects', type=Path, default=Path.home() / '.dsh/attachments/v1/objects')
    args = parser.parse_args()

    output = Path(__file__).resolve().parents[2] / 'assets/characters/phainon/workshop'
    room = json.loads((output / 'room.json').read_text(encoding='utf-8-sig'))
    machine = next(sprite for layer in room['layers'] for sprite in layer.get('sprites', [])
                   if sprite['frame'] == 'machine')
    mechanics = sheet_cells(args.objects, MACHINE_SOURCE, (2, 2))
    frames = list(mechanism_frames(mechanics, (machine['width'], machine['height'])))

    # 铜臂朝向房间中央，卷轴和蜡板留在白厄可以伸手够到的一侧。
    for frame in frames:
        frame.image = frame.image.transpose(Image.Transpose.FLIP_LEFT_RIGHT)

    companions = sheet_cells(args.objects, COMPANION_SOURCE, (4, 2))
    animations = {}
    for name, cells, size in (('chimera', companions[:4], (24, 16)), ('owl', companions[4:], (16, 16))):
        group = companion_frames(cells, name, size)
        frames.extend(group)
        animations[name] = [frame.name for frame in group]

    palette = palette_image()
    for frame in frames:
        frame.image = quantize(frame.image, palette)
    image_name = 'machine-atlas.png'
    atlas, data = pack_atlas(frames, animations, image_name, (512, 512))
    atlas.save(output / image_name)
    write_atlas_json(output / 'machine-atlas.json', data)
    print(f'{len(frames)} frames, {atlas.width}x{atlas.height}, {len(animations)} animations')


if __name__ == '__main__':
    main()
