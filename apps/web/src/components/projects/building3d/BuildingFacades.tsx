'use client';

import type { ActiveFacadeViewRead } from '@quantor/api-client';
import { useEffect, useRef, useState } from 'react';
import { Button, EmptyState } from '@/components/ui';
import { IconChevronLeft, IconChevronRight, IconZoomIn, IconZoomOut } from '@/components/ui/icons';
import { useDocumentBackend } from '@/components/viewer/useDocumentBackend';
import { facadeCrop, facadeReferences } from '@/lib/cad/facade-plane';
import { mountFacadePlane } from '@/lib/cad/facade-plane-scene';
import { facadePlaceText, facadeStatusLabel, markOrEmpty } from '@/lib/cad/facades';
import { useActiveFacadeViews } from '@/lib/cad/facades-v2-queries';
import type { IOpenSheet } from '@/lib/overview/use-open-sheet';
import { useContentUrl } from '@/lib/queries';

interface Props {
  projectId: string;
  selectedId: string | null;
  onSelect: (id: string) => void;
  openSheet: IOpenSheet;
}

const planeButton = 'min-h-[44px] min-w-[44px]';

function FacadePlane({ view }: { view: ActiveFacadeViewRead }) {
  const content = useContentUrl(view.revision_id);
  const { backend, errorCode } = useDocumentBackend(content.data?.url ?? null);
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof mountFacadePlane> | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'flat' | 'error'>('loading');
  useEffect(() => {
    const element = host.current;
    if (!element || !backend) return;
    const controller = new AbortController();
    const { signal } = controller;
    const canvas = document.createElement('canvas');
    void (async () => {
      try {
        const page = await backend.geometry(view.page_index);
        if (signal.aborted) return;
        const crop = facadeCrop(view, page);
        if (!crop) throw new Error('Границы вида вне листа');
        await backend.render({
          pageIndex: view.page_index,
          scale: crop.scale,
          region: crop.region,
          canvas,
          pixelRatio: 1,
          signal,
        });
        if (signal.aborted) return;
        try {
          scene.current = mountFacadePlane(element, canvas, crop.aspect);
          setStatus('ready');
        } catch {
          canvas.style.cssText = 'width:100%;height:100%;object-fit:contain';
          element.replaceChildren(canvas);
          setStatus('flat');
        }
      } catch {
        if (!signal.aborted) setStatus('error');
      }
    })();
    return () => {
      controller.abort();
      scene.current?.dispose();
      scene.current = null;
      canvas.remove();
    };
  }, [backend, view]);
  const error = status === 'error' || content.isError || !!errorCode;
  return (
    <div className="relative flex min-h-64 flex-1 flex-col items-center justify-center">
      <div
        role="img"
        aria-label={'Фрагмент PDF. ' + view.title}
        ref={host}
        className="absolute inset-2 bottom-16 overflow-hidden rounded-[var(--radius-sm)]"
      />
      {error ? (
        <p className="relative bg-surface p-3 text-center text-sm text-danger" role="alert">
          Фрагмент PDF не загрузился. Откройте исходный лист.
        </p>
      ) : status === 'loading' ? (
        <p role="status" className="text-sm text-muted">
          Загружаем фрагмент PDF…
        </p>
      ) : status === 'flat' ? (
        <p role="status" className="absolute bottom-3 text-sm text-muted">
          3D недоступно. Показан фрагмент PDF.
        </p>
      ) : (
        <div className="absolute bottom-2 flex items-center gap-1 rounded-[var(--radius-lg)] border border-border bg-surface-raised p-1 shadow-[var(--shadow-1)]">
          <Button
            className={planeButton}
            variant="ghost"
            aria-label="Уменьшить"
            iconOnly
            onClick={() => scene.current?.zoom(0.8)}
          >
            <IconZoomOut />
          </Button>
          <Button
            className={planeButton}
            variant="ghost"
            aria-label="Увеличить"
            iconOnly
            onClick={() => scene.current?.zoom(1.25)}
          >
            <IconZoomIn />
          </Button>
          <Button className={planeButton} variant="ghost" onClick={() => scene.current?.fit(true)}>
            Спереди
          </Button>
          <Button className={planeButton} variant="ghost" onClick={() => scene.current?.fit(false)}>
            Вписать
          </Button>
        </div>
      )}
    </div>
  );
}

