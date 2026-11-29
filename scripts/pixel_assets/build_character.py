import argparse
import json
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path

from PIL import Image

from build_atlases import Frame, keyed_rgba, pack_atlas, palette_image, quantize, silhouette_frames, source_cells


SIZE = (32, 48)
BASELINE = 46
POSE = {'height': 44, 'baseline': BASELINE}
OUTPUT = Path(__file__).resolve().parents[2] / 'assets/characters/phainon/pixel'
ATTACHMENTS = Path.home() / '.dsh/attachments/v1/objects'
GAZE_WINDOW_SOURCE = '58cdc5f27d942576033972b12e58f51986afabca14f51cfabf95dfec535522ef'


@dataclass(frozen=True)
class Sheet:
    digest: str
    cols: int
    row_edges: tuple[int, ...]
    actions: tuple[tuple[str, tuple[int, ...]], ...]
    left: int = 0


# 切线放在实测的透明分隔带内；每组帧编号从 0 开始。
SHEETS = (
    Sheet('d180afd53a991a9bb2c07915e4b3d18d17f5fa91df4d8f9c625c411d433f1c39', 6,
          (0, 310, 590, 866, 1157, 1568), (
              ('walk_down', tuple(range(6))), ('walk_up', tuple(range(6))),
              ('walk_side', tuple(range(6))), ('walk_carry_down', tuple(range(6))),
              ('walk_carry_side', tuple(range(6))),
          )),
    Sheet('0d3286f71fb1f07be9e9204fa426b2f30c57d4a35cfa021932a5bd3af5602b2a', 4,
          (0, 277, 541, 803, 1080, 1402), (
              ('idle_down', (0, 1, 2, 3)), ('idle_up', (0, 1, 2, 3)),
              ('idle_side', (0, 1, 2, 3)), ('sit_write', (0, 1, 2, 3)),
              ('sit_appraise', (0, 1, 2, 3)),
          )),
    Sheet('ca2de590f637ecf5ead2ac06e24fe151d747a6e2c8b02fe51a6dc1f82e511c91', 4,
          (0, 280, 522, 775, 1017, 1254, 1536), (
              ('stand_lyre', (0, 1, 2, 3)), ('gaze_window', ()),
              ('read_bed', (1, 3)), ('reach_shelf', (0, 1, 2, 3)),
              ('pet_chimera', (0, 1, 2, 3)), ('wake', (0, 1, 2, 3)),
          )),
    Sheet('e00861976a7607111ae39354504f98da99fb805a238886c4e3ff93a86f415d39', 6,
          (0, 402, 724), (('stretch', tuple(range(6))), ('sleep', (1, 4)))),
    Sheet('a37e88f78200880b42f3d54d24334d773f5e3ff58ac29268b72e33a352c27741', 4,
          (0, 270, 511, 757, 1010, 1264, 1536), (
              ('listen_tablet', (0, 2)), ('think', (0, 2)),
              ('reply_tablet', (0, 1, 2, 3)), ('reply_tablet_open', (0, 1, 2, 3)),
              ('feed_scroll', (0, 1, 2, 3)), ('watch_dial', (0, 2)),
          )),
    Sheet('e56357ca4dc1ae803f17e3c10847ac93ec11f8ec2f87a0f842522b1e0c660b8d', 4,
          (0, 256, 504, 758, 1003, 1255, 1536), (
              ('oil_gears', (0, 1, 2, 3)), ('wait_approval', (0, 2)),
              ('cheer', (0, 2)), ('worried', (0, 2)),
              ('fan_smoke', (0, 1, 2, 3)), ('wave', (1, 3)),
          ), left=25),
    Sheet('8b9aa87cee4d4f521745df2de82c1c5522f0a752a0e1bd607e88f7d764300575', 3,
          (0, 286, 549, 811, 1073, 1334, 1599, 1914), tuple(
              (f'emote_{emotion}', (0, 1, 2))
              for emotion in ('neutral', 'happy', 'gentle', 'focused', 'surprised', 'sad', 'worried')
          )),
)

MOUTH_ACTIONS = ('reply_tablet', 'reply_tablet_open')
TABLET_TOP = {'listen_tablet': 50, 'reply_tablet': 20, 'reply_tablet_open': 29}


