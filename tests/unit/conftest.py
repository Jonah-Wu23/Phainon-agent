import pytest

_DIALOGUE_ENV = (
    'PHAINON_DIALOGUE_ENV_FILE',
    'PHAINON_DIALOGUE_BACKEND',
    'PHAINON_DIALOGUE_BASE_URL',
    'PHAINON_DIALOGUE_API_KEY',
    'PHAINON_DIALOGUE_MODEL',
    'PHAINON_DIALOGUE_DSH_PROVIDER',
    'PHAINON_DIALOGUE_DSH_MODEL',
    'PHAINON_DIALOGUE_DSH_REASONING_EFFORT',
)


@pytest.fixture(autouse=True)
def _isolated_dialogue_env(tmp_path, monkeypatch):
    # 单元测试不读取工作区 .env，也不沿用调用方 shell 里的角色对话配置。
    for name in _DIALOGUE_ENV:
        monkeypatch.delenv(name, raising=False)
    empty = tmp_path / 'empty-dialogue.env'
    empty.write_text('', encoding='utf-8')
    monkeypatch.setenv('PHAINON_DIALOGUE_ENV_FILE', str(empty))
