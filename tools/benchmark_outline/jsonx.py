"""Типизированная работа с JSON: без Any в прикладном коде, детерминированная запись."""

import json
from dataclasses import asdict, is_dataclass
from pathlib import Path

type Json = bool | int | float | str | list[Json] | dict[str, Json] | None
type JsonObject = dict[str, Json]


def load_json(path: Path) -> Json:
    value: Json = json.loads(path.read_text(encoding="utf-8"))
    return value


def obj(value: Json) -> JsonObject:
    """Объект или пустой словарь, если значение не объект."""
    return value if isinstance(value, dict) else {}


def arr(value: Json) -> list[Json]:
    """Список или пустой список, если значение не список."""
    return value if isinstance(value, list) else []


def num(value: Json) -> float | None:
    """Число (bool числом не считается) или None."""
    if isinstance(value, bool) or not isinstance(value, int | float):
        return None
    return float(value)


def text(value: Json) -> str | None:
    return value if isinstance(value, str) else None


def dump_json(value: object) -> str:
    """Стабильный вывод: порядок ключей как построен, отступ 2, завершающий перевод строки."""
    data = asdict(value) if is_dataclass(value) and not isinstance(value, type) else value
    return json.dumps(data, ensure_ascii=False, indent=2) + "\n"
