import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { USDZLoader } from 'three/addons/loaders/USDZLoader.js';
import type { ModelFormat3D, SpatialObject3D } from '../types/nexus';

const MAX_3D_BYTES = 50 * 1024 * 1024;
const ALLOWED_EXTS = new Set<ModelFormat3D>(['glb', 'gltf', 'obj', 'fbx', 'usdz']);

export function normalizeModelGroup(root: THREE.Object3D, targetSize = 0.85): THREE.Group {
  const wrapper = new THREE.Group();
  wrapper.add(root);

  root.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(root);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  box.getSize(size);
  box.getCenter(center);

  const maxDim = Math.max(size.x, size.y, size.z, 0.001);
  const scaleFactor = targetSize / maxDim;

  root.position.sub(center);
  root.scale.multiplyScalar(scaleFactor);

  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      if (!mesh.material) {
        mesh.material = new THREE.MeshStandardMaterial({
          color: 0x94a3b8,
          metalness: 0.4,
          roughness: 0.45,
        });
      }
    }
  });

  return wrapper;
}

const PRESET_CACHE = new Map<string, THREE.Group>();
const MODEL_BUFFER_CACHE = new Map<string, THREE.Group>();

export function preloadModelCache() {
  const presets: Array<NonNullable<SpatialObject3D['proceduralPreset']>> = [
    'electric_motor',
    'planetary_gear',
    'sensor_array',
    'spatial_frame',
  ];
  for (const preset of presets) {
    if (!PRESET_CACHE.has(preset)) {
      PRESET_CACHE.set(preset, generateProceduralAssembly(preset));
    }
  }
}

export function buildProceduralAssembly(
  preset: NonNullable<SpatialObject3D['proceduralPreset']>
): THREE.Group {
  if (!PRESET_CACHE.has(preset)) {
    PRESET_CACHE.set(preset, generateProceduralAssembly(preset));
  }
  return PRESET_CACHE.get(preset)!.clone(true);
}

