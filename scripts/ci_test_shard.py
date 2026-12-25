"""Делит файлы тестов бэкенда на близкие по весу части для параллельных заданий CI.

Запуск из `apps/api`: `python ../../scripts/ci_test_shard.py <номер с 1> <всего>` — печатает файлы части.
Вес — оценка по числу тестов: тест с базой дороже, после него очищаются все таблицы.
Каждый файл попадает ровно в одну часть: раскладка зависит только от содержимого файлов.
"""

from __future__ import annotations

import re
import sys
from pathlib import Path

DB_FIXTURE = re.compile(r"\b(db_session|db_engine|workspace_id|client)\b")
TEST = re.compile(r"^\s*(?:async )?def test_", re.MULTILINE)
DB_WEIGHT = 5


def weight(path: Path) -> int:
    source = path.read_text(encoding="utf-8")
    return 1 + len(TEST.findall(source)) * (DB_WEIGHT if DB_FIXTURE.search(source) else 1)


def split(files: list[Path], total: int) -> list[list[Path]]:
    shards: list[list[Path]] = [[] for _ in range(total)]
    loads = [0] * total
    for size, path in sorted(((weight(p), p) for p in files), key=lambda x: (-x[0], str(x[1]))):
        lightest = loads.index(min(loads))
        shards[lightest].append(path)
        loads[lightest] += size
    return shards


def main() -> None:
    number, total = int(sys.argv[1]), int(sys.argv[2])
    if not 1 <= number <= total:
        raise SystemExit(f"Часть {number} из {total} не существует")
    files = sorted(Path("tests").rglob("test_*.py"))
    print("\n".join(str(p) for p in sorted(split(files, total)[number - 1])))


if __name__ == "__main__":
    main()
