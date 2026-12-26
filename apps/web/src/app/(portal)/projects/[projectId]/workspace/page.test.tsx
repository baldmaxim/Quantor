import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { CadPipelineSheetRead } from '@quantor/api-client';
import { cleanup, act, fireEvent, render, screen, within } from '@testing-library/react';
import { useState, useSyncExternalStore, type FC, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as Queries from '@/lib/queries';

import { CadDraftsContext, useCadDraft } from '@/components/workspace/cad/cad-drafts';
import {
  EditModeToggle,
  type IEditModeToggleProps,
} from '@/components/workspace/cad/EditModeToggle';
import { pipelineSheet } from '@/components/workspace/cad/pipeline-fixtures';
import { buildConstructionIndex, buildShapes } from '@/lib/cad/constructions';
import { construction } from '@/lib/cad/constructions-fixtures';
import { Camera } from '@/lib/viewer/camera';
import { useWorkspaceStore } from '@/store/workspace';

import WorkspaceRoute from './page';

const mocks = vi.hoisted(() => ({
  permissions: [] as string[],
  url: '',
  listeners: new Set<() => void>(),
  replace: vi.fn(),
  onPick: vi.fn(),
  documentName: null as string | null,
  pipelineSheets: [] as CadPipelineSheetRead[],
  pipelineSheet: null as CadPipelineSheetRead | null,
  pipelineSteps: [] as { readonly state: string }[],
  pipelinePending: false,
  pipelineError: false,
  approval: null as null | { pending: boolean; reviewed: boolean },
  approvalPages: [] as number[],
  approvalMasks: [] as number[],
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mocks.replace }),
  useSearchParams: () => {
    const url = useSyncExternalStore(
      (listener) => {
        mocks.listeners.add(listener);
        return () => mocks.listeners.delete(listener);
      },
      () => mocks.url,
    );
    return new URLSearchParams(url);
  },
}));
vi.mock('@/lib/session', () => ({
  useHasPermission: (name: string) => mocks.permissions.includes(name),
}));

