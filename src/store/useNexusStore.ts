import { create } from 'zustand';
import type {
  AiConnectionStatus,
  AiHudCommand,
  CameraDeviceInfo,
  ChatMessage,
  DetectedObject,
  DeviceCapabilities,
  GeminiModelInfo,
  MicrophoneDeviceInfo,
  NexusSettings,
  OcrBlock,
  SpatialCoords,
  SpatialObject3D,
  VoiceActivityState,
} from '../types/nexus';

export type ActiveDrawerTab = 'objects' | 'chat' | 'models3d' | 'settings' | 'device' | null;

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
  setXrState: (patch: Partial<Pick<NexusState, 'xrSessionActive' | 'xrMode' | 'xrStatusNote'>>) => void;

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
      sceneSummary: patch.sceneSummary,
      environmentType: patch.environmentType,
      attentionPrompt: patch.attentionPrompt ?? null,
      detectedActions: patch.detectedActions,
      gestures: patch.gestures,
      ocrBlocks: patch.ocrBlocks,
      trackedObjects: patch.trackedObjects,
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
        hudCommands: nextCmds.slice(-20),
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
      messages: [...state.messages.slice(-60), msg],
    })),

  clearMessages: () => set({ messages: [] }),
  setLiveInterim: (patch) =>
    set((state) => ({
      liveInterimInput: patch.input !== undefined ? patch.input : state.liveInterimInput,
      liveInterimOutput: patch.output !== undefined ? patch.output : state.liveInterimOutput,
    })),
  setActiveDrawer: (activeDrawer) => set({ activeDrawer }),
  setHudCollapsed: (hudCollapsed) => set({ hudCollapsed }),
}));
