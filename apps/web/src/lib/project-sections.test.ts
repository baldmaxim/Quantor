import { describe, expect, it } from 'vitest';

import { projectExtraLinks, projectSections } from './project-sections';

/** Разделы проекта по флагам: закрытый флагом раздел не показывается. */

const SHEETS = '/projects/p1/workspace?page=2';
const keys = (features: Record<string, boolean>, sheetsHref: string | null = SHEETS) =>
  projectSections('p1', features, sheetsHref).map((section) => section.key);

describe('projectSections', () => {
  it('без флагов остаются «Сводка» и «Листы»', () => {
    expect(keys({})).toEqual(['summary', 'sheets']);
  });

  it('cad.export открывает «Здание», «Объёмы», «Подземную» и «Замечания», но не «Выпуск»', () => {
    expect(keys({ 'cad.export': true })).toEqual([
      'summary',
      'sheets',
      'building',
      'volumes',
      'underground',
      'remarks',
    ]);
  });

  it('model.import открывает только «Выпуск»; выключенный флаг раздел не открывает', () => {
    expect(keys({ 'model.import': true, 'cad.export': false })).toEqual([
      'summary',
      'sheets',
      'release',
    ]);
  });

  it('нет адреса листа - раздела «Листы» нет', () => {
    expect(keys({}, null)).toEqual(['summary']);
  });

  it('все разделы: подписи и адреса', () => {
    const sections = projectSections('p1', { 'cad.export': true, 'model.import': true }, SHEETS);
    expect(sections.map((section) => [section.label, section.href])).toEqual([
      ['Сводка', '/projects/p1'],
      ['Листы', SHEETS],
      ['Здание', '/projects/p1/building3d'],
      ['Объёмы', '/projects/p1/vor'],
      ['Подземная гидроизоляция', '/projects/p1/underground'],
      ['Замечания', '/projects/p1/remarks'],
      ['Выпуск', '/projects/p1/model'],
    ]);
  });
});

describe('projectExtraLinks', () => {
  const links = (features: Record<string, boolean>) =>
    projectExtraLinks('p1', features).map((link) => [link.label, link.href]);
  const FRAME = ['Каркас здания', '/projects/p1/frame'];
  const VERSIONS = ['Версии тендера', '/projects/p1/versions'];

  it('без своих флагов ссылок нет: cad.export их не открывает', () => {
    expect(links({})).toEqual([]);
    expect(links({ 'cad.export': true, 'project.consistency': false })).toEqual([]);
  });

  it('каждая ссылка открывается своим флагом', () => {
    expect(links({ 'project.consistency': true })).toEqual([FRAME]);
    expect(links({ 'tender.versions': true })).toEqual([VERSIONS]);
    expect(links({ 'project.consistency': true, 'tender.versions': true })).toEqual([
      FRAME,
      VERSIONS,
    ]);
  });
});
