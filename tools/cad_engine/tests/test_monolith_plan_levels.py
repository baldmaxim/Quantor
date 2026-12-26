"""Сведения о виде для счёта: этажи, отметки пачки и толщина плиты только по напечатанному."""

from collections.abc import Iterator, Sequence
from typing import Any

import monolith_plan_levels as levels
import pymupdf
import pytest
from cad_monolith.plan_evidence import Line

TITLE = "Схема расположения несущих конструкций"


@pytest.fixture
def page() -> Iterator[pymupdf.Page]:
    with pymupdf.open() as pdf:
        yield pdf.new_page(width=500, height=400)


def _box(x: float, y: float, u: float, v: float) -> list[list[list[list[float]]]]:
    return [[[[x, y], [u, y], [u, v], [x, v], [x, y]]]]


def _record(plate: dict[str, Any] | None = None, *extra: dict[str, Any]) -> dict[str, Any]:
    slab = {"id": "s1", "class": "slab", "polygons_pt": _box(100, 100, 400, 300), "details": {}}
    return {
        "page": 5,
        "sheet": {"title": TITLE},
        "scale": {"mm_per_pt": 100.0},
        "axes": {"x_pt": {"1": 100, "2": 400}, "y_pt": {"А": 300, "Б": 100}},
        "elements": [slab, *extra],
        "diagnostics": {"plates": {"s1": plate or {"mm": 200, "top_mm": 25400, "labels": 1}}},
    }


def _stack(x: float, bottom: float, marks: Sequence[str], depth: str = "t=200") -> list[Line]:
    """Подпись толщины и столбец отметок над ней, нижняя отметка — ближняя."""
    rows = [Line(depth, (x, bottom, x + 30, bottom + 10))]
    for i, mark in enumerate(marks, 1):
        rows.append(Line(mark, (x, bottom - 14 * i, x + 30, bottom - 14 * i + 10)))
    return rows


@pytest.mark.parametrize(
    ("text", "floors"),
    [
        ("6-12 этажей на отм. +25,400", [6, 7, 8, 9, 10, 11, 12]),
        ("13 и 14 этажей", [13, 14]),
        ("−2-го этажа", [-2]),
        ("5 этажа", [5]),
        # Обратный порядок, разрыв и две записи этажей ответом не считаются.
        ("12-6 этажей", []),
        ("6, 9 этажей", []),
        ("5 этажа и 7 этажа", []),
        ("плиты покрытия", []),
        ("+4-го этажа", [4]),
        ("с +9-го по +11-й этаж", [9, 10, 11]),
        ("+5-го и +6-го этажей", [5, 6]),
        ("с +17-го по +20-й этаж", [17, 18, 19, 20]),
        ("+3-го этажа на отм. +9.450", [3]),
        # Подземный этаж в паре, разрыв и номер, прочитанный не весь.
        ("−1-го и +1-го этажей", []),
        ("+5-го и +9-го этажей", []),
        ("с -2-го по +1-й этаж", []),
        ("с +9-го по 11-й этаж", []),
        ("с пятого по +7-й этаж", []),
        ("от плиты +4-го до плиты +5-го этажа", []),
        ("+5-го этажа и +7-го этажа", []),
        ("типовых этажей с +9-го", []),
        ("+5-го этажей", []),
        # Число у отметки — не этаж.
        ("технического этажа на отм. +13 050", []),
    ],
)
def test_floors_come_from_one_unbroken_record(text: str, floors: list[int]) -> None:
    assert levels.title_floors(f"{TITLE} {text}") == floors


def test_title_levels_keep_sign_and_the_shortened_record() -> None:
    assert levels.title_levels("этажа на отм. -3,550 и +0.000") == ([-3550, 0], False)
    assert levels.title_levels("на отм. +25,400, ..., +47,000") == ([25400, 47000], True)
    # Число вне перечня отметок — не отметка.
    assert levels.title_levels("в осях 1,250") == ([], False)