function generateProceduralAssembly(
  preset: NonNullable<SpatialObject3D['proceduralPreset']>
): THREE.Group {
  const group = new THREE.Group();

  const brushedSteel = new THREE.MeshPhysicalMaterial({
    color: 0xb8c4d0,
    metalness: 0.92,
    roughness: 0.22,
    clearcoat: 0.2,
  });
  const matteSlate = new THREE.MeshStandardMaterial({
    color: 0x1e293b,
    metalness: 0.25,
    roughness: 0.78,
  });
  const copperCoil = new THREE.MeshStandardMaterial({
    color: 0xd97706,
    metalness: 0.88,
    roughness: 0.28,
  });
  const cyanAccent = new THREE.MeshStandardMaterial({
    color: 0x22d3ee,
    emissive: 0x0891b2,
    emissiveIntensity: 0.45,
    metalness: 0.3,
    roughness: 0.35,
  });
  const opticalGlass = new THREE.MeshPhysicalMaterial({
    color: 0x7dd3fc,
    metalness: 0.1,
    roughness: 0.08,
    transparent: true,
    opacity: 0.52,
  });

  if (preset === 'electric_motor') {
    // Base plate
    const base = new THREE.Mesh(new THREE.BoxGeometry(0.68, 0.06, 0.46), matteSlate);
    base.position.y = -0.24;
    group.add(base);

    // Stator housing
    const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.22, 0.48, 28), matteSlate);
    housing.rotation.z = Math.PI / 2;
    group.add(housing);

    // Cooling fins (8 radial rings)
    for (let i = -3; i <= 3; i++) {
      const fin = new THREE.Mesh(new THREE.CylinderGeometry(0.245, 0.245, 0.018, 28), brushedSteel);
      fin.rotation.z = Math.PI / 2;
      fin.position.x = i * 0.055;
      group.add(fin);
    }

    // Copper stator winding core visible through front ring
    const winding = new THREE.Mesh(new THREE.TorusGeometry(0.14, 0.035, 14, 28), copperCoil);
    winding.rotation.y = Math.PI / 2;
    winding.position.x = 0.23;
    group.add(winding);

    // Rotor shaft
    const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.042, 0.78, 20), brushedSteel);
    shaft.rotation.z = Math.PI / 2;
    shaft.position.x = 0.08;
    group.add(shaft);

    // Terminal junction box
    const termBox = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.12, 0.18), brushedSteel);
    termBox.position.set(-0.04, 0.25, 0);
    group.add(termBox);

    // Indicator strip
    const indicator = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.018, 0.04), cyanAccent);
    indicator.position.set(-0.04, 0.315, 0.06);
    group.add(indicator);
  } else if (preset === 'planetary_gear') {
    // Outer ring gear
    const outerRing = new THREE.Mesh(new THREE.TorusGeometry(0.32, 0.045, 16, 36), matteSlate);
    group.add(outerRing);

    // Sun gear center
    const sun = new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.09, 20), copperCoil);
    sun.rotation.x = Math.PI / 2;
    group.add(sun);

    // 3 Planet gears
    for (let i = 0; i < 3; i++) {
      const angle = (i * Math.PI * 2) / 3;
      const planet = new THREE.Mesh(new THREE.CylinderGeometry(0.085, 0.085, 0.08, 18), brushedSteel);
      planet.rotation.x = Math.PI / 2;
      planet.position.set(Math.cos(angle) * 0.205, Math.sin(angle) * 0.205, 0);
      group.add(planet);

      const pin = new THREE.Mesh(new THREE.CylinderGeometry(0.025, 0.025, 0.13, 12), cyanAccent);
      pin.rotation.x = Math.PI / 2;
      pin.position.copy(planet.position);
      group.add(pin);
    }

    // Carrier backplate
    const carrier = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.24, 0.025, 24), matteSlate);
    carrier.rotation.x = Math.PI / 2;
    carrier.position.z = -0.055;
    group.add(carrier);
  } else if (preset === 'sensor_array') {
    const chassis = new THREE.Mesh(new THREE.BoxGeometry(0.52, 0.18, 0.24), matteSlate);
    group.add(chassis);

    const visor = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.11, 0.04), opticalGlass);
    visor.position.z = 0.125;
    group.add(visor);

    [-0.15, 0, 0.15].forEach((x, idx) => {
      const barrel = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.05, 0.08, 20), brushedSteel);
      barrel.rotation.x = Math.PI / 2;
      barrel.position.set(x, 0, 0.12);
      group.add(barrel);

      const lens = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.032, 0.02, 20),
        idx === 1 ? cyanAccent : copperCoil
      );
      lens.rotation.x = Math.PI / 2;
      lens.position.set(x, 0, 0.158);
      group.add(lens);
    });

    const mount = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.09, 0.14, 16), brushedSteel);
    mount.position.y = -0.15;
    group.add(mount);
  } else {
    // spatial_frame calibration reticle
    const frameMat = cyanAccent;
    const cornerOffsets = [
      [-0.3, -0.3],
      [0.3, -0.3],
      [0.3, 0.3],
      [-0.3, 0.3],
    ];
    for (const [cx, cy] of cornerOffsets) {
      const node = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.055, 0.055), brushedSteel);
      node.position.set(cx, cy, 0);
      group.add(node);
    }
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.24, 0.012, 12, 36), frameMat);
    group.add(ring);
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.075, 0), copperCoil);
    group.add(core);
  }

  group.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      child.castShadow = true;
      child.receiveShadow = true;
    }
  });

  return group;
}

export function setObjectOpacity(root: THREE.Object3D, opacity: number) {
  const clamped = Math.max(0.05, Math.min(1, opacity));
  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        if (m.userData.baseOpacity === undefined) {
          m.userData.baseOpacity = m.opacity ?? 1;
          m.userData.baseTransparent = Boolean(m.transparent);
        }
        const targetOpacity = (m.userData.baseOpacity as number) * clamped;
        m.opacity = targetOpacity;
        m.transparent = clamped < 0.99 || Boolean(m.userData.baseTransparent);
        m.needsUpdate = true;
      }
    }
  });
}

