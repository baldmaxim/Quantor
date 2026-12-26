import type { CadMonolithSheetRead } from '@quantor/api-client';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/queries', () => ({ useFeatures: () => ({ 'takeoff.manual': true }) }));
vi.mock('@/lib/cad/sheet-queries', () => ({
  useSheetCalibrationStates: (sheets: readonly { page_index: number }[]) =>
    new Map(sheets.map((sheet) => [sheet.page_index, 'calibrated'])),
}));
vi.mock('@/lib/cad/queries', () => ({
  useCreateCadJob: () => ({ mutate: vi.fn(), isPending: false }),
}));

import { useWorkspaceStore } from '@/store/workspace';

import { pipelineOfSheet, pipelineSheet, pipelineView, stage } from './pipeline-fixtures';
import type { IWorkspaceCadConvert } from './types';
import {
  WorkspacePipelineBadge,
  type IWorkspacePipelineBadgeProps,
} from './WorkspacePipelineBadge';

const CONVERT: IWorkspaceCadConvert = {
  projectId: 'p1',
  revisionId: 'r1',
  sheetId: 's2',
  pageIndex: 2,
  onCalibrate: vi.fn(),
  onJobCreated: vi.fn(),
};

const monolithSheet = (patch: Partial<CadMonolithSheetRead> = {}): CadMonolithSheetRead => ({
  id: 'm1',
  revision_id: 'r1',
  page_index: 3,
  title: 'План типового этажа',
  sheet_kind: 'horizontal',
  extraction_mode: 'revit_raster_tiles',
  elevation_m: 3.3,
  building_keys: ['К1'],
  has_masks: true,
  mask_status: 'ready',
  qa_notes: [],
  counts: { column: 12 },
  areas_m2: { slab: 420.5 },
  updated_at: '2026-12-07T10:00:00Z',
  ...patch,
});

/** Лист на шаге «Принять трассы»: преобразование готово, поэтому есть «Преобразовать заново». */
const routesReviewSheet = () =>
  pipelineSheet({
    views: [
      pipelineView({ approved: true, routes: stage({ job_id: 'rt1', job_type: 'cad_mep_route' }) }),
    ],
  });

const mount = (patch: Partial<IWorkspacePipelineBadgeProps> = {}) => {
  const props: IWorkspacePipelineBadgeProps = {
    pipeline: pipelineOfSheet(pipelineSheet()),
    cadOn: true,
    convert: CONVERT,
    openablePanels: ['mep', 'constructions'],
    onOpenPanel: vi.fn(),
    ...patch,
  };
  return { ...render(<WorkspacePipelineBadge {...props} />), props };
};

const badge = () => screen.getByRole('button', { name: /^Обработка листа:/ });
const popover = () => screen.queryByRole('dialog', { name: 'Обработка листа' });
const open = () => fireEvent.click(badge());