def test_single_floor_takes_the_level_of_its_own_label(page: pymupdf.Page) -> None:
    lines = [Line(f"{TITLE} 6 этажа на отм. +25,400, +25,600", (100, 20, 380, 32))]
    (view,) = levels.plan_views(page, lines, _record())["views"]
    assert (view["floors"], view["tops_mm"], view["source"]) == ([6], [25400], "label")
    assert view["plates"]["s1"] == {"mm": 200, "top_mm": 25400}

    # Без подписи две отметки заголовка — выбор, которого движок не делает.
    (view,) = levels.plan_views(page, lines, _record({"mm": None, "top_mm": None}))["views"]
    assert (view["tops_mm"], view["reason"]) == ([], "ambiguous_levels")


def test_pack_needs_every_level(page: pymupdf.Page) -> None:
    head = Line(f"{TITLE} 6-8 этажей на отм. +25,400, ..., +32,600", (100, 20, 420, 32))
    record = _record({"mm": 200, "top_mm": None})
    (view,) = levels.plan_views(page, [head], record)["views"]
    assert (view["tops_mm"], view["reason"]) == ([], "pack_levels_unread")

    column = _stack(200, 240, ("+25,400", "+29,000", "+32,600"))
    (view,) = levels.plan_views(page, [head, *column], record)["views"]
    assert (view["tops_mm"], view["source"]) == ([25400, 29000, 32600], "label_column")
    assert "reason" not in view and "note" not in view

    # Столбец не сходится с краями заголовка: ни того, ни другого движок не выбирает.
    other = _stack(200, 240, ("+25,400", "+29,000", "+36,200"))
    (view,) = levels.plan_views(page, [head, *other], record)["views"]
    assert (view["tops_mm"], view["reason"]) == ([], "pack_levels_unread")

    # Отметок больше, чем этажей в заголовке: считаются отметки, расхождение видно.
    more = _stack(200, 240, ("+25,400", "+27,000", "+29,000", "+32,600"))
    (view,) = levels.plan_views(page, [head, *more], record)["views"]
    assert (len(view["tops_mm"]), view["note"]) == (4, "count_differs")


@pytest.mark.parametrize(
    "floors",
    [
        "3-5, 7-9 этажей на отм. +25,400, +29,000, +32,600, +39,800, +43,400, +47,000",
        "6, 8 этажей на отм. +25,400, +32,600",
        "типового этажа на отм. +25,400, +29,000, +32,600",
        "типового этажа на отм. +25,400",
        "3-го и 4-го этажей на отм. +25,400, +29,000",
        "с 3 по 5 этаж на отм. +25,400",
        "5 этажа и 7 этажа на отм. +25,400",
        "−1-го и +1-го этажа на отм. +25,400",
        "с -2-го по +1-й этаж на отм. +25,400",
        "+5-го этажа и +7-го этажа на отм. +25,400",
    ],
)
def test_pack_with_an_unread_record_of_floors_is_not_one_plate(
    page: pymupdf.Page, floors: str
) -> None:
    # Подпись плиты названа отметкой первого этажа: сколько этажей в пачке, она не говорит.
    head = Line(f"{TITLE} {floors}", (100, 20, 480, 32))
    (view,) = levels.plan_views(page, [head], _record())["views"]
    assert (view["tops_mm"], view["reason"]) == ([], "pack_levels_unread")

    # Столбец у подписи называет отметку каждой плиты: запись этажей для счёта не нужна.
    marks = levels.title_levels(head.text)[0]
    if len(marks) > 1:
        column = _stack(200, 240, [f"+{z // 1000},{z % 1000:03}" for z in marks])
        (view,) = levels.plan_views(page, [head, *column], _record())["views"]
        assert (view["tops_mm"], view["source"]) == (marks, "label_column")


