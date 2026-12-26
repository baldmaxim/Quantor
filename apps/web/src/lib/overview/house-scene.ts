import * as THREE from 'three';

import type { SheetState } from '@/lib/cad/sheet-state';
import { buildFloor, type Part } from '@/lib/cad/building-viewer-floor';

import type { FloorSpan, ISize } from './house-layout';
import type { IHouseSource } from './house-source';

/**
 * Дом «Обзора» из модели «Здания»: один неподвижный кадр без управления камерой. Этажи - цветом
 * состояния листов, поэтому материалы конструкций здесь не различаются.
 */

export interface IHouseFrame {
  /** Края дома на холсте, пиксели. */
  readonly left: number;
  readonly right: number;
  /** Этажи группы снизу вверх; `null` - этажа в модели нет. */
  readonly spans: readonly FloorSpan[];
}

export interface IHouseScene {
  readonly canvas: HTMLCanvasElement;
  readonly render: (size: ISize, states: readonly SheetState[]) => IHouseFrame;
  /** Номер этажа группы под точкой холста. */
  readonly floorAt: (x: number, y: number) => number | null;
  readonly dispose: () => void;
}

const STATE_TOKENS: Readonly<Record<SheetState, string>> = {
  done: '--fill-success',
  review: '--fill-warning',
  failed: '--fill-danger',
  running: '--accent',
  idle: '--fill-idle',
};

/** Поворот тот же, что у схемы: слева узкий торец, справа фасад. */
const DIRECTION = new THREE.Vector3(-0.62, 0.42, 1).normalize();
/** Длинный объектив: у высотки почти нет схождения вертикалей. */
const FOV = 10;
const WHITE = new THREE.Color(0xffffff);
const IDLE_OPACITY = 0.4;
/** Плиты светлее стен: по ним считаются этажи. */
const SLAB_TINT = 0.45;
const WALL_PARTS: ReadonlySet<Part> = new Set([
  'monolith',
  'masonry',
  'sill',
  'glass',
  'glassCandidate',
  'volume',
]);

export const createHouseScene = (source: IHouseSource, floorCount: number): IHouseScene => {
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 0.1, 5000);
  scene.add(new THREE.AmbientLight(0xffffff, 1.7));
  const sun = new THREE.DirectionalLight(0xffffff, 1.9);
  sun.position.set(0.5, 1, 0.9);
  scene.add(sun);

  const entries = source.floors.flatMap((spec) => {
    const entry = buildFloor(spec, 0);
    const index = source.indexes.get(spec.key);
    if (entry === null || index === undefined) return [];
    scene.add(entry.group);
    const box = new THREE.Box3().setFromObject(entry.group);
    return [{ entry, index, box }];
  });
  const whole = entries.reduce((box, item) => box.union(item.box), new THREE.Box3());
  const center = whole.getCenter(new THREE.Vector3());

  const corners = (box: THREE.Box3): readonly THREE.Vector3[] =>
    [box.min.x, box.max.x].flatMap((x) =>
      [box.min.y, box.max.y].flatMap((y) =>
        [box.min.z, box.max.z].map((z) => new THREE.Vector3(x, y, z)),
      ),
    );

  const frame = ({ width, height }: ISize): void => {
    camera.aspect = width / height;
    let distance = whole.getSize(new THREE.Vector3()).length() * 2;
    // Вписать дом в кадр: описанная сфера у высотки оставила бы половину холста пустой.
    for (let pass = 0; pass < 6; pass += 1) {
      camera.position.copy(center).addScaledVector(DIRECTION, distance);
      camera.lookAt(center);
      camera.near = distance / 100;
      camera.far = distance * 4;
      camera.updateProjectionMatrix();
      camera.updateMatrixWorld();
      const reach = Math.max(
        ...corners(whole).map((point) => {
          const { x, y } = point.project(camera);
          return Math.max(Math.abs(x), Math.abs(y));
        }),
      );
      distance *= Math.max(0.2, Math.min(5, reach / 0.97));
    }
  };

  const paint = (states: readonly SheetState[]): void => {
    const style = getComputedStyle(document.documentElement);
    for (const { entry, index } of entries) {
      const state = states[index] ?? 'idle';
      const color = new THREE.Color(style.getPropertyValue(STATE_TOKENS[state]).trim() || 'gray');
      for (const [part, mesh] of entry.meshes) {
        mesh.material.color.copy(color);
        if (!WALL_PARTS.has(part)) mesh.material.color.lerp(WHITE, SLAB_TINT);
        mesh.material.vertexColors = false;
        mesh.material.opacity = state === 'idle' ? IDLE_OPACITY : 1;
        mesh.material.transparent = state === 'idle';
        mesh.material.needsUpdate = true;
      }
    }
  };

  return {
    canvas: renderer.domElement,
    render: (size, states) => {
      renderer.setSize(size.width, size.height);
      frame(size);
      paint(states);
      renderer.render(scene, camera);
      const toPixels = (point: THREE.Vector3) => {
        const { x, y } = point.project(camera);
        return { x: ((x + 1) / 2) * size.width, y: ((1 - y) / 2) * size.height };
      };
      const outline = corners(whole).map((point) => toPixels(point).x);
      const spans: FloorSpan[] = Array.from({ length: floorCount }, () => null);
      for (const { index, box } of entries) {
        // Полоса стоит у правого ребра, поэтому высота этажа берётся на нём.
        const edge = (y: number) => toPixels(new THREE.Vector3(whole.max.x, y, whole.min.z)).y;
        spans[index] = { top: edge(box.max.y), bottom: edge(box.min.y) };
      }
      return { left: Math.min(...outline), right: Math.max(...outline), spans };
    },
    floorAt: (x, y) => {
      const { width, height } = renderer.domElement.getBoundingClientRect();
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2((x / width) * 2 - 1, 1 - (y / height) * 2), camera);
      const hit = ray.intersectObjects(
        entries.map((item) => item.entry.group),
        true,
      )[0];
      return (
        entries.find((item) => item.entry.key === hit?.object.userData['floorKey'])?.index ?? null
      );
    },
    dispose: () => {
      for (const { entry } of entries) {
        for (const mesh of entry.meshes.values()) {
          mesh.geometry.dispose();
          mesh.material.dispose();
        }
      }
      renderer.dispose();
      renderer.domElement.remove();
    },
  };
};
