import os
from collections.abc import Mapping
from pathlib import Path
from typing import Literal

from runtimes.dsh import _desktop_executable

_OFFICIAL_DOWNLOAD = 'https://www.deepseek.com/en/download/'


def desktop_setup_path(configured: str, environ: Mapping[str, str]) -> Path:
    if configured:
        path = Path(configured).expanduser().resolve(strict=True)
        if path.is_dir():
            path = path / 'DeepSeek Harness.exe'
    else:
        path = _desktop_executable(environ)
    if (path.name.casefold() != 'deepseek harness.exe' or not path.is_file()
            or not (path.parent / 'resources' / 'app.asar').is_file()):
        raise ValueError('请选择已安装的桌面版 DeepSeek Harness 程序。')
    return path


def open_connection_destination(destination: Literal['download', 'desktop', 'plugin'], configured: str) -> None:
    if destination == 'download':
        os.startfile(_OFFICIAL_DOWNLOAD)
    elif destination == 'plugin':
        os.startfile('https://github.com/Aa728848/dsh-chatgpt-subscription#readme')
    elif destination == 'desktop':
        program = desktop_setup_path(configured, os.environ)
        os.startfile(str(program), cwd=str(program.parent))
    else:
        raise ValueError('未知的连接设置入口')