@pytest.mark.parametrize(
    ("place", "tops", "note"),
    [
        # Уступы одной плиты: этаж один, его подпись и отметка — доказательство.
        ("1 этажа на отм. +25,400, +25,240, +24,710", [25400], None),
        ("тех. этажа на отм. +25,400, +25,700", [25400], None),
        # Без слова «этаж» вторая отметка может быть и уступом, и второй плитой.
        ("плиты покрытия на отм. +25,400, +28,900", [25400], "title_levels_left"),
        ("плиты покрытия на отм. +25,400", [25400], None),
    ],
)
def test_levels_of_one_plate_do_not_make_a_pack(
    page: pymupdf.Page, place: str, tops: list[int], note: str | None
) -> None:
    lines = [Line(f"{TITLE} {place}", (100, 20, 480, 32))]
    (view,) = levels.plan_views(page, lines, _record())["views"]
    assert (view["tops_mm"], view.get("note")) == (tops, note)


def test_pack_with_fewer_levels_than_floors_is_unread(page: pymupdf.Page) -> None:
    head = Line(f"{TITLE} 6-12 этажей на отм. +25,400, ..., +39,800", (100, 20, 420, 32))
    column = _stack(200, 260, ("+25,400", "+29,000", "+32,600", "+36,200", "+39,800"))
    record = _record({"mm": 200, "top_mm": None})
    (view,) = levels.plan_views(page, [head, *column], record)["views"]
    assert (view["tops_mm"], view["reason"]) == ([], "pack_levels_unread")
    assert "note" not in view


def test_label_outside_the_plate_is_only_a_reference(page: pymupdf.Page) -> None:
    head = Line(f"{TITLE} 6-8 этажей на отм. +25,400, ..., +32,600", (100, 20, 420, 32))
    outside = _stack(430, 240, ("+25,400", "+29,000", "+32,600"))
    record = _record({"mm": None, "top_mm": None, "reason": "no_label"})
    (view,) = levels.plan_views(page, [head, *outside], record)["views"]
    assert view["tops_mm"] == [25400, 29000, 32600]
    plate = view["plates"]["s1"]
    assert (plate["mm"], plate["reason"], plate["candidate_mm"]) == (None, "no_label", 200)


def test_plate_without_its_own_label_does_not_borrow_the_thickness(page: pymupdf.Page) -> None:
    second = {
        "id": "s2",
        "class": "slab",
        "polygons_pt": _box(410, 100, 440, 300),
        "details": {},
    }
    record = _record(None, second)
    record["diagnostics"]["plates"]["s2"] = {"mm": None, "top_mm": None, "reason": "no_label"}
    lines = [Line(f"{TITLE} 6 этажа на отм. +25,400", (100, 20, 380, 32))]
    (view,) = levels.plan_views(page, lines, record)["views"]
    plate = view["plates"]["s2"]
    assert (plate["mm"], plate["candidate_mm"]) == (None, 200)


def test_disputed_edge_never_becomes_a_counted_plate(page: pymupdf.Page) -> None:
    ring = _box(100, 100, 400, 300)[0][0]
    inner = _box(104, 104, 396, 296)[0][0]
    record = _record()
    record["elements"] = [
        {
            "id": "u1",
            "class": "review",
            "polygons_pt": [[ring, inner]],
            "details": {"reason": "slab_unconfirmed"},
        }
    ]
    lines = [
        Line(f"{TITLE} 6 этажа на отм. +25,400", (100, 20, 380, 32)),
        *_stack(200, 240, ("+25,400",)),
    ]
    (view,) = levels.plan_views(page, lines, record)["views"]
    assert view["plates"]["u1"] == {"mm": 200, "top_mm": 25400, "confirmed": False}


def test_scheme_without_masks_is_named(page: pymupdf.Page) -> None:
    lines = [
        Line(f"{TITLE} 6 этажа на отм. +25,400", (100, 60, 380, 72)),
        Line("Схема расположения плиты покрытия на отм. +28,100", (100, 340, 380, 352)),
        Line("Схема расположения стальных балок", (100, 370, 380, 382)),
    ]
    found = levels.plan_views(page, lines, _record())
    assert [v["title"] for v in found["views"]] == [lines[0].text]
    assert found["without_masks"] == [lines[1].text]


