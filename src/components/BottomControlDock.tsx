import React, { useState } from 'react';
import { Box, MessageSquare, Mic, Radio, ScanEye, Send, Settings, SlidersHorizontal, VolumeX } from 'lucide-react';
import { useNexusStore, type ActiveDrawerTab } from '../store/useNexusStore';

interface BottomControlDockProps {
  onSendText: (text: string) => void;
  onVoiceAction: () => void;
  onInterruptAi: () => void;
  onScanNow: () => void;
  onToggleContinuousListening: () => void;
}

const VOICE_STATE_LABELS: Record<string, string> = {
  idle: 'IDLE',
  listening: 'READY',
  user_speaking: 'REC',
  thinking: 'THINK',
  ai_speaking: 'TALK',
};

export const BottomControlDock: React.FC<BottomControlDockProps> = ({
  onSendText,
  onVoiceAction,
  onInterruptAi,
  onScanNow,
  onToggleContinuousListening,
}) => {
  const [inputText, setInputText] = useState('');
  const {
    micActive,
    micLevel,
    voiceState,
    settings,
    activeDrawer,
    setActiveDrawer,
    trackedObjects,
    objects3D,
    messages,
    hudCollapsed,
  } = useNexusStore();

  if (hudCollapsed) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = inputText.trim();
    if (!trimmed) return;
    onSendText(trimmed);
    setInputText('');
  };

  const toggleTab = (tab: Exclude<ActiveDrawerTab, null>) => {
    setActiveDrawer(activeDrawer === tab ? null : tab);
  };

  const barMultipliers = [0.4, 0.7, 1.0, 0.8, 0.5];

  return (
    <div className="fixed bottom-4 left-1/2 -translate-x-1/2 z-40 w-[min(980px,95vw)] pointer-events-none flex flex-col gap-2">
      <div className="pixel-box p-3 pointer-events-auto flex flex-col gap-2.5 text-[9px] text-cyan-300">
        <div className="flex flex-wrap items-center gap-2">
          {/* Voice button + meter */}
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onVoiceAction}
              className={`px-3 py-2 font-pixel pixel-btn cursor-pointer whitespace-nowrap ${
                micActive ? 'text-emerald-300 border-emerald-400 bg-emerald-950/40' : 'text-slate-300'
              }`}
            >
              {micActive ? 'MIC:ON' : 'MIC:OFF'}
            </button>

            <div className="flex items-center gap-0.5 h-8 px-2 bg-slate-900 border border-slate-700 rounded">
              {barMultipliers.map((mult, i) => {
                const activeLevel = micActive ? Math.max(0.15, Math.min(1, micLevel * mult * 1.5)) : 0.15;
                return (
                  <span
                    key={i}
                    style={{ height: `${Math.round(activeLevel * 18)}px` }}
                    className={`w-1 rounded-sm ${micActive ? 'bg-emerald-400' : 'bg-slate-600'}`}
                  />
                );
              })}
              <span className="ml-1 text-[8px] font-pixel text-yellow-400">
                {VOICE_STATE_LABELS[voiceState]}
              </span>
            </div>

            {voiceState === 'ai_speaking' && (
              <button
                type="button"
                onClick={onInterruptAi}
                className="px-2.5 py-2 font-pixel pixel-btn-amber text-yellow-200 cursor-pointer whitespace-nowrap"
              >
                [STOP]
              </button>
            )}
          </div>

          {/* Text input */}
          <form onSubmit={handleSubmit} className="flex-1 min-w-[200px] flex items-center gap-1.5">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Введите запрос или команду..."
              className="flex-1 px-3 py-2 bg-slate-900 border-2 border-cyan-400/70 text-slate-100 placeholder:text-slate-500 focus:outline-none focus:border-cyan-300 font-mono text-[10px]"
            />
            <button
              type="submit"
              disabled={!inputText.trim()}
              className="px-3 py-2 font-pixel pixel-btn text-cyan-300 disabled:opacity-40 cursor-pointer whitespace-nowrap"
            >
              <Send className="w-3.5 h-3.5 inline mr-1" /> SEND
            </button>
          </form>

          <button
            type="button"
            onClick={onToggleContinuousListening}
            className={`px-2.5 py-2 font-pixel pixel-btn cursor-pointer whitespace-nowrap ${
              settings.continuousListening ? 'text-emerald-300 border-emerald-400' : 'text-slate-400'
            }`}
          >
            <Radio className="w-3.5 h-3.5 inline mr-1" /> AUTO
          </button>

          <button
            type="button"
            onClick={onScanNow}
            className="px-2.5 py-2 font-pixel pixel-btn text-cyan-300 cursor-pointer whitespace-nowrap"
          >
            <ScanEye className="w-3.5 h-3.5 inline mr-1" /> SCAN
          </button>
        </div>

        {/* Drawer navigation */}
        <div className="flex items-center gap-1.5 pt-2 border-t border-cyan-900/60 overflow-x-auto font-pixel text-[8px]">
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'objects' ? null : 'objects')}
            className={`px-2.5 py-1.5 pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'objects' ? 'text-yellow-300 border-yellow-400' : 'text-slate-300'
            }`}
          >
            OBJECTS ({trackedObjects.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'chat' ? null : 'chat')}
            className={`px-2.5 py-1.5 pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'chat' ? 'text-yellow-300 border-yellow-400' : 'text-slate-300'
            }`}
          >
            CHAT ({messages.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'models3d' ? null : 'models3d')}
            className={`px-2.5 py-1.5 pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'models3d' ? 'text-yellow-300 border-yellow-400' : 'text-slate-300'
            }`}
          >
            3D ({objects3D.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'device' ? null : 'device')}
            className={`px-2.5 py-1.5 pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'device' ? 'text-yellow-300 border-yellow-400' : 'text-slate-300'
            }`}
          >
            DEVICES / XR
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'settings' ? null : 'settings')}
            className={`px-2.5 py-1.5 pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'settings' ? 'text-yellow-300 border-yellow-400' : 'text-slate-300'
            }`}
          >
            AI CORE
          </button>
        </div>
      </div>
    </div>
  );
};
