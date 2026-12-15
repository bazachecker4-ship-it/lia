import React from 'react';
import { AlertTriangle, Box, Info, Mic, Volume2, X } from 'lucide-react';
import { useNexusStore } from '../store/useNexusStore';
import type { DetectedObject } from '../types/nexus';

interface HudOverlayProps {
  onInspectObject: (obj: DetectedObject) => void;
  onSpawnSuggested3D: (presetOrId: string, label: string, normX: number, normY: number) => void;
}

export const HudOverlay: React.FC<HudOverlayProps> = ({
  onInspectObject,
  onSpawnSuggested3D,
}) => {
  const {
    trackedObjects,
    ocrBlocks,
    hudCommands,
    infoPanel,
    setInfoPanel,
    removeHudCommand,
    sceneSummary,
    environmentType,
    attentionPrompt,
    detectedActions,
    selectedObjectId,
    setSelectedObjectId,
    hudCollapsed,
    cameraActive,
    aiActive,
    spatialCoords,
    micActive,
    micLevel,
    voiceState,
    liveInterimInput,
    liveInterimOutput,
    messages,
  } = useNexusStore();

  if (hudCollapsed) return null;

  const latestMessage = messages[messages.length - 1];
  const activeTranscript = liveInterimOutput || liveInterimInput || (latestMessage ? `${latestMessage.role === 'user' ? 'USER: ' : 'AI: '}${latestMessage.text}` : '');

  return (
    <div className="fixed inset-0 z-30 pointer-events-none overflow-hidden [will-change:transform]">
      {/* Retro Pixel Corners */}
      <div className="absolute top-4 left-4 w-6 h-6 border-t-4 border-l-4 border-cyan-400" />
      <div className="absolute top-4 right-4 w-6 h-6 border-t-4 border-r-4 border-cyan-400" />
      <div className="absolute bottom-28 left-4 w-6 h-6 border-b-4 border-l-4 border-cyan-400" />
      <div className="absolute bottom-28 right-4 w-6 h-6 border-b-4 border-r-4 border-cyan-400" />

      {/* Vector HUD Commands */}
      <svg className="absolute inset-0 w-full h-full" viewBox="0 0 1000 1000" preserveAspectRatio="none">
        {hudCommands.map((cmd) => {
          if (cmd.action === 'show_arrow' && cmd.from && cmd.to) {
            return (
              <g key={cmd.id}>
                <line
                  x1={cmd.from.x * 1000}
                  y1={cmd.from.y * 1000}
                  x2={cmd.to.x * 1000}
                  y2={cmd.to.y * 1000}
                  stroke="#ffaa00"
                  strokeWidth="3"
                />
                {cmd.label && (
                  <text
                    x={((cmd.from.x + cmd.to.x) / 2) * 1000}
                    y={((cmd.from.y + cmd.to.y) / 2) * 1000 - 10}
                    fill="#ffaa00"
                    fontSize="11"
                    fontFamily="monospace"
                    textAnchor="middle"
                  >
                    [{cmd.label}]
                  </text>
                )}
              </g>
            );
          }
          return null;
        })}
      </svg>

      {/* Tracked Object Pixel Bounding Boxes */}
      {trackedObjects.map((obj) => {
        const isSelected = selectedObjectId === obj.id || obj.isHighlighted;
        const pct = Math.round(obj.confidence * 100);
        return (
          <div
            key={obj.id}
            style={{
              left: `${obj.bbox.x * 100}%`,
              top: `${obj.bbox.y * 100}%`,
              width: `${obj.bbox.width * 100}%`,
              height: `${obj.bbox.height * 100}%`,
              willChange: 'left, top',
              transition: 'left 0.1s linear, top 0.1s linear',
            }}
            className="absolute pointer-events-auto"
          >
            <button
              type="button"
              onClick={() => {
                setSelectedObjectId(obj.id);
                onInspectObject(obj);
              }}
              className={`w-full h-full relative text-left cursor-pointer border-2 ${
                isSelected ? 'border-yellow-400 bg-yellow-400/15' : 'border-cyan-400 bg-cyan-400/10'
              }`}
            >
              <span className="absolute -top-6 left-0 px-1.5 py-0.5 bg-slate-950 border border-cyan-400 text-[8px] font-pixel text-cyan-300 whitespace-nowrap">
                {obj.label} {pct}%
              </span>
            </button>

            {obj.suggested3dModel && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onSpawnSuggested3D(obj.suggested3dModel!, obj.label, obj.center.x, obj.center.y);
                }}
                className="mt-1 px-2 py-1 text-[8px] font-pixel pixel-btn-amber text-yellow-300 cursor-pointer whitespace-nowrap"
              >
                [3D MODEL]
              </button>
            )}
          </div>
        );
      })}

      {/* OCR Blocks */}
      {ocrBlocks.slice(0, 4).map((ocr, i) => (
        <div
          key={`ocr_${i}`}
          style={{ left: `${ocr.bbox.x * 100}%`, top: `${ocr.bbox.y * 100}%` }}
          className="absolute px-1.5 py-0.5 bg-slate-950 border border-emerald-400 text-[8px] font-mono text-emerald-300 truncate"
        >
          OCR: {ocr.text}
        </div>
      ))}

      {/* Scene Summary Box */}
      {(cameraActive || aiActive) && (
        <div className="absolute top-20 left-4 max-w-xs pixel-box p-3 text-[9px] text-cyan-300 pointer-events-auto space-y-1">
          <div className="text-yellow-400 font-pixel">ZONE: {environmentType}</div>
          <p className="text-slate-100 font-mono leading-relaxed">{sceneSummary}</p>
          {attentionPrompt && (
            <div className="text-amber-400 flex items-center gap-1 pt-1">
              <AlertTriangle className="w-3 h-3 shrink-0" />
              <span>{attentionPrompt}</span>
            </div>
          )}
        </div>
      )}

      {/* Speech Transcription & Audio Visualizer Floating Bar */}
      <div className="absolute bottom-32 left-1/2 -translate-x-1/2 z-35 w-[min(600px,92vw)] pointer-events-none">
        {(micActive || voiceState !== 'idle' || activeTranscript) && (
          <div className="pixel-box p-2.5 flex items-center gap-3 text-[9px] text-cyan-300 pointer-events-auto shadow-2xl">
            <div className="w-6 h-6 flex items-center justify-center bg-cyan-950 border border-cyan-400 text-cyan-300 shrink-0">
              {voiceState === 'ai_speaking' ? <Volume2 className="w-3.5 h-3.5 text-yellow-400 animate-bounce" /> : <Mic className="w-3.5 h-3.5" />}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-[7px] font-pixel text-yellow-400">
                {voiceState === 'user_speaking' ? 'LISTENING...' : voiceState === 'ai_speaking' ? 'AI SPEAKING...' : 'VOICE ACTIVE'}
              </div>
              <p className="mt-0.5 text-slate-100 font-mono truncate">{activeTranscript || 'READY FOR INPUT...'}</p>
            </div>
          </div>
        )}
      </div>

      {/* Info Panel */}
      {infoPanel && (
        <div className="absolute top-20 right-4 w-72 pixel-box p-4 text-[9px] pointer-events-auto space-y-2">
          <div className="flex items-center justify-between text-yellow-400 font-pixel">
            <span>{infoPanel.title}</span>
            <button type="button" onClick={() => setInfoPanel(null)} className="cursor-pointer">
              <X className="w-4 h-4 text-cyan-400" />
            </button>
          </div>
          <p className="text-slate-200 font-mono leading-relaxed">{infoPanel.body}</p>
        </div>
      )}
    </div>
  );
};
