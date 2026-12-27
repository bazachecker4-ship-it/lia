import { create } from 'zustand';
import type {
  AiConnectionStatus,
  AiHudCommand,
  CameraDeviceInfo,
  ChatMessage,
  DetectedObject,
  DeviceCapabilities,
  GeminiModelInfo,
  MemoryState,
  MicrophoneDeviceInfo,
  NexusSettings,
  OcrBlock,
  ParallelThreadMetrics,
  SpatialCoords,
  SpatialObject3D,
  VoiceActivityState,
  VoiceBiometricsState,
  YoloState,
} from '../types/nexus';

export type ActiveDrawerTab = 'objects' | 'chat' | 'models3d' | 'settings' | 'device' | 'memory' | null;

export interface NexusState {
  apiKeyConfigured: boolean;
  modelsCatalog: GeminiModelInfo[];
  capabilities: DeviceCapabilities | null;
  settings: NexusSettings;

  // Hardware devices
  cameras: CameraDeviceInfo[];
  microphones: MicrophoneDeviceInfo[];
  selectedCameraId: string;
  selectedMicId: string;
  cameraActive: boolean;
  cameraStarting: boolean;
  cameraError: string | null;
  cameraActualResolution: { width: number; height: number };
  fps: number;

  micActive: boolean;
  micError: string | null;
  micLevel: number;
  voiceState: VoiceActivityState;

  // AI & Vision
  aiActive: boolean;
  connectionStatus: AiConnectionStatus;
  aiError: string | null;
  lastVisionLatencyMs: number | null;
  voiceLatencyMs: number | null;
  sceneSummary: string;
  environmentType: string;
  attentionPrompt: string | null;
  detectedActions: string[];
  gestures: string[];
  ocrBlocks: OcrBlock[];
  trackedObjects: DetectedObject[];
  selectedObjectId: string | null;

  // HUD & Spatial
  hudCommands: AiHudCommand[];
  infoPanel: { title: string; body: string; specs?: Array<{ key: string; value: string }> } | null;
  spatialCoords: SpatialCoords;
  xrSessionActive: boolean;
  xrMode: 'none' | 'immersive-ar' | 'immersive-vr';
  xrStatusNote: string | null;

  // 3D Objects
  objects3D: SpatialObject3D[];
  selected3DId: string | null;

  // Chat
  messages: ChatMessage[];
  liveInterimInput: string;
  liveInterimOutput: string;

  // Parallel Thread Engines
  yoloState: YoloState;
  voiceBiometrics: VoiceBiometricsState;
  memoryState: MemoryState;
  parallelMetrics: ParallelThreadMetrics;

  // Adaptive quality runtime status
  adaptiveQuality: { active: boolean; resolution: number; intervalMs: number; degraded: boolean };

  // UI
  activeDrawer: ActiveDrawerTab;
  hudCollapsed: boolean;

  // Actions
  setApiKeyConfigured: (v: boolean) => void;
  setModelsCatalog: (models: GeminiModelInfo[]) => void;
  setCapabilities: (cap: DeviceCapabilities) => void;
  updateSettings: (patch: Partial<NexusSettings>) => void;
  setCameras: (cams: CameraDeviceInfo[]) => void;
  setMicrophones: (mics: MicrophoneDeviceInfo[]) => void;
  setSelectedCameraId: (id: string) => void;
  setSelectedMicId: (id: string) => void;
  setCameraState: (patch: Partial<Pick<NexusState, 'cameraActive' | 'cameraStarting' | 'cameraError' | 'cameraActualResolution'>>) => void;
  setFps: (fps: number) => void;
  setMicState: (patch: Partial<Pick<NexusState, 'micActive' | 'micError' | 'micLevel' | 'voiceState'>>) => void;
  setAiState: (patch: Partial<Pick<NexusState, 'aiActive' | 'connectionStatus' | 'aiError'>>) => void;
  setVisionResults: (patch: {
    sceneSummary: string;
    environmentType: string;
    attentionPrompt?: string;
    detectedActions: string[];
    gestures: string[];
    ocrBlocks: OcrBlock[];
    trackedObjects: DetectedObject[];
    latencyMs: number;
  }) => void;
  setSelectedObjectId: (id: string | null) => void;
  applyHudCommands: (commands: AiHudCommand[]) => void;
  removeHudCommand: (id: string) => void;
  clearHudCommands: () => void;
  setInfoPanel: (panel: NexusState['infoPanel']) => void;
  setSpatialCoords: (coords: SpatialCoords) => void;
  setVoiceLatency: (ms: number | null) => void;
  setXrState: (patch: Partial<Pick<NexusState, 'xrSessionActive' | 'xrMode' | 'xrStatusNote'>>) => void;