const idle = { mutate: vi.fn(), isPending: false };
vi.mock('@/lib/queries', async (importOriginal) => ({
  ...(await importOriginal<typeof Queries>()),
  useProject: () => ({ data: { name: 'Объект' } }),
  useRevision: () => ({ data: undefined }),
  useDocument: () => ({
    data: mocks.documentName === null ? undefined : { display_name: mocks.documentName },
  }),
  useSheets: () => ({
    data: {
      items: [0, 1].map((index) => ({
        id: `s${index}`,
        page_index: index,
        page_label: String(index + 1),
        region_count: 0,
        title: null,
      })),
    },
  }),
  useContentUrl: () => ({ data: undefined, isPending: false, isError: false }),
  useRegions: () => ({ data: undefined }),
  useFeatures: () => ({ 'cad.export': true, 'takeoff.manual': true }),
  useTakeoffItems: () => ({ data: [] }),
  useMeasurements: () => ({ data: [] }),
  useSheetQuantities: () => ({ data: undefined }),
  useScaleCalibrations: () => ({ data: [] }),
  useCreateCalibration: () => idle,
  useCreateTakeoffItem: () => ({
    isPending: false,
    mutate: (
      { geometryType }: { geometryType: string },
      options: { onSuccess: (item: unknown) => void },
    ) => options.onSuccess({ id: 't1', geometry_type: geometryType }),
  }),
  useArchiveTakeoffItem: () => idle,
  useRenameTakeoffItem: () => idle,
  useCreateMeasurement: () => idle,
  useUpdateMeasurement: () => idle,
  useDeleteMeasurement: () => idle,
}));
vi.mock('@/components/viewer/useDocumentBackend', () => ({
  useDocumentBackend: () => ({ backend: null, loading: false, errorCode: null }),
}));
vi.mock('@/components/viewer/usePageGeometry', () => ({
  usePageGeometry: () => ({ width: 1000, height: 1000 }),
}));
vi.mock('@/components/viewer/DrawingViewport', () => ({
  DrawingViewport: () => <div data-testid="viewport" />,
}));
vi.mock('@/components/workspace/WorkspaceShell', () => ({
  WorkspaceShell: ({
    tabs,
    sheet,
    toolbar,
    left,
    center,
    right,
    status,
  }: Record<'tabs' | 'sheet' | 'toolbar' | 'left' | 'center' | 'right' | 'status', ReactNode>) => (
    <div>
      {tabs}
      <div data-testid="slot-sheet">{sheet}</div>
      {toolbar}
      {left}
      <div data-testid="slot-center">{center}</div>
      {right}
      <div data-testid="slot-status">{status}</div>
    </div>
  ),
}));
vi.mock('@/components/workspace/cad/FloorCheck', () => ({ useFloorCheck: () => null }));
vi.mock('@/components/workspace/cad/useSheetApproval', () => ({
  useSheetApproval: ({
    sheets,
    masks,
  }: {
    sheets: readonly CadPipelineSheetRead[];
    masks: ReadonlyMap<number, { has_masks: boolean }>;
  }) => {
    mocks.approvalPages = sheets.map((row) => row.page_index);
    mocks.approvalMasks = [...masks].filter(([, row]) => row.has_masks).map(([page]) => page);
    return mocks.approval;
  },
}));
vi.mock('@/components/workspace/cad/useWorkspaceCadPipeline', () => ({
  useWorkspaceCadPipeline: () => ({
    sheets: mocks.pipelineSheets,
    sheet: mocks.pipelineSheet,
    steps: mocks.pipelineSteps,
    isPending: mocks.pipelinePending,
    isError: mocks.pipelineError,
    startAutoZones: vi.fn(),
    startingZones: false,
    zonesError: null,
  }),
}));
vi.mock('@/components/workspace/cad/WorkspacePipelineBadge', () => ({
  WorkspacePipelineBadge: ({
    canEdit,
    acceptShown,
  }: {
    canEdit: boolean;
    acceptShown: boolean;
  }) => (
    <>
      <p>обработка: {canEdit ? 'запуски' : 'чтение'}</p>
      <p>кнопка «Принять» рядом: {acceptShown ? 'да' : 'нет'}</p>
    </>
  ),
}));
vi.mock('@/components/workspace/cad/WorkspaceCadBar', () => ({
  WorkspaceCadBar: ({
    editMode,
    approval,
    lead,
    actions,
  }: {
    editMode: IEditModeToggleProps | null;
    approval: { canApprove?: boolean } | null;
    lead: ReactNode;
    actions: ReactNode;
  }) => (
    <div>
      {lead}
      {actions}
      {editMode && <EditModeToggle {...editMode} />}
      <p>одобрение: {approval?.canApprove ? 'есть' : 'нет'}</p>
    </div>
  ),
}));

const Heights: FC = () => {
  const [value, setValue] = useState('');
  useCadDraft('высоты листа', value !== '');
  return (
    <input aria-label="Высота" value={value} onChange={(event) => setValue(event.target.value)} />
  );
};
vi.mock('@/components/workspace/cad/WorkspaceCadSide', () => ({
  WorkspaceCadSide: ({
    edit,
    sideTab,
  }: {
    edit: { drafts: Map<string, string> | null; session: number };
    sideTab: string | null;
  }) => (
    <CadDraftsContext value={edit.drafts}>
      <p>раздел: {sideTab ?? 'по умолчанию'}</p>
      <Heights key={edit.session} />
    </CadDraftsContext>
  ),
}));

const CAD = {
  side: {
    state: 'ready',
    view: {
      mep: null,
      diagnostics: { page_index: -1 },
      remarks: null as null | {
        marking: boolean;
        markDisabledReason: string | null;
        draft: null;
        onMarkingChange: (marking: boolean) => void;
      },
    },
    zones: { drawing: false, shapeEdit: null, saving: false },
    constructions: null,
    viewLoading: false,
    monolith: null as unknown,
  },
  bar: {} as object | null,
  left: null,
  painter: null,
  pageOpacity: 1,
  beside: false,
  mask3d: null,
  floor3d: null,
  floor3dPending: null,
  viewParams: null,
  openMask3d: null,
  monolithSheetsByPageIndex: new Map<number, { mask_status: string; has_masks: boolean }>(),
  monolithJobActive: false,
  constructionPicker: {
    camera: new Camera(),
    page: { width: 1000, height: 1000 },
    index: buildConstructionIndex(
      buildShapes(
        [construction({ id: 'wall' })],
        { originX: 100, originY: 500, mmPerPt: 10 },
        { width: 1000, height: 1000 },
      ),
    ),
    onPick: mocks.onPick,
  },
};
vi.mock('@/components/workspace/cad/useWorkspaceCad', () => ({ useWorkspaceCad: () => CAD }));

