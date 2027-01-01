import type { ActiveFacadeViewRead } from '@quantor/api-client';
import type { PageGeometry } from '@/lib/viewer/backend';
import { toScreenRect } from '@/lib/viewer/coordinates';

/** Bbox хранится до поворота PDF. Вырезаем только его, сохраняя пропорции страницы. */
export function facadeCrop(view: Pick<ActiveFacadeViewRead, 'bbox'>, page: PageGeometry) {
  if (
    !view.bbox.every((v) => Number.isFinite(v) && v >= 0 && v <= 1) ||
    !Number.isFinite(page.width + page.height) ||
    page.width <= 0 ||
    page.height <= 0
  )
    return null;
  const region = toScreenRect(view.bbox, { x: 0, y: 0, ...page });
  if (region.width < 1 || region.height < 1) return null;
  const scale = Math.min(
    4,
    3072 / Math.max(region.width, region.height),
    Math.sqrt(5_000_000 / (region.width * region.height)),
  );
  return { region, scale, aspect: region.width / region.height };
}

/** Отметки читаем из PDF. Границы вырезки не являются габаритами здания. */
export function facadeReferences(view: ActiveFacadeViewRead) {
  const values = [...new Set(view.marks.map((m) => m.value_mm).filter(Number.isFinite))].sort(
    (a, b) => a - b,
  );
  const used = view.marks
    .filter(
      (m) =>
        m.used &&
        Number.isFinite(m.value_mm) &&
        m.tip &&
        m.tip.every((v) => Number.isFinite(v) && v >= 0 && v <= 1),
    )
    .sort((a, b) => a.value_mm - b.value_mm);
  const low = used[0],
    high = used.at(-1);
  const confirmed =
    view.status === 'accepted' &&
    view.scale_status === 'fitted' &&
    view.mm_per_pt !== null &&
    Number.isFinite(view.mm_per_pt) &&
    view.mm_per_pt > 0 &&
    low?.tip &&
    high?.tip &&
    high.value_mm > low.value_mm &&
    low.tip[1] > high.tip[1];
  return {
    values,
    supports: confirmed ? { low: low.value_mm, high: high.value_mm, scale: view.mm_per_pt } : null,
  };
}
