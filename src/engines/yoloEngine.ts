import type { NormalizedBBox, YoloDetectedObject, YoloModelType, YoloState } from '../types/nexus';

interface CocoPrediction {
  bbox: [number, number, number, number];
  class: string;
  score: number;
}

interface CocoModel {
  detect: (input: HTMLCanvasElement | HTMLVideoElement, maxNumBoxes?: number, minScore?: number) => Promise<CocoPrediction[]>;
  dispose?: () => void;
}

const COCO_RU_LABELS: Record<string, { label: string; category: string; color: string }> = {
  person: { label: 'человек', category: 'person', color: '#22d3ee' },
  'cell phone': { label: 'телефон', category: 'device', color: '#a855f7' },
  laptop: { label: 'ноутбук', category: 'screen', color: '#3b82f6' },
  tv: { label: 'экран', category: 'screen', color: '#6366f1' },
  keyboard: { label: 'клавиатура', category: 'device', color: '#06b6d4' },
  mouse: { label: 'мышь', category: 'device', color: '#ec4899' },
  remote: { label: 'пульт', category: 'device', color: '#8b5cf6' },
  cup: { label: 'кружка', category: 'object', color: '#f59e0b' },
  bottle: { label: 'бутылка', category: 'object', color: '#10b981' },
  book: { label: 'книга', category: 'document', color: '#eab308' },
  chair: { label: 'стул', category: 'furniture', color: '#94a3b8' },
  couch: { label: 'диван', category: 'furniture', color: '#94a3b8' },
  'dining table': { label: 'стол', category: 'furniture', color: '#94a3b8' },
  backpack: { label: 'рюкзак', category: 'object', color: '#f97316' },
  handbag: { label: 'сумка', category: 'object', color: '#f97316' },
  clock: { label: 'часы', category: 'object', color: '#14b8a6' },
  scissors: { label: 'ножницы', category: 'tool', color: '#f43f5e' },
  car: { label: 'машина', category: 'vehicle', color: '#38bdf8' },
  bicycle: { label: 'велосипед', category: 'vehicle', color: '#38bdf8' },
  cat: { label: 'кот', category: 'animal', color: '#fbbf24' },
  dog: { label: 'собака', category: 'animal', color: '#fbbf24' },
  'potted plant': { label: 'растение', category: 'object', color: '#22c55e' },
};

const MAX_DETECTIONS = 6;
const SMOOTH_ALPHA = 0.55;

function computeIoU(a: NormalizedBBox, b: NormalizedBBox): number {
  const xA = Math.max(a.x, b.x);
  const yA = Math.max(a.y, b.y);
  const xB = Math.min(a.x + a.width, b.x + b.width);
  const yB = Math.min(a.y + a.height, b.y + b.height);
  const inter = Math.max(0, xB - xA) * Math.max(0, yB - yA);
  if (inter === 0) return 0;
  return inter / Math.max(1e-6, a.width * a.height + b.width * b.height - inter);
}

export class YoloEngine {
  private state: YoloState = {
    enabled: true,
    model: 'yolo-v8-fast',
    fps: 0,
    confidenceThreshold: 0.7,
    lastInferenceMs: 0,
    detectedCount: 0,
    objects: [],
  };

  private cocoModel: CocoModel | null = null;
  private loadedBase: 'lite_mobilenet_v2' | 'mobilenet_v2' | null = null;
  private isLoadingModel = false;
  private modelLoadFailed = false;

  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private prevObjects: YoloDetectedObject[] = [];
  private frameCount = 0;
  private lastFpsTimestamp = performance.now();
  private lastProcessTimestamp = 0;
  private isProcessing = false;
  private listeners = new Set<(state: YoloState) => void>();
  private preloadPromise: Promise<boolean> | null = null;
  private modelLoadPromise: Promise<CocoModel | null> | null = null;
  private preloadProgress = 0;
  private preloadListeners = new Set<(progress: number, label: string) => void>();

  constructor() {
    if (typeof document !== 'undefined') {
      this.offscreenCanvas = document.createElement('canvas');
      this.offscreenCtx = this.offscreenCanvas.getContext('2d', { willReadFrequently: true });
    }
  }

