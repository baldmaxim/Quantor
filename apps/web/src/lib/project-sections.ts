import { CAD_FEATURE } from '@/lib/cad/access';
import { CONSISTENCY_FEATURE } from '@/lib/consistency/access';
import { MODEL_FEATURE } from '@/lib/model/model-access';
import { TENDER_VERSIONS_FEATURE } from '@/lib/tender-versions';

/** Разделы проекта на каждой его странице. Раздел, закрытый флагом, не показывается. */

export type ProjectSectionKey =
  'summary' | 'sheets' | 'building' | 'volumes' | 'underground' | 'remarks' | 'release';

export interface IProjectSection {
  readonly key: ProjectSectionKey;
  readonly label: string;
  readonly href: string;
}

export const projectSections = (
  projectId: string,
  features: Readonly<Record<string, boolean | undefined>>,
  sheetsHref: string | null,
): readonly IProjectSection[] => {
  const base = `/projects/${projectId}`;
  const cad = features[CAD_FEATURE] === true;
  const sections: readonly (IProjectSection | null)[] = [
    { key: 'summary', label: 'Сводка', href: base },
    sheetsHref === null ? null : { key: 'sheets', label: 'Листы', href: sheetsHref },
    cad ? { key: 'building', label: 'Здание', href: `${base}/building3d` } : null,
    cad ? { key: 'volumes', label: 'Объёмы', href: `${base}/vor` } : null,
    cad
      ? { key: 'underground', label: 'Подземная гидроизоляция', href: `${base}/underground` }
      : null,
    cad ? { key: 'remarks', label: 'Замечания', href: `${base}/remarks` } : null,
    features[MODEL_FEATURE] === true
      ? { key: 'release', label: 'Выпуск', href: `${base}/model` }
      : null,
  ];
  return sections.filter((section): section is IProjectSection => section !== null);
};

/** Страницы проекта вне полосы: открываются по надобности со сводки. */
export const projectExtraLinks = (
  projectId: string,
  features: Readonly<Record<string, boolean | undefined>>,
): readonly Pick<IProjectSection, 'label' | 'href'>[] => [
  ...(features[CONSISTENCY_FEATURE] === true
    ? [{ label: 'Каркас здания', href: `/projects/${projectId}/frame` }]
    : []),
  ...(features[TENDER_VERSIONS_FEATURE] === true
    ? [{ label: 'Версии тендера', href: `/projects/${projectId}/versions` }]
    : []),
];
