import asyncio
import os
import shutil
from pathlib import Path

import pytest
from dotenv import dotenv_values

from phainon_agent.backend.sidecar import Sidecar
from phainon_agent.core.execution import ProjectRef
from phainon_agent.storage.sqlite import SQLiteStore
from runtimes import dsh


async def process_image(pid: int) -> Path:
    process = await asyncio.create_subprocess_exec(
        'powershell.exe', '-NoProfile', '-Command',
        f'[Console]::OutputEncoding = [Text.Encoding]::UTF8; (Get-Process -Id {pid} -ErrorAction Stop).Path',
        stdout=asyncio.subprocess.PIPE,
    )
    stdout, _ = await process.communicate()
    assert process.returncode == 0
    return Path(stdout.decode().strip()).resolve(strict=True)


@pytest.mark.live_dsh
@pytest.mark.skipif(os.name != 'nt' or not os.getenv('PHAINON_LIVE_SELECTED_EXE')
                    or not os.getenv('PHAINON_LIVE_DSH_HOME'), reason='需要安装版 DSH 和独立验证目录')
async def test_selected_process_images_for_both_channels(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    selected = Path(os.environ['PHAINON_LIVE_SELECTED_EXE']).resolve(strict=True)
    home = Path(os.environ['PHAINON_LIVE_DSH_HOME']).resolve(strict=True)
    assert home != Path(os.environ.get('DSH_HOME') or Path.home() / '.dsh').resolve()
    powershell = shutil.which('powershell.exe')
    assert powershell is not None
    env_file = tmp_path / '.env'
    env_file.touch()
    assert 'PHAINON_DSH_EXE' not in dotenv_values(env_file, interpolate=False)
    monkeypatch.setattr(dsh, '_DOTENV', env_file)
    for key in ('PHAINON_DSH_EXE', 'DSH_NODE_EXECUTABLE', 'ProgramFiles', 'ProgramFiles(x86)'):
        monkeypatch.delenv(key, raising=False)
    monkeypatch.setenv('PATH', str(Path(powershell).parent))
    monkeypatch.setenv('LOCALAPPDATA', str(tmp_path / 'local'))
    monkeypatch.setenv('DSH_HOME', str(home))
    monkeypatch.setenv('PHAINON_DSH_STATE_DIR', str(tmp_path / 'dsh-state'))
    monkeypatch.setenv('PHAINON_DIALOGUE_ENV_FILE', str(env_file))
    monkeypatch.setenv('PHAINON_DIALOGUE_BACKEND', 'dsh_subscription')

    with SQLiteStore(tmp_path / 'routes.sqlite3') as store:
        sidecar = Sidecar(store, lambda _: None, tmp_path / 'library')
        try:
            missing = tmp_path / 'missing' / 'DeepSeek Harness.exe'
            probe = await sidecar.dispatch('settings.connections.probe', {'dsh_exe': str(missing)})
            assert probe['found'] is False and probe['error']['code'] == 'FileNotFoundError'
            print('明确选择不存在的 EXE：探测返回 FileNotFoundError')

            # 用真实安装目录启动旧驱动，随后保存同一安装的 EXE 路径。
            # 设置键发生变化，能够验证替换过程，无需复制一份桌面程序。
            await sidecar.dispatch('settings.connections.save', {
                'dsh_exe': str(selected.parent), 'share_dialogue': True,
                'dialogue': {'channel': 'dsh_subscription', 'provider': 'deepseek-account',
                             'model': 'deepseek-flash'},
            })
            old = sidecar.connections.drivers()
            old_bridge = await old.dialogue._connect()
            await old.execution.open_session(ProjectRef(tmp_path))
            old_sdk, = old.execution._connections.values()
            assert await process_image(old_bridge.pid) == selected
            assert await process_image(old_sdk.process.pid) == selected
            print(f'旧桥 {old_bridge.pid} / 旧 SDK {old_sdk.process.pid}：{selected}')

            saved = await sidecar.dispatch('settings.connections.save', {'dsh_exe': selected.as_posix()})
            assert saved['dsh_exe'] == selected.as_posix()
            assert not saved['effective_after_active_turn']
            assert await asyncio.wait_for(old_bridge.wait(), timeout=10) == 0
            await asyncio.wait_for(old_sdk.process.wait(), timeout=10)
            print(f'旧桥 {old_bridge.pid} / 旧 SDK {old_sdk.process.pid} 已退出')

            current = sidecar.connections.drivers()
            assert current is not old
            # 新桥继续使用同一个隔离 profile；接受 ready 表示旧桥已释放该 profile。
            bridge = await current.dialogue._connect()
            await current.execution.open_session(ProjectRef(tmp_path))
            sdk, = current.execution._connections.values()
            assert await process_image(bridge.pid) == selected
            assert await process_image(sdk.process.pid) == selected
            print(f'新桥 {bridge.pid} / 新 SDK {sdk.process.pid}：{selected}')
        finally:
            await sidecar.connections.aclose()
