import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertCircle, Camera, Glasses, Sparkles } from 'lucide-react';
import { BottomControlDock } from './components/BottomControlDock';
import { HudOverlay } from './components/HudOverlay';
import { CardboardStereoView } from './components/CardboardStereoView';
import { TopHudBar } from './components/TopHudBar';
import { WorkspaceDrawer } from './components/WorkspaceDrawer';
import { AudioEngine } from './engines/audioEngine';
import { CameraEngine } from './engines/cameraEngine';
import { probeDeviceCapabilities } from './engines/deviceCompatibility';
import { GeminiClientEngine } from './engines/geminiClient';
import { memoryEngine } from './engines/memoryEngine';
import { ObjectTrackingEngine } from './engines/objectTracker';
import { SpatialEngine } from './engines/spatialEngine';
import { voiceBiometricsEngine } from './engines/voiceBiometricsEngine';
import { yoloEngine } from './engines/yoloEngine';
import { useNexusStore } from './store/useNexusStore';
import type {
  AiHudCommand,
  DetectedObject,
  NexusSettings,
  SpatialObject3D,
} from './types/nexus';

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const res = typeof reader.result === 'string' ? reader.result : '';
      const idx = res.indexOf(',');
      resolve(idx >= 0 ? res.slice(idx + 1) : res);
    };
    reader.onerror = () => reject(new Error('Ошибка чтения аудиофрагмента'));
    reader.readAsDataURL(blob);
  });
}

function resolveProceduralPreset(rawId?: string): NonNullable<SpatialObject3D['proceduralPreset']> {
  const s = (rawId || '').toLowerCase();
  if (s.includes('gear') || s.includes('редуктор') || s.includes('шестер')) return 'planetary_gear';
  if (s.includes('sensor') || s.includes('камер') || s.includes('датчик') || s.includes('опти')) return 'sensor_array';
  if (s.includes('frame') || s.includes('маркер') || s.includes('рамк')) return 'spatial_frame';
  return 'electric_motor';
}

const STOP_PHRASES = ['стой', 'стоп', 'хватит', 'прекрати', 'достаточно', 'вати', 'сто', 'stop', 'enough', 'wait'];
function isStopPhrase(text: string): boolean {
  if (!text) return false;
  const lower = text.toLowerCase();
  return STOP_PHRASES.some((p) => lower.includes(p));
}