const START = 'revision=r1&page=1&tabs=1%2C2&screen=cad&side=zones';
const goTo = (url: string) => {
  mocks.url = url.split('?')[1] ?? '';
  for (const listener of mocks.listeners) listener();
};

const mount = () => {
  const params = Object.assign(Promise.resolve({ projectId: 'p1' }), {
    status: 'fulfilled',
    value: { projectId: 'p1' },
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      <WorkspaceRoute params={params} />
    </QueryClientProvider>,
  );
};

const button = (name: string) => screen.getByRole('button', { name });
const height = () => screen.queryByLabelText('Высота');
const page = () => new URLSearchParams(mocks.url).get('page');
const type = () => fireEvent.change(height() as Element, { target: { value: '3200' } });
const click = (x: number, y: number) => {
  const viewport = screen.getByTestId('viewport');
  const at = { pointerId: 1, clientX: x, clientY: y, button: 0 };
  fireEvent.pointerDown(viewport, at);
  fireEvent.pointerUp(viewport, at);
};

const UNREVIEWED = { pending: false, reviewed: false };

/** Узкий экран: `matches` меняется, как при повороте планшета. */
const stubWidth = (initial: boolean) => {
  let matches = initial;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', () => ({
    get matches() {
      return matches;
    },
    addEventListener: (_: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next: boolean) =>
    act(() => {
      matches = next;
      for (const listener of listeners) listener();
    });
};

beforeEach(() => {
  mocks.approval = UNREVIEWED;
});
afterEach(() => vi.unstubAllGlobals());

const SHEET_PATHS: readonly (readonly [string, () => void])[] = [
  ['стрелка «Следующий лист»', () => fireEvent.click(button('Следующий лист'))],
  ['вкладка листа', () => fireEvent.click(screen.getByRole('tab', { name: /Лист 2/ }))],
];

describe('рабочая область: несохранённое и права режима «Правка»', () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.permissions = ['document.upload', 'takeoff.edit', 'scale.calibrate'];
    mocks.url = START;
    mocks.onPick.mockReset();
    mocks.replace.mockReset().mockImplementation(goTo);
    mocks.documentName = null;
    mocks.pipelineSheets.length = 0;
    mocks.pipelineSheet = null;
    mocks.pipelinePending = false;
    mocks.pipelineError = false;
    CAD.side.view.remarks = null;
    CAD.bar = {};
    CAD.monolithSheetsByPageIndex = new Map();
    useWorkspaceStore.setState({
      mode: 'cad',
      leftTab: 'documents',
      tool: 'pointer',
      rightCollapsed: false,
    });
  });

  describe.each(SHEET_PATHS)('смена листа: %s', (_name, leave) => {
    it('«Остаться»: лист, адрес и значение на месте', () => {
      mount();
      type();
      const url = mocks.url;
      leave();
      expect(screen.getByRole('dialog')).toHaveTextContent('высоты листа');
      fireEvent.click(button('Остаться в правке'));
      expect(mocks.url).toBe(url);
      expect(height()).toHaveValue('3200');
    });

    it('«Не сохранять»: лист сменён, поле начато заново', () => {
      mount();
      type();
      leave();
      fireEvent.click(button('Не сохранять'));
      expect(page()).toBe('2');
      expect(height()).toHaveValue('');
    });

    it('без черновика - сразу', () => {
      mount();
      leave();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(page()).toBe('2');
    });
  });

  it('«CAD» → «Исходник»: «Остаться» оставляет режим, «Не сохранять» переключает', () => {
    mount();
    type();
    fireEvent.click(screen.getByRole('radio', { name: 'Исходник' }));
    fireEvent.click(button('Остаться в правке'));
    expect(useWorkspaceStore.getState().mode).toBe('cad');
    expect(height()).toHaveValue('3200');

    fireEvent.click(screen.getByRole('radio', { name: 'Исходник' }));
    fireEvent.click(button('Не сохранять'));
    expect(useWorkspaceStore.getState().mode).toBe('sheets');
    expect(height()).toBeNull();
  });

  it('щелчок выбирает конструкцию, а при инструменте обмера только ставит точку', () => {
    useWorkspaceStore.setState({ leftTab: 'takeoff' });
    mount();
    click(300, 494);
    expect(mocks.onPick).toHaveBeenLastCalledWith('wall');
    mocks.onPick.mockReset();

    fireEvent.click(button('Площадь'));
    click(800, 800);
    click(300, 494);
    expect(mocks.onPick).not.toHaveBeenCalled();

    fireEvent.click(button('Панорама'));
    click(300, 494);
    fireEvent.click(button('Выбор'));
    click(800, 800);
    expect(mocks.onPick.mock.calls).toEqual([['wall'], [null]]);
  });

  it('роль без права: вопроса показать негде, поэтому смена листа не задерживается', () => {
    mocks.permissions = [];
    mount();
    type();
    fireEvent.click(button('Следующий лист'));
    expect(page()).toBe('2');
  });

  const TOOLS = ['Счёт', 'Линия', 'Ломаная', 'Площадь'];

  it('без takeoff.edit и scale.calibrate инструментов обмера и «Новой строки» нет', () => {
    mocks.permissions = [];
    useWorkspaceStore.setState({ mode: 'sheets', leftTab: 'takeoff', tool: 'scale' });
    mount();
    for (const name of [...TOOLS, 'Масштаб', 'Новая строка']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    expect(button('Выбор')).toBeInTheDocument();
    expect(screen.getByText('Строк обмера нет')).toBeInTheDocument();
  });

  it('с этими правами инструменты на месте', () => {
    useWorkspaceStore.setState({ mode: 'sheets', leftTab: 'takeoff' });
    mount();
    for (const name of [...TOOLS, 'Масштаб', 'Новая строка']) {
      expect(button(name)).toBeInTheDocument();
    }
  });

  it.each([
    [['document.upload'], 'есть', 'запуски'],
    [[], 'нет', 'чтение'],
  ])('права %o доходят до строки над чертежом и окна обработки', (permissions, approve, run) => {
    mocks.permissions = permissions;
    mount();
    expect(screen.getByText(`одобрение: ${approve}`)).toBeInTheDocument();
    expect(screen.getByText(`обработка: ${run}`)).toBeInTheDocument();
  });
});