def _printed(*rows: tuple[float, str, str]) -> list[Line]:
    """Подпись «тщ. плиты N мм» с отметкой над ней."""
    lines: list[Line] = []
    for x, top, depth in rows:
        lines += [Line(top, (x + 20, 190, x + 50, 200)), Line(depth, (x, 202, x + 70, 212))]
    return lines


@pytest.mark.parametrize(
    ("text", "floors"),
    [
        ("План платы и схема вертикальных элементов +4-го этажа - Корпус 1", [4]),
        ("План плиты и схема вертикальных элементов с +9-го по +11-й этаж", [9, 10, 11]),
        ("План плиты и схема вертикальных элементов +5-го и +6-го этажей", [5, 6]),
    ],
)
def test_printed_thickness_and_signed_floors_give_a_counted_plate(
    page: pymupdf.Page, text: str, floors: list[int]
) -> None:
    tops = {str(f): 13050 + 3600 * i for i, f in enumerate(floors)}
    record = _record()
    record["diagnostics"] = {
        "plan_evidence": {
            "roi": 1,
            "floors": floors,
            "thickness_mm": [220],
            "tops_mm": tops,
            "source": "table" if len(floors) > 1 else "plan",
            "conflict": False,
        }
    }
    lines = [Line(text, (100, 20, 480, 44)), *_printed((200, "+13.050", "тщ. плиты 220 мм"))]
    # Образец в легенде и строка штампа к плите не относятся.
    lines += [Line("тщ. плиты 1600 мм", (420, 350, 490, 360)), Line(text, (400, 380, 490, 389))]
    (view,) = levels.plan_views(page, lines, record)["views"]
    assert (view["title"], view["floors"], view["tops_mm"]) == (text, floors, list(tops.values()))
    plate = view["plates"]["s1"]
    assert (plate["mm"], plate["top_mm"], plate["source"]) == (220, 13050, "label")


def test_different_printed_thicknesses_or_levels_are_not_chosen(page: pymupdf.Page) -> None:
    record = _record()
    record["diagnostics"] = {}
    head = Line("План плиты и схема вертикальных элементов +21-го этажа", (100, 20, 480, 44))
    two = _printed((120, "+74.380", "тщ. плиты 350 мм"), (260, "+74.280", "тщ. плиты 250 мм"))
    (view,) = levels.plan_views(page, [head, *two], record)["views"]
    plate = view["plates"]["s1"]
    assert (plate["mm"], plate["reason"], view["tops_mm"]) == (None, "labels_conflict", [])

    title = Line("План плиты и вертикальных элементов на отм. +4.950", (100, 20, 480, 44))
    two = _printed((120, "+4.850", "тщ. плиты 200 мм"), (260, "+4.700", "тщ. плиты 200 мм"))
    (view,) = levels.plan_views(page, [title, *two], record)["views"]
    assert (view["plates"]["s1"]["mm"], view["tops_mm"]) == (200, [])
    assert view["reason"] == "ambiguous_levels"
    assert view["tops_disputed"] is True

    # Таблица листа отметки подписи не знает: спор, а не выбор таблицы.
    head = Line(
        "План плиты и схема вертикальных элементов +5-го и +6-го этажей", (100, 20, 480, 44)
    )
    proof = {"floors": [5, 6], "tops_mm": {"5": 16650, "6": 20250}, "source": "table"}
    record["diagnostics"] = {"plan_evidence": proof}
    for mark, tops in (("+20.250", [16650, 20250]), ("+17.000", [])):
        lines = [head, *_printed((120, mark, "тщ. плиты 220 мм"))]
        (view,) = levels.plan_views(page, lines, record)["views"]
        assert (view["tops_mm"], view.get("reason")) == (tops, None if tops else "ambiguous_levels")
        assert view["plates"]["s1"]["mm"] == 220


