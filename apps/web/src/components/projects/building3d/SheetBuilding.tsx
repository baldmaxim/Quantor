'use client';

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FC,
  type ReactNode,
} from 'react';

import { Button, cx, StatusBadge } from '@/components/ui';
import { readBuildingViewerColors } from '@/lib/cad/building-viewer-colors';
import { createBuildingViewer, type IBuildingViewer } from '@/lib/cad/building-viewer-scene';
import { sharedRelease, type ISheetSource } from '@/lib/cad/sheet-building';
import { createSheetPlanner, storeyRange, type SheetKind } from '@/lib/cad/sheet-building-plan';
import { useSheetBuilding } from '@/lib/cad/sheet-building-queries';
import { useModelIfcEnabled } from '@/lib/cad/model-ifc-queries';
import { useTheme } from '@/lib/theme';
import { useCompact } from '@/lib/use-compact';

import { ModelViewTools } from './ModelViewTools';
import { SheetBuildingFilters, type FloorChoice } from './SheetBuildingFilters';
import { SheetBuildingGaps } from './SheetBuildingGaps';
import { NO_IFC_CHOICE, SheetBuildingIfc } from './SheetBuildingIfc';
import { SheetBuildingStorey } from './SheetBuildingStorey';
import { SheetBuildingVolumes } from './SheetBuildingVolumes';

type Panel = 'volumes' | 'filters' | 'gaps' | 'ifc';

export interface ISheetBuildingProps {
  readonly projectId: string;
  readonly sources: readonly ISheetSource[];
  /** Том, открытый отдельно в своих осях (живёт в адресе страницы); `null` - общая сцена. */
  readonly solo: string | null;
  readonly onSolo: (revisionId: string | null) => void;
  /** Открыть лист тома: номер страницы PDF с 1. */
  readonly onOpen: (page: number, revisionId: string) => void;
}

const ALL_KINDS: ReadonlySet<SheetKind> = new Set(['slab', 'foundation', 'vertical']);

/**
 * Черновик здания по маскам КР: все тома на общей сетке осей в одной сцене. Том, который не привязан к
 * сетке, в неё не ставится и открывается отдельно. Одобрения здесь нет: маски принимают в «Приёмке КР».
 */
