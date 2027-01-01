import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

/** Локальная вертикальная плоскость. Координаты служат только для показа, в модель не попадают. */
export function mountFacadePlane(host: HTMLDivElement, source: HTMLCanvasElement, aspect: number) {
  const renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
  const scene = new THREE.Scene();
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.01, 30);
  const texture = new THREE.CanvasTexture(source);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = Math.min(4, renderer.capabilities.getMaxAnisotropy());
  const width = Math.min(1, aspect);
  const height = width / aspect;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(width, height),
    new THREE.MeshBasicMaterial({ map: texture }),
  );
  scene.add(plane);
  const canvas = renderer.domElement;
  host.appendChild(canvas);
  const controls = new OrbitControls(camera, canvas);
  controls.enableDamping = false;
  controls.minPolarAngle = Math.PI * 0.3;
  controls.maxPolarAngle = Math.PI * 0.68;
  controls.minAzimuthAngle = -1.15;
  controls.maxAzimuthAngle = 1.15;
  controls.minZoom = 0.65;
  controls.maxZoom = 10;
  controls.screenSpacePanning = true;
  const draw = () => renderer.render(scene, camera);
  const fit = (front: boolean) => {
    camera.position.set(front ? 0 : 0.66, front ? 0 : 0.4, 3);
    controls.target.set(0, 0, 0);
    camera.zoom = 1;
    camera.updateProjectionMatrix();
    controls.update();
    draw();
  };
  const zoom = (factor: number) => {
    camera.zoom = THREE.MathUtils.clamp(camera.zoom * factor, controls.minZoom, controls.maxZoom);
    camera.updateProjectionMatrix();
    draw();
  };
  const resize = () => {
    const w = host.clientWidth,
      h = host.clientHeight;
    if (!w || !h) return;
    const units = Math.max(width / w, height / h) * 1.09;
    camera.right = (w * units) / 2;
    camera.left = -camera.right;
    camera.top = (h * units) / 2;
    camera.bottom = -camera.top;
    camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(w, h);
    draw();
  };
  controls.addEventListener('change', draw);
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  fit(false);
  resize();
  return {
    fit,
    zoom,
    dispose: () => {
      observer.disconnect();
      controls.removeEventListener('change', draw);
      controls.dispose();
      plane.geometry.dispose();
      plane.material.dispose();
      texture.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      canvas.remove();
    },
  };
}