def test_label_inside_two_overlapping_plates_belongs_to_none(page: pymupdf.Page) -> None:
    second = {"id": "s2", "class": "slab", "polygons_pt": _box(250, 100, 450, 300), "details": {}}
    record = _record(None, second)
    record["diagnostics"] = {}
    head = Line("План плиты +4-го этажа", (100, 20, 480, 44))
    labels = _printed((260, "+13.050", "тщ. плиты 220 мм"), (410, "+13.050", "тщ. плиты 250 мм"))
    labels[-2:] = [Line(s.text, (s.bounds[0] - 5, *s.bounds[1:])) for s in labels[-2:]]
    (view,) = levels.plan_views(page, [head, *labels], record)["views"]
    plates = view["plates"]
    assert (plates["s1"]["mm"], plates["s1"]["reason"]) == (None, "no_label")
    assert plates["s2"]["mm"] == 250


def test_line_below_continues_the_heading_unless_it_starts_another_scheme() -> None:
    def rows(*texts: str) -> list[str]:
        lines = [Line(t, (100, 20 + 28 * i, 480, 44 + 28 * i)) for i, t in enumerate(texts)]
        found = [h.text for h in levels.headings(lines)]
        # Порядок строк в файле листа заголовков не меняет.
        assert sorted(h.text for h in levels.headings(lines[::-1])) == sorted(found)
        return found

    two = ("План плиты и", "схема вертикальных элементов +4-го этажа")
    assert rows(*two) == [" ".join(two)]
    old = ("Схема расположения плиты", "План плиты 5 этажа")
    assert rows(*old) == [" ".join(old)]
    apart = ("Схема расположения плиты 5 этажа", "Схема расположения плиты 6 этажа")
    assert rows(*apart) == list(apart)


def test_contents_of_the_volume_do_not_name_schemes_without_masks(page: pymupdf.Page) -> None:
    record = _record()
    record |= {"elements": [], "scale": None, "axes": None}
    listed = Line("План плиты +4-го этажа", (100, 60, 380, 72))
    for text in ("Содержание тома 4.1", "СОДЕРЖАНИЕ ТОМА (продолжение)"):
        head = Line(text, (100, 20, 380, 40))
        assert levels.plan_views(page, [head, listed], record) == {"views": []}
    # Графа таблицы изменений листа содержанием тома не делает.
    for other in ([], [Line("Содержание", (100, 380, 140, 388))]):
        found = levels.plan_views(page, [listed, *other], record)
        assert found == {"views": [], "without_masks": [listed.text]}


def test_masks_with_two_scales_are_not_called_a_scheme_without_masks(page: pymupdf.Page) -> None:
    record = _record()
    regions = [
        {"roi": 1, "bounds_norm": [0, 0, 0.5, 1], "axes": record["axes"]},
        {"roi": 2, "bounds_norm": [0.5, 0, 1, 1], "axes": record["axes"]},
    ]
    record["elements"][0]["details"] = {"roi": 1}
    record |= {"scale": None, "axes": None}
    scales = {"1.1": {"mm_per_pt": 100.0}, "1.2": {"mm_per_pt": 101.0}}
    record["diagnostics"] = {"region_candidates": regions, "view_scales": scales}
    lines = [
        Line("План плиты антресольного этажа", (20, 20, 230, 32)),
        Line("Схема расположения трансферных балок", (260, 20, 480, 32)),
    ]
    found = levels.plan_views(page, lines, record)
    assert found == {
        "views": [],
        "without_masks": [lines[1].text],
        "unscaled": {"1": lines[0].text},
    }
    # Масштаб один — вид построен, особой причины нет.
    record["diagnostics"]["view_scales"] = {"1.1": {"mm_per_pt": 100.0}}
    found = levels.plan_views(page, lines, record)
    assert [v["title"] for v in found["views"]] == [lines[0].text] and "unscaled" not in found
