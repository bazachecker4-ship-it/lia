export type GeminiModelId =
  | 'gemini-4-hydrogen'
  | 'gemini-3.5-flash-lite'
  | 'gemini-4-live'
  | 'gemini-4-neon';

export interface GeminiModelInfo {
  id: GeminiModelId;
  label: string;
  description: string;
  capabilities: {
    vision: boolean;
    liveAudioVideo: boolean;
    reasoning: boolean;
    structuredCommands: boolean;
  };
  latencyProfile: 'ultra-low' | 'balanced' | 'deep';
  requiresPaidKey?: boolean;
}

export interface NormalizedBBox {
  x: number; // 0..1 left
  y: number; // 0..1 top
  width: number; // 0..1
  height: number; // 0..1
}

export interface NormalizedPoint {
  x: number; // 0..1
  y: number; // 0..1
}

export interface ObjectObservationEntry {
  timestamp: number;
  note: string;
  confidence: number;
}

export interface DetectedObject {
  id: string;
  label: string;
  category: string;
  confidence: number;
  bbox: NormalizedBBox;
  center: NormalizedPoint;
  description: string;
  ocrText?: string;
  suggested3dModel?: string;
  firstSeenAt: number;
  lastSeenAt: number;
  observationCount: number;
  history: ObjectObservationEntry[];
  velocity?: { dx: number; dy: number };
  isHighlighted?: boolean;
}

export interface OcrBlock {
  text: string;
  bbox: NormalizedBBox;
  confidence: number;
}

export type AiHudActionType =
  | 'highlight_object'
  | 'show_label'
  | 'show_information_panel'
  | 'place_3d_model'
  | 'show_arrow'
  | 'draw_path'
  | 'show_measurement'
  | 'create_annotation'
  | 'remove_overlay'
  | 'focus_camera'
  | 'explain_object';

export interface AiHudCommand {
  id: string;
  action: AiHudActionType;
  target?: string;
  label?: string;
  title?: string;
  description?: string;
  body?: string;
  explanation?: string;
  usage?: string;
  safetyNote?: string;
  confidence?: number;
  overlay?: boolean;
  color?: string;
  bbox?: NormalizedBBox;
  position?: { x: number; y: number; z?: number };
  from?: NormalizedPoint;
  to?: NormalizedPoint;
  points?: NormalizedPoint[];
  valueText?: string;
  text?: string;
  modelId?: string;
  scale?: number;
  reason?: string;
  specs?: Array<{ key: string; value: string }>;
  clearAll?: boolean;
  createdAt: number;
}

export interface VisionAnalysisResult {
  timestamp: number;
  model: string;
  sceneSummary: string;
  environmentType: string;
  detectedActions: string[];
  gestures: string[];
  ocrBlocks: OcrBlock[];
  objects: DetectedObject[];
  attentionPrompt?: string;
  commands: AiHudCommand[];
  latencyMs: number;
}

export interface SpatialCoords {
  x: number;
  y: number;
  z: number;
  headingDeg: number;
  pitchDeg: number;
  trackingState: 'xr-6dof' | 'orientation-3dof' | 'screen-2d';
}

export type ModelFormat3D = 'glb' | 'gltf' | 'obj' | 'fbx' | 'usdz';

export type PlacementMode3D = 'screen_overlay' | 'spatial_xr';

export interface SpatialObject3D {
  id: string;
  name: string;
  format: ModelFormat3D | 'procedural';
  sourceType: 'uploaded' | 'builtin';
  proceduralPreset?: 'electric_motor' | 'planetary_gear' | 'sensor_array' | 'spatial_frame';
  placementMode: PlacementMode3D;
  position: [number, number, number];
  rotation: [number, number, number];
  scale: number;
  opacity: number;
  visible: boolean;
  layer: string;
  anchored: boolean;
  screenAnchor?: NormalizedPoint;
  linkedObjectId?: string;
  fileSizeBytes?: number;
  createdAt: number;
}

export interface DeviceCapabilities {
  platform: 'windows' | 'macos' | 'linux' | 'android' | 'ios' | 'pico' | 'unknown';
  userAgentSummary: string;
  isPicoBrowser: boolean;
  hasWebXR: boolean;
  supportsImmersiveVR: boolean;
  supportsImmersiveAR: boolean;
  supportsHitTest: boolean;
  supportsAnchors: boolean;
  supportsHandTracking: boolean;
  hasWebGL2: boolean;
  isSoftwareWebGL: boolean;
  hasWebGPU: boolean;
  hasCameraAPI: boolean;
  hasMicrophoneAPI: boolean;
  recommendedPicoMode: 'xr_passthrough' | 'browser_camera' | 'compatible_fallback';
  limitations: string[];
}

export interface CameraDeviceInfo {
  deviceId: string;
  label: string;
  facingMode?: 'user' | 'environment' | 'unknown';
  isExternal?: boolean;
}

export interface MicrophoneDeviceInfo {
  deviceId: string;
  label: string;
}

export type AiConnectionStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export type VoiceActivityState =
  | 'idle'
  | 'listening'
  | 'user_speaking'
  | 'thinking'
  | 'ai_speaking';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'system';
  text: string;
  timestamp: number;
  model?: string;
  source?: 'voice-live' | 'voice-fallback' | 'text' | 'vision-proactive';
  commands?: AiHudCommand[];
}

export interface NexusSettings {
  selectedModel: GeminiModelId;
  analysisIntervalMs: number;
  analysisResolution: 384 | 512 | 768;
  cameraResolution: '720p' | '1080p' | '480p';
  cameraFps: 15 | 30 | 60;
  micSensitivity: number; // 0.5..3.0
  noiseSuppression: boolean;
  echoCancellation: boolean;
  vadThreshold: number; // 0.01..0.2
  continuousListening: boolean;
  liveModeEnabled: boolean;
  proactiveVision: boolean;
  voiceName: string;
  autoSpeakFallback: boolean;
}
