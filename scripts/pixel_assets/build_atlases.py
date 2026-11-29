import argparse
import json
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from PIL import Image


# 青铜高光 f2cf86 并入麦金 f7d77a，奇美拉暗部 e9dcc6 并入灰泥 efe6d2。
PALETTE = (
    '2b1d17', '4a2f22', '6b4430', '8f5f3d', 'b77f4f',
    'efe6d2', 'ddd0b6', 'c3b393', '9c8b70',
    'fff1b8', 'f7d77a', 'e3ac45', 'b97d2c', '7d521f',
    'e0895a', 'c0603b', '8c3f2a',
    'c4cf86', '8fa25a', '5b6e3a', '34422a',
    'dcecf2', 'a9d0e2', '6f9fc0',
    '3d4f86', '2a3766', '1b2244',
    'f4f1ea', 'd6d2c8', 'a8a39a', '77736d',
    'd39b4a', 'a56b2e', '6e4520',
    'e9fffb', '9ff3ea', '4fc9c4',
    'f3f1f6', 'c9c6d6', '8f8ba3', 'fbe0c6', 'e9b994', '4f8fd8',
    'fffaf0', 'ffb648', 'e0503a', '8fd16a', '8e8a86',
)


@dataclass
class Frame:
    name: str
    image: Image.Image
    baseline: int | None = None


def keyed_rgba(image, distance):
    if distance is None:
        return image
    if not 0 <= distance <= 441:
        raise ValueError('keyDistance must be between 0 and 441, or null')
    rgba = np.array(image)
    delta = rgba[:, :, :3].astype(np.int32) - np.array([255, 0, 255], dtype=np.int32)
    rgba[(delta ** 2).sum(axis=2) <= distance ** 2, 3] = 0
    return Image.fromarray(rgba)


def source_cells(image, source):
    x, y, width, height = source.get('region', [0, 0, image.width, image.height])
    if not (0 <= x < x + width <= image.width and 0 <= y < y + height <= image.height):
        raise ValueError(f'{source["name"]}: region must be inside the source image')
    cols, rows = source.get('grid', [1, 1])
    if not (0 < cols <= width and 0 < rows <= height):
        raise ValueError(f'{source["name"]}: grid must contain nonempty cells')
    indices = source.get('cells', list(range(cols * rows)))
    if not indices or len(set(indices)) != len(indices):
        raise ValueError(f'{source["name"]}: cells must be nonempty and unique')
    for index in indices:
        if not 0 <= index < cols * rows:
            raise ValueError(f'{source["name"]}: cell {index} is outside the grid')
        row, col = divmod(index, cols)
        yield index, image.crop((
            x + width * col // cols,
            y + height * row // rows,
            x + width * (col + 1) // cols,
            y + height * (row + 1) // rows,
        ))


def resize_binary(image, size):
    # Pillow 的 RGBA 缩放使用预乘 alpha，品红底不会混入轮廓。
    image = image.resize(size, Image.Resampling.BOX)
    image.putalpha(image.getchannel('A').point([0] * 128 + [255] * 128))
    return image


def foot_center(image):
    # 取轮廓底部约 8% 的横向中点，伸手时躯干不会随包围盒横移。
    band_height = max(1, round(image.height * 0.08))
    band = image.getchannel('A').crop((0, image.height - band_height, image.width, image.height))
    left, _, right, _ = band.getbbox()
    return (left + right) / 2


def silhouette_frames(name, cells, size, pose):
    width, height = size
    baseline = pose['baseline']
    visible_height = pose['height']
    if not 0 < visible_height <= baseline <= height:
        raise ValueError(f'{name}: require 0 < pose.height <= pose.baseline <= size height')
    silhouettes = []
    for index, cell in cells:
        box = cell.getchannel('A').getbbox()
        if box is None:
            raise ValueError(f'{name}: cell {index} has no visible pixels after keying')
        image = cell.crop(box)
        silhouettes.append((index, image, foot_center(image)))
    max_reach = max(max(foot_x, image.width - foot_x) for _, image, foot_x in silhouettes)
    scale = min(
        (width - 1) / (2 * max_reach),
        visible_height / max(image.height for _, image, _ in silhouettes),
        1,
    )
    for index, image, foot_x in silhouettes:
        scaled_size = max(1, round(image.width * scale)), max(1, round(image.height * scale))
        scaled = resize_binary(image, scaled_size)
        box = scaled.getchannel('A').getbbox()
        if box is None:
            raise ValueError(f'{name}: cell {index} has no opaque pixels after BOX downsampling')
        # BOX 可能抹去原轮廓末行，按实际可见轮廓安放脚底。
        canvas = Image.new('RGBA', size)
        x = round(width / 2 - foot_x * scaled.width / image.width)
        canvas.paste(scaled, (x, baseline - box[3]))
        yield canvas


def palette_image():
    entries = [bytes.fromhex(color) for color in PALETTE]
    image = Image.new('P', (1, 1))
    image.putpalette(b''.join(entries + [entries[-1]] * (256 - len(entries))))
    return image


def quantize(image, palette):
    alpha = image.getchannel('A')
    rgb = image.convert('RGB').quantize(palette=palette, dither=Image.Dither.NONE).convert('RGB')
    rgb.putalpha(alpha)
    # 清掉透明像素的颜色，便于直接检查图集和避免留下背景色。
    return Image.composite(rgb, Image.new('RGBA', image.size), alpha)