function References({ view }: { view: ActiveFacadeViewRead }) {
  const { values, supports } = facadeReferences(view);
  return (
    <footer className="border-t border-border bg-surface px-4 py-3 text-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="font-medium">Положение условное · только для просмотра</span>
        <span className="text-muted">
          {view.body === 'raster' ? 'Растр' : 'Вектор'} · {facadeStatusLabel(view.status)}
        </span>
      </div>
      {values.length > 0 ? (
        <details className="mt-1">
          <summary className="cursor-pointer py-2 text-accent">
            Отметки на листе, м · {markOrEmpty(values[0])}
            {values.length > 1 && ' … ' + markOrEmpty(values.at(-1))}
          </summary>
          <div className="max-h-24 overflow-y-auto py-1 text-muted">
            {values.map((value) => markOrEmpty(value)).join(' · ')}
          </div>
        </details>
      ) : (
        <p className="mt-2 text-muted">Отметки не найдены</p>
      )}
      <p className="text-muted">
        {supports
          ? 'Между опорными отметками ' +
            markOrEmpty(supports.low) +
            ' и ' +
            markOrEmpty(supports.high) +
            ' — ' +
            (supports.high - supports.low).toLocaleString('ru-RU') +
            ' мм. Масштаб ' +
            supports.scale?.toLocaleString('ru-RU') +
            ' мм/пт PDF.'
          : 'Масштаб не подтверждён. Размеры по изображению не определяются.'}
      </p>
    </footer>
  );
}

export function BuildingFacades({ projectId, selectedId, onSelect, openSheet }: Props) {
  const query = useActiveFacadeViews(projectId, true);
  if (query.isPending)
    return (
      <p role="status" className="p-5 text-sm text-muted">
        Загружаем фасады…
      </p>
    );
  if (query.isError)
    return (
      <div className="p-5">
        <p role="alert">Не удалось загрузить фасады</p>
        <Button onClick={() => void query.refetch()}>Повторить</Button>
      </div>
    );
  const views = query.data.filter((view) => view.status !== 'rejected' && view.revision_id);
  const index = Math.max(
    0,
    views.findIndex((view) => view.id === selectedId),
  );
  const view = views[index];
  if (!view) return <EmptyState title="В активных томах нет распознанных видов фасада" />;
  const step = (direction: number) => {
    const next = views[index + direction];
    if (next) onSelect(next.id);
  };
  return (
    <section aria-label="Просмотр фасадов" className="flex min-h-[440px] min-w-0 flex-1 flex-col">
      <header className="border-b border-border bg-surface px-3 py-2">
        <div className="mx-auto flex max-w-5xl items-center gap-1">
          <Button
            className={planeButton}
            variant="ghost"
            iconOnly
            aria-label="Предыдущий фасад"
            disabled={index === 0}
            onClick={() => step(-1)}
          >
            <IconChevronLeft />
          </Button>
          <select
            aria-label="Выбрать фасад"
            value={view.id}
            onChange={(event) => onSelect(event.target.value)}
            className="h-11 min-w-0 flex-1 truncate rounded-[var(--radius-sm)] border border-border-control bg-surface px-2 text-sm text-text"
          >
            {views.map((item, i) => (
              <option key={item.id} value={item.id}>
                {i + 1}. {item.title || facadePlaceText(item) || 'Фасад'} · стр.{' '}
                {item.page_index + 1}
              </option>
            ))}
          </select>
          <Button
            className={planeButton}
            variant="ghost"
            iconOnly
            aria-label="Следующий фасад"
            disabled={index === views.length - 1}
            onClick={() => step(1)}
          >
            <IconChevronRight />
          </Button>
        </div>
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-2">
          <p aria-live="polite" className="min-w-0 truncate text-xs text-muted">
            {[String(index + 1) + ' из ' + views.length, facadePlaceText(view)]
              .filter(Boolean)
              .join(' · ')}
          </p>
          <Button
            className="min-h-[44px] shrink-0"
            variant="ghost"
            disabled={openSheet.pending !== null}
            onClick={() => openSheet.open(view)}
          >
            Открыть лист {view.page_index + 1}
          </Button>
        </div>
        {openSheet.error && (
          <p role="alert" className="text-sm text-danger">
            {openSheet.error}
          </p>
        )}
      </header>
      <FacadePlane key={view.id} view={view} />
      <References key={'marks-' + view.id} view={view} />
    </section>
  );
}