describe('рабочая область: строка листа, разделы и ряд инструментов', () => {
  const PLAIN = 'revision=r1&page=1';

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.permissions = ['document.upload', 'takeoff.edit', 'scale.calibrate'];
    mocks.url = PLAIN;
    mocks.replace.mockReset().mockImplementation(goTo);
    mocks.documentName = 'АР1.1.PDF';
    mocks.pipelineSheets.length = 0;
    mocks.pipelineSheet = null;
    mocks.pipelinePending = false;
    mocks.pipelineError = false;
    CAD.side.view.remarks = null;
    CAD.bar = {};
    CAD.monolithSheetsByPageIndex = new Map();
    useWorkspaceStore.setState({
      mode: 'cad',
      leftTab: 'documents',
      tool: 'pointer',
      rightCollapsed: false,
    });
  });

  const heading = () => screen.getByRole('heading', { level: 1 });

  it('название листа без «.pdf» у документа; на краю стрелка назад недоступна', () => {
    mount();
    expect(heading()).toHaveTextContent('АР1.1, лист 1');
    expect(heading()).not.toHaveTextContent(/pdf/i);
    expect(button('Предыдущий лист')).toBeDisabled();
    fireEvent.click(button('Следующий лист'));
    expect(page()).toBe('2');
    expect(heading()).toHaveTextContent('АР1.1, лист 2');
    expect(button('Следующий лист')).toBeDisabled();
  });

  it('состояние открытого листа и «проверено N из M» - из конвейера', () => {
    mocks.pipelineSheets.push(pipelineSheet({ page_index: 0, state: 'review' }));
    mount();
    expect(screen.getByText('Не проверен')).toBeInTheDocument();
    expect(screen.getByText('проверено 0 из 1')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Не проверены' })).toHaveTextContent('Лист 1');
  });

  it('очередь приёмки одна: в неё идут все листы и строки КР', () => {
    mocks.pipelineSheets.push(
      pipelineSheet({ page_index: 0, state: 'review' }),
      pipelineSheet({ page_index: 1, state: 'review' }),
    );
    CAD.monolithSheetsByPageIndex = new Map([
      [0, { mask_status: 'failed', has_masks: false }],
      [1, { mask_status: 'ready', has_masks: true }],
    ]);
    mount();
    expect(mocks.approvalPages).toEqual([0, 1]);
    expect(mocks.approvalMasks).toEqual([1]);
    expect(screen.getByText('проверено 0 из 2')).toBeInTheDocument();
  });

  it('раздел из шифра документа - пометкой в строке листа и в списке', () => {
    mount();
    expect(slot('sheet').getByText('Раздел АР')).toBeInTheDocument();
    expect(screen.getAllByText('АР')).toHaveLength(3);
  });

  it('раздел по имени документа не определился - пометки нет, даже при маске КР', () => {
    mocks.documentName = 'План этажа.pdf';
    CAD.monolithSheetsByPageIndex = new Map([[0, { mask_status: 'ready', has_masks: true }]]);
    mount();
    expect(screen.queryByText(/^Раздел/)).toBeNull();
  });

  const slot = (name: 'sheet' | 'center' | 'status') => within(screen.getByTestId(`slot-${name}`));

  it('решение и «Правка» - в строке листа, управление видом - в нижней строке, не над чертежом', () => {
    mount();
    expect(slot('sheet').getByText('одобрение: есть')).toBeInTheDocument();
    expect(slot('sheet').getByRole('button', { name: 'Правка' })).toBeInTheDocument();
    expect(slot('sheet').getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(slot('status').getByRole('group', { name: 'Вид чертежа' })).toBeInTheDocument();
    expect(slot('center').queryByText(/одобрение:/)).toBeNull();
    expect(slot('center').queryByRole('button', { name: 'Правка' })).toBeNull();
    expect(slot('center').queryByRole('group', { name: 'Вид чертежа' })).toBeNull();
  });

  it('в режиме «Исходник» строка листа остаётся', () => {
    useWorkspaceStore.setState({ mode: 'sheets' });
    mount();
    expect(heading()).toHaveTextContent('АР1.1, лист 1');
    expect(screen.queryByText(/одобрение:/)).toBeNull();
  });

  it('полоса разделов проекта: «Листы» открыт и ведёт на тот же лист', () => {
    mount();
    const sections = within(screen.getByRole('navigation', { name: 'Разделы проекта' }));
    const sheets = sections.getByRole('link', { name: 'Листы' });
    expect(sheets).toHaveAttribute('aria-current', 'page');
    // Адрес того же листа: всё, что уже есть в строке запроса.
    expect(sheets).toHaveAttribute('href', `/projects/p1/workspace?${mocks.url}`);
    expect(mocks.url).toContain(PLAIN);
  });

  it('вкладки листов: открыто два - ряд есть', () => {
    mocks.url = `${PLAIN}&tabs=1%2C2`;
    mount();
    expect(screen.getByRole('tab', { name: /Лист 1/ })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Лист 2/ })).toBeInTheDocument();
  });

  it('вкладки листов: открыт один - ряда нет', () => {
    mount();
    expect(screen.queryByRole('tab', { name: /Лист 1/ })).toBeNull();
    fireEvent.click(button('Следующий лист'));
    expect(screen.queryByRole('tab', { name: /Лист 2/ })).toBeNull();
  });

  it('ряд инструментов обмера в CAD скрыт, пока не открыты «Обмеры»; вид доступен всегда', () => {
    mount();
    for (const name of ['Выбор', 'Площадь']) {
      expect(screen.queryByRole('button', { name })).toBeNull();
    }
    const view = within(screen.getByRole('group', { name: 'Вид чертежа' }));
    for (const name of ['Целиком', 'По ширине', 'Панорама', 'Масштаб']) {
      expect(view.getByRole('button', { name })).toBeInTheDocument();
    }
    fireEvent.click(screen.getByRole('tab', { name: 'Обмеры' }));
    for (const name of ['Выбор', 'Площадь']) expect(button(name)).toBeInTheDocument();
  });

  it('в режиме «Исходник» ряд инструментов виден', () => {
    useWorkspaceStore.setState({ mode: 'sheets' });
    mount();
    expect(button('Выбор')).toBeInTheDocument();
  });

  it('«Замечание» открывает раздел, включает отметку и из 3D переводит в «Рядом»', () => {
    const onMarkingChange = vi.fn();
    const onModeChange = vi.fn();
    mocks.permissions = ['cad.remark'];
    CAD.side.view.remarks = {
      marking: false,
      markDisabledReason: null,
      draft: null,
      onMarkingChange,
    };
    CAD.bar = { floor3d: { mode: '3d', onModeChange } };
    useWorkspaceStore.setState({ rightCollapsed: true });
    mount();
    fireEvent.click(button('Замечание'));
    expect(screen.getByText('раздел: remarks')).toBeInTheDocument();
    expect(onMarkingChange).toHaveBeenCalledWith(true);
    expect(onModeChange).toHaveBeenCalledWith('split');
    expect(useWorkspaceStore.getState().rightCollapsed).toBe(false);
  });

  it('отметка уже идёт: та же кнопка её отменяет и 3D не трогает', () => {
    const onMarkingChange = vi.fn();
    const onModeChange = vi.fn();
    mocks.permissions = ['cad.remark'];
    CAD.side.view.remarks = {
      marking: true,
      markDisabledReason: null,
      draft: null,
      onMarkingChange,
    };
    CAD.bar = { floor3d: { mode: '3d', onModeChange } };
    mount();
    fireEvent.click(button('Отменить отметку'));
    expect(onMarkingChange).toHaveBeenCalledWith(false);
    expect(onModeChange).not.toHaveBeenCalled();
  });

  it('без cad.remark кнопки «Замечание» над чертежом нет', () => {
    CAD.side.view.remarks = {
      marking: false,
      markDisabledReason: null,
      draft: null,
      onMarkingChange: vi.fn(),
    };
    mount();
    expect(slot('sheet').getByText('одобрение: есть')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Замечание' })).toBeNull();
  });

  const STATUS_WORDS = /^(Не проверен|Не обработан|С ошибкой|Считается|Принят|Прежний прогон)$/;

  it.each([
    ['грузится', true, false],
    ['не прочитан', false, true],
  ])('конвейер %s: состояние листа не показано', (_name, pending, failed) => {
    mocks.pipelinePending = pending;
    mocks.pipelineError = failed;
    mount();
    expect(heading()).toBeInTheDocument();
    expect(slot('sheet').queryByText(STATUS_WORDS)).toBeNull();
  });

  it('конвейер прочитан, листа в нём нет - «Не обработан»', () => {
    mount();
    expect(slot('sheet').getByText('Не обработан')).toBeInTheDocument();
  });

  const showRun = (shown: string) => {
    const base = pipelineSheet({ page_index: 0, state: 'review' });
    const row = { ...base, convert: base.convert && { ...base.convert, job_id: 'latest' } };
    mocks.pipelineSheets.push(row);
    mocks.pipelineSheet = row;
    CAD.bar = { diagnostics: { job_id: shown }, view: 1 };
    mount();
  };

  it('на экране не последний прогон листа - «Прежний прогон»', () => {
    showRun('old');
    expect(slot('sheet').getByText('Прежний прогон')).toBeInTheDocument();
    expect(slot('sheet').queryByText('Не проверен')).toBeNull();
  });

  it('на экране последний прогон - состояние листа', () => {
    showRun('latest');
    expect(slot('sheet').getByText('Не проверен')).toBeInTheDocument();
    expect(screen.queryByText('Прежний прогон')).toBeNull();
  });

  it('в «Исходнике» прогона на экране нет - состояние листа', () => {
    useWorkspaceStore.setState({ mode: 'sheets' });
    showRun('old');
    expect(slot('sheet').getByText('Не проверен')).toBeInTheDocument();
    expect(screen.queryByText('Прежний прогон')).toBeNull();
  });

  const query = () => new URLSearchParams(mocks.url);

  it('режим без параметра в адресе дописывается в него', () => {
    mount();
    expect(query().get('screen')).toBe('cad');
    expect(query().get('revision')).toBe('r1');
  });

  it('смена режима пишется в адрес; в «Исходнике» `tab` убирается', () => {
    mocks.url = `${PLAIN}&screen=cad&tab=cad`;
    mount();
    expect(query().get('tab')).toBe('cad');
    fireEvent.click(screen.getByRole('radio', { name: 'Исходник' }));
    expect(query().get('screen')).toBe('sheets');
    expect(query().has('tab')).toBe(false);
    fireEvent.click(screen.getByRole('radio', { name: 'CAD' }));
    expect(query().get('screen')).toBe('cad');
  });

  it.each([
    ['sheets', 'cad'],
    ['cad', 'sheets'],
  ] as const)('режим восстанавливается из адреса: screen=%s', (screenParam, stored) => {
    useWorkspaceStore.setState({ mode: stored });
    mocks.url = `${PLAIN}&screen=${screenParam}`;
    mount();
    expect(useWorkspaceStore.getState().mode).toBe(screenParam);
    expect(query().get('screen')).toBe(screenParam);
  });
});

