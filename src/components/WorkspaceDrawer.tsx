import React, { useRef } from 'react';
import {
  Box,
  Camera,
  CheckCircle2,
  Eye,
  EyeOff,
  Glasses,
  Layers,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { useNexusStore } from '../store/useNexusStore';
import type {
  DetectedObject,
  GeminiModelId,
  NexusSettings,
  SpatialObject3D,
} from '../types/nexus';

interface WorkspaceDrawerProps {
  onSelectCamera: (deviceId: string) => void;
  onSwitchCameraFacing: () => void;
  onSelectMic: (deviceId: string) => void;
  onRestartMedia: () => void;
  onUpdateSettings: (patch: Partial<NexusSettings>) => void;
  onUpload3DFile: (file: File) => Promise<void>;
  onAddBuiltin3D: (preset: NonNullable<SpatialObject3D['proceduralPreset']>, label: string) => void;
  onUpdate3DTransform: (id: string, patch: Partial<SpatialObject3D>) => void;
  onDelete3D: (id: string) => void;
  onInspectObject: (obj: DetectedObject) => void;
  onStartXrMode: (mode: 'immersive-ar' | 'immersive-vr') => void;
  onClearHud: () => void;
}

const BUILTIN_ASSEMBLIES: Array<{
  preset: NonNullable<SpatialObject3D['proceduralPreset']>;
  label: string;
  desc: string;
}> = [
  { preset: 'electric_motor', label: 'Электродвигатель', desc: 'Статор, ротор, рёбра охлаждения и клеммная коробка' },
  { preset: 'planetary_gear', label: 'Планетарный редуктор', desc: 'Солнечная шестерня, сателлиты и коронное кольцо' },
  { preset: 'sensor_array', label: 'Оптический модуль', desc: 'Многоканальная матрица камер и дальномеров' },
  { preset: 'spatial_frame', label: 'Пространственный маркер', desc: 'Калибровочный 3D-ориентир координатной сетки' },
];

export const WorkspaceDrawer: React.FC<WorkspaceDrawerProps> = ({
  onSelectCamera,
  onSwitchCameraFacing,
  onSelectMic,
  onRestartMedia,
  onUpdateSettings,
  onUpload3DFile,
  onAddBuiltin3D,
  onUpdate3DTransform,
  onDelete3D,
  onInspectObject,
  onStartXrMode,
  onClearHud,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const {
    activeDrawer,
    setActiveDrawer,
    trackedObjects,
    ocrBlocks,
    gestures,
    detectedActions,
    sceneSummary,
    messages,
    clearMessages,
    objects3D,
    selected3DId,
    setSelected3DId,
    cameras,
    microphones,
    selectedCameraId,
    selectedMicId,
    capabilities,
    settings,
    modelsCatalog,
    apiKeyConfigured,
    hudCollapsed,
  } = useNexusStore();

  if (!activeDrawer || hudCollapsed) return null;

  const selected3DObj = objects3D.find((o) => o.id === selected3DId) || objects3D[0] || null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    await onUpload3DFile(file);
  };

  return (
    <aside className="fixed bottom-36 left-1/2 -translate-x-1/2 z-40 w-[min(980px,95vw)] max-h-[54vh] bg-slate-950/92 border border-slate-700/75 rounded-xl flex flex-col overflow-hidden">
      {/* Drawer Header */}
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800 shrink-0">
        <h2 className="font-display text-sm font-semibold text-slate-100">
          {activeDrawer === 'objects' && 'Распознанные объекты и анализ сцены'}
          {activeDrawer === 'chat' && 'Контекстный журнал диалога'}
          {activeDrawer === 'models3d' && 'Пространственные 3D-объекты и WebXR'}
          {activeDrawer === 'device' && 'Камеры, микрофоны и диагностика PICO / WebXR'}
          {activeDrawer === 'settings' && 'Конфигурация AI-ядра Google Gemini'}
        </h2>
        <div className="flex items-center gap-2">
          {activeDrawer === 'objects' && (
            <button
              type="button"
              onClick={onClearHud}
              className="px-2.5 py-1 text-xs text-slate-300 bg-slate-900 border border-slate-700 rounded hover:border-slate-500 cursor-pointer"
            >
              Очистить метки HUD
            </button>
          )}
          {activeDrawer === 'chat' && messages.length > 0 && (
            <button
              type="button"
              onClick={clearMessages}
              className="flex items-center gap-1 px-2.5 py-1 text-xs text-rose-300 bg-slate-900 border border-slate-700 rounded hover:border-rose-500/60 cursor-pointer"
            >
              <Trash2 className="w-3 h-3" />
              <span>Очистить историю</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveDrawer(null)}
            className="p-1 text-slate-400 hover:text-white cursor-pointer"
            aria-label="Закрыть панель"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Drawer Content */}
      <div className="p-4 overflow-y-auto nexus-scroll text-xs space-y-4">
        {/* TAB 1: OBJECTS & VISION */}
        {activeDrawer === 'objects' && (
          <div className="space-y-4">
            <div className="p-3 bg-slate-900/75 border border-slate-800 rounded-lg space-y-1.5">
              <div className="text-slate-400">Текущая сцена</div>
              <div className="text-slate-100">{sceneSummary}</div>
              {gestures.length > 0 && (
                <div className="text-cyan-300">Жесты: {gestures.join(', ')}</div>
              )}
              {detectedActions.length > 0 && (
                <div className="text-amber-300">Действия: {detectedActions.join(', ')}</div>
              )}
            </div>

            {trackedObjects.length === 0 ? (
              <div className="py-6 text-center text-slate-400">
                Объекты не определены. Наведите камеру на предмет и включите AI.
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {trackedObjects.map((obj) => (
                  <div
                    key={obj.id}
                    className="p-3 bg-slate-900/80 border border-slate-800 rounded-lg flex flex-col justify-between gap-2"
                  >
                    <div>
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-semibold text-slate-100">{obj.label}</span>
                        <span className="font-mono-tabular text-cyan-300">
                          {obj.id} · {Math.round(obj.confidence * 100)}%
                        </span>
                      </div>
                      <p className="mt-1 text-slate-300 leading-relaxed">{obj.description}</p>
                      {obj.ocrText && (
                        <p className="mt-1 text-emerald-300 font-mono-tabular">
                          OCR: {obj.ocrText}
                        </p>
                      )}
                      <div className="mt-2 text-[11px] text-slate-400 font-mono-tabular">
                        Наблюдений: {obj.observationCount} · Координаты: ({obj.center.x.toFixed(2)}, {obj.center.y.toFixed(2)})
                      </div>
                    </div>
                    <div className="flex items-center gap-2 pt-2 border-t border-slate-800">
                      <button
                        type="button"
                        onClick={() => onInspectObject(obj)}
                        className="px-2.5 py-1 text-xs bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 rounded hover:bg-cyan-500/25 cursor-pointer"
                      >
                        Спросить AI об объекте
                      </button>
                      {obj.suggested3dModel && (
                        <button
                          type="button"
                          onClick={() =>
                            onAddBuiltin3D(
                              (obj.suggested3dModel as NonNullable<SpatialObject3D['proceduralPreset']>) || 'electric_motor',
                              obj.label
                            )
                          }
                          className="px-2.5 py-1 text-xs bg-amber-500/15 border border-amber-400/50 text-amber-200 rounded hover:bg-amber-500/25 cursor-pointer"
                        >
                          3D-модель
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {ocrBlocks.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-slate-400 font-medium">Распознанный текст (OCR)</div>
                <div className="flex flex-wrap gap-2">
                  {ocrBlocks.map((b, i) => (
                    <span
                      key={i}
                      className="px-2 py-1 bg-slate-900 border border-emerald-500/30 rounded text-emerald-200 font-mono-tabular"
                    >
                      {b.text}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* TAB 2: CHAT HISTORY */}
        {activeDrawer === 'chat' && (
          <div className="space-y-2.5">
            {messages.length === 0 ? (
              <div className="py-6 text-center text-slate-400">
                История диалога пуста. Задайте вопрос голосом или в поле ниже.
              </div>
            ) : (
              messages.map((m) => (
                <div
                  key={m.id}
                  className={`p-3 rounded-lg border ${
                    m.role === 'user'
                      ? 'bg-slate-900 border-slate-700 ml-8'
                      : m.role === 'system'
                        ? 'bg-amber-950/30 border-amber-500/30'
                        : 'bg-cyan-950/25 border-cyan-500/30 mr-8'
                  }`}
                >
                  <div className="flex items-center justify-between text-[11px] text-slate-400 mb-1">
                    <span className="font-medium text-slate-200">
                      {m.role === 'user' ? 'Вы' : m.role === 'system' ? 'Система' : 'NEXUS AI'}
                    </span>
                    <span className="font-mono-tabular">
                      {new Date(m.timestamp).toLocaleTimeString()}
                      {m.model ? ` · ${m.model}` : ''}
                    </span>
                  </div>
                  <div className="text-slate-100 whitespace-pre-wrap leading-relaxed">{m.text}</div>
                </div>
              ))
            )}
          </div>
        )}

        {/* TAB 3: 3D MODELS & SPATIAL PLACEMENT */}
        {activeDrawer === 'models3d' && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 p-3 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div>
                <div className="font-medium text-slate-100">Загрузка 3D-моделей с устройства</div>
                <div className="text-slate-400 mt-0.5">
                  Поддерживаемые форматы: GLB, GLTF, OBJ, FBX, USDZ (до 50 МБ)
                </div>
              </div>
              <div className="flex items-center gap-2">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".glb,.gltf,.obj,.fbx,.usdz"
                  onChange={handleFileChange}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-cyan-500/20 border border-cyan-400/60 text-cyan-100 rounded-lg hover:bg-cyan-500/30 cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>Загрузить 3D-файл</span>
                </button>
              </div>
            </div>

            {/* Built-in procedural engineering assemblies */}
            <div>
              <div className="text-slate-400 mb-2">Встроенные инженерные 3D-сборки для быстрого анализа</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                {BUILTIN_ASSEMBLIES.map((a) => (
                  <button
                    key={a.preset}
                    type="button"
                    onClick={() => onAddBuiltin3D(a.preset, a.label)}
                    className="p-2.5 text-left bg-slate-900 border border-slate-800 rounded-lg hover:border-cyan-500/50 transition-colors cursor-pointer"
                  >
                    <div className="flex items-center gap-1.5 text-slate-100 font-medium">
                      <Box className="w-3.5 h-3.5 text-cyan-400 shrink-0" />
                      <span>{a.label}</span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400 line-clamp-2">{a.desc}</div>
                  </button>
                ))}
              </div>
            </div>

            {/* Active 3D Objects Library & Inspector */}
            {objects3D.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-800">
                <div className="space-y-2">
                  <div className="text-slate-400 flex items-center gap-1.5">
                    <Layers className="w-3.5 h-3.5" />
                    <span>Размещённые модели ({objects3D.length})</span>
                  </div>
                  {objects3D.map((obj) => (
                    <div
                      key={obj.id}
                      onClick={() => setSelected3DId(obj.id)}
                      className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 cursor-pointer ${
                        selected3DObj?.id === obj.id
                          ? 'bg-cyan-950/35 border-cyan-400/60'
                          : 'bg-slate-900 border-slate-800 hover:border-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-medium text-slate-100 truncate">{obj.name}</div>
                        <div className="text-[11px] text-slate-400 font-mono-tabular">
                          {obj.format.toUpperCase()} · {obj.placementMode === 'spatial_xr' ? 'Spatial XR' : 'Screen Overlay'} · Слой: {obj.layer}
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onUpdate3DTransform(obj.id, { visible: !obj.visible });
                          }}
                          className="p-1.5 text-slate-300 hover:text-white cursor-pointer"
                          title={obj.visible ? 'Скрыть' : 'Показать'}
                        >
                          {obj.visible ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                        </button>
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            onDelete3D(obj.id);
                          }}
                          className="p-1.5 text-rose-400 hover:text-rose-200 cursor-pointer"
                          title="Удалить модель"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>

                {selected3DObj && (
                  <div className="p-3 bg-slate-900/90 border border-slate-800 rounded-lg space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold text-slate-100">{selected3DObj.name}</span>
                      <div className="flex items-center gap-1 bg-slate-950 p-0.5 rounded border border-slate-800">
                        <button
                          type="button"
                          onClick={() => onUpdate3DTransform(selected3DObj.id, { placementMode: 'screen_overlay' })}
                          className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                            selected3DObj.placementMode === 'screen_overlay'
                              ? 'bg-cyan-500/25 text-cyan-100'
                              : 'text-slate-400'
                          }`}
                        >
                          Screen Overlay
                        </button>
                        <button
                          type="button"
                          onClick={() => onUpdate3DTransform(selected3DObj.id, { placementMode: 'spatial_xr' })}
                          className={`px-2 py-0.5 text-[11px] rounded cursor-pointer ${
                            selected3DObj.placementMode === 'spatial_xr'
                              ? 'bg-cyan-500/25 text-cyan-100'
                              : 'text-slate-400'
                          }`}
                        >
                          Spatial XR
                        </button>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                      <label className="space-y-1">
                        <span className="text-slate-400 flex justify-between">
                          <span>Масштаб</span>
                          <span className="font-mono-tabular">{selected3DObj.scale.toFixed(2)}×</span>
                        </span>
                        <input
                          type="range"
                          min="0.1"
                          max="3.5"
                          step="0.05"
                          value={selected3DObj.scale}
                          onChange={(e) =>
                            onUpdate3DTransform(selected3DObj.id, { scale: Number(e.target.value) })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 flex justify-between">
                          <span>Прозрачность</span>
                          <span className="font-mono-tabular">{Math.round(selected3DObj.opacity * 100)}%</span>
                        </span>
                        <input
                          type="range"
                          min="0.1"
                          max="1"
                          step="0.05"
                          value={selected3DObj.opacity}
                          onChange={(e) =>
                            onUpdate3DTransform(selected3DObj.id, { opacity: Number(e.target.value) })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 flex justify-between">
                          <span>Поворот Y</span>
                          <span className="font-mono-tabular">{Math.round((selected3DObj.rotation[1] * 180) / Math.PI)}°</span>
                        </span>
                        <input
                          type="range"
                          min={-Math.PI}
                          max={Math.PI}
                          step="0.05"
                          value={selected3DObj.rotation[1]}
                          onChange={(e) =>
                            onUpdate3DTransform(selected3DObj.id, {
                              rotation: [selected3DObj.rotation[0], Number(e.target.value), selected3DObj.rotation[2]],
                            })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </label>

                      <label className="space-y-1">
                        <span className="text-slate-400 flex justify-between">
                          <span>Глубина Z</span>
                          <span className="font-mono-tabular">{selected3DObj.position[2].toFixed(2)} м</span>
                        </span>
                        <input
                          type="range"
                          min="-6"
                          max="-0.6"
                          step="0.1"
                          value={selected3DObj.position[2]}
                          onChange={(e) =>
                            onUpdate3DTransform(selected3DObj.id, {
                              position: [selected3DObj.position[0], selected3DObj.position[1], Number(e.target.value)],
                            })
                          }
                          className="w-full accent-cyan-400"
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-slate-400">
                      Перетаскивайте 3D-объект прямо мышью или касанием по экрану камеры.
                    </p>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* TAB 4: HARDWARE DEVICES & PICO/WEBXR DIAGNOSTICS */}
        {activeDrawer === 'device' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3 p-3 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div className="font-medium text-slate-100 flex items-center justify-between gap-2">
                <span className="flex items-center gap-1.5">
                  <Camera className="w-3.5 h-3.5 text-cyan-400" />
                  <span>Камера и видеопоток</span>
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={onRestartMedia}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] bg-cyan-500/15 border border-cyan-500/40 text-cyan-200 rounded hover:bg-cyan-500/25 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Перезапустить A/V</span>
                  </button>
                  <button
                    type="button"
                    onClick={onSwitchCameraFacing}
                    className="flex items-center gap-1 px-2 py-1 text-[11px] bg-slate-950 border border-slate-700 rounded hover:border-cyan-400 cursor-pointer"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Переключить</span>
                  </button>
                </div>
              </div>

              <label className="block space-y-1">
                <span className="text-slate-400">Выбор камеры (встроенная / USB / внешняя)</span>
                <select
                  value={selectedCameraId}
                  onChange={(e) => onSelectCamera(e.target.value)}
                  className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                >
                  <option value="">По умолчанию</option>
                  {cameras.map((cam) => (
                    <option key={cam.deviceId} value={cam.deviceId}>
                      {cam.label} {cam.isExternal ? '(Внешняя)' : ''}
                    </option>
                  ))}
                </select>
              </label>

              <div className="grid grid-cols-2 gap-2">
                <label className="block space-y-1">
                  <span className="text-slate-400">Разрешение</span>
                  <select
                    value={settings.cameraResolution}
                    onChange={(e) =>
                      onUpdateSettings({
                        cameraResolution: e.target.value as NexusSettings['cameraResolution'],
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value="480p">480p</option>
                    <option value="720p">720p (HD)</option>
                    <option value="1080p">1080p (Full HD)</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400">Частота кадров</span>
                  <select
                    value={settings.cameraFps}
                    onChange={(e) =>
                      onUpdateSettings({
                        cameraFps: Number(e.target.value) as NexusSettings['cameraFps'],
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value={15}>15 FPS</option>
                    <option value={30}>30 FPS</option>
                    <option value={60}>60 FPS</option>
                  </select>
                </label>
              </div>

              <div className="pt-2 border-t border-slate-800 space-y-2">
                <label className="block space-y-1">
                  <span className="text-slate-400">Микрофон</span>
                  <select
                    value={selectedMicId}
                    onChange={(e) => onSelectMic(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value="">По умолчанию</option>
                    {microphones.map((mic) => (
                      <option key={mic.deviceId} value={mic.deviceId}>
                        {mic.label}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400 flex justify-between">
                    <span>Чувствительность микрофона</span>
                    <span className="font-mono-tabular">{settings.micSensitivity.toFixed(1)}×</span>
                  </span>
                  <input
                    type="range"
                    min="0.4"
                    max="3.0"
                    step="0.1"
                    value={settings.micSensitivity}
                    onChange={(e) => onUpdateSettings({ micSensitivity: Number(e.target.value) })}
                    className="w-full accent-emerald-400"
                  />
                </label>

                <div className="flex flex-wrap gap-4 pt-1">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.noiseSuppression}
                      onChange={(e) => onUpdateSettings({ noiseSuppression: e.target.checked })}
                      className="accent-emerald-400"
                    />
                    <span>Шумоподавление</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={settings.echoCancellation}
                      onChange={(e) => onUpdateSettings({ echoCancellation: e.target.checked })}
                      className="accent-emerald-400"
                    />
                    <span>Подавление эха</span>
                  </label>
                </div>
              </div>
            </div>

            {/* Device & PICO VR Capabilities Matrix */}
            <div className="space-y-3 p-3 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div className="font-medium text-slate-100 flex items-center gap-1.5">
                <Glasses className="w-3.5 h-3.5 text-cyan-400" />
                <span>Диагностика устройства и WebXR / PICO VR</span>
              </div>

              {capabilities ? (
                <>
                  <dl className="grid grid-cols-2 gap-y-1.5 gap-x-3 text-[11px]">
                    <dt className="text-slate-400">Платформа</dt>
                    <dd className="text-slate-100 font-mono-tabular uppercase">{capabilities.platform}</dd>

                    <dt className="text-slate-400">WebXR API</dt>
                    <dd className="text-slate-100">{capabilities.hasWebXR ? 'Доступен' : 'Не поддерживается'}</dd>

                    <dt className="text-slate-400">PICO Passthrough / AR</dt>
                    <dd className="text-slate-100">
                      {capabilities.supportsImmersiveAR ? 'Поддерживается' : 'Недоступно'}
                    </dd>

                    <dt className="text-slate-400">Immersive VR</dt>
                    <dd className="text-slate-100">
                      {capabilities.supportsImmersiveVR ? 'Поддерживается' : 'Недоступно'}
                    </dd>

                    <dt className="text-slate-400">Hit Test и Anchors</dt>
                    <dd className="text-slate-100">
                      {capabilities.supportsHitTest ? 'Активны в AR' : 'Только Screen Overlay'}
                    </dd>

                    <dt className="text-slate-400">Графика</dt>
                    <dd className="text-slate-100">
                      {capabilities.hasWebGPU ? 'WebGPU + WebGL2' : capabilities.hasWebGL2 ? 'WebGL2' : 'WebGL'}
                      {capabilities.isSoftwareWebGL ? ' (Программный)' : ''}
                    </dd>
                  </dl>

                  {capabilities.limitations.length > 0 && (
                    <div className="p-2.5 bg-slate-950/80 border border-amber-500/30 rounded text-[11px] text-amber-200 space-y-1">
                      {capabilities.limitations.map((lim, i) => (
                        <div key={i}>• {lim}</div>
                      ))}
                    </div>
                  )}

                  <div className="flex flex-wrap gap-2 pt-1">
                    <button
                      type="button"
                      disabled={!capabilities.supportsImmersiveAR}
                      onClick={() => onStartXrMode('immersive-ar')}
                      className="px-3 py-1.5 text-xs bg-cyan-500/20 border border-cyan-400/60 text-cyan-100 rounded disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Запустить Passthrough AR
                    </button>
                    <button
                      type="button"
                      disabled={!capabilities.supportsImmersiveVR}
                      onClick={() => onStartXrMode('immersive-vr')}
                      className="px-3 py-1.5 text-xs bg-slate-800 border border-slate-600 text-slate-100 rounded disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer"
                    >
                      Запустить Immersive VR
                    </button>
                  </div>
                </>
              ) : (
                <div className="text-slate-400">Определение возможностей браузера...</div>
              )}
            </div>
          </div>
        )}

        {/* TAB 5: AI ENGINE CONFIGURATION */}
        {activeDrawer === 'settings' && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3 p-3 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-100">Выбор модели Google Gemini</span>
                <span className={`text-[11px] flex items-center gap-1 ${apiKeyConfigured ? 'text-emerald-300' : 'text-amber-300'}`}>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{apiKeyConfigured ? 'API-ключ активен на сервере' : 'Требуется GEMINI_API_KEY'}</span>
                </span>
              </div>

              <div className="space-y-2">
                {modelsCatalog.map((m) => (
                  <label
                    key={m.id}
                    className={`block p-2.5 rounded-lg border cursor-pointer transition-colors ${
                      settings.selectedModel === m.id
                        ? 'bg-cyan-950/35 border-cyan-400/60'
                        : 'bg-slate-950/70 border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 font-medium text-slate-100">
                        <input
                          type="radio"
                          name="gemini-model"
                          checked={settings.selectedModel === m.id}
                          onChange={() =>
                            onUpdateSettings({
                              selectedModel: m.id as GeminiModelId,
                              liveModeEnabled: m.id === 'gemini-4-live' ? true : settings.liveModeEnabled,
                            })
                          }
                          className="accent-cyan-400"
                        />
                        <span>{m.label}</span>
                      </span>
                      <span className="text-[11px] font-mono-tabular text-slate-400">
                        {m.latencyProfile}
                      </span>
                    </div>
                    <p className="mt-1 pl-5 text-[11px] text-slate-400">{m.description}</p>
                  </label>
                ))}
              </div>
            </div>

            <div className="space-y-3 p-3 bg-slate-900/80 border border-slate-800 rounded-lg">
              <div className="font-medium text-slate-100">Параметры потокового анализа и речи</div>

              <label className="flex items-center justify-between gap-3 p-2 bg-slate-950/70 border border-slate-800 rounded cursor-pointer">
                <span>
                  <span className="block text-slate-100 font-medium">Gemini Live API (двусторонний поток)</span>
                  <span className="text-[11px] text-slate-400">Низкая задержка голоса + перебивание</span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.liveModeEnabled}
                  onChange={(e) => onUpdateSettings({ liveModeEnabled: e.target.checked })}
                  className="accent-cyan-400"
                />
              </label>

              <label className="flex items-center justify-between gap-3 p-2 bg-slate-950/70 border border-slate-800 rounded cursor-pointer">
                <span>
                  <span className="block text-slate-100 font-medium">Проактивные видео-подсказки</span>
                  <span className="text-[11px] text-slate-400">AI реагирует на заметные изменения сцены</span>
                </span>
                <input
                  type="checkbox"
                  checked={settings.proactiveVision}
                  onChange={(e) => onUpdateSettings({ proactiveVision: e.target.checked })}
                  className="accent-cyan-400"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-slate-400">Интервал Vision-анализа</span>
                  <select
                    value={settings.analysisIntervalMs}
                    onChange={(e) => onUpdateSettings({ analysisIntervalMs: Number(e.target.value) })}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value={1500}>1.5 сек (быстро)</option>
                    <option value={2500}>2.5 сек (баланс)</option>
                    <option value={4500}>4.5 сек (экономия)</option>
                    <option value={8000}>8.0 сек (VR-режим)</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400">Разрешение для AI</span>
                  <select
                    value={settings.analysisResolution}
                    onChange={(e) =>
                      onUpdateSettings({
                        analysisResolution: Number(e.target.value) as NexusSettings['analysisResolution'],
                      })
                    }
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value={384}>384 px (быстро)</option>
                    <option value={512}>512 px (баланс)</option>
                    <option value={768}>768 px (OCR/детали)</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400">Голос ассистента</span>
                  <select
                    value={settings.voiceName}
                    onChange={(e) => onUpdateSettings({ voiceName: e.target.value })}
                    className="w-full px-2.5 py-1.5 bg-slate-950 border border-slate-700 rounded text-slate-100"
                  >
                    <option value="Zephyr">Zephyr</option>
                    <option value="Kore">Kore</option>
                    <option value="Puck">Puck</option>
                    <option value="Charon">Charon</option>
                    <option value="Fenrir">Fenrir</option>
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-slate-400 flex justify-between">
                    <span>Порог речи (VAD)</span>
                    <span className="font-mono-tabular">{settings.vadThreshold.toFixed(3)}</span>
                  </span>
                  <input
                    type="range"
                    min="0.01"
                    max="0.15"
                    step="0.005"
                    value={settings.vadThreshold}
                    onChange={(e) => onUpdateSettings({ vadThreshold: Number(e.target.value) })}
                    className="w-full accent-cyan-400"
                  />
                </label>
              </div>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
