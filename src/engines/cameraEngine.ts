import type { CameraDeviceInfo, NexusSettings } from '../types/nexus';

const RESOLUTION_MAP: Record<NexusSettings['cameraResolution'], { width: number; height: number }> = {
  '480p': { width: 854, height: 480 },
  '720p': { width: 1280, height: 720 },
  '1080p': { width: 1920, height: 1080 },
};

export function mapMediaErrorToRussian(err: unknown): string {
  const name = err instanceof DOMException ? err.name : (err as { name?: string })?.name || '';
  switch (name) {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Доступ к камере или микрофону отклонён пользователем. Разрешите доступ в настройках браузера.';
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'Камера или микрофон не обнаружены. Подключите устройство и повторите попытку.';
    case 'NotReadableError':
    case 'TrackStartError':
      return 'Устройство уже используется другим приложением или недоступно на уровне системы.';
    case 'OverconstrainedError':
      return 'Выбранное разрешение или частота кадров не поддерживается камерой. Попробуйте 720p / 30 FPS.';
    case 'SecurityError':
      return 'Доступ к медиаустройствам заблокирован политикой безопасности (требуется HTTPS).';
    default:
      return err instanceof Error ? err.message : 'Не удалось подключиться к камере.';
  }
}

export class CameraEngine {
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement;
  private captureCtx: CanvasRenderingContext2D | null;
  private deltaCanvas: HTMLCanvasElement;
  private deltaCtx: CanvasRenderingContext2D | null;
  private prevSampleData: Uint8ClampedArray | null = null;

  constructor() {
    this.captureCanvas = document.createElement('canvas');
    this.captureCtx = this.captureCanvas.getContext('2d', { willReadFrequently: false });
    this.deltaCanvas = document.createElement('canvas');
    this.deltaCanvas.width = 48;
    this.deltaCanvas.height = 27;
    this.deltaCtx = this.deltaCanvas.getContext('2d', { willReadFrequently: true });
  }

  attachVideoElement(el: HTMLVideoElement | null) {
    this.videoEl = el;
    if (el && this.stream) {
      el.srcObject = this.stream;
      el.play().catch(() => {
        // autoplay handled via muted + playsInline
      });
    }
  }

  async listCameras(): Promise<CameraDeviceInfo[]> {
    if (!navigator.mediaDevices?.enumerateDevices) return [];
    const devices = await navigator.mediaDevices.enumerateDevices();
    const videoInputs = devices.filter((d) => d.kind === 'videoinput');
    return videoInputs.map((d, idx) => {
      const label = d.label || `Камера ${idx + 1}`;
      const lower = label.toLowerCase();
      let facingMode: CameraDeviceInfo['facingMode'] = 'unknown';
      if (/front|user|facetime|передн|фронт/.test(lower)) facingMode = 'user';
      else if (/back|rear|environment|задн|основн/.test(lower)) facingMode = 'environment';
      const isExternal = /usb|external|logitech|elgato|capture|webcam|hdmi/.test(lower);
      return {
        deviceId: d.deviceId,
        label,
        facingMode,
        isExternal,
      };
    });
  }

  async start(options: {
    deviceId?: string;
    facingMode?: 'user' | 'environment';
    resolution: NexusSettings['cameraResolution'];
    fps: NexusSettings['cameraFps'];
  }): Promise<{ stream: MediaStream; width: number; height: number; activeDeviceId?: string }> {
    this.stop();

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Браузер не поддерживает getUserMedia для видеопотока.');
    }

    const res = RESOLUTION_MAP[options.resolution] ?? RESOLUTION_MAP['720p'];
    const videoConstraints: MediaTrackConstraints = {
      width: { ideal: res.width },
      height: { ideal: res.height },
      frameRate: { ideal: options.fps, max: 60 },
    };

    if (options.deviceId) {
      videoConstraints.deviceId = { exact: options.deviceId };
    } else if (options.facingMode) {
      videoConstraints.facingMode = { ideal: options.facingMode };
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
    } catch (err) {
      // Fallback without exact constraints if OverconstrainedError
      if (err instanceof DOMException && err.name === 'OverconstrainedError') {
        stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
      } else {
        throw new Error(mapMediaErrorToRussian(err));
      }
    }

    this.stream = stream;
    if (this.videoEl) {
      this.videoEl.srcObject = stream;
      await this.videoEl.play().catch(() => {});
    }

    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() ?? {};
    return {
      stream,
      width: settings.width || res.width,
      height: settings.height || res.height,
      activeDeviceId: settings.deviceId,
    };
  }

  stop() {
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      this.videoEl.srcObject = null;
    }
    this.prevSampleData = null;
  }

  isActive(): boolean {
    return Boolean(this.stream && this.stream.getVideoTracks().some((t) => t.readyState === 'live'));
  }

  getActualResolution(): { width: number; height: number } {
    if (this.videoEl && this.videoEl.videoWidth > 0) {
      return { width: this.videoEl.videoWidth, height: this.videoEl.videoHeight };
    }
    const track = this.stream?.getVideoTracks()[0];
    const s = track?.getSettings?.();
    return { width: s?.width || 0, height: s?.height || 0 };
  }

  /**
   * Computes normalized frame change delta [0..1] to avoid sending identical static frames.
   */
  computeSceneDelta(): number {
    if (!this.videoEl || this.videoEl.readyState < 2 || !this.deltaCtx) return 1;
    this.deltaCtx.drawImage(this.videoEl, 0, 0, 48, 27);
    const data = this.deltaCtx.getImageData(0, 0, 48, 27).data;
    if (!this.prevSampleData) {
      this.prevSampleData = new Uint8ClampedArray(data);
      return 1;
    }
    let diffSum = 0;
    const len = data.length;
    for (let i = 0; i < len; i += 4) {
      diffSum +=
        Math.abs(data[i] - this.prevSampleData[i]) +
        Math.abs(data[i + 1] - this.prevSampleData[i + 1]) +
        Math.abs(data[i + 2] - this.prevSampleData[i + 2]);
    }
    this.prevSampleData.set(data);
    const avgDiff = diffSum / ((len / 4) * 3 * 255);
    return avgDiff;
  }

  captureFrameBase64(maxWidth = 384, quality = 0.65): string | null {
    if (!this.videoEl || this.videoEl.readyState < 2 || !this.captureCtx) return null;
    const vw = this.videoEl.videoWidth;
    const vh = this.videoEl.videoHeight;
    if (!vw || !vh) return null;

    const scale = Math.min(1, maxWidth / vw);
    const targetW = Math.max(160, Math.round(vw * scale));
    const targetH = Math.max(90, Math.round(vh * scale));

    if (this.captureCanvas.width !== targetW || this.captureCanvas.height !== targetH) {
      this.captureCanvas.width = targetW;
      this.captureCanvas.height = targetH;
    }

    this.captureCtx.drawImage(this.videoEl, 0, 0, targetW, targetH);
    const dataUrl = this.captureCanvas.toDataURL('image/jpeg', quality);
    const commaIdx = dataUrl.indexOf(',');
    return commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : null;
  }
}