  setYoloState: (state: YoloState) => void;
  setVoiceBiometrics: (state: VoiceBiometricsState) => void;
  setMemoryState: (state: MemoryState) => void;
  setParallelMetrics: (metrics: Partial<ParallelThreadMetrics>) => void;
  setAdaptiveQuality: (patch: NexusState['adaptiveQuality']) => void;

  add3DObject: (obj: SpatialObject3D) => void;
  update3DObject: (id: string, patch: Partial<SpatialObject3D>) => void;
  remove3DObject: (id: string) => void;
  setSelected3DId: (id: string | null) => void;

  addMessage: (msg: ChatMessage) => void;
  clearMessages: () => void;
  setLiveInterim: (patch: { input?: string; output?: string }) => void;
  setActiveDrawer: (tab: ActiveDrawerTab) => void;
  setHudCollapsed: (collapsed: boolean) => void;
}

export const useNexusStore = create<NexusState>((set) => ({
  apiKeyConfigured: true,
  modelsCatalog: [],
  capabilities: null,
  settings: {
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
  },

  yoloState: {
    enabled: true,
    model: 'yolo-v8-fast',
    fps: 0,
    confidenceThreshold: 0.7,
    lastInferenceMs: 0,
    detectedCount: 0,
    objects: [],
  },

  voiceBiometrics: {
    currentPitchHz: 0,
    matchPercentage: 0,
    verifiedSpeaker: null,
    isIdentified: false,
    isEnrolling: false,
    enrollmentProgress: 0,
    profiles: [],
  },

  memoryState: {
    userName: 'Оператор',
    userRole: 'Авторизованный пользователь',
    entries: [],
    autoLearnEnabled: true,
  },

  parallelMetrics: {
    liveWs: { status: 'disconnected', fps: 0, latencyMs: 0 },
    yolo: { active: true, fps: 0, latencyMs: 0 },
    voiceBiometrics: { active: true, currentPitch: 0, matchPercent: 0, speaker: null },
    spatialXr: { active: true, fps: 60 },
  },

  cameras: [],
  microphones: [],
  selectedCameraId: '',
  selectedMicId: '',
  cameraActive: false,
  cameraStarting: false,
  cameraError: null,
  cameraActualResolution: { width: 0, height: 0 },
  fps: 0,

  micActive: false,
  micError: null,
  micLevel: 0,
  voiceState: 'idle',

  aiActive: false,
  connectionStatus: 'disconnected',
  aiError: null,
  lastVisionLatencyMs: null,
  voiceLatencyMs: null,
  sceneSummary: 'Ожидание запуска видеопотока и AI-анализа',
  environmentType: 'Не определено',
  attentionPrompt: null,
  detectedActions: [],
  gestures: [],
  ocrBlocks: [],
  trackedObjects: [],
  selectedObjectId: null,

  hudCommands: [],
  infoPanel: null,
  spatialCoords: {
    x: 0,
    y: 0,
    z: 0,
    headingDeg: 0,
    pitchDeg: 0,
    trackingState: 'screen-2d',
  },
  xrSessionActive: false,
  xrMode: 'none',
  xrStatusNote: null,

  objects3D: [],
  selected3DId: null,

  messages: [],
  liveInterimInput: '',
  liveInterimOutput: '',

  adaptiveQuality: { active: true, resolution: 384, intervalMs: 2500, degraded: false },

  activeDrawer: null,
  hudCollapsed: false,

  setApiKeyConfigured: (apiKeyConfigured) => set({ apiKeyConfigured }),
  setModelsCatalog: (modelsCatalog) => set({ modelsCatalog }),
  setCapabilities: (capabilities) => set({ capabilities }),
  updateSettings: (patch) =>
    set((state) => ({ settings: { ...state.settings, ...patch } })),
  setCameras: (cameras) => set({ cameras }),
  setMicrophones: (microphones) => set({ microphones }),
  setSelectedCameraId: (selectedCameraId) => set({ selectedCameraId }),
  setSelectedMicId: (selectedMicId) => set({ selectedMicId }),
  setCameraState: (patch) => set(patch),
  setFps: (fps) => set({ fps }),
  setMicState: (patch) => set(patch),
  setAiState: (patch) => set(patch),
  setVisionResults: (patch) =>
    set({
      sceneSummary: patch.sceneSummary.slice(0, 300),
      environmentType: patch.environmentType.slice(0, 60),
      attentionPrompt: patch.attentionPrompt ? patch.attentionPrompt.slice(0, 180) : null,
      detectedActions: patch.detectedActions.slice(0, 6),
      gestures: patch.gestures.slice(0, 6),
      ocrBlocks: patch.ocrBlocks.slice(0, 6),
      trackedObjects: patch.trackedObjects.slice(0, 8),
      lastVisionLatencyMs: patch.latencyMs,
    }),
  setSelectedObjectId: (selectedObjectId) => set({ selectedObjectId }),

  applyHudCommands: (incoming) =>
    set((state) => {
      let nextCmds = [...state.hudCommands];
      let nextInfo = state.infoPanel;

      for (const cmd of incoming) {
        if (cmd.action === 'remove_overlay') {
          if (cmd.clearAll) {
            nextCmds = [];
            nextInfo = null;
          } else if (cmd.target) {
            nextCmds = nextCmds.filter((c) => c.id !== cmd.target && c.target !== cmd.target);
          }
          continue;
        }
        if (cmd.action === 'show_information_panel' || cmd.action === 'explain_object') {
          nextInfo = {
            title: cmd.title || cmd.label || cmd.target || 'Информация об объекте',
            body:
              cmd.body ||
              [cmd.explanation, cmd.usage ? `Применение: ${cmd.usage}` : '', cmd.safetyNote ? `Внимание: ${cmd.safetyNote}` : '']
                .filter(Boolean)
                .join('\n\n') ||
              cmd.description ||
              '',
            specs: cmd.specs,
          };
        }
        nextCmds.push(cmd);
      }

      return {
        hudCommands: nextCmds.slice(-8),
        infoPanel: nextInfo,
      };
    }),

  removeHudCommand: (id) =>
    set((state) => ({
      hudCommands: state.hudCommands.filter((c) => c.id !== id),
    })),

  clearHudCommands: () => set({ hudCommands: [], infoPanel: null }),
  setInfoPanel: (infoPanel) => set({ infoPanel }),
  setSpatialCoords: (spatialCoords) => set({ spatialCoords }),
  setXrState: (patch) => set(patch),

  add3DObject: (obj) =>
    set((state) => ({
      objects3D: [...state.objects3D, obj],
      selected3DId: obj.id,
    })),

  update3DObject: (id, patch) =>
    set((state) => ({
      objects3D: state.objects3D.map((o) => (o.id === id ? { ...o, ...patch } : o)),
    })),

  remove3DObject: (id) =>
    set((state) => ({
      objects3D: state.objects3D.filter((o) => o.id !== id),
      selected3DId: state.selected3DId === id ? null : state.selected3DId,
    })),

  setSelected3DId: (selected3DId) => set({ selected3DId }),

  addMessage: (msg) =>
    set((state) => ({
      messages: [...state.messages.slice(-19), msg],
    })),

  clearMessages: () => set({ messages: [] }),
  setLiveInterim: (patch) =>
    set((state) => ({
      liveInterimInput: patch.input !== undefined ? patch.input : state.liveInterimInput,
      liveInterimOutput: patch.output !== undefined ? patch.output : state.liveInterimOutput,
    })),
  setVoiceLatency: (voiceLatencyMs) => set({ voiceLatencyMs }),
  setYoloState: (yoloState) => set({ yoloState }),
  setVoiceBiometrics: (voiceBiometrics) => set({ voiceBiometrics }),
  setMemoryState: (memoryState) => set({ memoryState }),
  setParallelMetrics: (patch) =>
    set((state) => ({
      parallelMetrics: {
        ...state.parallelMetrics,
        ...patch,
      },
    })),
  setAdaptiveQuality: (adaptiveQuality) => set({ adaptiveQuality }),
  setActiveDrawer: (activeDrawer) => set({ activeDrawer }),
  setHudCollapsed: (hudCollapsed) => set({ hudCollapsed }),
}));
