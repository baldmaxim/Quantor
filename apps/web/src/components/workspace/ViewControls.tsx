'use client';

import type { FC, ReactNode } from 'react';

import { IconHand, IconLayers, IconZoomIn, IconZoomOut } from '@/components/ui/icons';
import { ToolButton, ToolField } from '@/components/workspace/Toolbar';

interface IViewControlsProps {
  readonly zoomPercent: number;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onFitWidth: () => void;
  readonly onFitPage: () => void;
  readonly panning: boolean;
  readonly onPan: () => void;
  readonly recognitionShown: boolean;
  readonly onRecognition: () => void;
  /** Калибровка масштаба; нет права или узкий экран - пусто. */
  readonly children?: ReactNode;
}

/** Управление видом чертежа в нижней строке: доступно в любом режиме, ряда сверху не занимает. */
export const ViewControls: FC<IViewControlsProps> = ({
  zoomPercent,
  onZoomOut,
  onZoomIn,
  onFitWidth,
  onFitPage,
  panning,
  onPan,
  recognitionShown,
  onRecognition,
  children,
}) => (
  <div
    role="group"
    aria-label="Вид чертежа"
    className="flex flex-none items-center gap-[var(--s-2)]"
  >
    <ToolButton label="Уменьшить" onClick={onZoomOut}>
      <IconZoomOut width={16} height={16} />
    </ToolButton>
    <ToolField label="Масштаб вида" value={`${zoomPercent} %`} />
    <ToolButton label="Увеличить" onClick={onZoomIn}>
      <IconZoomIn width={16} height={16} />
    </ToolButton>
    <ToolButton label="По ширине" wide onClick={onFitWidth}>
      По ширине
    </ToolButton>
    <ToolButton label="Целиком" hint="весь лист в экран" wide onClick={onFitPage}>
      Целиком
    </ToolButton>
    <ToolButton
      label="Панорама"
      hint="H; пробел или средняя кнопка с перетаскиванием; Shift и Alt с колесом"
      active={panning}
      onClick={onPan}
    >
      <IconHand width={16} height={16} />
    </ToolButton>
    <ToolButton
      label={recognitionShown ? 'Скрыть распознанные блоки' : 'Показать распознанные блоки'}
      wide
      active={recognitionShown}
      onClick={onRecognition}
    >
      <IconLayers width={16} height={16} />
      Распознавание
    </ToolButton>
    {children}
  </div>
);
