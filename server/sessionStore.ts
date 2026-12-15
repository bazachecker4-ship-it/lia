import type { ModelFormat3D, NexusSettings, SpatialObject3D } from '../src/types/nexus.ts';

export const DEFAULT_NEXUS_SETTINGS: NexusSettings = {
  selectedModel: 'gemini-4-hydrogen',
  analysisIntervalMs: 2500,
  analysisResolution: 512,
  cameraResolution: '720p',
  cameraFps: 30,
  micSensitivity: 1.2,
  noiseSuppression: true,
  echoCancellation: true,
  vadThreshold: 0.035,
  continuousListening: true,
  liveModeEnabled: true,
  proactiveVision: true,
  voiceName: 'Zephyr',
  autoSpeakFallback: true,
};

const ALLOWED_3D_FORMATS = new Set<ModelFormat3D>(['glb', 'gltf', 'obj', 'fbx', 'usdz']);
const MAX_3D_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

export interface Stored3DModelMeta {
  id: string;
  name: string;
  format: ModelFormat3D;
  fileSizeBytes: number;
  placementMode: SpatialObject3D['placementMode'];
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
  opacity: number;
  layer: string;
  createdAt: number;
  updatedAt: number;
}

class SessionStore {
  private settings: NexusSettings = { ...DEFAULT_NEXUS_SETTINGS };
  private modelsMeta = new Map<string, Stored3DModelMeta>();

  getSettings(): NexusSettings {
    return { ...this.settings };
  }

  updateSettings(patch: Partial<NexusSettings>): NexusSettings {
    const next = { ...this.settings };
    if (
      patch.selectedModel &&
      ['gemini-4-hydrogen', 'gemini-3.5-flash-lite', 'gemini-4-live', 'gemini-4-neon'].includes(
        patch.selectedModel
      )
    ) {
      next.selectedModel = patch.selectedModel;
    }
    if (
      typeof patch.analysisIntervalMs === 'number' &&
      patch.analysisIntervalMs >= 1000 &&
      patch.analysisIntervalMs <= 15000
    ) {
      next.analysisIntervalMs = Math.round(patch.analysisIntervalMs);
    }
    if (patch.analysisResolution && [384, 512, 768].includes(patch.analysisResolution)) {
      next.analysisResolution = patch.analysisResolution;
    }
    if (patch.cameraResolution && ['480p', '720p', '1080p'].includes(patch.cameraResolution)) {
      next.cameraResolution = patch.cameraResolution;
    }
    if (patch.cameraFps && [15, 30, 60].includes(patch.cameraFps)) {
      next.cameraFps = patch.cameraFps;
    }
    if (typeof patch.micSensitivity === 'number') {
      next.micSensitivity = Math.max(0.2, Math.min(4.0, patch.micSensitivity));
    }
    if (typeof patch.noiseSuppression === 'boolean') next.noiseSuppression = patch.noiseSuppression;
    if (typeof patch.echoCancellation === 'boolean') next.echoCancellation = patch.echoCancellation;
    if (typeof patch.vadThreshold === 'number') {
      next.vadThreshold = Math.max(0.005, Math.min(0.3, patch.vadThreshold));
    }
    if (typeof patch.continuousListening === 'boolean') {
      next.continuousListening = patch.continuousListening;
    }
    if (typeof patch.liveModeEnabled === 'boolean') next.liveModeEnabled = patch.liveModeEnabled;
    if (typeof patch.proactiveVision === 'boolean') next.proactiveVision = patch.proactiveVision;
    if (typeof patch.voiceName === 'string' && patch.voiceName.trim().length > 0) {
      next.voiceName = patch.voiceName.trim().slice(0, 40);
    }
    if (typeof patch.autoSpeakFallback === 'boolean') {
      next.autoSpeakFallback = patch.autoSpeakFallback;
    }
    this.settings = next;
    return this.getSettings();
  }

  listModels(): Stored3DModelMeta[] {
    return Array.from(this.modelsMeta.values());
  }

  registerModel(input: Partial<Stored3DModelMeta>): { ok: true; model: Stored3DModelMeta } | { ok: false; error: string } {
    const name = typeof input.name === 'string' ? input.name.trim().slice(0, 120) : '';
    const format = typeof input.format === 'string' ? (input.format.toLowerCase() as ModelFormat3D) : ('' as ModelFormat3D);
    const size = typeof input.fileSizeBytes === 'number' ? input.fileSizeBytes : 0;

    if (!name) {
      return { ok: false, error: 'Не указано имя 3D-модели.' };
    }
    if (!ALLOWED_3D_FORMATS.has(format)) {
      return { ok: false, error: `Неподдерживаемый формат 3D-модели: ${format}. Допустимы: GLB, GLTF, OBJ, FBX, USDZ.` };
    }
    if (!Number.isFinite(size) || size <= 0 || size > MAX_3D_FILE_SIZE_BYTES) {
      return { ok: false, error: 'Размер 3D-файла должен быть от 1 байта до 50 МБ.' };
    }

    const now = Date.now();
    const id =
      typeof input.id === 'string' && input.id.trim().length > 0
        ? input.id.trim().slice(0, 64)
        : `m3d_${now}_${Math.random().toString(36).slice(2, 7)}`;

    const model: Stored3DModelMeta = {
      id,
      name,
      format,
      fileSizeBytes: size,
      placementMode: input.placementMode === 'spatial_xr' ? 'spatial_xr' : 'screen_overlay',
      position: Array.isArray(input.position) && input.position.length === 3 ? (input.position as [number, number, number]) : [0, 0, -2],
      rotation: Array.isArray(input.rotation) && input.rotation.length === 3 ? (input.rotation as [number, number, number]) : [0, 0, 0],
      scale: typeof input.scale === 'number' && Number.isFinite(input.scale) ? Math.max(0.05, Math.min(10, input.scale)) : 1,
      opacity: typeof input.opacity === 'number' && Number.isFinite(input.opacity) ? Math.max(0.05, Math.min(1, input.opacity)) : 1,
      layer: typeof input.layer === 'string' && input.layer.trim() ? input.layer.trim().slice(0, 40) : 'default',
      createdAt: now,
      updatedAt: now,
    };

    this.modelsMeta.set(id, model);
    return { ok: true, model };
  }

  updateModel(id: string, patch: Partial<Stored3DModelMeta>): Stored3DModelMeta | null {
    const existing = this.modelsMeta.get(id);
    if (!existing) return null;
    const updated: Stored3DModelMeta = {
      ...existing,
      ...(patch.placementMode ? { placementMode: patch.placementMode } : {}),
      ...(Array.isArray(patch.position) && patch.position.length === 3
        ? { position: patch.position as [number, number, number] }
        : {}),
      ...(Array.isArray(patch.rotation) && patch.rotation.length === 3
        ? { rotation: patch.rotation as [number, number, number] }
        : {}),
      ...(typeof patch.scale === 'number' ? { scale: Math.max(0.05, Math.min(10, patch.scale)) } : {}),
      ...(typeof patch.opacity === 'number' ? { opacity: Math.max(0.05, Math.min(1, patch.opacity)) } : {}),
      ...(typeof patch.layer === 'string' ? { layer: patch.layer.slice(0, 40) } : {}),
      updatedAt: Date.now(),
    };
    this.modelsMeta.set(id, updated);
    return updated;
  }

  deleteModel(id: string): boolean {
    return this.modelsMeta.delete(id);
  }
}

export const sessionStore = new SessionStore();