export function disposeObject3D(root: THREE.Object3D) {
  root.traverse((child) => {
    if ((child as THREE.Mesh).isMesh) {
      const mesh = child as THREE.Mesh;
      mesh.geometry?.dispose();
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of mats) {
        if (!m) continue;
        const std = m as THREE.MeshStandardMaterial;
        std.map?.dispose();
        std.normalMap?.dispose();
        std.roughnessMap?.dispose();
        std.metalnessMap?.dispose();
        m.dispose();
      }
    }
  });
}

export class AssetManager3D {
  private gltfLoader = new GLTFLoader();
  private objLoader = new OBJLoader();
  private fbxLoader = new FBXLoader();
  private usdzLoader = new USDZLoader();
  private loadedObjects = new Map<string, THREE.Object3D>();

  validateFile(file: File): { valid: true; format: ModelFormat3D } | { valid: false; error: string } {
    const ext = file.name.split('.').pop()?.toLowerCase() as ModelFormat3D | undefined;
    if (!ext || !ALLOWED_EXTS.has(ext)) {
      return {
        valid: false,
        error: `Неподдерживаемый формат файла "${file.name}". Разрешены: GLB, GLTF, OBJ, FBX, USDZ.`,
      };
    }
    if (file.size <= 0 || file.size > MAX_3D_BYTES) {
      return {
        valid: false,
        error: `Файл слишком большой (${(file.size / 1024 / 1024).toFixed(1)} МБ). Лимит — 50 МБ.`,
      };
    }
    return { valid: true, format: ext };
  }

  async loadFromFile(file: File): Promise<{ group: THREE.Group; format: ModelFormat3D }> {
    const check = this.validateFile(file);
    if (!check.valid) {
      throw new Error(check.error);
    }

    const { format } = check;
    const cacheKey = `${file.name}_${file.size}_${file.lastModified}`;
    if (MODEL_BUFFER_CACHE.has(cacheKey)) {
      return { group: MODEL_BUFFER_CACHE.get(cacheKey)!.clone(true), format };
    }

    const buffer = await file.arrayBuffer();

    let rawObject: THREE.Object3D;
    if (format === 'glb' || format === 'gltf') {
      rawObject = await new Promise<THREE.Object3D>((resolve, reject) => {
        this.gltfLoader.parse(
          buffer,
          '',
          (gltf) => resolve(gltf.scene),
          (err) => reject(err instanceof Error ? err : new Error('Ошибка разбора GLTF/GLB'))
        );
      });
    } else if (format === 'obj') {
      const text = new TextDecoder().decode(buffer);
      rawObject = this.objLoader.parse(text);
    } else if (format === 'fbx') {
      rawObject = this.fbxLoader.parse(buffer, '');
    } else {
      rawObject = this.usdzLoader.parse(buffer);
    }

    const normalized = normalizeModelGroup(rawObject, 0.85);
    MODEL_BUFFER_CACHE.set(cacheKey, normalized);
    return { group: normalized.clone(true), format };
  }

  registerSceneObject(id: string, obj: THREE.Object3D) {
    this.loadedObjects.set(id, obj);
  }

  getSceneObject(id: string): THREE.Object3D | undefined {
    return this.loadedObjects.get(id);
  }

  removeSceneObject(id: string): THREE.Object3D | undefined {
    const obj = this.loadedObjects.get(id);
    if (obj) {
      this.loadedObjects.delete(id);
      disposeObject3D(obj);
    }
    return obj;
  }

  clearAll() {
    for (const obj of this.loadedObjects.values()) {
      disposeObject3D(obj);
    }
    this.loadedObjects.clear();
  }
}

// Warm up 3D assemblies into memory immediately for instant 0ms access
try {
  preloadModelCache();
} catch {
  // Ignore in SSR / headless context
}

