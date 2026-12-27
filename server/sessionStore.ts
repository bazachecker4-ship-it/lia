import fs from 'fs';
import path from 'path';
import type { MemoryCategory, MemoryEntry, ModelFormat3D, NexusSettings, SpatialObject3D, YoloModelType } from '../src/types/nexus.ts';

const STORE_DIR = path.resolve(process.cwd(), 'data');
const STORE_FILE = path.join(STORE_DIR, 'nexus-store.json');

export const DEFAULT_NEXUS_SETTINGS: NexusSettings = {
  selectedModel: 'gemini-3.5-flash-lite',
  analysisIntervalMs: 2500,
  analysisResolution: 384,
  cameraResolution: '720p',
  cameraFps: 30,
  micSensitivity: 1.2,
  noiseSuppression: true,
  echoCancellation: true,
  vadThreshold: 0.045,
  continuousListening: true,
  liveModeEnabled: true,
  proactiveVision: true,
  voiceName: 'Zephyr',
  autoSpeakFallback: true,
  yoloEnabled: true,
  yoloModel: 'yolo-v8-fast',
  yoloConfidence: 0.7,
  voiceBiometricsEnabled: true,
  autoLearnMemory: true,
  userName: 'Оператор',
  headphonesMode: false,
  autoAdaptQuality: true,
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
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    this.loadFromDisk();
  }

  private loadFromDisk() {
    try {
      if (!fs.existsSync(STORE_FILE)) return;
      const raw = fs.readFileSync(STORE_FILE, 'utf-8');
      const parsed = JSON.parse(raw) as {
        settings?: Partial<NexusSettings>;
        modelsMeta?: Stored3DModelMeta[];
        memoryEntries?: MemoryEntry[];
      };
      if (parsed.settings && typeof parsed.settings === 'object') {
        this.settings = { ...DEFAULT_NEXUS_SETTINGS, ...parsed.settings };
      }
      if (Array.isArray(parsed.modelsMeta)) {
        this.modelsMeta.clear();
        for (const m of parsed.modelsMeta.slice(0, 100)) {
          if (m && typeof m.id === 'string') {
            this.modelsMeta.set(m.id, m);
          }
        }
      }
      if (Array.isArray(parsed.memoryEntries)) {
        this.memoryEntries.clear();
        for (const e of parsed.memoryEntries.slice(0, 500)) {
          if (e && typeof e.id === 'string') {
            this.memoryEntries.set(e.id, e);
          }
        }
      }
    } catch (err) {
      console.warn('[SessionStore] Failed to load persisted store:', err);
    }
  }

  private scheduleSave() {
    if (this.saveTimer) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.flushToDisk();
    }, 250);
  }

  private flushToDisk() {
    try {
      fs.mkdirSync(STORE_DIR, { recursive: true });
      const payload = JSON.stringify(
        {
          settings: this.settings,
          modelsMeta: Array.from(this.modelsMeta.values()).slice(0, 100),
          memoryEntries: this.listMemory().slice(0, 500),
        },
        null,
        2
      );
      const tmpPath = `${STORE_FILE}.tmp`;
      fs.writeFileSync(tmpPath, payload, 'utf-8');
      fs.renameSync(tmpPath, STORE_FILE);
    } catch (err) {
      console.warn('[SessionStore] Failed to persist store:', err);
    }
  }

  getSettings(): NexusSettings {
    if (this.settings.selectedModel !== 'gemini-4-live' && this.settings.selectedModel !== 'gemini-3.5-flash-lite') {
      this.settings.selectedModel = 'gemini-3.5-flash-lite';
    }
    return { ...this.settings };
  }

  updateSettings(patch: Partial<NexusSettings>): NexusSettings {
    const next = { ...this.settings };
    if (
      patch.selectedModel &&
      (['gemini-4-live', 'gemini-3.5-flash-lite'] as const).includes(
        patch.selectedModel as 'gemini-4-live' | 'gemini-3.5-flash-lite'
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
    if (patch.analysisResolution && [256, 384, 512, 768].includes(patch.analysisResolution)) {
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
    if (typeof patch.yoloEnabled === 'boolean') next.yoloEnabled = patch.yoloEnabled;
    if (
      patch.yoloModel &&
      (['yolo-v8-fast', 'yolo-v8-nano', 'yolo-hybrid'] as const).includes(patch.yoloModel as YoloModelType)
    ) {
      next.yoloModel = patch.yoloModel;
    }
    if (typeof patch.yoloConfidence === 'number') {
      next.yoloConfidence = Math.max(0.1, Math.min(0.95, patch.yoloConfidence));
    }
    if (typeof patch.voiceBiometricsEnabled === 'boolean') {
      next.voiceBiometricsEnabled = patch.voiceBiometricsEnabled;
    }
    if (typeof patch.autoLearnMemory === 'boolean') {
      next.autoLearnMemory = patch.autoLearnMemory;
    }
    if (typeof patch.userName === 'string' && patch.userName.trim().length > 0) {
      next.userName = patch.userName.trim().slice(0, 60);
    }
    if (typeof patch.headphonesMode === 'boolean') {
      next.headphonesMode = patch.headphonesMode;
    }
    if (typeof patch.autoAdaptQuality === 'boolean') {
      next.autoAdaptQuality = patch.autoAdaptQuality;
    }
    this.settings = next;
    this.scheduleSave();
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
    this.scheduleSave();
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
    this.scheduleSave();
    return updated;
  }

  deleteModel(id: string): boolean {
    const ok = this.modelsMeta.delete(id);
    if (ok) this.scheduleSave();
    return ok;
  }

  // --- Long-Term Memory Storage ---
  private memoryEntries = new Map<string, MemoryEntry>([
    [
      'mem_init_1',
      {
        id: 'mem_init_1',
        category: 'user_pref',
        key: 'Имя пользователя',
        value: 'Основной оператор NEXUS',
        confidence: 1.0,
        timestamp: Date.now() - 3600000,
        source: 'manual',
      },
    ],
    [
      'mem_init_2',
      {
        id: 'mem_init_2',
        category: 'instruction',
        key: 'Стиль общени��',
        value: 'Краткие, точные ответы, техническая терминология, акцент на пространственные координаты',
        confidence: 0.95,
        timestamp: Date.now() - 3600000,
        source: 'manual',
      },
    ],
  ]);

  listMemory(): MemoryEntry[] {
    return Array.from(this.memoryEntries.values()).sort((a, b) => b.timestamp - a.timestamp);
  }

  searchMemory(query: string, limit = 30): MemoryEntry[] {
    const terms = query.toLocaleLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
    if (!terms.length) return this.listMemory().slice(0, Math.min(100, Math.max(1, limit)));
    return this.listMemory()
      .map((entry) => ({ entry, score: terms.reduce((score, term) => score + (entry.key.toLocaleLowerCase().includes(term) ? 3 : 0) + (entry.value.toLocaleLowerCase().includes(term) ? 1 : 0), 0) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || b.entry.timestamp - a.entry.timestamp)
      .slice(0, Math.min(100, Math.max(1, limit)))
      .map((item) => item.entry);
  }

  addMemory(input: Partial<MemoryEntry>): MemoryEntry {
    const id = input.id && input.id.trim() ? input.id.trim() : `mem_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const category: MemoryCategory = input.category || 'fact';
    const key = (input.key || 'Заметка').trim().slice(0, 100);
    const value = (input.value || '').trim().slice(0, 500);
    const confidence = typeof input.confidence === 'number' ? Math.max(0.1, Math.min(1.0, input.confidence)) : 0.9;
    const source = input.source || 'manual';

    const entry: MemoryEntry = {
      id,
      category,
      key,
      value,
      confidence,
      timestamp: Date.now(),
      source,
    };
    this.memoryEntries.set(id, entry);

    // Keep the most recent 500 memories; persisted to the container volume.
    if (this.memoryEntries.size > 500) {
      const oldestKey = this.memoryEntries.keys().next().value;
      if (oldestKey) this.memoryEntries.delete(oldestKey);
    }

    this.scheduleSave();
    return entry;
  }

  deleteMemory(id: string): boolean {
    const ok = this.memoryEntries.delete(id);
    if (ok) this.scheduleSave();
    return ok;
  }

  clearMemory(): void {
    this.memoryEntries.clear();
    this.scheduleSave();
  }

  getMemoryPromptContext(): string {
    const list = this.listMemory().slice(0, 15);
    if (list.length === 0) return '';
    const lines = list.map((m) => `- [${m.category.toUpperCase()}] ${m.key}: ${m.value}`);
    return `ДОЛГОВРЕМЕННАЯ ПАМЯТЬ АССИСТЕНТА:\n${lines.join('\n')}`;
  }
}

export const sessionStore = new SessionStore();
