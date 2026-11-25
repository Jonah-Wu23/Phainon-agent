from pathlib import Path
from typing import TypedDict
from uuid import UUID, uuid4

from phainon_agent.characters.card_codec import (
    CharacterCard,
    dump_card_json,
    load_card_json,
    read_png_card,
)
from phainon_agent.core.execution import ExecutionDriver


class CardSummary(TypedDict):
    card_id: str
    name: str
    spec: str
    has_png: bool


class DshModel(TypedDict):
    provider: str
    model: str


def _decode(data: bytes, suffix: str) -> CharacterCard:
    if suffix == '.json':
        return load_card_json(data)
    if suffix == '.png':
        return read_png_card(data)
    raise ValueError('请选择 SillyTavern v2/v3 的 JSON 或 PNG 角色卡')


def _summary(card_id: str, card: CharacterCard) -> CardSummary:
    return {
        'card_id': card_id, 'name': card.name, 'spec': card.spec,
        'has_png': card.avatar_png is not None,
    }


class CharacterLibrary:
    def __init__(self, root: Path) -> None:
        self.root = root

    def list_cards(self) -> list[CardSummary]:
        entries = [
            _summary(path.stem, _decode(path.read_bytes(), path.suffix))
            for path in self.root.iterdir()
            if path.is_file() and path.suffix in ('.json', '.png')
        ] if self.root.is_dir() else []
        return sorted(entries, key=lambda card: (card['name'].casefold(), card['card_id']))

    def import_card(self, path: Path) -> CardSummary:
        suffix = path.suffix.lower()
        if suffix not in ('.json', '.png'):
            raise ValueError('请选择 SillyTavern v2/v3 的 JSON 或 PNG 角色卡')
        data = path.read_bytes()
        card = _decode(data, suffix)
        card_id = uuid4().hex
        self.root.mkdir(parents=True, exist_ok=True)
        with (self.root / f'{card_id}{suffix}').open('xb') as stored:
            stored.write(data)
        return _summary(card_id, card)

    def export_card(self, card_id: str, path: Path) -> CardSummary:
        card_id = UUID(card_id).hex
        source = self.root / f'{card_id}.png'
        if not source.is_file():
            source = self.root / f'{card_id}.json'
        original = source.read_bytes()
        card = _decode(original, source.suffix)
        target = path.suffix.lower()
        if target == source.suffix:
            path.write_bytes(original)
        elif target == '.json':
            path.write_text(dump_card_json(card), encoding='utf-8')
        else:
            raise ValueError('PNG 导出需要导入时附带的 PNG 图像')
        return _summary(card_id, card)


async def list_dsh_models(driver: ExecutionDriver) -> list[DshModel]:
    models = {(entry.provider, entry.model) for entry in await driver.list_models()}
    return [{'provider': provider, 'model': model} for provider, model in sorted(models)]
