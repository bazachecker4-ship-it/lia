import type {
  AiConnectionStatus,
  AiHudCommand,
  GeminiModelId,
  GeminiModelInfo,
  NexusSettings,
  SpatialCoords,
  VisionAnalysisResult,
} from '../types/nexus';

export interface LiveSessionCallbacks {
  onStatusChange?: (status: AiConnectionStatus, detail?: string) => void;
  onReady?: () => void;
  onAudioChunk?: (base64Pcm24k: string) => void;
  onInputTranscript?: (text: string) => void;
  onOutputTranscript?: (text: string) => void;
  onInterrupted?: () => void;
  onTurnComplete?: () => void;
  onCommands?: (commands: AiHudCommand[]) => void;
  onError?: (message: string, code?: string) => void;
}

export class GeminiClientEngine {
  private worker: Worker | null = null;
  private callbacks: LiveSessionCallbacks = {};
  private lastVideoSentAt = 0;
  private visionInFlight = false;
  private connectionOpen = false;
  private readyFired = false;

  setLiveCallbacks(cb: LiveSessionCallbacks) {
    this.callbacks = cb;
  }

  connectLive(opts: { voiceName: string; proactive: boolean; headphonesMode?: boolean }) {
    this.disconnectLive();
    try {
      this.worker = new Worker(new URL('../workers/nexusWorker.ts', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e: MessageEvent) => {
        const { type, status, detail, message } = e.data || {};
        if (type === 'STATUS') {
          if (status === 'connected') {
            this.connectionOpen = true;
            this.callbacks.onStatusChange?.('connected');
          } else if (status === 'connecting' || status === 'reconnecting') {
            this.connectionOpen = false;
            this.readyFired = false;
            this.callbacks.onStatusChange?.(status, detail);
          } else if (status === 'disconnected') {
            this.connectionOpen = false;
            this.readyFired = false;
            this.callbacks.onStatusChange?.('disconnected');
          } else if (status === 'error') {
            this.connectionOpen = false;
            this.readyFired = false;
            this.callbacks.onStatusChange?.('error', detail);
            this.callbacks.onError?.(detail || 'Ошибка связи с воркером');
          }
        } else if (type === 'WS_MESSAGE' && message) {
          const msg = message as {
            type?: string;
            audio?: string;
            text?: string;
            commands?: AiHudCommand[];
            message?: string;
            code?: string;
          };
          switch (msg.type) {
            case 'ready':
              this.connectionOpen = true;
              this.callbacks.onStatusChange?.('connected');
              if (!this.readyFired) {
                this.readyFired = true;
                this.callbacks.onReady?.();
              }
              break;
            case 'audio':
              if (msg.audio) this.callbacks.onAudioChunk?.(msg.audio);
              break;
            case 'input_transcript':
              if (msg.text) this.callbacks.onInputTranscript?.(msg.text);
              break;
            case 'output_transcript':
              if (msg.text) this.callbacks.onOutputTranscript?.(msg.text);
              break;
            case 'interrupted':
              this.callbacks.onInterrupted?.();
              break;
            case 'turn_complete':
              this.callbacks.onTurnComplete?.();
              break;
            case 'commands':
              if (Array.isArray(msg.commands)) this.callbacks.onCommands?.(msg.commands);
              break;
            case 'error':
              this.callbacks.onError?.(msg.message || 'Ошибка Live API', msg.code);
              break;
            case 'session_closed':
              this.callbacks.onStatusChange?.('disconnected');
              break;
          }
        }
      };

      this.worker.postMessage({
        type: 'CONNECT',
        payload: {
          voiceName: opts.voiceName,
          proactive: false,
          headphonesMode: Boolean(opts.headphonesMode),
          host: window.location.host,
          protocol: window.location.protocol,
        },
      });
    } catch (err) {
      this.callbacks.onStatusChange?.('error', err instanceof Error ? err.message : 'Не удалось запустить воркер');
    }
  }

  disconnectLive() {
    this.connectionOpen = false;
    this.readyFired = false;
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'DISCONNECT' });
        this.worker.terminate();
      } catch {
        // ignore
      }
      this.worker = null;
    }
    this.callbacks.onStatusChange?.('disconnected');
  }

  isLiveOpen(): boolean {
    return this.connectionOpen;
  }

  sendLiveAudio(base64Pcm16k: string) {
    if (this.worker && this.connectionOpen) {
      this.worker.postMessage({ type: 'SEND_AUDIO', payload: { data: base64Pcm16k } });
    }
  }

  sendLiveVideoFrame(base64Jpeg: string) {
    if (!this.worker || !this.connectionOpen) return;
    const now = performance.now();
    if (now - this.lastVideoSentAt < 900) return;
    this.lastVideoSentAt = now;
    this.worker.postMessage({ type: 'SEND_VIDEO', payload: { data: base64Jpeg } });
  }

  sendLiveText(text: string) {
    if (this.worker && this.connectionOpen) {
      this.worker.postMessage({ type: 'SEND_TEXT', payload: { text } });
    }
  }

  sendLiveContextUpdate(systemInstruction: string) {
    if (this.worker && this.connectionOpen) {
      this.worker.postMessage({ type: 'CONTEXT_UPDATE', payload: { systemInstruction } });
    }
  }

  sendLiveConfig(cfg: { headphonesMode: boolean }) {
    if (this.worker) {
      this.worker.postMessage({ type: 'SET_CONFIG', payload: cfg });
    }
  }

  async fetchHealth(): Promise<{
    apiKeyConfigured: boolean;
    models: GeminiModelInfo[];
    settings: NexusSettings;
  }> {
    const res = await fetch('/api/health');
    if (!res.ok) throw new Error('Сервер недоступен');
    return res.json();
  }

  async saveSettings(patch: Partial<NexusSettings>): Promise<NexusSettings> {
    const res = await fetch('/api/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    if (!res.ok) throw new Error('Не удалось сохранить настройки');
    const data = (await res.json()) as { settings: NexusSettings };
    return data.settings;
  }

  isVisionBusy(): boolean {
    return this.visionInFlight;
  }

  async analyzeFrame(params: {
    imageBase64: string;
    model: GeminiModelId;
    trackedObjectsSummary?: string;
    spatialSummary?: string;
    loadedModelsSummary?: string;
    recentChatSummary?: string;
  }): Promise<VisionAnalysisResult | null> {
    if (this.visionInFlight) return null;
    this.visionInFlight = true;
    try {
      const res = await fetch('/api/gemini/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(params),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || `Ошибка анализа кадра (${res.status})`);
      }
      return data as VisionAnalysisResult;
    } finally {
      this.visionInFlight = false;
    }
  }

  async sendChat(params: {
    message: string;
    model: GeminiModelId;
    imageBase64?: string;
    audioBase64?: string;
    audioMimeType?: string;
    history?: Array<{ role: 'user' | 'assistant'; text: string }>;
    trackedObjects?: Array<{ id: string; label: string; confidence: number; description: string; bbox: unknown }>;
    spatialCoords?: SpatialCoords;
    loadedModels?: Array<{ id: string; name: string; format: string; placementMode: string }>;
  }): Promise<{
    text: string;
    transcript?: string;
    commands: AiHudCommand[];
    modelUsed: string;
  }> {
    const res = await fetch('/api/gemini/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Ошибка диалога с Gemini (${res.status})`);
    }
    return data;
  }

  async synthesizeSpeech(text: string, voiceName: string): Promise<{ audioBase64: string; mimeType: string }> {
    const res = await fetch('/api/gemini/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text, voiceName }),
    });
    const data = await res.json();
    if (!res.ok) {
      throw new Error(data.error || `Ошибка синтеза речи (${res.status})`);
    }
    return data;
  }
}
