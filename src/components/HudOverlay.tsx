import React, { useEffect, useState } from 'react';
import { AlertTriangle, Mic, Volume2, X } from 'lucide-react';
import { useNexusStore } from '../store/useNexusStore';
import type { DetectedObject, NormalizedBBox } from '../types/nexus';

interface HudOverlayProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  onInspectObject: (obj: DetectedObject) => void;
  onSpawnSuggested3D: (presetOrId: string, label: string, normX: number, normY: number) => void;
}

interface CoverProjection {
  viewportW: number;
  viewportH: number;
  renderW: number;
  renderH: number;
  offsetX: number;
  offsetY: number;
}

/**
 * Computes exact rendered rectangle of a `<video class="object-cover">` element
 * inside its container so normalized [0..1] frame coordinates match visible pixels.
 */
function computeCoverProjection(video: HTMLVideoElement | null, fallbackW: number, fallbackH: number): CoverProjection {
  const vw = window.innerWidth || 1;
  const vh = window.innerHeight || 1;
  const rect = video?.getBoundingClientRect();
  const containerW = rect && rect.width > 0 ? rect.width : vw;
  const containerH = rect && rect.height > 0 ? rect.height : vh;

  const natW = video && video.videoWidth > 0 ? video.videoWidth : fallbackW;
  const natH = video && video.videoHeight > 0 ? video.videoHeight : fallbackH;

  if (!natW || !natH) {
    return { viewportW: containerW, viewportH: containerH, renderW: containerW, renderH: containerH, offsetX: 0, offsetY: 0 };
  }

  const scale = Math.max(containerW / natW, containerH / natH);
  const renderW = natW * scale;
  const renderH = natH * scale;
  const offsetX = (containerW - renderW) / 2;
  const offsetY = (containerH - renderH) / 2;

  return {
    viewportW: containerW,
    viewportH: containerH,
    renderW,
    renderH,
    offsetX,
    offsetY,
  };
}

function projectPoint(p: CoverProjection, nx: number, ny: number): { x: number; y: number } {
  return {
    x: p.offsetX + nx * p.renderW,
    y: p.offsetY + ny * p.renderH,
  };
}

function projectBox(
  p: CoverProjection,
  bbox: NormalizedBBox
): { left: number; top: number; width: number; height: number; visible: boolean } {
  const rawLeft = p.offsetX + bbox.x * p.renderW;
  const rawTop = p.offsetY + bbox.y * p.renderH;
  const rawW = bbox.width * p.renderW;
  const rawH = bbox.height * p.renderH;

  const clampedLeft = Math.max(2, Math.min(p.viewportW - 24, rawLeft));
  const clampedTop = Math.max(2, Math.min(p.viewportH - 24, rawTop));
  const right = Math.min(p.viewportW - 2, rawLeft + rawW);
  const bottom = Math.min(p.viewportH - 2, rawTop + rawH);
  const width = right - clampedLeft;
  const height = bottom - clampedTop;

  return {
    left: clampedLeft,
    top: clampedTop,
    width: Math.max(16, width),
    height: Math.max(16, height),
    visible: right > 0 && bottom > 0 && rawLeft < p.viewportW && rawTop < p.viewportH,
  };
}