  subscribe(listener: (state: YoloState) => void): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): YoloState {
    return { ...this.state, objects: this.state.objects.slice(0, MAX_DETECTIONS) };
  }

  setModel(model: YoloModelType) {
    if (this.state.model === model) return;
    this.state.model = model;
    this.modelLoadFailed = false;
    const targetBase = model === 'yolo-v8-nano' ? 'mobilenet_v2' : 'lite_mobilenet_v2';
    if (this.loadedBase && this.loadedBase !== targetBase) {
      this.cocoModel?.dispose?.();
      this.cocoModel = null;
      this.loadedBase = null;
    }
    this.notify();
  }

  setEnabled(enabled: boolean) {
    if (this.state.enabled === enabled) return;
    this.state.enabled = enabled;
    if (!enabled) {
      this.clearDetections();
    } else {
      this.notify();
    }
  }

  setConfidenceThreshold(threshold: number) {
    const clamped = Math.max(0.15, Math.min(0.95, threshold));
    if (Math.abs(this.state.confidenceThreshold - clamped) < 0.001) return;
    this.state.confidenceThreshold = clamped;
    this.notify();
  }

  clearDetections() {
    if (this.state.objects.length === 0 && this.state.fps === 0 && this.state.detectedCount === 0) return;
    this.prevObjects = [];
    this.state.objects = [];
    this.state.detectedCount = 0;
    this.state.fps = 0;
    this.state.lastInferenceMs = 0;
    this.notify();
  }

  subscribePreload(listener: (progress: number, label: string) => void): () => void {
    this.preloadListeners.add(listener);
    listener(this.preloadProgress, this.preloadProgress >= 100 ? 'Локальная модель готова' : 'Ожидание загрузки локальной модели');
    return () => this.preloadListeners.delete(listener);
  }

  private reportPreload(progress: number, label: string) {
    this.preloadProgress = Math.max(0, Math.min(100, progress));
    for (const listener of this.preloadListeners) listener(this.preloadProgress, label);
  }

  preload(): Promise<boolean> {
    if (this.cocoModel) { this.reportPreload(100, 'Локальная модель уже в памяти'); return Promise.resolve(true); }
    if (this.preloadPromise) return this.preloadPromise;
    this.modelLoadFailed = false;
    this.preloadPromise = (async () => {
      this.reportPreload(5, 'Проверка локального хранилища');
      try {
        if (typeof navigator !== 'undefined' && navigator.storage?.persist) await navigator.storage.persist().catch(() => false);
        this.reportPreload(18, 'Подготовка TensorFlow.js');
        const tf = await import('@tensorflow/tfjs');
        try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
        await tf.ready();
        this.reportPreload(38, 'Загрузка локальной модели распознавания');
        const model = await this.ensureModelLoaded();
        if (!model) throw new Error('Локальная модель не загрузилась');
        this.reportPreload(88, 'Прогрев модели');
        const warmup = document.createElement('canvas'); warmup.width = 160; warmup.height = 120;
        await model.detect(warmup, 1, 0.99).catch(() => []);
        this.reportPreload(100, 'Локальная модель готова');
        return true;
      } catch {
        this.reportPreload(0, 'Локальная модель недоступна, включён резервный режим');
        this.preloadPromise = null;
        return false;
      }
    })();
    return this.preloadPromise;
  }
  private notify() {
    const snapshot = this.getState();
    for (const listener of this.listeners) {
      listener(snapshot);
    }
  }

  private async ensureModelLoaded(): Promise<CocoModel | null> {
    if (this.cocoModel) return this.cocoModel;
    // All callers (background preload and live frame loop) share one load promise.
    // Previously a frame arriving during preload received null and detection silently stalled.
    if (this.modelLoadPromise) return this.modelLoadPromise;
    if (this.modelLoadFailed) return null;

    this.isLoadingModel = true;
    const targetBase: 'lite_mobilenet_v2' | 'mobilenet_v2' =
      this.state.model === 'yolo-v8-nano' ? 'mobilenet_v2' : 'lite_mobilenet_v2';

    this.modelLoadPromise = (async () => {
      try {
        const tf = await import('@tensorflow/tfjs');
        try { await tf.setBackend('webgl'); } catch { await tf.setBackend('cpu'); }
        await tf.ready();
        const cocoSsd = await import('@tensorflow-models/coco-ssd');
        const model = await cocoSsd.load({ base: targetBase });
        this.cocoModel = model as unknown as CocoModel;
        this.loadedBase = targetBase;
        this.modelLoadFailed = false;
        return this.cocoModel;
      } catch (error) {
        this.modelLoadFailed = true;
        console.warn('[LIA local vision] model load failed:', error);
        return null;
      } finally {
        this.isLoadingModel = false;
        this.modelLoadPromise = null;
      }
    })();
    return this.modelLoadPromise;
  }

  private smoothMatches(incoming: YoloDetectedObject[]): YoloDetectedObject[] {
    const usedPrev = new Set<number>();
    return incoming.map((cand, idx) => {
      let bestIdx = -1;
      let bestIou = 0.2;
      for (let p = 0; p < this.prevObjects.length; p++) {
        if (usedPrev.has(p) || this.prevObjects[p].label !== cand.label) continue;
        const iou = computeIoU(cand.bbox, this.prevObjects[p].bbox);
        if (iou > bestIou) {
          bestIou = iou;
          bestIdx = p;
        }
      }

      if (bestIdx >= 0) {
        usedPrev.add(bestIdx);
        const prev = this.prevObjects[bestIdx];
        return {
          ...cand,
          id: prev.id,
          bbox: {
            x: prev.bbox.x + (cand.bbox.x - prev.bbox.x) * SMOOTH_ALPHA,
            y: prev.bbox.y + (cand.bbox.y - prev.bbox.y) * SMOOTH_ALPHA,
            width: prev.bbox.width + (cand.bbox.width - prev.bbox.width) * SMOOTH_ALPHA,
            height: prev.bbox.height + (cand.bbox.height - prev.bbox.height) * SMOOTH_ALPHA,
          },
        };
      }

      return { ...cand, id: `det_${cand.category}_${idx}_${Math.round(cand.bbox.x * 100)}` };
    });
  }

  /**
   * Lightweight neural object detection (COCO-SSD via TensorFlow.js) synced directly to video frames.
   * Uses a resized offscreen canvas for low memory usage and smooth box tracking.
   */
  processVideoFrame(video: HTMLVideoElement): YoloDetectedObject[] {
    if (!this.state.enabled || !video || video.readyState < 2 || this.isProcessing) {
      return this.state.objects;
    }

    const now = performance.now();
    const lowCpuDevice = typeof navigator !== 'undefined' && (navigator.hardwareConcurrency || 8) <= 4;
    const minIntervalMs = this.state.model === 'yolo-v8-nano' ? 180 : lowCpuDevice ? 150 : 100;
    if (now - this.lastProcessTimestamp < minIntervalMs) {
      return this.state.objects;
    }

    this.lastProcessTimestamp = now;
    this.isProcessing = true;

    void this.runNeuralDetection(video, now);
    return this.state.objects;
  }

  private async runNeuralDetection(video: HTMLVideoElement, startTs: number): Promise<void> {
    try {
      const model = await this.ensureModelLoaded();
      if (!this.state.enabled || !video || video.readyState < 2) {
        return;
      }

      if (!model || !this.offscreenCanvas || !this.offscreenCtx) {
        // Offline / load-failure fallback: keep HUD empty instead of noisy fake boxes
        return;
      }

      const vw = video.videoWidth;
      const vh = video.videoHeight;
      if (!vw || !vh) return;

      const targetW = this.state.model === 'yolo-v8-nano' ? 320 : 256;
      const targetH = Math.max(120, Math.round((vh / vw) * targetW));

      if (this.offscreenCanvas.width !== targetW || this.offscreenCanvas.height !== targetH) {
        this.offscreenCanvas.width = targetW;
        this.offscreenCanvas.height = targetH;
      }

      this.offscreenCtx.drawImage(video, 0, 0, targetW, targetH);
      const predictions = await model.detect(this.offscreenCanvas, MAX_DETECTIONS, this.state.confidenceThreshold);

      const mapped: YoloDetectedObject[] = predictions
        .filter((p) => p.score >= this.state.confidenceThreshold)
        .slice(0, MAX_DETECTIONS)
        .map((p, i) => {
          const [rawX, rawY, rawW, rawH] = p.bbox;
          const x = Math.max(0, Math.min(0.98, rawX / targetW));
          const y = Math.max(0, Math.min(0.98, rawY / targetH));
          const width = Math.max(0.03, Math.min(1 - x, rawW / targetW));
          const height = Math.max(0.03, Math.min(1 - y, rawH / targetH));
          const meta = COCO_RU_LABELS[p.class];
          return {
            id: `det_${p.class}_${i}`,
            label: meta ? meta.label : p.class,
            category: meta ? meta.category : 'object',
            confidence: Math.round(p.score * 100) / 100,
            bbox: { x, y, width, height },
            color: meta ? meta.color : '#22d3ee',
            source: 'yolo',
          };
        });

      const smoothed = this.smoothMatches(mapped);
      const endNow = performance.now();
      this.frameCount++;
      if (endNow - this.lastFpsTimestamp >= 1000) {
        this.state.fps = Math.round((this.frameCount * 1000) / (endNow - this.lastFpsTimestamp));
        this.frameCount = 0;
        this.lastFpsTimestamp = endNow;
      }

      this.prevObjects = smoothed;
      this.state.lastInferenceMs = Math.round(endNow - startTs);
      this.state.objects = smoothed;
      this.state.detectedCount = smoothed.length;
      this.notify();
    } catch {
      // Ignore transient frame/WebGL errors
    } finally {
      this.isProcessing = false;
    }
  }
}

export const yoloEngine = new YoloEngine();
