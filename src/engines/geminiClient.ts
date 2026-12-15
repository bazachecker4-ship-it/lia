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
  private ws: WebSocket | null = null;
  private shouldBeConnected = false;
  private reconnectAttempts = 0;
  private reconnectTimer: number | null = null;
  private callbacks: LiveSessionCallbacks = {};
  private lastVideoSentAt = 0;
  private visionInFlight = false;
  private voiceName = 'Zephyr';
  private proactive = true;

  setLiveCallbacks(cb: LiveSessionCallbacks) {
    this.callbacks = cb;
  }

  connectLive(opts: { voiceName: string; proactive: boolean }) {
    this.voiceName = opts.voiceName;
    this.proactive = opts.proactive;
    this.shouldBeConnected = true;
    this.reconnectAttempts = 0;
    this.openSocket();
  }

  private openSocket() {
    if (!this.shouldBeConnected) return;
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws/live?voice=${encodeURIComponent(this.voiceName)}&proactive=${this.proactive}`;

    this.callbacks.onStatusChange?.(this.reconnectAttempts > 0 ? 'reconnecting' : 'connecting');

    try {
      const ws = new WebSocket(url);
      this.ws = ws;

      ws.onopen = () => {
        this.reconnectAttempts = 0;
        this.callbacks.onStatusChange?.('connecting');
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data) as {
            type?: string;
            audio?: string;
            text?: string;
            commands?: AiHudCommand[];
            message?: string;
            code?: string;
          };

          switch (msg.type) {
            case 'ready':
              this.callbacks.onStatusChange?.('connected');
              this.callbacks.onReady?.();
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
              this.callbacks.onStatusChange?.('error', msg.message);
              this.callbacks.onError?.(msg.message || 'Ошибка Gemini Live API', msg.code);
              if (msg.code === 'API_KEY_MISSING' || msg.code === 'API_KEY_INVALID') {
                this.shouldBeConnected = false;
              }
              break;
            case 'session_closed':
              if (this.shouldBeConnected) {
                this.scheduleReconnect();
              } else {
                this.callbacks.onStatusChange?.('disconnected');
              }
              break;
          }
        } catch {
          // ignore malformed messages
        }
      };

      ws.onerror = () => {
        this.callbacks.onStatusChange?.('error', 'Ошибка WebSocket-соединения с сервером.');
      };

      ws.onclose = () => {
        this.ws = null;
        if (this.shouldBeConnected) {
          this.scheduleReconnect();
        } else {
          this.callbacks.onStatusChange?.('disconnected');
        }
      };
    } catch (err) {
      this.callbacks.onStatusChange?.('error', err instanceof Error ? err.message : 'WebSocket error');
      this.scheduleReconnect();
    }
  }

  private scheduleReconnect() {
    if (!this.shouldBeConnected || this.reconnectTimer !== null) return;
    const delay = Math.min(10000, 1000 * Math.pow(1.6, this.reconnectAttempts));
    this.reconnectAttempts++;
    this.callbacks.onStatusChange?.('reconnecting', `Переподключение (попытка ${this.reconnectAttempts})...`);
    this.reconnectTimer = window.setTimeout(() => {
      this.reconnectTimer = null;
      this.openSocket();
    }, delay);
  }

  disconnectLive() {
    this.shouldBeConnected = false;
    if (this.reconnectTimer !== null) {
      window.clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      try {
        this.ws.close();
      } catch {
        // ignore
      }
      this.ws = null;
    }
    this.callbacks.onStatusChange?.('disconnected');
  }

  isLiveOpen(): boolean {
    return Boolean(this.ws && this.ws.readyState === WebSocket.OPEN);
  }

  sendLiveAudio(base64Pcm16k: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'audio', data: base64Pcm16k }));
    }
  }

  /**
   * Throttled to <= 1 FPS per Live API guidelines.
   */
  sendLiveVideoFrame(base64Jpeg: string) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const now = performance.now();
    if (now - this.lastVideoSentAt < 1050) return;
    this.lastVideoSentAt = now;
    this.ws.send(JSON.stringify({ type: 'video', data: base64Jpeg }));
  }

  sendLiveText(text: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'text', text }));
    }
  }

  sendLiveContextUpdate(systemInstruction: string) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'context_update', systemInstruction }));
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