describe('ссылка «Новое на листе»', () => {
  const LINK = 'revision=r1&page=1&tab=cad&side=remarks&new=remark';
  const pane = () => useWorkspaceStore.getState().compactPane;
  const flag = () => new URLSearchParams(mocks.url).get('new');
  const mark = { marking: false, markDisabledReason: null, draft: null, onMarkingChange: vi.fn() };

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mark.onMarkingChange.mockReset();
    mocks.permissions = ['cad.remark'];
    mocks.url = LINK;
    mocks.replace.mockReset().mockImplementation(goTo);
    CAD.side.view.remarks = mark;
    CAD.bar = {};
    useWorkspaceStore.setState({
      mode: 'cad',
      leftTab: 'documents',
      compactPane: null,
      rightCollapsed: false,
    });
  });
  afterEach(() => {
    CAD.side.view.remarks = null;
    CAD.side.viewLoading = false;
    CAD.side.monolith = null;
    useWorkspaceStore.setState({ compactPane: null });
  });

  it('на узком открывает панель на «Замечаниях» один раз: листание и поворот её не возвращают', () => {
    const resize = stubWidth(true);
    mount();
    expect(pane()).toBe('right');
    expect(screen.getByText('раздел: remarks')).toBeInTheDocument();
    expect(flag()).toBeNull();
    expect(new URLSearchParams(mocks.url).get('side')).toBe('remarks');
    // Участок человек отмечает сам: лист может оказаться не тем.
    expect(mark.onMarkingChange).not.toHaveBeenCalled();

    act(() => useWorkspaceStore.getState().setCompactPane(null));
    fireEvent.click(button('Следующий лист'));
    expect(page()).toBe('2');
    resize(false);
    resize(true);
    expect(pane()).toBeNull();
  });

  it('ждёт данных листа; ушли с листа раньше - на другом панель не открывается', () => {
    const resize = stubWidth(true);
    CAD.side.viewLoading = true;
    mount();
    expect(pane()).toBeNull();
    expect(flag()).toBe('remark');
    fireEvent.click(button('Следующий лист'));
    expect(flag()).toBeNull();
    CAD.side.viewLoading = false;
    resize(false);
    resize(true);
    expect(pane()).toBeNull();
  });

  it('данные пришли - панель открывается', () => {
    stubWidth(true);
    CAD.side.viewLoading = true;
    mount();
    CAD.side.viewLoading = false;
    act(() => goTo(`?${mocks.url}&z=1`));
    expect(pane()).toBe('right');
    expect(flag()).toBeNull();
  });

  it('замену адреса затёрла другая: признак убирается повторно, закрытая панель не открывается', () => {
    stubWidth(true);
    mocks.replace.mockImplementation(() => undefined);
    mount();
    expect(pane()).toBe('right');
    act(() => useWorkspaceStore.getState().setCompactPane(null));
    mocks.replace.mockReset().mockImplementation(goTo);
    act(() => goTo(`?${LINK}&screen=cad`));
    expect(flag()).toBeNull();
    expect(pane()).toBeNull();
  });

  it('на широком признак только убирается', () => {
    stubWidth(false);
    mount();
    expect(flag()).toBeNull();
    expect(pane()).toBeNull();
    expect(screen.getByText('раздел: remarks')).toBeInTheDocument();
  });

  it('лист с масками КР: открыта «Проверка», комментарии там', () => {
    stubWidth(true);
    CAD.side.monolith = { sheet: { has_masks: true }, review: {} };
    mount();
    expect(pane()).toBe('right');
    expect(screen.getByText('раздел: review')).toBeInTheDocument();
  });
});