export const SheetBuilding: FC<ISheetBuildingProps> = ({
  projectId,
  sources,
  solo: requested,
  onSolo,
  onOpen,
}) => {
  const volumes = useSheetBuilding(projectId, sources);
  const solo = sources.some((item) => item.revisionId === requested) ? requested : null;
  const [panel, setPanel] = useState<Panel | null>(null);
  const [ifcChoice, setIfcChoice] = useState(NO_IFC_CHOICE);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [kinds, setKinds] = useState(ALL_KINDS);
  const [floor, setFloor] = useState<FloorChoice>(undefined);
  const [cutMm, setCutMm] = useState<number | null>(null);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [labels, setLabels] = useState(true);
  const [failed, setFailed] = useState(false);
  const theme = useTheme();
  const compact = useCompact();
  const ifcEnabled = useModelIfcEnabled();
  const [planner] = useState(createSheetPlanner);
  const deferredCut = useDeferredValue(cutMm);

  const release = useMemo(
    () => sharedRelease(volumes.flatMap(({ volume }) => volume ?? [])),
    [volumes],
  );
  const storeys = useMemo(
    () =>
      volumes
        .flatMap(({ volume }) => volume ?? [])
        .filter((volume) =>
          solo === null ? volume.gridReleaseId === release : volume.revisionId === solo,
        )
        .flatMap((volume) => volume.storeys)
        .filter((storey) => storey.frame === (solo === null ? 'building' : 'volume')),
    [volumes, solo, release],
  );
  const names = useMemo(
    () => new Map(sources.map((source) => [source.revisionId, source.name])),
    [sources],
  );
  const plan = useMemo(
    () =>
      planner(
        storeys,
        {
          volumes: new Set([...names.keys()].filter((id) => solo !== null || !off.has(id))),
          kinds,
          floor,
          cutMm: deferredCut,
        },
        (revisionId) => names.get(revisionId) ?? '',
      ),
    [planner, storeys, names, solo, off, kinds, floor, deferredCut],
  );
  const floors = useMemo(
    () =>
      [...new Set(storeys.map((storey) => storey.floor))].sort(
        (a, b) => (a ?? Infinity) - (b ?? Infinity),
      ),
    [storeys],
  );
  const range = useMemo(
    () =>
      storeys.reduce<[number, number] | null>((all, storey) => {
        const [low, high] = storeyRange(storey);
        return all ? [Math.min(all[0], low), Math.max(all[1], high)] : [low, high];
      }, null),
    [storeys],
  );

  const loaded = volumes.filter(({ volume }) => volume !== null).length;
  const loading = volumes.some((item) => item.loading);
  const visible = plan !== null && plan.labels.length > 0;
  const selected =
    plan?.hidden?.get(selectedKey ?? '') === 'all'
      ? undefined
      : storeys.find((storey) => storey.key === selectedKey);

  const viewer = useRef<IBuildingViewer | null>(null);
  const picked = useRef<string | null>(null);
  // Пока человек не тронул модель, камера вписывает каждый пришедший том; потом ракурс - его.
  const camera = useRef({ scope: '', touched: false, key: '' });
  const host = useCallback((element: HTMLDivElement | null) => {
    if (!element) return undefined;
    const touch = () => {
      camera.current.touched = true;
    };
    element.addEventListener('pointerdown', touch);
    element.addEventListener('wheel', touch, { passive: true });
    try {
      viewer.current = createBuildingViewer(element, {
        reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        onHover: (key) => viewer.current?.setStyle(picked.current, key),
        onSelect: setSelectedKey,
        onOpenDetail: setSelectedKey,
      });
    } catch {
      setFailed(true);
    }
    return () => {
      element.removeEventListener('pointerdown', touch);
      element.removeEventListener('wheel', touch);
      viewer.current?.dispose();
      viewer.current = null;
    };
  }, []);
  useEffect(() => {
    const scope = solo ?? 'building';
    if (camera.current.scope !== scope) camera.current = { scope, touched: false, key: '' };
    if (!camera.current.touched) camera.current.key = `${scope}:${loaded}`;
    viewer.current?.setPlan(
      plan && { ...plan, cameraKey: camera.current.key },
      readBuildingViewerColors(),
    );
  }, [plan, solo, loaded]);
  useEffect(() => {
    viewer.current?.setColors(readBuildingViewerColors());
  }, [theme]);
  const activeKey = selected?.key ?? null;
  useEffect(() => {
    picked.current = activeKey;
    viewer.current?.setStyle(activeKey, null);
  }, [activeKey]);

  const chooseSolo = (revisionId: string | null) => {
    setSelectedKey(null);
    setFloor(undefined);
    setCutMm(null);
    setIfcChoice(NO_IFC_CHOICE);
    onSolo(revisionId);
  };

  let message: ReactNode = null;
  if (failed) message = 'Не удалось запустить 3D: в браузере недоступен WebGL.';
  else if (visible) message = null;
  else if (storeys.length > 0)
    message = (
      <>
        По этим условиям показывать нечего.
        <Button
          onClick={() => {
            setOff(new Set());
            setKinds(ALL_KINDS);
            setFloor(undefined);
            setCutMm(null);
          }}
        >
          Показать всё
        </Button>
      </>
    );
  else if (loading) message = 'Собираем модель по листам…';
  else if (loaded === 0) message = 'Модель не построена. Причины — во вкладке «Тома».';
  else if (solo !== null) message = 'Видов в своих осях у этого тома нет.';
  else
    message =
      'Ни один вид не стоит на общей сетке здания. Откройте том отдельно во вкладке «Тома».';

  // Вид, который стоит в модели не целиком, в число непостроенных не входит.
  const gaps = volumes
    .flatMap(({ volume }) => volume?.notBuilt ?? [])
    .filter((item) => !item.partial).length;
  const panels: readonly (readonly [Panel, string])[] = [
    ['volumes', `Тома · ${sources.length}`],
    ['filters', 'Срез и слои'],
    ['gaps', loaded > 0 ? `Не построено · ${gaps}` : 'Не построено'],
    ...(ifcEnabled ? ([['ifc', 'IFC']] as const) : []),
  ];
  // На телефоне и планшете панель сворачивается, на десктопе открыта всегда.
  const shown = panel ?? (compact ? null : 'volumes');
  return (
    <section
      aria-label="Черновая модель по маскам КР"
      className="touch-scope flex min-h-0 flex-1 flex-col overflow-y-auto lg:flex-row lg:overflow-hidden"
    >
      <div className="flex min-h-64 min-w-0 flex-1 flex-col lg:min-h-0">
        <div className="relative isolate min-h-52 flex-1 lg:min-h-0">
          <div
            ref={host}
            role="img"
            aria-label="Черновая модель здания в 3D. Вращение - перетаскиванием, в том числе вид снизу; масштаб - колесом или щипком. Щелчок выбирает этаж"
            className={cx(
              'absolute inset-0 cursor-grab overflow-hidden active:cursor-grabbing',
              !labels && '[&>[data-level-label]]:hidden',
            )}
          />
          <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-wrap items-start gap-2 p-2 md:p-3">
            <StatusBadge tone="warning" wrap>
              Черновик по маскам КР, человеком не проверено
            </StatusBadge>
            {solo !== null && (
              <StatusBadge dot={false} wrap>
                Только {names.get(solo)}, в своих осях
              </StatusBadge>
            )}
            {loading && (
              <span
                role="status"
                className="rounded-full border border-border bg-surface/90 px-2 text-micro text-muted"
              >
                Загружено томов: {loaded} из {volumes.length}
              </span>
            )}
          </div>
          {message && (
            <div className="absolute inset-0 z-10 grid place-content-center justify-items-center gap-3 p-6 text-center text-sm text-muted">
              {message}
            </div>
          )}
          {!failed && visible && (
            // На телефоне при открытой панели кнопки закрыли бы полмодели.
            <div className={cx('max-lg:[&_button]:min-w-11', shown !== null && 'max-md:hidden')}>
              <ModelViewTools
                exploded={false}
                onFit={() => viewer.current?.fit()}
                onBack={solo === null ? undefined : () => chooseSolo(null)}
                labels={labels}
                onLabels={() => setLabels(!labels)}
              />
            </div>
          )}
        </div>
        {selected && (
          <SheetBuildingStorey
            storey={selected}
            volumeName={names.get(selected.revisionId) ?? ''}
            onOpen={() => onOpen(selected.page, selected.revisionId)}
            onClear={() => setSelectedKey(null)}
          />
        )}
      </div>
      {/* Отступ снизу на телефоне - под ярлычок версии портала над нижней навигацией. */}
      <aside
        aria-label="Параметры черновика"
        className="flex min-h-0 shrink-0 flex-col border-t border-border bg-surface text-sm max-md:pb-7 max-lg:max-h-[max(9rem,calc(100%-16rem))] lg:w-88 lg:border-t-0 lg:border-l"
      >
        <div className="flex shrink-0 flex-wrap gap-1 border-b border-border p-1">
          {panels.map(([value, label]) => (
            <Button
              key={value}
              variant="ghost"
              aria-expanded={shown === value}
              className="flex-auto px-2 aria-expanded:bg-accent-soft aria-expanded:text-accent"
              onClick={() => setPanel(compact && panel === value ? null : value)}
            >
              {label}
            </Button>
          ))}
        </div>
        <div
          className={cx(
            'overflow-y-auto overscroll-contain max-lg:h-[42dvh] lg:flex-1',
            shown === null && 'hidden',
          )}
        >
          {shown === 'volumes' && (
            <SheetBuildingVolumes
              volumes={volumes}
              off={off}
              solo={solo}
              release={release}
              onOff={setOff}
              onSolo={chooseSolo}
            />
          )}
          {shown === 'filters' && (
            <SheetBuildingFilters
              plan={plan}
              kinds={kinds}
              onKinds={setKinds}
              floors={floors}
              floor={floor}
              onFloor={setFloor}
              range={range}
              cutMm={cutMm}
              onCut={setCutMm}
            />
          )}
          {shown === 'ifc' && (
            <SheetBuildingIfc
              projectId={projectId}
              volumes={volumes}
              solo={solo}
              choice={ifcChoice}
              onChoice={setIfcChoice}
            />
          )}
          {shown === 'gaps' && (
            <SheetBuildingGaps
              volumes={
                solo === null ? volumes : volumes.filter(({ source }) => source.revisionId === solo)
              }
              onOpen={onOpen}
            />
          )}
        </div>
      </aside>
    </section>
  );
};