def isolate_actor(name: str, index: int, cell: Image.Image) -> Image.Image:
    # 场景已有石板、古代机械、书架和奇美拉。手臂接触道具的位置按原图裁切。
    if name in TABLET_TOP:
        cell = cell.crop((0, 0, 147, cell.height))
        cell.paste(0, (138, TABLET_TOP[name] + 150, cell.width, cell.height))
        return cell
    if name == 'watch_dial':
        return cell.crop((0, 0, 126, cell.height))
    if name == 'fan_smoke':
        # 古代机械单独播放烟雾。保留白厄手臂向右挥动的长度。
        return cell.crop((0, 0, (150, 151, 155, 173)[index], cell.height))
    if name == 'reach_shelf':
        top_right = (135, 139, 151, 146)[index]
        cell.paste(0, (top_right, 0, cell.width, 90))
        cell.paste(0, (158, 90, cell.width, cell.height))
    if name == 'pet_chimera':
        # 奇美拉只在画面右下部；保留白厄俯身时靠右的头部和手臂。
        cell.paste(0, (141, 143, cell.width, 164))
        cell.paste(0, (124, 164, cell.width, cell.height))
    return cell


def load_cutout(attachments: Path, digest: str) -> Image.Image:
    with Image.open(attachments / digest[:2] / digest) as original:
        image = keyed_rgba(original.convert('RGBA'), 90)
    # 已抠好的原图仍有透明底噪；先清掉，再用可见轮廓定位。
    image.putalpha(image.getchannel('A').point([0] * 128 + [255] * 128))
    return image


def load_cells(attachments: Path) -> dict[str, list[tuple[int, Image.Image]]]:
    actions = {}
    for sheet in SHEETS:
        image = load_cutout(attachments, sheet.digest)
        for (name, indices), (top, bottom) in zip(sheet.actions, pairwise(sheet.row_edges), strict=True):
            if name == 'gaze_window':
                # 新图的透明分隔带跨越 x=561，两个完整轮廓各占半幅。
                gaze = load_cutout(attachments, GAZE_WINDOW_SOURCE)
                actions[name] = list(source_cells(gaze, {'name': name, 'grid': [2, 1]}))
                continue
            source = {
                'name': name, 'grid': [sheet.cols, 1], 'cells': indices,
                'region': [sheet.left, top, image.width - sheet.left, bottom - top],
            }
            actions[name] = [(i, isolate_actor(name, i, cell)) for i, cell in source_cells(image, source)]
    return actions


def reply_poses(cells: dict[str, list[tuple[int, Image.Image]]]) -> dict[str, list[Image.Image]]:
    closed_name, open_name = MOUTH_ACTIONS
    closed_count = len(cells[closed_name])
    # 两排源帧共用缩放和基线，按脸部位置裁出 4×2 像素的嘴周。
    poses = list(silhouette_frames(closed_name, cells[closed_name] + cells[open_name], SIZE, POSE))
    closed_poses, source_open = poses[:closed_count], poses[closed_count:]
    open_poses = []
    for i, (closed, opened) in enumerate(zip(closed_poses, source_open, strict=True)):
        # 开嘴源图首列的嘴仍合着，取第二列的真实嘴形并向左配准一像素。
        donor = source_open[1] if i == 0 else opened
        frame = closed.copy()
        frame.paste(donor.crop((17, 23, 21, 25)), (16 if i == 0 else 17, 23))
        open_poses.append(frame)
    return {closed_name: closed_poses, open_name: open_poses}


def build(attachments: Path, output: Path) -> None:
    cells = load_cells(attachments)
    reply = reply_poses(cells)
    palette = palette_image()
    frames = []
    animations = {}
    for name, action_cells in cells.items():
        poses = reply[name] if name in reply else silhouette_frames(name, action_cells, SIZE, POSE)
        names = []
        for i, pose in enumerate(poses):
            frame_name = f'{name}_{i:02d}'
            frames.append(Frame(frame_name, quantize(pose, palette), BASELINE))
            names.append(frame_name)
        animations[name] = names

    atlas, data = pack_atlas(frames, animations, 'sheet.png', (640, 1024))
    data['motion_tags'] = {name: name for name in animations}
    output.mkdir(parents=True, exist_ok=True)
    atlas.save(output / 'sheet.png')
    # Pixi 的标准字段保持不变，每帧和每组动作各占一行。
    sections = []
    for key, entries in data.items():
        lines = [f'    {json.dumps(name)}: {json.dumps(entry)}' for name, entry in entries.items()]
        sections.append(f'  {json.dumps(key)}: {{\n' + ',\n'.join(lines) + '\n  }')
    (output / 'sprite.json').write_text('{\n' + ',\n'.join(sections) + '\n}\n', encoding='utf-8')
    print(f'{atlas.width}x{atlas.height}: {len(frames)} frames, {len(animations)} animations')


def main() -> None:
    parser = argparse.ArgumentParser(description='Build the Phainon pixel spritesheet')
    parser.add_argument('--attachments', type=Path, default=ATTACHMENTS)
    args = parser.parse_args()
    build(args.attachments, OUTPUT)


if __name__ == '__main__':
    main()