def load_source(source, source_dir, palette):
    name = source['name']
    size = tuple(source['size'])
    if len(size) != 2 or min(size) <= 0:
        raise ValueError(f'{name}: size must be [width, height] with positive dimensions')
    with Image.open(source_dir / source['image']) as original:
        image = keyed_rgba(original.convert('RGBA'), source.get('keyDistance', 90))
    cells = list(source_cells(image, source))
    pose = source.get('pose')
    animated = pose is not None or len(cells) > 1
    if pose is None:
        images = (resize_binary(cell, size) for _, cell in cells)
    else:
        images = silhouette_frames(name, cells, size, pose)
    frames = []
    for serial, image in enumerate(images):
        frame_name = f'{name}_{serial:02d}' if animated else name
        if image.getchannel('A').getbbox() is None:
            raise ValueError(f'{name}: cell {cells[serial][0]} has no opaque pixels in output')
        baseline = pose['baseline'] if pose is not None else None
        frames.append(Frame(frame_name, quantize(image, palette), baseline))
    return frames, animated


def frame_json(frame, x, y):
    width, height = frame.image.size
    result = {
        'frame': {'x': x, 'y': y, 'w': width, 'h': height},
        'rotated': False,
        'trimmed': False,
        'spriteSourceSize': {'x': 0, 'y': 0, 'w': width, 'h': height},
        'sourceSize': {'w': width, 'h': height},
    }
    if frame.baseline is not None:
        result['anchor'] = {'x': 0.5, 'y': frame.baseline / height}
    return result


def pack_atlas(frames, animations, image_name, max_size):
    max_width, max_height = max_size
    x = y = 1
    row_height = used_width = 0
    placements = []
    frame_data = {}
    # 保留一像素透明间距，按高度排列；动画顺序只由 animations 决定。
    for frame in sorted(frames, key=lambda frame: -frame.image.height):
        width, height = frame.image.size
        if width + 2 > max_width:
            raise ValueError(f'{frame.name}: frame is wider than atlas {image_name}')
        if x + width + 1 > max_width:
            x, y, row_height = 1, y + row_height + 1, 0
        if y + height + 1 > max_height:
            raise ValueError(f'{frame.name}: atlas {image_name} exceeds {max_size}')
        if frame.name in frame_data:
            raise ValueError(f'{image_name}: duplicate frame name {frame.name}')
        placements.append((frame.image, (x, y)))
        frame_data[frame.name] = frame_json(frame, x, y)
        x += width + 1
        row_height = max(row_height, height)
        used_width = max(used_width, x)
    atlas = Image.new('RGBA', (used_width, y + row_height + 1))
    for image, position in placements:
        atlas.paste(image, position)
    data = {
        'frames': frame_data,
        'animations': animations,
        'meta': {
            'image': image_name,
            'format': 'RGBA8888',
            'size': {'w': atlas.width, 'h': atlas.height},
            'scale': '1',
        },
    }
    return atlas, data


def output_path(root, relative):
    path = (root / relative).resolve()
    if Path(relative).is_absolute() or not path.is_relative_to(root):
        raise ValueError(f'output path must be relative to output directory: {relative}')
    return path


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')


def build_atlases(manifest, source_dir, output_dir):
    palette = palette_image()
    atlas_specs = manifest['atlases']
    all_frames = {key: [] for key in atlas_specs}
    all_animations = {key: {} for key in atlas_specs}
    records = []
    for source in manifest['sources']:
        atlas_key = source['atlas']
        frames, animated = load_source(source, source_dir, palette)
        all_frames[atlas_key].extend(frames)
        if animated:
            all_animations[atlas_key][source['name']] = [frame.name for frame in frames]
        records.append({**source, 'frameCount': len(frames)})

    packed = []
    for key, spec in atlas_specs.items():
        frames = all_frames[key]
        if not frames:
            raise ValueError(f'{key}: no sources for atlas')
        json_path = output_path(output_dir, spec['json'])
        image_name = spec['image']
        if Path(image_name).name != image_name or not image_name.endswith('.png'):
            raise ValueError(f'{key}: image must be a PNG filename next to the atlas JSON')
        png_path = output_path(output_dir, json_path.parent.relative_to(output_dir) / image_name)
        max_size = tuple(spec.get('maxSize', [1024, 1024]))
        atlas, data = pack_atlas(frames, all_animations[key], image_name, max_size)
        packed.append((png_path, json_path, atlas, data))

    sources_path = None
    if 'sourcesJson' in manifest:
        sources_path = output_path(output_dir, manifest['sourcesJson'])
    paths = [path for png, metadata, *_ in packed for path in (png, metadata)]
    if sources_path is not None:
        paths.append(sources_path)
    if len(paths) != len(set(paths)):
        raise ValueError('atlas and source record output paths must be distinct')

    for png_path, json_path, atlas, data in packed:
        png_path.parent.mkdir(parents=True, exist_ok=True)
        atlas.save(png_path)
        write_json(json_path, data)
        print(f'{json_path.relative_to(output_dir)}: {len(data["frames"])} frames, '
              f'{atlas.width}x{atlas.height}, {len(data["animations"])} animations')
    if sources_path is not None:
        write_json(sources_path, {**manifest, 'sources': records, 'palette': list(PALETTE)})


def main():
    parser = argparse.ArgumentParser(description='Build PixiJS atlases from generated pixel art')
    parser.add_argument('manifest', type=Path, help='JSON manifest; input paths are relative to it')
    parser.add_argument('output', type=Path, help='Root directory for generated assets')
    args = parser.parse_args()
    manifest = json.loads(args.manifest.read_text(encoding='utf-8-sig'))
    build_atlases(manifest, args.manifest.parent, args.output.resolve())


if __name__ == '__main__':
    main()
