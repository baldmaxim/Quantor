'use client';

import Link from 'next/link';
import type { FC } from 'react';

import { cx } from '@/components/ui';
import { CAD_FEATURE } from '@/lib/cad/access';
import { useCadProjectRemarks } from '@/lib/cad/remark-thread-queries';
import { useProjectSheetsHref } from '@/lib/project-open-target';
import { projectSections, type ProjectSectionKey } from '@/lib/project-sections';
import { useFeatures } from '@/lib/queries';

interface IProjectSectionsProps {
  readonly projectId: string;
  /** Открытый раздел; нет - страница проекта вне разделов, ничего не подчёркнуто. */
  readonly current?: ProjectSectionKey;
  /** Незакрытые замечания проекта; не передано - полоса берёт из списка замечаний сама. */
  readonly openRemarks?: number;
  /** Адрес раздела «Листы»; не передан - полоса находит сама, `null` - раздела нет. */
  readonly sheetsHref?: string | null;
}

/** Разделы проекта одной полосой: одни и те же на каждой странице проекта, открытый подчёркнут. */
export const ProjectSections: FC<IProjectSectionsProps> = ({
  projectId,
  current,
  openRemarks,
  sheetsHref,
}) => {
  const features = useFeatures();
  const foundSheetsHref = useProjectSheetsHref(projectId, sheetsHref === undefined);
  const counts = useCadProjectRemarks(
    projectId,
    features[CAD_FEATURE] === true && openRemarks === undefined,
  ).data?.counts;
  const remarks = openRemarks ?? (counts ? counts.open + counts.fixed : 0);
  const sheets = sheetsHref === undefined ? foundSheetsHref : sheetsHref;
  return (
    <nav aria-label="Разделы проекта" className="scroll-area flex min-w-0 overflow-x-auto">
      {projectSections(projectId, features, sheets).map((section) => {
        const here = section.key === current;
        return (
          <Link
            key={section.key}
            href={section.href}
            aria-current={here ? 'page' : undefined}
            className={cx(
              'flex h-[40px] flex-none items-center gap-[var(--s-3)] px-[var(--s-5)] text-sm whitespace-nowrap transition-colors max-lg:h-[44px]',
              here
                ? 'font-semibold text-accent shadow-[inset_0_-2px_0_var(--accent)]'
                : 'text-text hover:bg-surface-muted',
            )}
          >
            {section.label}
            {section.key === 'remarks' && remarks > 0 && (
              <span className="tabular text-xs font-normal text-muted">{remarks}</span>
            )}
          </Link>
        );
      })}
    </nav>
  );
};