export const HudOverlay: React.FC<HudOverlayProps> = ({
  videoRef,
  onInspectObject,
  onSpawnSuggested3D,
}) => {
  const {
    trackedObjects,
    ocrBlocks,
    hudCommands,
    infoPanel,
    setInfoPanel,
    sceneSummary,
    environmentType,
    attentionPrompt,
    selectedObjectId,
    setSelectedObjectId,
    hudCollapsed,
    cameraActive,
    cameraActualResolution,
    aiActive,
    micActive,
    voiceState,
    liveInterimInput,
    liveInterimOutput,
    messages,
    yoloState,
    voiceBiometrics,
  } = useNexusStore();

  const [projection, setProjection] = useState<CoverProjection>(() =>
    computeCoverProjection(videoRef.current, cameraActualResolution.width, cameraActualResolution.height)
  );

  useEffect(() => {
    const update = () => {
      const next = computeCoverProjection(
        videoRef.current,
        cameraActualResolution.width,
        cameraActualResolution.height
      );
      setProjection((prev) =>
        prev.viewportW === next.viewportW &&
        prev.viewportH === next.viewportH &&
        prev.renderW === next.renderW &&
        prev.renderH === next.renderH &&
        prev.offsetX === next.offsetX &&
        prev.offsetY === next.offsetY
          ? prev
          : next
      );
    };

    update();
    const videoEl = videoRef.current;
    videoEl?.addEventListener('loadedmetadata', update);
    videoEl?.addEventListener('resize', update);
    window.addEventListener('resize', update);

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && videoEl) {
      ro = new ResizeObserver(update);
      ro.observe(videoEl);
    }

    return () => {
      videoEl?.removeEventListener('loadedmetadata', update);
      videoEl?.removeEventListener('resize', update);
      window.removeEventListener('resize', update);
      ro?.disconnect();
    };
  }, [videoRef, cameraActive, cameraActualResolution.width, cameraActualResolution.height]);

  if (hudCollapsed) return null;

  const latestMessage = messages[messages.length - 1];
  const minAiConfidence = 0.7;
  const minYoloConfidence = yoloState.confidenceThreshold;
  const visibleYolo =
    cameraActive && yoloState.enabled
      ? yoloState.objects.filter((o) => o.confidence >= minYoloConfidence).slice(0, 6)
      : [];
  const visibleAi = trackedObjects.filter((o) => o.confidence >= minAiConfidence).slice(0, 8);
  const visibleOcr = ocrBlocks.filter((o) => o.confidence >= minAiConfidence).slice(0, 4);

  return (
    <div className="fixed inset-0 z-30 pointer-events-none overflow-hidden">
      {/* Delicate AR Viewfinder Hairline Markers */}
      <div className="absolute top-2.5 left-2.5 w-3 h-3 border-t border-l border-cyan-400/40" />
      <div className="absolute top-2.5 right-2.5 w-3 h-3 border-t border-r border-cyan-400/40" />
      <div className="absolute bottom-20 left-2.5 w-3 h-3 border-b border-l border-cyan-400/40" />
      <div className="absolute bottom-20 right-2.5 w-3 h-3 border-b border-r border-cyan-400/40" />

      {/* Vector HUD Commands & Directional Vectors (exact object-cover pixel coords) */}
      <svg
        className="absolute inset-0 w-full h-full pointer-events-none"
        viewBox={`0 0 ${Math.max(1, projection.viewportW)} ${Math.max(1, projection.viewportH)}`}
      >
        {hudCommands.map((cmd) => {
          if (cmd.action === 'show_arrow' && cmd.from && cmd.to) {
            const p1 = projectPoint(projection, cmd.from.x, cmd.from.y);
            const p2 = projectPoint(projection, cmd.to.x, cmd.to.y);
            return (
              <g key={cmd.id}>
                <line
                  x1={p1.x}
                  y1={p1.y}
                  x2={p2.x}
                  y2={p2.y}
                  stroke="#fbbf24"
                  strokeWidth="1.5"
                  strokeDasharray="5 3"
                />
                <circle cx={p2.x} cy={p2.y} r="3.5" fill="#fbbf24" />
                {cmd.label && (
                  <text
                    x={(p1.x + p2.x) / 2}
                    y={(p1.y + p2.y) / 2 - 7}
                    fill="#fbbf24"
                    fontSize="10"
                    fontFamily="monospace"
                    textAnchor="middle"
                  >
                    {cmd.label}
                  </text>
                )}
              </g>
            );
          }
          return null;
        })}
      </svg>

      {/* Fast Local YOLO Marker Layer (separate from AI Vision so they never overwrite each other) */}
      {visibleYolo.map((obj) => {
        const box = projectBox(projection, obj.bbox);
        if (!box.visible) return null;
        const pct = Math.round(obj.confidence * 100);
        const tagAbove = box.top >= 20;
        const alignRight = box.left + 110 > projection.viewportW;

        return (
          <div
            key={obj.id}
            style={{
              transform: `translate3d(${box.left}px, ${box.top}px, 0)`,
              width: `${box.width}px`,
              height: `${box.height}px`,
              borderColor: `${obj.color}aa`,
              boxShadow: `inset 0 0 10px ${obj.color}18`,
            }}
            className="absolute top-0 left-0 border border-dashed rounded-[3px] pointer-events-none transition-transform duration-100 ease-out"
          >
            <span
              style={{ color: obj.color, borderColor: `${obj.color}66` }}
              className={`absolute px-1.5 py-0.5 bg-black/65 backdrop-blur-xs border text-[6.5px] font-mono font-semibold leading-none whitespace-nowrap rounded-[2px] shadow-sm ${
                tagAbove ? '-top-4' : 'top-1'
              } ${alignRight ? 'right-0' : 'left-0'}`}
            >
              {obj.label.toUpperCase()} {pct}%
            </span>
          </div>
        );
      })}

      {/* Gemini Vision AI Spatial Object Reticles (Pinned to real video frame coords, threshold >= 70%) */}
      {visibleAi.map((obj) => {
        const box = projectBox(projection, obj.bbox);
        if (!box.visible) return null;

        const isSelected = selectedObjectId === obj.id || obj.isHighlighted;
        const pct = Math.round(obj.confidence * 100);
        const depthText = obj.depthEstimateMeters ? `${obj.depthEstimateMeters}м` : '~1.0м';
        const colorBorder = isSelected ? 'border-amber-300' : 'border-cyan-300';
        const colorText = isSelected ? 'text-amber-300' : 'text-cyan-300';
        const colorDot = isSelected ? 'bg-amber-300' : 'bg-cyan-300';
        const frameTint = isSelected
          ? 'bg-amber-400/8 shadow-[0_0_16px_rgba(251,191,36,0.25)]'
          : 'bg-cyan-400/4 hover:bg-cyan-400/10 shadow-[0_0_12px_rgba(34,211,238,0.16)]';
        const tagAbove = box.top >= 24;
        const alignRight = box.left + 150 > projection.viewportW;

        return (
          <div
            key={obj.id}
            style={{
              transform: `translate3d(${box.left}px, ${box.top}px, 0)`,
              width: `${box.width}px`,
              height: `${box.height}px`,
            }}
            className={`absolute top-0 left-0 pointer-events-auto transition-transform duration-100 ease-out rounded-[2px] ${frameTint}`}
          >
            <button
              type="button"
              onClick={() => {
                setSelectedObjectId(obj.id);
                onInspectObject(obj);
              }}
              aria-label={`Инспектировать ${obj.label}`}
              className="w-full h-full relative cursor-pointer group bg-transparent focus:outline-none border border-white/10"
            >
              {/* Crisp AR L-shaped corner brackets */}
              <span className={`absolute -top-px -left-px w-3 h-3 border-t-2 border-l-2 ${colorBorder} drop-shadow-[0_0_4px_rgba(34,211,238,0.6)]`} />
              <span className={`absolute -top-px -right-px w-3 h-3 border-t-2 border-r-2 ${colorBorder} drop-shadow-[0_0_4px_rgba(34,211,238,0.6)]`} />
              <span className={`absolute -bottom-px -left-px w-3 h-3 border-b-2 border-l-2 ${colorBorder} drop-shadow-[0_0_4px_rgba(34,211,238,0.6)]`} />
              <span className={`absolute -bottom-px -right-px w-3 h-3 border-b-2 border-r-2 ${colorBorder} drop-shadow-[0_0_4px_rgba(34,211,238,0.6)]`} />

              {/* Center spatial anchor crosshair dot */}
              <span className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center justify-center pointer-events-none">
                <span className={`w-1.5 h-1.5 rounded-full ${colorDot} opacity-85 group-hover:scale-125 transition-transform shadow-[0_0_6px_rgba(34,211,238,0.9)]`} />
              </span>

              {/* Floating Spatial Tag (clamped horizontally & vertically) */}
              <div
                className={`absolute flex items-center gap-1 pointer-events-none whitespace-nowrap ${
                  tagAbove ? '-top-5' : 'top-1'
                } ${alignRight ? 'right-0' : 'left-0'}`}
              >
                <span className="px-1.5 py-0.5 bg-black/70 backdrop-blur-sm rounded-[2px] border border-cyan-400/40 text-[7px] font-pixel text-white leading-none shadow-md">
                  {obj.label} <span className={`${colorText} font-mono font-bold`}>{pct}%</span>
                </span>
                <span className="px-1 py-0.5 bg-cyan-950/75 backdrop-blur-sm rounded-[2px] border border-cyan-400/35 text-[6.5px] font-mono text-cyan-200 leading-none shadow-md">
                  Z:{depthText}
                </span>
              </div>
            </button>

            {/* Quick 3D Model Attachment Button */}
            {obj.suggested3dModel && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSpawnSuggested3D(obj.suggested3dModel!, obj.label, obj.center.x, obj.center.y);
                }}
                className={`absolute -bottom-5 px-1.5 py-0.5 text-[6.5px] font-pixel bg-amber-950/75 hover:bg-amber-900/90 border border-amber-400/60 rounded-[2px] text-amber-200 cursor-pointer whitespace-nowrap shadow-md transition-colors leading-none ${
                  alignRight ? 'right-0' : 'left-0'
                }`}
              >
                + 3D МОДЕЛЬ
              </button>
            )}
          </div>
        );
      })}

      {/* Subtle OCR Blocks (mapped to actual video frame pixels) */}
      {visibleOcr.map((ocr, i) => {
        const pt = projectPoint(projection, ocr.bbox.x, ocr.bbox.y);
        const left = Math.max(4, Math.min(projection.viewportW - 144, pt.x));
        const top = Math.max(4, Math.min(projection.viewportH - 22, pt.y));
        return (
          <div
            key={`ocr_${i}`}
            style={{ transform: `translate3d(${left}px, ${top}px, 0)` }}
            className="absolute top-0 left-0 px-1 py-0.2 bg-black/45 backdrop-blur-xs border border-emerald-400/35 text-[6.5px] font-mono text-emerald-300 rounded-xs truncate max-w-[140px] ar-text-shadow"
          >
            OCR: {ocr.text}
          </div>
        );
      })}

      {/* Frameless Scene Summary Badge (Top-Left) */}
      {(cameraActive || aiActive) && (
        <div className="absolute top-10 sm:top-12 left-2 sm:left-3 max-w-[200px] sm:max-w-xs bg-black/30 backdrop-blur-md border border-white/8 rounded-sm p-1.5 text-[6.5px] sm:text-[7px] text-cyan-200 pointer-events-auto space-y-0.5">
          <div className="text-amber-300 font-pixel flex items-center justify-between text-[6px] sm:text-[6.5px] ar-text-shadow">
            <span>ЗОНА: {environmentType}</span>
          </div>
          <p className="text-slate-200 font-mono text-[7px] sm:text-[7.5px] leading-tight line-clamp-2 ar-text-shadow">
            {sceneSummary}
          </p>
          {attentionPrompt && (
            <div className="text-amber-300 flex items-center gap-1 pt-0.5 font-mono text-[6.5px] ar-text-shadow">
              <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
              <span className="truncate">{attentionPrompt}</span>
            </div>
          )}
        </div>
      )}

      {/* Frameless Speech Transcription & Dialogue Bubble (Bottom) */}
      <div className="absolute bottom-18 sm:bottom-22 left-1/2 -translate-x-1/2 z-35 w-[min(540px,94vw)] pointer-events-none">
        {(micActive || voiceState !== 'idle' || liveInterimInput || liveInterimOutput || latestMessage) && (
          <div className="bg-black/40 backdrop-blur-md border border-white/10 rounded-sm px-2 sm:px-2.5 py-1.5 flex items-center gap-2 text-[7px] sm:text-[7.5px] text-cyan-200 pointer-events-auto shadow-lg">
            <div className="w-4 h-4 flex items-center justify-center bg-cyan-950/40 border border-cyan-400/40 text-cyan-300 shrink-0 rounded-xs">
              {voiceState === 'ai_speaking' ? (
                <Volume2 className="w-2.5 h-2.5 text-amber-300 animate-pulse" />
              ) : (
                <Mic className="w-2.5 h-2.5 text-cyan-300" />
              )}
            </div>
            <div className="min-w-0 flex-1 space-y-0.2">
              <div className="flex items-center justify-between text-[6px] sm:text-[6.5px] font-pixel text-amber-300/90 ar-text-shadow">
                <span>
                  {voiceState === 'user_speaking'
                    ? 'СЛУШАЮ...'
                    : voiceState === 'ai_speaking'
                      ? 'AI ОТВЕЧАЕТ...'
                      : 'LIVE-ПОТОК'}
                </span>
                {voiceBiometrics.isIdentified ? (
                  <span className="text-emerald-300 font-mono text-[6.5px] flex items-center gap-0.5">
                    ГОЛОС: {voiceBiometrics.verifiedSpeaker || 'ОПЕРАТОР'} ({voiceBiometrics.matchPercentage}%)
                  </span>
                ) : voiceBiometrics.currentPitchHz > 0 ? (
                  <span className="text-cyan-300/80 font-mono text-[6.5px]">
                    F0:{voiceBiometrics.currentPitchHz}Hz
                  </span>
                ) : null}
              </div>
              {liveInterimInput && (
                <p className="text-cyan-200 font-mono text-[7.5px] sm:text-[8px] truncate ar-text-shadow">
                  <span className="text-amber-300 font-pixel text-[6px] mr-1">ВЫ:</span>
                  {liveInterimInput}
                </p>
              )}
              {liveInterimOutput && (
                <p className="text-emerald-300 font-mono text-[7.5px] sm:text-[8px] truncate ar-text-shadow">
                  <span className="text-emerald-400 font-pixel text-[6px] mr-1">AI:</span>
                  {liveInterimOutput}
                </p>
              )}
              {!liveInterimInput && !liveInterimOutput && (
                <p className="text-slate-300 font-mono text-[7px] sm:text-[7.5px] truncate ar-text-shadow">
                  {latestMessage ? `${latestMessage.role === 'user' ? 'ВЫ: ' : 'AI: '}${latestMessage.text}` : 'ГОТОВ К ВОПРОСАМ...'}
                </p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Frameless Object Detail Inspection Sheet (Top-Right) */}
      {infoPanel && (
        <div className="absolute top-10 sm:top-12 right-2 sm:right-3 w-52 sm:w-64 max-h-[44vh] overflow-y-auto nexus-scroll bg-black/40 backdrop-blur-md border border-white/10 rounded-sm p-2 text-[7px] pointer-events-auto space-y-1">
          <div className="flex items-center justify-between text-amber-300 font-pixel gap-1.5 border-b border-white/10 pb-0.5 text-[6.5px] sm:text-[7px]">
            <span className="truncate">{infoPanel.title}</span>
            <button
              type="button"
              onClick={() => setInfoPanel(null)}
              className="cursor-pointer hover:text-white p-0.5 text-cyan-400"
              aria-label="Закрыть панель информации"
            >
              <X className="w-2.5 h-2.5" />
            </button>
          </div>
          <p className="text-slate-200 font-mono text-[7px] sm:text-[7.5px] leading-relaxed whitespace-pre-line ar-text-shadow">
            {infoPanel.body}
          </p>
        </div>
      )}
    </div>
  );
};
