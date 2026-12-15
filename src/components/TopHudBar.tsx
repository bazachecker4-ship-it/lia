import React from 'react';
import { Camera, CameraOff, Cpu, Eye, EyeOff, Glasses, Mic, MicOff, RefreshCcw, Sparkles, Wifi } from 'lucide-react';
import { useNexusStore } from '../store/useNexusStore';

interface TopHudBarProps {
  onToggleCamera: () => void;
  onToggleMic: () => void;
  onToggleAi: () => void;
  onToggleXr: () => void;
  onRestartMedia: () => void;
}

export const TopHudBar: React.FC<TopHudBarProps> = ({
  onToggleCamera,
  onToggleMic,
  onToggleAi,
  onToggleXr,
  onRestartMedia,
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
    hudCollapsed,
    setHudCollapsed,
    settings,
  } = useNexusStore();

  const connLabel =
    connectionStatus === 'connected'
      ? 'ONLINE'
      : connectionStatus === 'connecting'
        ? 'CONNECT'
        : 'STANDBY';

  const resLabel =
    cameraActualResolution.width > 0
      ? `${cameraActualResolution.width}x${cameraActualResolution.height}`
      : 'NO_CAM';

  if (hudCollapsed) {
    return (
      <div className="fixed top-3 right-3 z-50">
        <button
          type="button"
          onClick={() => setHudCollapsed(false)}
          className="px-3 py-2 text-[10px] font-pixel pixel-btn text-cyan-300 cursor-pointer"
        >
          [ SHOW HUD ]
        </button>
      </div>
    );
  }

  return (
    <header className="fixed top-0 inset-x-0 z-50 px-3 pt-3 pointer-events-none">
      <div className="max-w-[1440px] mx-auto pixel-box px-4 py-3 pointer-events-auto flex flex-wrap items-center justify-between gap-3 text-[10px] text-cyan-300">
        {/* Title */}
        <div className="flex items-center gap-3">
          <span className="font-pixel text-xs text-yellow-400 tracking-wider">
            NEXUS.EXE
          </span>
          <div className="hidden lg:flex items-center gap-2 font-mono text-[9px] text-emerald-400">
            <span>RES:{resLabel}</span>
            <span>FPS:{fps}</span>
            <span>XYZ:{spatialCoords.x},{spatialCoords.y}</span>
            {lastVisionLatencyMs !== null && <span>LAT:{lastVisionLatencyMs}ms</span>}
          </div>
        </div>

        {/* Status */}
        <div className="hidden md:flex items-center gap-2 text-[9px]">
          <Wifi className="w-3.5 h-3.5 text-cyan-400" />
          <span>{connLabel}</span>
          <span className="text-yellow-400">[{settings.selectedModel}]</span>
        </div>

        {/* Buttons */}
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleCamera}
            disabled={cameraStarting}
            className={`px-2.5 py-1.5 text-[9px] font-pixel pixel-btn cursor-pointer ${
              cameraActive ? 'text-emerald-300 border-emerald-400' : 'text-slate-400'
            }`}
          >
            {cameraStarting ? 'INIT...' : cameraActive ? 'CAM:ON' : 'CAM:OFF'}
          </button>

          <button
            type="button"
            onClick={onToggleMic}
            className={`px-2.5 py-1.5 text-[9px] font-pixel pixel-btn cursor-pointer ${
              micActive ? 'text-emerald-300 border-emerald-400' : 'text-slate-400'
            }`}
          >
            {micActive ? 'MIC:ON' : 'MIC:OFF'}
          </button>

          <button
            type="button"
            onClick={onToggleAi}
            className={`px-2.5 py-1.5 text-[9px] font-pixel pixel-btn-amber cursor-pointer ${
              aiActive ? 'text-yellow-200' : 'text-slate-400'
            }`}
          >
            {aiActive ? 'AI:ON' : 'AI:OFF'}
          </button>

          {(capabilities?.supportsImmersiveAR || capabilities?.supportsImmersiveVR || capabilities?.isPicoBrowser) && (
            <button
              type="button"
              onClick={onToggleXr}
              className={`px-2.5 py-1.5 text-[9px] font-pixel pixel-btn cursor-pointer ${
                xrSessionActive ? 'text-cyan-200 bg-cyan-950' : 'text-slate-400'
              }`}
            >
              {xrSessionActive ? 'XR:EXIT' : 'XR:PICO'}
            </button>
          )}

          <button
            type="button"
            onClick={onRestartMedia}
            title="Перезапуск камер и микрофонов"
            className="p-1.5 pixel-btn text-cyan-300 cursor-pointer"
          >
            <RefreshCcw className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => setHudCollapsed(true)}
            title="Скрыть HUD"
            className="p-1.5 pixel-btn text-slate-400 hover:text-white cursor-pointer"
          >
            <EyeOff className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </header>
  );
};
