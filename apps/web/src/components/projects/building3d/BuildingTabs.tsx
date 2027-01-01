import Link from 'next/link';
import { ifcCheckHref, ifcExportHref } from '@/lib/project-sections';

interface BuildingTabsProps {
  readonly projectId: string;
  readonly volume: string | null;
  readonly frame: 'building' | 'volume';
  readonly checking: boolean;
  readonly exporting: boolean;
  readonly ifcEnabled: boolean;
  readonly architectureEnabled: boolean;
  readonly architecture: boolean;
  readonly facadesEnabled: boolean;
  readonly facades: boolean;
}

export function BuildingTabs({
  projectId,
  volume,
  frame,
  checking,
  exporting,
  ifcEnabled,
  architectureEnabled,
  architecture,
  facadesEnabled,
  facades,
}: BuildingTabsProps) {
  const root = '/projects/' + projectId + '/building3d';
  const suffix = volume ? '&volume=' + encodeURIComponent(volume) + '&frame=' + frame : '';
  const tabs: [string, string, boolean][] = [
    [
      '3D-модель',
      root + (volume ? '?source=masks' + suffix : ''),
      !architecture && !facades && !checking && !exporting,
    ],
  ];
  if (architectureEnabled) tabs.push(['АР', root + '?source=ar' + suffix, architecture]);
  if (facadesEnabled) tabs.push(['Фасады', root + '?source=facades' + suffix, facades]);
  if (ifcEnabled)
    tabs.push(
      ['Проверка IFC', ifcCheckHref(projectId) + suffix, checking],
      ['Получить IFC', ifcExportHref(projectId) + suffix, exporting && !checking],
    );
  return (
    <nav
      aria-label="Здание и IFC"
      className="flex flex-none justify-center gap-1 border-b border-border bg-surface px-2"
    >
      {tabs.map(([label, href, active]) => (
        <Link
          key={label}
          prefetch={false}
          scroll={false}
          href={href}
          aria-current={active ? 'page' : undefined}
          className={
            'flex min-h-[44px] min-w-0 items-center justify-center border-b-2 px-1 text-center text-xs font-medium max-md:flex-auto md:px-4 md:text-sm ' +
            (active ? 'border-accent text-accent' : 'border-transparent text-muted hover:text-text')
          }
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}