describe('WorkspacePipelineBadge', () => {
  beforeEach(() => useWorkspaceStore.setState({ mode: 'sheets', tool: 'pointer' }));

  it('итог листа: подпись и aria-label', () => {
    mount();
    expect(badge()).toHaveAccessibleName('Обработка листа: Нужно: принять лист');
    expect(badge()).toHaveTextContent('Нужно: принять лист');
  });

  it('рядом кнопка «Принять лист»: подпись её не повторяет, этапы открываются', () => {
    mount({ acceptShown: true });
    expect(badge()).toHaveAccessibleName('Обработка листа: Этапы');
    expect(badge()).toHaveTextContent(/^Этапы$/);
    open();
    expect(popover()).toBeInTheDocument();
  });

  it.each([
    ['трассы', () => routesReviewSheet(), 'Нужно: принять трассы'],
    [
      'ошибка',
      () => pipelineSheet({ convert: stage({ status: 'failed' }), views: [], state: 'failed' }),
      'Ошибка: Вектор CAD',
    ],
  ])('кнопка «Принять лист» не прячет другое состояние: %s', (_, sheet, label) => {
    mount({ acceptShown: true, pipeline: pipelineOfSheet(sheet()) });
    expect(badge()).toHaveAccessibleName(`Обработка листа: ${label}`);
  });

  it.each([
    ['running', true],
    ['queued', false],
    ['succeeded', false],
  ] as const)('кольцо хода крутится, только пока этап идёт: %s', (status, spins) => {
    const sheet = pipelineSheet({ convert: stage({ status }), views: [], state: 'running' });
    mount({ pipeline: pipelineOfSheet(sheet) });
    expect(badge().querySelector('.spinner') !== null).toBe(spins);
  });

  it('ошибка этапа - в подписи', () => {
    const sheet = pipelineSheet({
      convert: stage({ status: 'failed' }),
      views: [],
      state: 'failed',
    });
    mount({ pipeline: pipelineOfSheet(sheet) });
    expect(
      screen.getByRole('button', { name: 'Обработка листа: Ошибка: Вектор CAD' }),
    ).toBeInTheDocument();
  });

  it('лист не в конвейере: «Лист не обрабатывался»', () => {
    mount({ pipeline: pipelineOfSheet(null) });
    expect(
      screen.getByRole('button', { name: 'Обработка листа: Лист не обрабатывался' }),
    ).toBeInTheDocument();
  });

  it('лист без CAD, но с маской КР: состояние словами списка листов, по нажатию открывает окно', () => {
    mount({
      pipeline: pipelineOfSheet(null),
      monolith: monolithSheet({ mask_status: 'ready' }),
    });
    expect(badge()).toHaveAccessibleName('Обработка листа: Не проверен');
    open();
    expect(popover()).toBeInTheDocument();
    // Построение АР на листе КР не предлагается: лист строит задание тома.
    expect(popover()).toHaveTextContent('Лист КР строится вместе со всем томом');
    expect(popover()).not.toHaveTextContent('Вектор CAD');
    expect(within(popover() as HTMLElement).getAllByRole('button')).toHaveLength(1);
  });

  it('лист без convert (convert=null), но с маской КР: показывает «Принят» и «Не проверен»', () => {
    const noConvert = pipelineSheet({ convert: null, views: [], state: 'idle' });
    const { rerender, props } = mount({
      pipeline: pipelineOfSheet(noConvert),
      monolith: monolithSheet({ mask_status: 'approved' }),
    });
    expect(badge()).toHaveAccessibleName('Обработка листа: Принят');

    rerender(
      <WorkspacePipelineBadge
        {...props}
        monolith={monolithSheet({ mask_status: 'needs_review' })}
      />,
    );
    expect(badge()).toHaveAccessibleName('Обработка листа: Не проверен');
  });

  it('маски с контурами решают и при готовом CAD: бейдж не спорит со списком листов', () => {
    mount({
      pipeline: pipelineOfSheet(pipelineSheet()),
      monolith: monolithSheet({ mask_status: 'approved' }),
    });
    expect(badge()).toHaveAccessibleName('Обработка листа: Принят');
  });

  it('строка маски без контуров работу CAD не перекрывает', () => {
    mount({
      pipeline: pipelineOfSheet(pipelineSheet()),
      monolith: monolithSheet({ mask_status: 'failed', has_masks: false }),
      volumeRunning: true,
    });
    expect(badge()).toHaveAccessibleName('Обработка листа: Нужно: принять лист');
  });

  it('CAD не запускался, задание тома КР идёт - «Считается»', () => {
    mount({
      pipeline: pipelineOfSheet(null),
      monolith: monolithSheet({ mask_status: 'pending', has_masks: false }),
      volumeRunning: true,
    });
    expect(badge()).toHaveAccessibleName('Обработка листа: Считается');
  });

  it('загрузка: ничего', () => {
    const { container } = mount({ pipeline: pipelineOfSheet(null, { isPending: true }) });
    expect(container).toBeEmptyDOMElement();
  });

  it('ошибка загрузки: ничего', () => {
    const { container } = mount({ pipeline: pipelineOfSheet(null, { isError: true }) });
    expect(container).toBeEmptyDOMElement();
  });

  it('без cad.export: ничего', () => {
    const { container } = mount({ cadOn: false });
    expect(container).toBeEmptyDOMElement();
  });

  describe('окно обработки', () => {
    it.each([
      ['Профиль оформления', 'style'],
      ['Задания документа', 'jobs'],
    ])('«%s» открывается из инструментов документа', (label, id) => {
      useWorkspaceStore.setState({ rightCollapsed: true });
      const { props } = mount({ openablePanels: [id] });
      open();
      fireEvent.click(screen.getByText('Инструменты документа'));
      fireEvent.click(screen.getByRole('button', { name: label }));
      expect(props.onOpenPanel).toHaveBeenCalledWith(id);
      expect(useWorkspaceStore.getState().mode).toBe('cad');
      expect(useWorkspaceStore.getState().rightCollapsed).toBe(false);
      expect(popover()).toBeNull();
    });

    it('закрыто, пока бейдж не нажат; нажатие открывает окно и переводит фокус в него', () => {
      mount();
      expect(badge()).toHaveAttribute('aria-haspopup', 'dialog');
      expect(badge()).toHaveAttribute('aria-expanded', 'false');
      expect(popover()).toBeNull();
      open();
      expect(badge()).toHaveAttribute('aria-expanded', 'true');
      expect(popover()).toBeInTheDocument();
      expect(popover()).toHaveFocus();
      expect(
        within(popover() as HTMLElement).getByRole('list', { name: 'Шаги обработки листа' }),
      ).toBeInTheDocument();
    });

    it('повторное нажатие на бейдж закрывает окно', () => {
      mount();
      open();
      fireEvent.pointerDown(badge());
      fireEvent.click(badge());
      expect(popover()).toBeNull();
    });

    it('Esc закрывает окно и возвращает фокус на бейдж', () => {
      mount();
      open();
      fireEvent.keyDown(document, { key: 'Escape' });
      expect(popover()).toBeNull();
      expect(badge()).toHaveFocus();
    });

    it('нажатие вне окна закрывает его, внутри - нет', () => {
      mount();
      open();
      fireEvent.pointerDown(within(popover() as HTMLElement).getByText('Обработка листа'));
      expect(popover()).toBeInTheDocument();
      fireEvent.pointerDown(document.body);
      expect(popover()).toBeNull();
    });

    it('крестик закрывает окно', () => {
      mount();
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Закрыть' }));
      expect(popover()).toBeNull();
      expect(badge()).toHaveFocus();
    });

    it('диалог подтверждения «Преобразовать заново»: Esc и нажатия внутри окно не закрывают', () => {
      mount({ pipeline: pipelineOfSheet(routesReviewSheet()) });
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Преобразовать заново' }));
      const confirm = screen.getByRole('dialog', { name: 'Преобразовать лист заново?' });

      fireEvent.pointerDown(within(confirm).getByText(/Лист будет преобразован/));
      expect(popover()).toBeInTheDocument();
      // Подложка диалога лежит вне него и вне окна обработки: тоже не «вне».
      fireEvent.pointerDown(confirm.parentElement as HTMLElement);
      expect(popover()).toBeInTheDocument();

      fireEvent.keyDown(document, { key: 'Escape' });
      expect(popover()).toBeInTheDocument();
    });

    it('«Проверить трассы» открывает раздел «mep», включает режим CAD и закрывает окно', () => {
      const { props } = mount({ pipeline: pipelineOfSheet(routesReviewSheet()) });
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Проверить трассы' }));
      expect(props.onOpenPanel).toHaveBeenCalledWith('mep');
      expect(useWorkspaceStore.getState().mode).toBe('cad');
      expect(popover()).toBeNull();
    });

    it('включение инструмента «Масштаб» («Откалибровать») закрывает окно', () => {
      mount();
      open();
      act(() => useWorkspaceStore.setState({ tool: 'scale' }));
      expect(popover()).toBeNull();
    });

    it('инструмент «Масштаб» уже включён: окно открывается и остаётся', () => {
      useWorkspaceStore.setState({ tool: 'scale' });
      mount();
      open();
      expect(popover()).toBeInTheDocument();
    });
  });
});