describe('луч над чертежом', () => {
  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.permissions = ['document.upload'];
    mocks.url = 'revision=r1&page=1&screen=cad';
    mocks.replace.mockReset().mockImplementation(goTo);
    CAD.bar = {};
    useWorkspaceStore.setState({ mode: 'cad', compactPane: null });
  });
  afterEach(() => {
    mocks.pipelineSteps = [];
    useWorkspaceStore.setState({ mode: 'cad', compactPane: null });
  });

  it('идёт, пока лист обрабатывается; в «Правке» и в очереди его нет', () => {
    mocks.pipelineSteps = [{ state: 'running' }];
    mount();
    expect(screen.getByTestId('scan-beam')).toBeInTheDocument();
    fireEvent.click(button('Правка'));
    expect(screen.queryByTestId('scan-beam')).toBeNull();
    cleanup();
    mocks.pipelineSteps = [{ state: 'queued' }, { state: 'done' }];
    mount();
    expect(screen.queryByTestId('scan-beam')).toBeNull();
  });
});

describe('бейдж обработки: стоит ли рядом «Принять лист»', () => {
  const beside = () => screen.getByText(/кнопка «Принять» рядом/).textContent?.split(': ')[1];

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.permissions = ['document.upload'];
    mocks.url = 'revision=r1&page=1&screen=cad';
    mocks.replace.mockReset().mockImplementation(goTo);
    CAD.bar = {};
    useWorkspaceStore.setState({ mode: 'cad', compactPane: null });
  });
  afterEach(() => useWorkspaceStore.setState({ mode: 'cad', compactPane: null }));

  it('непроверенный вид, право есть - стоит; в «Правке» и в «Исходнике» - нет', () => {
    mount();
    expect(beside()).toBe('да');
    fireEvent.click(button('Правка'));
    expect(beside()).toBe('нет');
    fireEvent.click(button('Готово'));
    expect(beside()).toBe('да');
    fireEvent.click(screen.getByRole('radio', { name: 'Исходник' }));
    expect(beside()).toBe('нет');
  });

  it.each([
    ['вид уже принят', () => void (mocks.approval = { pending: false, reviewed: true })],
    ['решать нечего', () => void (mocks.approval = null)],
    ['роль без права', () => void (mocks.permissions = [])],
    ['строки листа нет', () => void (CAD.bar = null)],
  ])('%s - не стоит', (_name, arrange) => {
    arrange();
    mount();
    expect(beside()).toBe('нет');
  });

  it('на узком экране строки листа нет, пока открыта панель', () => {
    stubWidth(true);
    mount();
    expect(beside()).toBe('да');
    act(() => useWorkspaceStore.getState().openRight());
    expect(beside()).toBe('нет');
    act(() => useWorkspaceStore.getState().setCompactPane('left'));
    expect(beside()).toBe('да');
  });
});

describe('ссылка из ВОР: группа и раздел не переходят на другой лист', () => {
  const GROUP = 'revision=r1&page=1&tabs=1%2C2&screen=cad&side=zones&group=finish%7Cwall';
  const params = () => new URLSearchParams(mocks.url);

  beforeEach(() => {
    HTMLElement.prototype.scrollIntoView = vi.fn();
    mocks.permissions = [];
    mocks.replace.mockReset().mockImplementation(goTo);
    CAD.bar = {};
    useWorkspaceStore.setState({ mode: 'cad' });
  });

  it.each(SHEET_PATHS)('%s убирает `group` и `side`', (_name, leave) => {
    mocks.url = GROUP;
    mount();
    expect(params().get('side')).toBe('zones');
    leave();
    expect(page()).toBe('2');
    expect(params().get('group')).toBeNull();
    expect(params().get('side')).toBeNull();
  });

  it('без `group` раздел в адресе остаётся', () => {
    mocks.url = START;
    mount();
    fireEvent.click(button('Следующий лист'));
    expect(page()).toBe('2');
    expect(params().get('side')).toBe('zones');
  });
});
