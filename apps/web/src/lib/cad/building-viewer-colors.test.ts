import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import type { CadBuilding3dFloorRead } from '@quantor/api-client';
import { describe, expect, it } from 'vitest';

import { floorTones, planTones } from '@/components/projects/building3d/ModelColors';

import { floorTone, siteTokens } from './building-viewer-colors';
import type { ScenePlan } from './building-viewer-geometry';
import { floor3dTokens } from './floor3d-scene';
import { MASONRY_COLOR_TOKEN, MONOLITH_COLOR_TOKEN } from './layer-colors';
import { MONOLITH_LAYERS } from './monolith-painter';

const css = ['src/app/globals.css', '../../packages/ui/src/base.css']
  .map((path) => readFileSync(resolve(process.cwd(), path), 'utf8'))
  .join('');

describe('единая палитра здания', () => {
  it('все тона - токены, объявленные в стилях', () => {
    for (const token of Object.values(siteTokens)) expect(css).toContain(`${token}:`);
  });

  it('3D этажа красится как здание', () => {
    const floor = floor3dTokens('underground');
    expect(floor.slab).toBe(siteTokens.underground);
    expect(floor.monolith).toBe(siteTokens.monolith);
    expect(floor.masonry).toBe(siteTokens.masonry);
    expect(floor3dTokens().slab).toBe(siteTokens.slab);
  });

  it('материал на плане и в 3D одного цвета, маска КР - тоже, в обеих темах', () => {
    expect(MONOLITH_COLOR_TOKEN).toBe(siteTokens.monolith);
    expect(MASONRY_COLOR_TOKEN).toBe(siteTokens.masonry);
    const values = (name: string) => [
      ...new Set(
        [...css.matchAll(new RegExp(`${name}: (#[0-9a-f]{6});`, 'g'))].map((match) => match[1]),
      ),
    ];
    const stroke = (key: string) => MONOLITH_LAYERS.find((layer) => layer.key === key)?.stroke;
    expect(values('--cad-construction-monolith')).toEqual([stroke('wall')]);
    expect(stroke('vertical')).toBe(stroke('wall'));
    expect(values('--cad-construction-slab')).toEqual([stroke('slab')]);
  });

  it('тон плиты: подземный этаж, второй корпус, первый этаж чуть ниже нуля', () => {
    expect(floorTone('1', -4200)).toBe('underground');
    expect(floorTone('2', 6300)).toBe('towerAlt');
    expect(floorTone(null, -150)).toBe('slab');
  });

  it('легенда маски КР: тон этажа, свой тон участка, вертикали и ступени; скрытых плит нет', () => {
    const level = { shell: [], holes: [], top: 0 };
    const floor = {
      tone: 'towerAlt',
      levels: [level, { ...level, tone: 'thickening' }],
      maskVerticals: [level, { ...level, probe: 'disputed' }],
      stairs: [
        { shell: [], top: 0 },
        { shell: [], top: 0, inferred: true },
      ],
    } as unknown as ScenePlan['floors'][number];
    const plan = (hideSlab: boolean) =>
      ({ floors: [{ ...floor, hideSlab }] }) as unknown as ScenePlan;
    const rest = ['monolith', 'disputed', 'step', 'stairGap'];
    expect(planTones(plan(false))).toEqual(['towerAlt', 'thickening', ...rest]);
    expect(planTones(plan(true))).toEqual(rest);
  });

  it('легенда здания - только то, что есть на модели', () => {
    const floor = {
      corps: null,
      base_z_mm: 0,
      elevation_known: true,
      walls: [{ kind: 'masonry' }, { kind: 'monolith_wall', height_pending: true }],
      windows: [],
    } as unknown as CadBuilding3dFloorRead;
    expect(floorTones([floor])).toEqual(['slab', 'masonry']);
    expect(floorTones([{ ...floor, elevation_known: false }])).toEqual([]);
  });
});