export default function App() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasMountRef = useRef<HTMLDivElement | null>(null);

  // Singleton engine instances
  const cameraEngineRef = useRef<CameraEngine | null>(null);
  const audioEngineRef = useRef<AudioEngine | null>(null);
  const geminiEngineRef = useRef<GeminiClientEngine | null>(null);
  const trackerRef = useRef<ObjectTrackingEngine | null>(null);
  const spatialEngineRef = useRef<SpatialEngine | null>(null);

  if (!cameraEngineRef.current) cameraEngineRef.current = new CameraEngine();
  if (!audioEngineRef.current) audioEngineRef.current = new AudioEngine();
  if (!geminiEngineRef.current) geminiEngineRef.current = new GeminiClientEngine();
  if (!trackerRef.current) trackerRef.current = new ObjectTrackingEngine();
  if (!spatialEngineRef.current) spatialEngineRef.current = new SpatialEngine();

  const lastScanAtRef = useRef<number>(0);
  const ewmaLatencyRef = useRef<number>(900);
  const adaptedDegradedRef = useRef<boolean>(false);
  const interimInputAccRef = useRef<string>('');
  const interimOutputAccRef = useRef<string>('');
  const speechStartTimestampRef = useRef<number>(0);
  const facingModeRef = useRef<'environment' | 'user'>('environment');
  const [standbyDismissed, setStandbyDismissed] = useState(false);
  const [stereoMode, setStereoMode] = useState(false);
  const [modelBoot, setModelBoot] = useState({ progress: 0, label: 'Подготовка локального AI' });
  const [modelBootDone, setModelBootDone] = useState(false);

  const {
    cameraActive,
    aiActive,
    objects3D,
    cameraError,
    micError,
    aiError,
    xrStatusNote,
    xrSessionActive,
    capabilities,
    setApiKeyConfigured,
    setModelsCatalog,
    setCapabilities,
    updateSettings,
    setCameras,
    setMicrophones,
    setSelectedCameraId,
    setSelectedMicId,
    setCameraState,
    setFps,
    setMicState,
    setAiState,
    setVisionResults,
    applyHudCommands,
    clearHudCommands,
    setSpatialCoords,
    setXrState,
    add3DObject,
    update3DObject,
    remove3DObject,
    setSelected3DId,
    addMessage,
    setLiveInterim,
    setHudCollapsed,
    setVoiceLatency,
    setVoiceBiometrics,
    setMemoryState,
    setYoloState,
    setAdaptiveQuality,
  } = useNexusStore();

  const spawn3DProcedural = useCallback(
    (
      preset: NonNullable<SpatialObject3D['proceduralPreset']>,
      label: string,
      normX = 0.5,
      normY = 0.5,
      scale = 0.9
    ) => {
      const spatial = spatialEngineRef.current!;
      const worldPos = spatial.screenToWorldPoint(normX, normY, 1.9);
      const id = `m3d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const meta: SpatialObject3D = {
        id,
        name: label,
        format: 'procedural',
        sourceType: 'builtin',
        proceduralPreset: preset,
        placementMode: useNexusStore.getState().xrSessionActive ? 'spatial_xr' : 'screen_overlay',
        position: worldPos,
        rotation: [0.15, 0.35, 0],
        scale,
        opacity: 0.92,
        visible: true,
        layer: 'ai-overlays',
        anchored: false,
        screenAnchor: { x: normX, y: normY },
        createdAt: Date.now(),
      };
      spatial.addProceduralModel(meta);
      add3DObject(meta);
    },
    [add3DObject]
  );

  const executeAiCommands = useCallback(
    (commands: AiHudCommand[]) => {
      if (!commands || commands.length === 0) return;
      applyHudCommands(commands);

      for (const cmd of commands) {
        if (cmd.action === 'highlight_object' && cmd.target) {
          trackerRef.current?.highlightObject(cmd.target, true);
        } else if (cmd.action === 'place_3d_model') {
          const normX = cmd.position?.x !== undefined && cmd.position.x >= 0 && cmd.position.x <= 1 ? cmd.position.x : 0.5;
          const normY = cmd.position?.y !== undefined && cmd.position.y >= 0 && cmd.position.y <= 1 ? cmd.position.y : 0.5;
          const preset = resolveProceduralPreset(cmd.modelId || cmd.label || cmd.target);
          spawn3DProcedural(
            preset,
            cmd.label || cmd.target || '3D-модель AI',
            normX,
            normY,
            cmd.scale ?? 0.9
          );
        }
      }
    },
    [applyHudCommands, spawn3DProcedural]
  );

  const refreshDevices = useCallback(async () => {
    try {
      const [cams, mics] = await Promise.all([
        cameraEngineRef.current!.listCameras(),
        audioEngineRef.current!.listMicrophones(),
      ]);
      setCameras(cams);
      setMicrophones(mics);
    } catch {
      // ignore before permissions
    }
  }, [setCameras, setMicrophones]);

  // Initial bootstrap: health, capabilities, devices, Three.js mount, FPS meter, keyboard H
  useEffect(() => {
    const spatial = spatialEngineRef.current!;
    spatial.setCallbacks({
      onSelectObject: (id) => setSelected3DId(id),
      onObjectMoved: (id, position) => update3DObject(id, { position }),
      onSpatialCoordsUpdate: (coords) => setSpatialCoords(coords),
      onXrStateChange: (active, mode, note) => {
        setXrState({ xrSessionActive: active, xrMode: mode, xrStatusNote: note ?? null });
      },
      onContextLost: (lost) => {
        setXrState({
          xrStatusNote: lost ? 'Контекст WebGL потерян, восстановление...' : null,
        });
      },
    });

    if (canvasMountRef.current) {
      spatial.mount(canvasMountRef.current);
    }

    geminiEngineRef.current!
      .fetchHealth()
      .then((health) => {
        setApiKeyConfigured(health.apiKeyConfigured);
        setModelsCatalog(health.models);
        updateSettings(health.settings);
        yoloEngine.setEnabled(health.settings.yoloEnabled);
        yoloEngine.setModel(health.settings.yoloModel);
        yoloEngine.setConfidenceThreshold(health.settings.yoloConfidence);
        setAdaptiveQuality({
          active: health.settings.autoAdaptQuality,
          resolution: health.settings.analysisResolution,
          intervalMs: health.settings.analysisIntervalMs,
          degraded: false,
        });
      })
      .catch(() => {
        // handled when AI actions run
      });

    probeDeviceCapabilities().then((cap) => setCapabilities(cap));
    refreshDevices();

    const handleDeviceChange = () => refreshDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', handleDeviceChange);

    // Real FPS measurement loop
    let frameCount = 0;
    let lastFpsSample = performance.now();
    let rafId = 0;
    const measureFps = (now: number) => {
      frameCount++;
      if (now - lastFpsSample >= 1000) {
        setFps(Math.round((frameCount * 1000) / (now - lastFpsSample)));
        frameCount = 0;
        lastFpsSample = now;
      }
      rafId = requestAnimationFrame(measureFps);
    };
    rafId = requestAnimationFrame(measureFps);

    // Subscribe to Parallel Engines: Memory, Voice Biometrics, YOLO
    memoryEngine.syncWithServer();
    const unsubMem = memoryEngine.subscribe((mem) => setMemoryState(mem));
    const unsubBio = voiceBiometricsEngine.subscribe((bio) => setVoiceBiometrics(bio));
    const unsubYolo = yoloEngine.subscribe((yolo) => setYoloState(yolo));
    const unsubPreload = yoloEngine.subscribePreload((progress, label) => {
      setModelBoot({ progress, label });
      if (progress >= 100 || progress === 0 && label.includes('недоступна')) setModelBootDone(true);
    });
    // Load the local model after the first paint, during an idle slice. This keeps camera/UI startup responsive.
    const idleWindow = window as Window & { requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number; cancelIdleCallback?: (id: number) => void };
    let preloadIdleId: number | null = null;
    let preloadTimerId: number | null = null;
    if (idleWindow.requestIdleCallback) {
      preloadIdleId = idleWindow.requestIdleCallback(() => void yoloEngine.preload(), { timeout: 2500 });
    } else {
      preloadTimerId = window.setTimeout(() => void yoloEngine.preload(), 900);
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) {
        return;
      }
      if (e.key === 'h' || e.key === 'H' || e.key === 'р' || e.key === 'Р') {
        const cur = useNexusStore.getState().hudCollapsed;
        setHudCollapsed(!cur);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return () => {
      cancelAnimationFrame(rafId);
      if (preloadIdleId !== null) idleWindow.cancelIdleCallback?.(preloadIdleId);
      if (preloadTimerId !== null) window.clearTimeout(preloadTimerId);
      unsubMem();
      unsubBio();
      unsubYolo();
      unsubPreload();
      window.removeEventListener('keydown', onKeyDown);
      navigator.mediaDevices?.removeEventListener?.('devicechange', handleDeviceChange);
      cameraEngineRef.current?.stop();
      audioEngineRef.current?.stop();
      geminiEngineRef.current?.disconnectLive();
      spatial.dispose();
    };
  }, [
    refreshDevices,
    setApiKeyConfigured,
    setCapabilities,
    setFps,
    setMemoryState,
    setVoiceBiometrics,
    setYoloState,
    setHudCollapsed,
    setModelsCatalog,
    setSelected3DId,
    setSpatialCoords,
    setXrState,
    update3DObject,
    updateSettings,
  ]);

  // Attach video element once on mount
  useEffect(() => {
    cameraEngineRef.current?.attachVideoElement(videoRef.current);
  }, []);

  // Independent throttled YOLO detection loop (never overwrites Gemini Vision AI trackedObjects)
  useEffect(() => {
    let yoloTimerId = 0;
    let isCancelled = false;

    const tickYolo = () => {
      if (isCancelled) return;
      const state = useNexusStore.getState();
      const videoEl = videoRef.current;

      const lowCpuDevice = (navigator.hardwareConcurrency || 8) <= 4;
      const delayMs = state.settings.yoloModel === 'yolo-v8-nano' ? 180 : lowCpuDevice ? 110 : 80;
      const isSpeaking = state.voiceState === 'user_speaking' || state.voiceState === 'ai_speaking';

      if (
        !document.hidden &&
        !isSpeaking &&
        state.cameraActive &&
        state.settings.yoloEnabled &&
        videoEl &&
        videoEl.readyState >= 2
      ) {
        yoloEngine.processVideoFrame(videoEl);
      }

      yoloTimerId = window.setTimeout(tickYolo, delayMs);
    };

    yoloTimerId = window.setTimeout(tickYolo, 120);

    return () => {
      isCancelled = true;
      window.clearTimeout(yoloTimerId);
    };
  }, []);

  // Start / Stop Camera
  const startCamera = useCallback(
    async (deviceIdOverride?: string, facingOverride?: 'user' | 'environment') => {
      const state = useNexusStore.getState();
      setCameraState({ cameraStarting: true, cameraError: null });
      try {
        const camEngine = cameraEngineRef.current!;
        camEngine.attachVideoElement(videoRef.current);
        const res = await camEngine.start({
          deviceId: deviceIdOverride !== undefined ? deviceIdOverride || undefined : state.selectedCameraId || undefined,
          facingMode: facingOverride ?? facingModeRef.current,
          resolution: state.settings.cameraResolution,
          fps: state.settings.cameraFps,
        });
        setCameraState({
          cameraActive: true,
          cameraStarting: false,
          cameraError: null,
          cameraActualResolution: { width: res.width, height: res.height },
        });
        if (res.activeDeviceId) {
          setSelectedCameraId(res.activeDeviceId);
        }
        await refreshDevices();

        // Preserve Live API context when switching cameras
        if (geminiEngineRef.current?.isLiveOpen()) {
          geminiEngineRef.current.sendLiveContextUpdate(
            `Пользователь переключил камеру (${res.width}x${res.height}). Продолжай текущий диалог без потери контекста.`
          );
        }
      } catch (err) {
        setCameraState({
          cameraActive: false,
          cameraStarting: false,
          cameraError: err instanceof Error ? err.message : 'Не удалось запустить камеру.',
        });
      }
    },
    [refreshDevices, setCameraState, setSelectedCameraId]
  );

  const stopCamera = useCallback(() => {
    cameraEngineRef.current?.stop();
    yoloEngine.clearDetections();
    setCameraState({
      cameraActive: false,
      cameraStarting: false,
      cameraActualResolution: { width: 0, height: 0 },
    });
  }, [setCameraState]);

  const handleToggleCamera = useCallback(() => {
    if (useNexusStore.getState().cameraActive) {
      stopCamera();
    } else {
      startCamera();
    }
  }, [startCamera, stopCamera]);

  const handleSelectCamera = useCallback(
    async (deviceId: string) => {
      setSelectedCameraId(deviceId);
      if (useNexusStore.getState().cameraActive) {
        await startCamera(deviceId);
      }
    },
    [setSelectedCameraId, startCamera]
  );

  const handleSwitchCameraFacing = useCallback(async () => {
    const cams = useNexusStore.getState().cameras;
    const currentId = useNexusStore.getState().selectedCameraId;
    if (cams.length > 1) {
      const idx = cams.findIndex((c) => c.deviceId === currentId);
      const nextCam = cams[(idx + 1) % cams.length];
      setSelectedCameraId(nextCam.deviceId);
      await startCamera(nextCam.deviceId);
    } else {
      facingModeRef.current = facingModeRef.current === 'environment' ? 'user' : 'environment';
      await startCamera('', facingModeRef.current);
    }
  }, [setSelectedCameraId, startCamera]);

  // Fallback contextual chat helper (when Live API is disabled or for text/REST)
  const runFallbackChat = useCallback(
    async (params: { text: string; audioBlob?: Blob; audioMimeType?: string; speakResponse?: boolean }) => {
      const state = useNexusStore.getState();
      const gemini = geminiEngineRef.current!;
      const audioEngine = audioEngineRef.current!;

      setMicState({ voiceState: 'thinking' });
      setAiState({ aiError: null });

      try {
        const frameBase64 = cameraEngineRef.current?.isActive()
          ? cameraEngineRef.current.captureFrameBase64(state.settings.analysisResolution, 0.65) ?? undefined
          : undefined;

        const audioBase64 = params.audioBlob ? await blobToBase64(params.audioBlob) : undefined;

        const history = state.messages
          .filter((m) => m.role === 'user' || m.role === 'assistant')
          .slice(-10)
          .map((m) => ({ role: m.role as 'user' | 'assistant', text: m.text }));

        const result = await gemini.sendChat({
          message: params.text,
          model: state.settings.selectedModel,
          imageBase64: frameBase64,
          audioBase64,
          audioMimeType: params.audioMimeType,
          history,
          trackedObjects: state.trackedObjects.slice(0, 12).map((o) => ({
            id: o.id,
            label: o.label,
            confidence: o.confidence,
            description: o.description,
            bbox: o.bbox,
          })),
          spatialCoords: state.spatialCoords,
          loadedModels: state.objects3D.map((m) => ({
            id: m.id,
            name: m.name,
            format: m.format,
            placementMode: m.placementMode,
          })),
        });

        const userDisplayed = result.transcript || params.text;
        if (userDisplayed) {
          addMessage({
            id: `msg_u_${Date.now()}`,
            role: 'user',
            text: userDisplayed,
            timestamp: Date.now(),
            source: params.audioBlob ? 'voice-fallback' : 'text',
          });
        }

        addMessage({
          id: `msg_a_${Date.now()}`,
          role: 'assistant',
          text: result.text,
          timestamp: Date.now(),
          model: result.modelUsed,
          source: params.audioBlob ? 'voice-fallback' : 'text',
          commands: result.commands,
        });

        executeAiCommands(result.commands);

        if (params.speakResponse && state.settings.autoSpeakFallback) {
          setMicState({ voiceState: 'ai_speaking' });
          try {
            const tts = await gemini.synthesizeSpeech(result.text, state.settings.voiceName);
            await audioEngine.playWavBase64(tts.audioBase64);
          } catch {
            // TTS failure shouldn't break text display
          }
        }
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Ошибка ответа AI.';
        setAiState({ aiError: msg });
        addMessage({
          id: `msg_err_${Date.now()}`,
          role: 'system',
          text: msg,
          timestamp: Date.now(),
        });
      } finally {
        const curState = useNexusStore.getState();
        setMicState({
          voiceState: curState.micActive ? 'listening' : 'idle',
        });
      }
    },
    [addMessage, executeAiCommands, setAiState, setMicState]
  );

  // Start / Stop Microphone (concurrent with camera)
  const startMic = useCallback(
    async (deviceIdOverride?: string) => {
      const state = useNexusStore.getState();
      const audioEngine = audioEngineRef.current!;
      const gemini = geminiEngineRef.current!;

      setMicState({ micError: null });

      audioEngine.setCallbacks({
        onVolumeLevel: (level) => setMicState({ micLevel: level }),
        onSpeechStart: () => {
          speechStartTimestampRef.current = performance.now();
          setMicState({ voiceState: 'user_speaking' });
        },
        onSpeechEnd: (blob, mimeType) => {
          const cur = useNexusStore.getState();
          setMicState({ voiceState: cur.micActive ? 'listening' : 'idle' });
          if (blob && (!cur.settings.liveModeEnabled || !gemini.isLiveOpen())) {
            runFallbackChat({ text: '', audioBlob: blob, audioMimeType: mimeType, speakResponse: true });
          }
        },
        onPcmChunk: (base64Pcm16k) => {
          const cur = useNexusStore.getState();
          if (cur.aiActive && cur.settings.liveModeEnabled && cur.settings.continuousListening && gemini.isLiveOpen()) {
            gemini.sendLiveAudio(base64Pcm16k);
          }
        },
        onPlaybackStateChange: (isPlaying) => {
          const cur = useNexusStore.getState();
          if (isPlaying) {
            setMicState({ voiceState: 'ai_speaking' });
          } else if (cur.voiceState === 'ai_speaking') {
            setMicState({ voiceState: cur.micActive ? 'listening' : 'idle' });
          }
        },
      });

      try {
        await audioEngine.start({
          deviceId: deviceIdOverride !== undefined ? deviceIdOverride || undefined : state.selectedMicId || undefined,
          noiseSuppression: state.settings.noiseSuppression,
          echoCancellation: state.settings.echoCancellation,
          sensitivity: state.settings.micSensitivity,
          vadThreshold: state.settings.vadThreshold,
          recordUtterances: !state.settings.liveModeEnabled || !gemini.isLiveOpen(),
          headphonesMode: state.settings.headphonesMode,
        });
        setMicState({ micActive: true, micError: null, voiceState: 'listening' });
        await refreshDevices();
      } catch (err) {
        setMicState({
          micActive: false,
          micError: err instanceof Error ? err.message : 'Ошибка доступа к микрофону.',
          voiceState: 'idle',
        });
      }
    },
    [refreshDevices, runFallbackChat, setMicState]
  );

  const stopMic = useCallback(() => {
    audioEngineRef.current?.stop();
    setMicState({ micActive: false, micLevel: 0, voiceState: 'idle' });
  }, [setMicState]);

  const handleToggleMic = useCallback(() => {
    if (useNexusStore.getState().micActive) {
      stopMic();
    } else {
      startMic();
    }
  }, [startMic, stopMic]);

  const handleSelectMic = useCallback(
    async (deviceId: string) => {
      setSelectedMicId(deviceId);
      if (useNexusStore.getState().micActive) {
        await startMic(deviceId);
      }
    },
    [setSelectedMicId, startMic]
  );

  // Connect / Disconnect Gemini AI (Live API + Vision Loop)
  const startAi = useCallback(() => {
    const state = useNexusStore.getState();
    const gemini = geminiEngineRef.current!;
    const audioEngine = audioEngineRef.current!;

    setAiState({ aiActive: true, aiError: null });

    if (state.settings.liveModeEnabled) {
      gemini.setLiveCallbacks({
        onStatusChange: (status, detail) => {
          setAiState({
            connectionStatus: status,
            ...(status === 'error' && detail ? { aiError: detail } : {}),
          });
          audioEngine.updateConfig({
            recordUtterances: status !== 'connected',
          });
        },
        onReady: () => {
          audioEngine.updateConfig({ recordUtterances: false });
          const user = useNexusStore.getState().settings.userName || 'Оператор';
          addMessage({
            id: `msg_greet_${Date.now()}`,
            role: 'assistant',
            text: `Система NEXUS AI активирована. Приветствую, ${user}. Камера, YOLO v8 и голосовой интерфейс готовы к работе.`,
            timestamp: Date.now(),
            model: 'gemini-4-live',
            source: 'voice-live',
          });
        },
        onAudioChunk: (pcm24k) => {
          if (speechStartTimestampRef.current > 0) {
            const lat = Math.round(performance.now() - speechStartTimestampRef.current);
            setVoiceLatency(lat);
            speechStartTimestampRef.current = 0;
          }
          audioEngine.playPcm24kChunk(pcm24k);
        },
        onInputTranscript: (text) => {
          if (audioEngine.isAiPlaying() && !useNexusStore.getState().settings.headphonesMode) return;
          interimInputAccRef.current = (interimInputAccRef.current + text).slice(-1200);
          setLiveInterim({ input: interimInputAccRef.current });
          if (isStopPhrase(text) || isStopPhrase(interimInputAccRef.current)) {
            audioEngine.interruptPlayback();
            addMessage({
              id: `msg_sys_${Date.now()}`,
              role: 'system',
              text: '[Прервано пользователем по стоп-фразе]',
              timestamp: Date.now(),
            });
            interimInputAccRef.current = '';
            setLiveInterim({ input: '' });
          }
        },
        onOutputTranscript: (text) => {
          if (interimInputAccRef.current.trim()) {
            const userTxt = interimInputAccRef.current.trim();
            addMessage({
              id: `msg_lu_${Date.now()}`,
              role: 'user',
              text: userTxt,
              timestamp: Date.now(),
              source: 'voice-live',
            });
            const learned = memoryEngine.evaluateForLearning(userTxt);
            if (learned) {
              addMessage({
                id: `msg_mem_${Date.now()}`,
                role: 'system',
                text: `🧠 [ПАМЯТЬ СОХРАНЕНА]: "${learned.key}: ${learned.value}"`,
                timestamp: Date.now(),
              });
            }
            interimInputAccRef.current = '';
            setLiveInterim({ input: '' });
          }
          interimOutputAccRef.current = (interimOutputAccRef.current + text).slice(-1200);
          setLiveInterim({ output: interimOutputAccRef.current });
        },
        onTurnComplete: () => {
          if (interimInputAccRef.current.trim()) {
            const userTxt = interimInputAccRef.current.trim();
            addMessage({
              id: `msg_lu_${Date.now()}`,
              role: 'user',
              text: userTxt,
              timestamp: Date.now(),
              source: 'voice-live',
            });
            const learned = memoryEngine.evaluateForLearning(userTxt);
            if (learned) {
              addMessage({
                id: `msg_mem_${Date.now()}`,
                role: 'system',
                text: `🧠 [ПАМЯТЬ СОХРАНЕНА]: "${learned.key}: ${learned.value}"`,
                timestamp: Date.now(),
              });
            }
            interimInputAccRef.current = '';
            setLiveInterim({ input: '' });
          }
          if (interimOutputAccRef.current.trim()) {
            addMessage({
              id: `msg_la_${Date.now()}`,
              role: 'assistant',
              text: interimOutputAccRef.current.trim(),
              timestamp: Date.now(),
              model: 'gemini-4-live',
              source: 'voice-live',
            });
            interimOutputAccRef.current = '';
            setLiveInterim({ output: '' });
          }
        },
        onInterrupted: () => {
          audioEngine.interruptPlayback();
          if (interimOutputAccRef.current.trim()) {
            addMessage({
              id: `msg_li_${Date.now()}`,
              role: 'assistant',
              text: `${interimOutputAccRef.current.trim()} [прервано]`,
              timestamp: Date.now(),
              model: 'gemini-4-live',
              source: 'voice-live',
            });
            interimOutputAccRef.current = '';
            setLiveInterim({ output: '' });
          }
        },
        onCommands: (cmds) => {
          executeAiCommands(cmds);
        },
        onError: (message, code) => {
          setAiState({ aiError: message });
          // Automatically enable fallback utterance mode if Live API fails
          audioEngine.updateConfig({ recordUtterances: true });
          if (code === 'API_KEY_MISSING' || code === 'API_KEY_INVALID') {
            setApiKeyConfigured(false);
          }
        },
      });

      gemini.connectLive({
        voiceName: state.settings.voiceName,
        proactive: state.settings.proactiveVision,
        headphonesMode: state.settings.headphonesMode,
      });
    } else {
      setAiState({ connectionStatus: 'connected' });
      audioEngine.updateConfig({ recordUtterances: true });
    }
  }, [addMessage, executeAiCommands, setAiState, setApiKeyConfigured, setLiveInterim]);

  const stopAi = useCallback(() => {
    geminiEngineRef.current?.disconnectLive();
    audioEngineRef.current?.interruptPlayback();
    setAiState({ aiActive: false, connectionStatus: 'disconnected' });
  }, [setAiState]);

  const handleToggleAi = useCallback(() => {
    if (useNexusStore.getState().aiActive) {
      stopAi();
    } else {
      startAi();
    }
  }, [startAi, stopAi]);

  // Vision frame analysis loop + Live API 1 FPS video stream
  const runVisionScan = useCallback(
    async (force = false) => {
      const state = useNexusStore.getState();
      const cam = cameraEngineRef.current!;
      const gemini = geminiEngineRef.current!;
      if (!cam.isActive() || gemini.isVisionBusy()) return;

      const now = Date.now();
      const delta = cam.computeSceneDelta();
      if (!force && delta < 0.015 && now - lastScanAtRef.current < 8000) {
        return;
      }

      const effRes =
        state.settings.autoAdaptQuality && adaptedDegradedRef.current
          ? 256
          : state.settings.analysisResolution;
      const frameBase64 = cam.captureFrameBase64(effRes, adaptedDegradedRef.current ? 0.56 : 0.68);
      if (!frameBase64) return;
      lastScanAtRef.current = now;

      const trackedSummary = state.trackedObjects
        .slice(0, 8)
        .map((o) => `${o.id}: ${o.label} (${Math.round(o.confidence * 100)}%)`)
        .join('; ');
      const spatialSummary = `XYZ(${state.spatialCoords.x}, ${state.spatialCoords.y}, ${state.spatialCoords.z}) heading=${state.spatialCoords.headingDeg}° mode=${state.spatialCoords.trackingState}`;
      const modelsSummary = state.objects3D.map((m) => `${m.name} [${m.format}]`).join(', ');
      const chatSummary = state.messages
        .slice(-3)
        .map((m) => `${m.role}: ${m.text}`)
        .join(' | ');

      try {
        const res = await gemini.analyzeFrame({
          imageBase64: frameBase64,
          model: state.settings.selectedModel,
          trackedObjectsSummary: trackedSummary,
          spatialSummary,
          loadedModelsSummary: modelsSummary,
          recentChatSummary: chatSummary,
        });
        if (!res) return;

        // Auto-adapt resolution/interval smoothly based on real Vision API latency
        ewmaLatencyRef.current = ewmaLatencyRef.current * 0.65 + res.latencyMs * 0.35;
        const latestSettings = useNexusStore.getState().settings;
        if (latestSettings.autoAdaptQuality) {
          const prevDegraded = adaptedDegradedRef.current;
          if (ewmaLatencyRef.current > 2400) {
            adaptedDegradedRef.current = true;
          } else if (ewmaLatencyRef.current < 1300) {
            adaptedDegradedRef.current = false;
          }
          if (prevDegraded !== adaptedDegradedRef.current) {
            const nextRes = adaptedDegradedRef.current ? 256 : latestSettings.analysisResolution;
            const nextInterval = adaptedDegradedRef.current
              ? Math.min(6000, Math.round(latestSettings.analysisIntervalMs * 1.5))
              : latestSettings.analysisIntervalMs;
            setAdaptiveQuality({
              active: true,
              resolution: nextRes,
              intervalMs: nextInterval,
              degraded: adaptedDegradedRef.current,
            });
          }
        }

        const trackingUpdate = trackerRef.current!.update(res.objects, now);
        setVisionResults({
          sceneSummary: res.sceneSummary,
          environmentType: res.environmentType,
          attentionPrompt: res.attentionPrompt,
          detectedActions: res.detectedActions,
          gestures: res.gestures,
          ocrBlocks: res.ocrBlocks,
          trackedObjects: trackingUpdate.activeObjects,
          latencyMs: res.latencyMs,
        });
        setAiState({ aiError: null });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Ошибка анализа кадра.';
        setAiState({ aiError: msg });
      }
    },
    [setAdaptiveQuality, setAiState, setVisionResults]
  );

  useEffect(() => {
    const handleVisibilityChange = () => {
      const isHidden = document.hidden;
      spatialEngineRef.current?.setBackgroundThrottled(isHidden);
      if (!isHidden) {
        const st = useNexusStore.getState();
        if (st.aiActive && cameraEngineRef.current?.isActive()) {
          runVisionScan(true);
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    let visionTimerId = 0;
    let isCancelled = false;

    const scheduleVisionTick = () => {
      if (isCancelled) return;
      const curSettings = useNexusStore.getState().settings;
      const baseInterval = Math.max(1200, curSettings.analysisIntervalMs || 2500);
      const intervalMs =
        curSettings.autoAdaptQuality && adaptedDegradedRef.current
          ? Math.min(6000, Math.round(baseInterval * 1.5))
          : baseInterval;
      visionTimerId = window.setTimeout(() => {
        if (isCancelled) return;
        const state = useNexusStore.getState();
        if (
          !document.hidden &&
          state.aiActive &&
          cameraEngineRef.current?.isActive() &&
          state.voiceState !== 'user_speaking' &&
          state.voiceState !== 'ai_speaking'
        ) {
          runVisionScan(false);
        }
        scheduleVisionTick();
      }, intervalMs);
    };
    scheduleVisionTick();

    // Video feeder for Gemini Live API (paused during speech so audio packets have 100% bandwidth)
    const liveVideoTimer = window.setInterval(() => {
      if (document.hidden) return;
      const state = useNexusStore.getState();
      const cam = cameraEngineRef.current!;
      const gemini = geminiEngineRef.current!;
      if (state.voiceState === 'user_speaking' || state.voiceState === 'ai_speaking') return;
      if (state.aiActive && state.settings.liveModeEnabled && gemini.isLiveOpen() && cam.isActive()) {
        const effRes =
          state.settings.autoAdaptQuality && adaptedDegradedRef.current
            ? 256
            : state.settings.analysisResolution;
        const frame = cam.captureFrameBase64(effRes, adaptedDegradedRef.current ? 0.55 : 0.6);
        if (frame) gemini.sendLiveVideoFrame(frame);
      }
    }, 1200);

    return () => {
      isCancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.clearTimeout(visionTimerId);
      window.clearInterval(liveVideoTimer);
    };
  }, [runVisionScan]);

  // Unified Voice Interaction CTA (starts mic + AI if needed)
  const handleVoiceAction = useCallback(async () => {
    const state = useNexusStore.getState();
    if (!state.aiActive) startAi();
    if (state.micActive) {
      stopMic();
    } else {
      await startMic();
    }
  }, [startAi, startMic, stopMic]);

  // Text prompt handler
  const handleSendText = useCallback(
    async (text: string) => {
      const state = useNexusStore.getState();
      if (!state.aiActive) startAi();

      if (state.settings.liveModeEnabled && geminiEngineRef.current?.isLiveOpen()) {
        addMessage({
          id: `msg_tu_${Date.now()}`,
          role: 'user',
          text,
          timestamp: Date.now(),
          source: 'text',
        });
        const learned = memoryEngine.evaluateForLearning(text);
        if (learned) {
          addMessage({
            id: `msg_mem_${Date.now()}`,
            role: 'system',
            text: `🧠 [ПАМЯТЬ СОХРАНЕНА]: "${learned.key}: ${learned.value}"`,
            timestamp: Date.now(),
          });
        }
        // Send latest frame right before text in Live session
        if (cameraEngineRef.current?.isActive()) {
          const frame = cameraEngineRef.current.captureFrameBase64(state.settings.analysisResolution, 0.65);
          if (frame) geminiEngineRef.current.sendLiveVideoFrame(frame);
        }
        geminiEngineRef.current.sendLiveText(text);
      } else {
        const learned = memoryEngine.evaluateForLearning(text);
        if (learned) {
          addMessage({
            id: `msg_mem_${Date.now()}`,
            role: 'system',
            text: `🧠 [ПАМЯТЬ СОХРАНЕНА]: "${learned.key}: ${learned.value}"`,
            timestamp: Date.now(),
          });
        }
        await runFallbackChat({ text, speakResponse: state.settings.autoSpeakFallback });
      }
    },
    [addMessage, runFallbackChat, startAi]
  );

  const handleInspectObject = useCallback(
    async (obj: DetectedObject) => {
      await handleSendText(
        `Объект "${obj.label}" (${obj.id}, уверенность ${Math.round(obj.confidence * 100)}%). Расскажи подробно, что это за предмет, для чего он используется и на что обратить внимание.`
      );
    },
    [handleSendText]
  );

  // Settings updates
  const handleUpdateSettings = useCallback(
    async (patch: Partial<NexusSettings>) => {
      updateSettings(patch);
      const next = useNexusStore.getState().settings;

      audioEngineRef.current?.updateConfig({
        sensitivity: next.micSensitivity,
        vadThreshold: next.vadThreshold,
        recordUtterances: !next.liveModeEnabled || !geminiEngineRef.current?.isLiveOpen(),
        headphonesMode: next.headphonesMode,
      });

      if (patch.headphonesMode !== undefined) {
        geminiEngineRef.current?.sendLiveConfig({ headphonesMode: next.headphonesMode });
      }
      if (
        patch.autoAdaptQuality !== undefined ||
        patch.analysisResolution !== undefined ||
        patch.analysisIntervalMs !== undefined
      ) {
        if (!next.autoAdaptQuality) {
          adaptedDegradedRef.current = false;
        }
        setAdaptiveQuality({
          active: next.autoAdaptQuality,
          resolution:
            next.autoAdaptQuality && adaptedDegradedRef.current ? 256 : next.analysisResolution,
          intervalMs:
            next.autoAdaptQuality && adaptedDegradedRef.current
              ? Math.min(6000, Math.round(next.analysisIntervalMs * 1.5))
              : next.analysisIntervalMs,
          degraded: next.autoAdaptQuality && adaptedDegradedRef.current,
        });
      }

      if (patch.yoloEnabled !== undefined) {
        yoloEngine.setEnabled(next.yoloEnabled);
      }
      if (patch.yoloModel !== undefined) {
        yoloEngine.setModel(next.yoloModel);
      }
      if (patch.yoloConfidence !== undefined) {
        yoloEngine.setConfidenceThreshold(next.yoloConfidence);
      }

      if ((patch.cameraResolution || patch.cameraFps) && useNexusStore.getState().cameraActive) {
        await startCamera();
      }
      if ((patch.noiseSuppression !== undefined || patch.echoCancellation !== undefined) && useNexusStore.getState().micActive) {
        await startMic();
      }
      if (patch.liveModeEnabled !== undefined && useNexusStore.getState().aiActive) {
        stopAi();
        window.setTimeout(() => startAi(), 120);
      }

      geminiEngineRef.current?.saveSettings(patch).catch(() => {});
    },
    [startAi, startCamera, startMic, stopAi, updateSettings]
  );

  // 3D File Upload & Transform handlers
  const handleUpload3DFile = useCallback(
    async (file: File) => {
      try {
        const id = `m3d_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
        const ext = (file.name.split('.').pop()?.toLowerCase() || 'glb') as SpatialObject3D['format'];
        const meta: SpatialObject3D = {
          id,
          name: file.name.replace(/\.[^.]+$/, ''),
          format: ext,
          sourceType: 'uploaded',
          placementMode: useNexusStore.getState().xrSessionActive ? 'spatial_xr' : 'screen_overlay',
          position: [0, 0, -1.9],
          rotation: [0, 0, 0],
          scale: 1,
          opacity: 1,
          visible: true,
          layer: 'user-models',
          anchored: false,
          fileSizeBytes: file.size,
          createdAt: Date.now(),
        };

        await spatialEngineRef.current!.addModelFromFile(meta, file);
        add3DObject(meta);

        // Register metadata on server
        fetch('/api/models-3d', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(meta),
        }).catch(() => {});

        if (geminiEngineRef.current?.isLiveOpen()) {
          geminiEngineRef.current.sendLiveContextUpdate(
            `Пользователь загрузил 3D-модель "${meta.name}" (${meta.format}).`
          );
        }
      } catch (err) {
        setAiState({ aiError: err instanceof Error ? err.message : 'Ошибка загрузки 3D-модели' });
      }
    },
    [add3DObject, setAiState]
  );

  const handleUpdate3DTransform = useCallback(
    (id: string, patch: Partial<SpatialObject3D>) => {
      update3DObject(id, patch);
      const updated = useNexusStore.getState().objects3D.find((o) => o.id === id);
      if (updated) {
        spatialEngineRef.current?.syncObjectTransform(updated);
        if (updated.sourceType === 'uploaded') {
          fetch(`/api/models-3d/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patch),
          }).catch(() => {});
        }
      }
    },
    [update3DObject]
  );

  const handleDelete3D = useCallback(
    (id: string) => {
      spatialEngineRef.current?.removeObject(id);
      remove3DObject(id);
      fetch(`/api/models-3d/${encodeURIComponent(id)}`, { method: 'DELETE' }).catch(() => {});
    },
    [remove3DObject]
  );

  // WebXR / PICO Launcher
  const handleStartXrMode = useCallback(
    async (mode: 'immersive-ar' | 'immersive-vr') => {
      try {
        await spatialEngineRef.current!.startXR(mode);
      } catch (err) {
        setXrState({
          xrStatusNote: err instanceof Error ? err.message : 'Не удалось запустить WebXR-сессию.',
        });
      }
    },
    [setXrState]
  );

  const handleToggleXr = useCallback(async () => {
    if (xrSessionActive) {
      await spatialEngineRef.current?.stopXR();
    } else if (capabilities?.supportsImmersiveAR) {
      await handleStartXrMode('immersive-ar');
    } else if (capabilities?.supportsImmersiveVR) {
      await handleStartXrMode('immersive-vr');
    } else {
      setXrState({
        xrStatusNote: 'WebXR Passthrough/VR не поддерживается этим браузером — активен режим Camera Browser Overlay.',
      });
    }
  }, [capabilities, handleStartXrMode, setXrState, xrSessionActive]);

  const handleQuickStartAll = useCallback(async () => {
    if (!useNexusStore.getState().aiActive) {
      startAi();
    }
    await Promise.allSettled([startCamera(), startMic()]);
  }, [startAi, startCamera, startMic]);

  const handleRestartMedia = useCallback(async () => {
    stopCamera();
    stopMic();
    setCameraState({ cameraError: null });
    setMicState({ micError: null });
    await refreshDevices();
    await Promise.allSettled([startCamera(), startMic()]);
  }, [refreshDevices, setCameraState, setMicState, startCamera, startMic, stopCamera, stopMic]);

  const activeErrorBanner = cameraError || micError || aiError || xrStatusNote;

  return (
    <main className="relative w-screen h-screen overflow-hidden bg-[#04070d] text-slate-100">
      {/* Layer 0: Full-Screen Live Camera Feed */}
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className={`fixed inset-0 w-full h-full object-cover z-0 transition-opacity duration-300 ${
          cameraActive && !stereoMode ? 'opacity-100' : 'opacity-0 pointer-events-none'
        }`}
      />

      {/* Standby Spatial Grid Backdrop when Camera is OFF */}
      {!cameraActive && (
        <div className="fixed inset-0 z-0 pointer-events-none bg-[radial-gradient(circle_at_center,_rgba(14,116,144,0.16)_0%,_rgba(4,7,13,1)_70%)]" />
      )}

      {stereoMode && <CardboardStereoView videoRef={videoRef} active={cameraActive} />}

      {!modelBootDone && modelBoot.progress > 0 && (
        <div className="fixed top-[calc(3.5rem+env(safe-area-inset-top))] left-2 right-2 sm:left-3 sm:right-auto z-[60] w-auto sm:w-56 rounded-sm border border-cyan-400/30 bg-black/75 p-2 text-[10px] sm:text-[9px] font-mono text-cyan-100 backdrop-blur-md pointer-events-none">
          <div className="flex justify-between gap-2"><span>ЛОКАЛЬНОЕ ЗРЕНИЕ · COCO-SSD</span><span>{modelBoot.progress}%</span></div>
          <div className="mt-1 h-1 overflow-hidden bg-slate-800"><div className="h-full bg-cyan-400 transition-all duration-300" style={{ width: `${modelBoot.progress}%` }} /></div>
          <div className="mt-1 text-[8px] text-slate-300">{modelBoot.label}</div>
        </div>
      )}
      {/* Layer 1: Transparent Three.js & WebXR 3D Viewport */}
      <div
        ref={canvasMountRef}
        className={`fixed inset-0 z-10 ${objects3D.length > 0 ? 'pointer-events-auto' : 'pointer-events-none'}`}
      />

      {/* Standby Launch Card (above 3D canvas so buttons are always clickable) */}
      {!cameraActive && !standbyDismissed && !aiActive && objects3D.length === 0 && (
        <div className="fixed inset-0 z-[25] flex items-center justify-center pointer-events-none p-3">
          <div className="max-w-md w-full bg-black/40 backdrop-blur-xl border border-white/10 rounded-sm p-4 sm:p-5 text-center space-y-2.5 pointer-events-auto shadow-2xl">
            <h1 className="font-pixel text-[10px] sm:text-xs text-amber-300 tracking-wider ar-text-shadow">
              NEXUS AI VISION
            </h1>
            <p className="font-mono text-[7.5px] sm:text-[8.5px] text-slate-200 leading-relaxed ar-text-shadow">
              Мультимодальный пространственный AI-ассистент на базе Google Gemini.
              Анализ камеры в реальном времени, непрерывный голосовой диалог, трекинг и 3D-наложения.
            </p>
            <div className="flex flex-wrap items-center justify-center gap-1.5 pt-1">
              <button
                type="button"
                onClick={() => {
                  setStandbyDismissed(true);
                  handleQuickStartAll();
                }}
                className="flex items-center gap-1 px-2.5 py-1.5 text-[7px] sm:text-[7.5px] font-pixel pixel-btn text-cyan-200 cursor-pointer rounded-xs"
              >
                <Camera className="w-3 h-3 text-cyan-300" />
                <span>СТАРТ: КАМЕРА, МИКРОФОН, AI</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setStandbyDismissed(true);
                  startAi();
                }}
                className="flex items-center gap-1 px-2.5 py-1.5 text-[7px] sm:text-[7.5px] font-pixel pixel-btn-amber text-amber-200 cursor-pointer rounded-xs"
              >
                <Sparkles className="w-3 h-3 text-amber-400" />
                <span>ТОЛЬКО AI И 3D</span>
              </button>
            </div>
            {capabilities?.isPicoBrowser && (
              <div className="pt-1.5 text-[7px] text-cyan-300 flex items-center justify-center gap-1 ar-text-shadow">
                <Glasses className="w-3.5 h-3.5" />
                <span>
                  PICO Browser · Режим:{' '}
                  {capabilities.recommendedPicoMode === 'xr_passthrough'
                    ? 'Passthrough XR'
                    : 'Browser Camera'}
                </span>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Layer 2: Computer Vision HUD Overlay */}
      {!stereoMode && <HudOverlay
        videoRef={videoRef}
        onInspectObject={handleInspectObject}
        onSpawnSuggested3D={(preset, label, x, y) =>
          spawn3DProcedural(resolveProceduralPreset(preset), label, x, y)
        }
      />}

      {/* Layer 3: Error / Permission Toast Banner */}
      {activeErrorBanner && (
        <div className="fixed top-20 left-1/2 -translate-x-1/2 z-50 max-w-xl w-[92vw] px-4 py-2.5 bg-slate-950/94 border border-amber-400/60 rounded-xl flex items-center gap-2.5 text-xs text-amber-200">
          <AlertCircle className="w-4 h-4 text-amber-400 shrink-0" />
          <span className="flex-1">{activeErrorBanner}</span>
          <button
            type="button"
            onClick={() => {
              setCameraState({ cameraError: null });
              setMicState({ micError: null });
              setAiState({ aiError: null });
              setXrState({ xrStatusNote: null });
            }}
            className="text-slate-400 hover:text-white cursor-pointer px-1.5"
          >
            Скрыть
          </button>
        </div>
      )}

      {/* Layer 4: Top HUD Bar, Workspace Drawer & Bottom Control Dock */}
      <TopHudBar
        onToggleCamera={handleToggleCamera}
        onToggleMic={handleToggleMic}
        onToggleAi={handleToggleAi}
        onToggleXr={handleToggleXr}
        onRestartMedia={handleRestartMedia}
        onToggleStereo={() => setStereoMode((value) => !value)}
        stereoMode={stereoMode}
      />

      <WorkspaceDrawer
        onSelectCamera={handleSelectCamera}
        onSwitchCameraFacing={handleSwitchCameraFacing}
        onSelectMic={handleSelectMic}
        onRestartMedia={handleRestartMedia}
        onUpdateSettings={handleUpdateSettings}
        onUpload3DFile={handleUpload3DFile}
        onAddBuiltin3D={(preset, label) => spawn3DProcedural(preset, label)}
        onUpdate3DTransform={handleUpdate3DTransform}
        onDelete3D={handleDelete3D}
        onInspectObject={handleInspectObject}
        onStartXrMode={handleStartXrMode}
        onClearHud={clearHudCommands}
      />

      <BottomControlDock
        onSendText={handleSendText}
        onVoiceAction={handleVoiceAction}
        onInterruptAi={() => audioEngineRef.current?.interruptPlayback()}
        onScanNow={() => runVisionScan(true)}
        onToggleContinuousListening={() =>
          handleUpdateSettings({
            continuousListening: !useNexusStore.getState().settings.continuousListening,
          })
        }
      />
    </main>
  );
}
