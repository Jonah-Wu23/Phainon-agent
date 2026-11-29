import argparse
import hashlib
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'src'))
ASSETS = Path('E:/AI/二次元情感陪伴助手/assets')
GALLERY = Path('E:/Photo/白厄/官图')
MODELS = {
    'pre34': 'Phainon/星穹铁道—白厄3.pmx',
    'v36_khaslana': 'Phainon_Khaslana_normal/星穹铁道—白厄3.pmx',
    'luotianyi-v4': 'LuoTianyi_V4/luotianyi_v4_ver3.3.pmx',
}
ART = [
    '屏幕截图 2025-06-29 154057.png', '屏幕截图 2025-07-25 192046.png',
    '精选15/05_官方CG_麦田持书.jpg', '精选15/07_官方节庆插画_弹吉他.jpeg',
    '精选15/10_官方千星纪游_异瞳与水晶剑.png', '精选15/12_神形态全身_金翼光矛.png',
    '精选15/14_变身后_黑金铠甲伸手.png',
]
MOTIONS = {
    'pre34': 'ot0510_待機_素立ち_まばたき付き.vmd',
    'v36_khaslana': 'ot0510_待機_両手後ろ_まばたき付き.vmd',
}


def call(state, requests):
    methods = [*requests, ('app.shutdown', {})]
    payload = ''.join(json.dumps({'id': i, 'method': method, 'params': params}) + '\n'
                      for i, (method, params) in enumerate(methods))
    env = dict(os.environ, PHAINON_APP_DATA=str(state), PYTHONPATH=str(ROOT / 'src'),
               PYTHONDONTWRITEBYTECODE='1', PYTHONUTF8='1', TEMP=str(state.parent / 'temp'),
               TMP=str(state.parent / 'temp'))
    process = subprocess.run([sys.executable, '-B', '-m', 'phainon_agent.backend.sidecar'],
                             cwd=ROOT, env=env, input=payload, text=True, encoding='utf-8',
                             capture_output=True, check=False, timeout=120)
    assert process.returncode == 0, f'Sidecar 退出码：{process.returncode}'
    responses = {row['id']: row for line in process.stdout.splitlines()
                 if 'id' in (row := json.loads(line))}
    results = []
    for i, (method, _) in enumerate(methods):
        row = responses[i]
        if 'error' in row:
            error = row['error']
            raise RuntimeError(f'{method}: {error["code"]}: {error["message"]}')
        results.append(row['result'])
    assert results.pop()['status'] == 'closing'
    return results


def installed(state, url):
    parsed = urlsplit(url)
    assert (parsed.scheme, parsed.netloc) == ('phainon-asset', 'localhost')
    path = (state / unquote(parsed.path).lstrip('/')).resolve(strict=True)
    assert path.is_relative_to(state / 'characters')
    return path


def verify(stage, state, source, outfit):
    from phainon_agent.characters.pmx_metadata import read_pmx_metadata

    selected = next(row for row in stage['outfits'] if row['outfit_id'] == outfit)
    model = installed(state, selected['pmx_url'])
    assert model.read_bytes() == source.read_bytes(), outfit
    rig = json.loads(installed(state, selected['rig_url']).read_text(encoding='utf-8'))
    assert rig == selected['rig'] and rig['bone_aliases'] and len(rig['bounds']['min']) == 3
    textures = {ref for ref in read_pmx_metadata(model).textures if ref}
    assert textures, outfit
    for ref in textures:
        assert (model.parent / ref).read_bytes() == (source.parent / ref).read_bytes(), ref
    return {'pmx_url': selected['pmx_url'], 'textures': len(textures),
            'bone_aliases': len(rig['bone_aliases']), 'sha256': hashlib.sha256(model.read_bytes()).hexdigest()}


def main():
    parser = argparse.ArgumentParser(description='用真实 Sidecar 准备隔离的 Windows 舞台验收环境')
    parser.add_argument('isolation', type=Path)
    parser.add_argument('--assets', type=Path, default=ASSETS)
    parser.add_argument('--gallery', type=Path, default=GALLERY)
    parser.add_argument('--third-party-only', action='store_true', help='只准备洛天依、官图和 VMD，供独立诊断')
    args = parser.parse_args()
    run = args.isolation.resolve()
    if run.is_relative_to(ROOT) or run.parent == run:
        parser.error('隔离目录须位于工作树外，且为新目录')
    sources = {outfit: (args.assets / 'models' / model).resolve(strict=True)
               for outfit, model in MODELS.items() if not args.third_party_only or outfit == 'luotianyi-v4'}
    motion_src = args.assets / 'motions/phainon/raw/ot0510_standbypack'
    run.mkdir()
    state = run / 'app-data'
    project = run / 'visual-project'
    project.mkdir()
    (run / 'temp').mkdir()
    params = [{'character_id': 'phainon', 'timeline_id': timeline} for timeline in MOTIONS]
    imported = call(state, [('library.outfits.import', {'character_id': 'phainon',
                            'path': str(model), 'outfit_id': outfit}) for outfit, model in sources.items()])
    assert imported == list(sources)
    mmd = state / 'characters/phainon/mmd'
    (mmd / 'motions').mkdir()
    timeline_motion = {}
    for timeline, name in MOTIONS.items():
        relative = f'motions/{timeline}-idle.vmd'
        copied = mmd / relative
        shutil.copyfile(motion_src / name, copied)
        assert copied.read_bytes() == (motion_src / name).read_bytes()
        timeline_motion[timeline] = {'pipeline': {'idle': relative}}
    # Sidecar 当前索引清单的地址；时间线动作映射留给后续播放接入。
    motion_manifest = {'schema_version': 1, **timeline_motion['pre34'], 'timelines': timeline_motion}
    motion_file = mmd / 'motion-manifest.json'
    motion_file.write_text(json.dumps(motion_manifest, indent=2) + '\n', encoding='utf-8')
    for relative in ART:
        dest = run / 'backdrops' / relative
        dest.parent.mkdir(parents=True, exist_ok=True)
        with Image.open(args.gallery / relative) as image:
            image.verify()
        shutil.copyfile(args.gallery / relative, dest)
    sessions = call(state, [('conversation.open', dict(role, project_path=str(project))) for role in params])
    stages = call(state, [('library.stage.assets', role) for role in params])
    assert [row['conversation_id'] for row in sessions][0] != sessions[1]['conversation_id']
    if not args.third_party_only:
        assert [row['outfit_id'] for row in stages] == list(MOTIONS)
    for stage in stages:
        assert installed(state, stage['motion_manifest_url']) == motion_file
    verified = {outfit: verify(stages[0], state, model, outfit) for outfit, model in sources.items()}
    if not args.third_party_only:
        assert verified['pre34']['sha256'] != verified['v36_khaslana']['sha256']
    (run / 'phase3-inputs.json').write_text(json.dumps({'models': verified, 'artwork': ART,
                                                       'motions': timeline_motion}, ensure_ascii=False, indent=2),
                                            encoding='utf-8')
    print(f'{run}: {len(verified)} PMX, {len(MOTIONS)} VMD / 时间线, {len(ART)} 官图')
    for outfit, info in verified.items():
        print(f'{outfit}: {info["textures"]} 张贴图, {info["bone_aliases"]} 项骨骼映射')


if __name__ == '__main__':
    main()
