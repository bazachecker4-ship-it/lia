import React from 'react';
import { Camera, EyeOff, Glasses, Mic, RefreshCcw, Sparkles, Wifi } from 'lucide-react';
import { useNexusStore } from '../store/useNexusStore';

interface TopHudBarProps {
  onToggleCamera: () => void;
  onToggleMic: () => void;
  onToggleAi: () => void;
  onToggleXr: () => void;
  onRestartMedia: () => void;
  onToggleStereo: () => void;
  stereoMode: boolean;
}

export const TopHudBar: React.FC<TopHudBarProps> = ({
  onToggleCamera,
  onToggleMic,
  onToggleAi,
  onToggleXr,
  onRestartMedia,
  onToggleStereo,
  stereoMode,
}) => {
  const {
    cameraActive,
    cameraStarting,
    micActive,
    aiActive,
    connectionStatus,
    fps,
    cameraActualResolution,
    spatialCoords,
    capabilities,
    xrSessionActive,
    lastVisionLatencyMs,
    voiceLatencyMs,
    hudCollapsed,
    setHudCollapsed,
    settings,
    yoloState,
    voiceBiometrics,
    memoryState,
  } = useNexusStore();

  const connLabel =
    connectionStatus === 'connected'
      ? 'ONLINE'
      : connectionStatus === 'connecting'
        ? 'CONN'
        : 'READY';

  const resLabel =
    cameraActualResolution.width > 0
      ? `${cameraActualResolution.width}x${cameraActualResolution.height}`
      : 'NO_CAM';

  if (hudCollapsed) {
    return (
      <div className="fixed top-1.5 right-1.5 z-50 pt-[env(safe-area-inset-top)]">
        <button
          type="button"
          onClick={() => setHudCollapsed(false)}
          className="px-2 py-1 text-[6.5px] font-pixel pixel-btn text-cyan-300 cursor-pointer shadow-md rounded-xs"
        >
          [HUD]
        </button>
      </div>
    );
  }

  return (
    <header className="fixed top-0 inset-x-0 z-50 px-1.5 sm:px-3 pt-1.5 sm:pt-2 pt-[max(0.35rem,env(safe-area-inset-top))] pointer-events-none">
      <div className="max-w-[1440px] mx-auto bg-black/35 backdrop-blur-md border border-white/10 rounded-sm px-2 sm:px-3 py-1 pointer-events-auto flex items-center justify-between gap-1 text-[7px] sm:text-[7.5px] text-cyan-200">
        {/* Brand & Live FPS */}
        <div className="flex items-center gap-1.5 shrink-0">
          <span className="font-pixel text-[8px] sm:text-[9px] text-amber-300 tracking-wider ar-text-shadow">
            NEXUS
          </span>
          <span className="font-mono text-[6.5px] sm:text-[7.5px] text-emerald-300 px-1 py-0.2 rounded-xs bg-emerald-950/40 border border-emerald-500/20">
            {fps}FPS
          </span>
          <div className="hidden md:flex items-center gap-1.5 font-mono text-[7px] text-slate-300">
            <span className="text-cyan-400">RES:{resLabel}</span>
            <span>XYZ:{spatialCoords.x},{spatialCoords.y}</span>
            {lastVisionLatencyMs !== null && <span>LAT:{lastVisionLatencyMs}ms</span>}
            {voiceLatencyMs !== null && <span className="text-amber-300">VOICE:{voiceLatencyMs}ms</span>}
            <span className={yoloState.enabled ? 'text-emerald-300' : 'text-slate-500'}>
              YOLO:{yoloState.enabled ? `${yoloState.fps}F` : 'OFF'}
            </span>
            <span className={voiceBiometrics.isIdentified ? 'text-cyan-300' : 'text-amber-300'}>
              ID:{voiceBiometrics.isIdentified ? `${voiceBiometrics.matchPercentage}%` : `${voiceBiometrics.currentPitchHz}Hz`}
            </span>
            <span className="text-amber-300/80 truncate max-w-[90px]">
              [{memoryState.userName || 'OP'}]
            </span>
          </div>
        </div>

        {/* Status indicator on medium screens */}
        <div className="hidden lg:flex items-center gap-1 font-mono text-[7px]">
          <Wifi className="w-2.5 h-2.5 text-cyan-400" />
          <span className="text-emerald-300">{connLabel}</span>
          <span className="text-cyan-300/80">THREADS:4xPARALLEL</span>
          <span className="text-amber-300/80 truncate max-w-[120px]">[{settings.selectedModel}]</span>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={onToggleCamera}
            disabled={cameraStarting}
            title={cameraActive ? 'Отключить камеру' : 'Включить камеру'}
            className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs font-pixel pixel-btn cursor-pointer ${
              cameraActive ? 'text-emerald-300 border-emerald-400/40 bg-emerald-950/40' : 'text-slate-400'
            }`}
          >
            <Camera className="w-2.5 h-2.5 shrink-0" />
            <span className="text-[6.5px]">
              {cameraStarting ? '...' : cameraActive ? 'CAM:ON' : 'CAM:OFF'}
            </span>
          </button>

          <button
            type="button"
            onClick={onToggleMic}
            title={micActive ? 'Отключить микрофон' : 'Включить микрофон'}
            className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs font-pixel pixel-btn cursor-pointer ${
              micActive ? 'text-emerald-300 border-emerald-400/40 bg-emerald-950/40' : 'text-slate-400'
            }`}
          >
            <Mic className="w-2.5 h-2.5 shrink-0" />
            <span className="text-[6.5px]">{micActive ? 'MIC:ON' : 'MIC:OFF'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleAi}
            title={aiActive ? 'Отключить Gemini AI' : 'Подключить Gemini AI'}
            className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs font-pixel pixel-btn-amber cursor-pointer ${
              aiActive ? 'text-amber-200 bg-amber-950/40' : 'text-slate-400'
            }`}
          >
            <Sparkles className="w-2.5 h-2.5 shrink-0 text-amber-300" />
            <span className="text-[6.5px]">{aiActive ? 'AI:ON' : 'AI:OFF'}</span>
          </button>

          {(capabilities?.supportsImmersiveAR || capabilities?.supportsImmersiveVR || capabilities?.isPicoBrowser) && (
            <button
              type="button"
              onClick={onToggleXr}
              title="Переключить WebXR / PICO Passthrough"
              className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs font-pixel pixel-btn cursor-pointer ${
                xrSessionActive ? 'text-cyan-200 bg-cyan-950/60 border-cyan-400/40' : 'text-slate-400'
              }`}
            >
              <Glasses className="w-2.5 h-2.5 shrink-0" />
              <span className="text-[6.5px]">{xrSessionActive ? 'XR:ON' : 'XR'}</span>
            </button>
          )}

          <button
            type="button"
            onClick={onToggleStereo}
            title="Режим Google Cardboard: стереоскопический экран"
            className={`flex items-center gap-0.5 px-1.5 py-0.5 rounded-xs font-pixel pixel-btn cursor-pointer ${stereoMode ? 'text-fuchsia-200 border-fuchsia-400/50 bg-fuchsia-950/40' : 'text-slate-400'}`}
          >
            <Glasses className="w-2.5 h-2.5 shrink-0" />
            <span className="text-[6.5px]">{stereoMode ? '3D:ON' : '3D'}</span>
          </button>
          <button
            type="button"
            onClick={onRestartMedia}
            title="Перезапуск видео и аудио устройств"
            className="p-1 rounded-xs pixel-btn text-cyan-300 hover:text-white cursor-pointer shrink-0"
            aria-label="Перезапуск устройств"
          >
            <RefreshCcw className="w-2.5 h-2.5" />
          </button>

          <button
            type="button"
            onClick={() => setHudCollapsed(true)}
            title="Скрыть HUD [H]"
            className="p-1 rounded-xs pixel-btn text-slate-400 hover:text-white cursor-pointer shrink-0"
            aria-label="Скрыть интерфейс"
          >
            <EyeOff className="w-2.5 h-2.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
