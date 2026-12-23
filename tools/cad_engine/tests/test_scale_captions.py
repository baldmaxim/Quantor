"""Подпись сечения не должна скрывать конфликтующий масштаб другого вида."""

import monolith_axis_scale as engine
import pytest
from cad_monolith.params import load_params
from monolith_view_masks import ScaleError, fit


def printed(*captions: str) -> list[int]:
    return engine._printed_from_blocks(
        [
            {
                "type": 0,
                "lines": [{"spans": [{"text": line}]} for line in text.splitlines()],
            }
            for text in captions
        ],
        load_params(None).text("printed_scale_regex"),
    )


@pytest.mark.parametrize(
    "caption",
    [
        "M 1:50\nСечение 2.4- 2.4",
        "Разрез 8–8\nМ 1 : 50",
        "Сечение 12—12 М 1:50",
    ],
)
def test_standalone_section_keeps_plan_scale(caption: str) -> None:
    assert printed("План перекрытия М 1:100", caption) == [100]


@pytest.mark.parametrize(
    ("caption", "denominators"),
    [
        ("Сечение 1-1\nМ 1:50\nФрагмент 2\nМ 1:200", [50, 100, 200]),
        ("М 1:200\nРазрез 2-2\nМ 1:50", [50, 100, 200]),
        ("Фрагмент 1 М 1:200\nСечение 3-3", [100, 200]),
        ("Сечение 4-4\nУзел 1 М 1:50", [50, 100]),
        ("Сечение 2-2\nСечение 3-3\nМ 1:50", [50, 100]),
    ],
)
def test_mixed_section_preserves_printed_veto(
    caption: str, denominators: list[int]
) -> None:
    values = printed("План М 1:100", caption)
    assert values == denominators
    step = 6000 * 72 / 2540
    axes = [0.0, step, 2 * step]
    labels = [
        point
        for mid in (step / 2, step * 1.5)
        for point in [(mid, -10.0, 6000), (-10.0, mid, 6000)]
    ]
    with pytest.raises(ScaleError, match="printed_scale_veto"):
        fit(axes, axes, 0, labels, values, [])
