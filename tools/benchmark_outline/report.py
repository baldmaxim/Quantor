"""report.md: таблица по листам, сравнение с эталоном, итог против целей $ и минут."""

from .models import SheetResult
from .runner import SetResult


def _f(value: float | None, digits: int = 1) -> str:
    return "—" if value is None else f"{value:.{digits}f}"


def _pct(value: float | None) -> str:
    return "—" if value is None else f"{value * 100:.1f}%"


def _mark(ok: bool) -> str:
    return "да" if ok else "нет"


def _main_row(s: SheetResult) -> str:
    c, m = s.chain, s.metrics
    cells = [
        s.id,
        (c.model or "—") if c else "—",
        _f(c.cost_usd, 2) if c else "—",
        _f(c.minutes) if c else "—",
        str(c.corrector_rounds) if c else "—",
        (c.stop_reason or "—") if c else "—",
        _f(m.classes["masonry"].length_m) if m and "masonry" in m.classes else "—",
        _f(m.masonry_no_nominal.length_m) if m else "—",
        _f(m.classes["monolith"].length_m) if m and "monolith" in m.classes else "—",
        f"{m.ai_rejected.length_m:.1f} ({m.ai_rejected.count})" if m else "—",
        f"{m.doors.count} ({m.doors.door_without_gap})" if m else "—",
        _f(m.slab_area_m2) if m else "—",
    ]
    return "| " + " | ".join(cells) + " |"


def _cmp_row(s: SheetResult) -> str:
    cmp = s.comparison
    if cmp is None:
        return f"| {s.id} | — | — | — | — | — | — | — | — |"
    ln = cmp.lengths_by_class
    iou = cmp.iou_by_class
    cells = [
        s.id,
        _pct(ln["masonry"].rel_err) if "masonry" in ln else "—",
        _pct(ln["monolith"].rel_err) if "monolith" in ln else "—",
        _f(cmp.masonry_no_nominal.delta),
        _f(iou["masonry"].iou, 3) if "masonry" in iou else "—",
        _f(iou["monolith"].iou, 3) if "monolith" in iou else "—",
        _f(cmp.doors.recall, 3),
        _f(cmp.doors.precision, 3),
        _f(cmp.slab_area_m2.rel_err * 100, 1) + "%"
        if cmp.slab_area_m2 and cmp.slab_area_m2.rel_err is not None
        else "—",
    ]
    return "| " + " | ".join(cells) + " |"


def render_report(result: SetResult) -> str:
    t, sm = result.targets, result.summary
    lines = [
        "# Бенчмарк обводки CAD",
        "",
        "Длины — по оси конструкции, м; площадь плиты — м². «Без номинала» — кладка без"
        " thickness_nominal_mm. Двери: число (door_without_gap). Эталон — walls.json того же"
        " формата; без эталона колонки сравнения «—».",
        "",
        "## Листы",
        "",
        "| лист | модель | $ | мин | кругов правщика | stop_reason | кладка м | без номинала м"
        " | монолит м | ai_rejected м (шт) | двери (без разрыва) | плита м² |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|",
        *(_main_row(s) for s in result.sheets),
        "",
        "## Сравнение с эталоном",
        "",
        "| лист | кладка, ошибка длины | монолит, ошибка длины | без номинала Δ м"
        " | IoU кладка | IoU монолит | двери полнота | двери точность | плита, ошибка |",
        "|---|---|---|---|---|---|---|---|---|",
        *(_cmp_row(s) for s in result.sheets),
        "",
        "## Итог",
        "",
        f"- листов: {sm.sheets}, с цепочкой: {sm.with_chain}, с эталоном: {sm.with_reference}",
        f"- $ на лист (среднее): {_f(sm.mean_cost_usd, 2)}; цель ≤ {t.cost_usd:.2f};"
        f" укладываются: {sm.within_cost} из {sm.with_chain}",
        f"- минут на лист (среднее): {_f(sm.mean_minutes)}; цель ≤ {t.minutes:.1f};"
        f" укладываются: {sm.within_minutes} из {sm.with_chain}",
    ]
    for s in result.sheets:
        for note in s.notes:
            lines.append(f"- {s.id}: {note}")
    for s in result.sheets:
        if s.chain and s.chain.scale:
            sc = s.chain.scale
            lines.append(
                f"- {s.id}: масштаб {_f(sc.mm_per_pt, 4)} мм/пт, источник {sc.source or '—'},"
                f" подбор по размерам {_f(sc.fitted_mm_per_pt, 4)}"
            )
    return "\n".join(lines) + "\n"
