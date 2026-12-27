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

  const barMultipliers = [0.4, 0.7, 1.0, 0.8, 0.5];

  return (
    <div className="fixed bottom-1 sm:bottom-2 left-1/2 -translate-x-1/2 z-40 w-[min(940px,96vw)] pb-[max(0.2rem,env(safe-area-inset-bottom))] pointer-events-none flex flex-col gap-1">
      <div className="bg-black/35 backdrop-blur-md border border-white/10 rounded-sm p-1.5 sm:p-2 pointer-events-auto flex flex-col gap-1.5 text-[7px] sm:text-[7.5px] text-cyan-200">
        {/* Controls and Input Area */}
        <div className="flex flex-wrap items-center gap-1 sm:gap-1.5">
          {/* Voice button + meter */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onVoiceAction}
              className={`px-1.5 py-1 rounded-xs font-pixel pixel-btn cursor-pointer whitespace-nowrap text-[6.5px] sm:text-[7px] ${
                micActive ? 'text-emerald-300 border-emerald-400/40 bg-emerald-950/40' : 'text-slate-300'
              }`}
            >
              {micActive ? 'MIC:ON' : 'MIC:OFF'}
            </button>

            <div className="flex items-center gap-0.5 h-6 px-1 bg-black/40 border border-white/10 rounded-xs">
              {barMultipliers.map((mult, i) => {
                const activeLevel = micActive ? Math.max(0.15, Math.min(1, micLevel * mult * 1.5)) : 0.15;
                return (
                  <span
                    key={i}
                    style={{ height: `${Math.round(activeLevel * 12)}px` }}
                    className={`w-0.5 rounded-xs ${micActive ? 'bg-emerald-400' : 'bg-slate-600'}`}
                  />
                );
              })}
              <span className="ml-1 text-[6.5px] font-pixel text-amber-300">
                {VOICE_STATE_LABELS[voiceState]}
              </span>
            </div>

            {voiceState === 'ai_speaking' && (
              <button
                type="button"
                onClick={onInterruptAi}
                className="px-1.5 py-1 rounded-xs font-pixel pixel-btn-amber text-amber-200 cursor-pointer whitespace-nowrap text-[6.5px]"
              >
                [СТОП]
              </button>
            )}
          </div>

          {/* Text input */}
          <form onSubmit={handleSubmit} className="flex-1 min-w-[140px] flex items-center gap-1">
            <input
              type="text"
              value={inputText}
              onChange={(e) => setInputText(e.target.value)}
              placeholder="Вопрос или команда..."
              className="flex-1 px-2 py-1 bg-black/40 border border-white/15 focus:border-cyan-400 text-slate-100 placeholder:text-slate-500 focus:outline-none font-mono text-[8px] rounded-xs"
            />
            <button
              type="submit"
              disabled={!inputText.trim()}
              className="px-2 py-1 rounded-xs font-pixel pixel-btn text-cyan-300 disabled:opacity-40 cursor-pointer whitespace-nowrap text-[6.5px]"
            >
              <Send className="w-2.5 h-2.5 inline mr-0.5" /> ВВОД
            </button>
          </form>

          {/* Quick AI & Scan Toggles */}
          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={onToggleContinuousListening}
              title="Автоматический захват речи"
              className={`px-1.5 py-1 rounded-xs font-pixel pixel-btn cursor-pointer whitespace-nowrap text-[6.5px] ${
                settings.continuousListening ? 'text-emerald-300 border-emerald-400/40' : 'text-slate-400'
              }`}
            >
              <Radio className="w-2 h-2 inline mr-0.5" /> AUTO
            </button>

            <button
              type="button"
              onClick={onScanNow}
              title="Принудительный анализ кадра"
              className="px-1.5 py-1 rounded-xs font-pixel pixel-btn text-cyan-300 cursor-pointer whitespace-nowrap text-[6.5px]"
            >
              <ScanEye className="w-2 h-2 inline mr-0.5" /> SCAN
            </button>
          </div>
        </div>

        {/* Drawer Tabs Navigation */}
        <div className="flex items-center gap-1 pt-1 border-t border-white/8 overflow-x-auto nexus-scroll font-pixel text-[6.5px] sm:text-[7px]">
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'objects' ? null : 'objects')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'objects' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            ОБЪЕКТЫ ({trackedObjects.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'chat' ? null : 'chat')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'chat' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            ДИАЛОГ ({messages.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'models3d' ? null : 'models3d')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'models3d' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            3D ({objects3D.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'device' ? null : 'device')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'device' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            УСТРОЙСТВА
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'memory' ? null : 'memory')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'memory' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            ПАМЯТЬ
          </button>
          <button
            type="button"
            onClick={() => setActiveDrawer(activeDrawer === 'settings' ? null : 'settings')}
            className={`px-1.5 py-0.5 rounded-xs pixel-btn cursor-pointer whitespace-nowrap ${
              activeDrawer === 'settings' ? 'text-amber-300 border-amber-400/50 bg-amber-950/40' : 'text-slate-300'
            }`}
          >
            ЯДРО AI
          </button>
        </div>
      </div>
    </div>
  );
};
