import {
  FunctionDeclaration,
  GenerateContentResponse,
  GoogleGenAI,
  LiveServerMessage,
  Modality,
  ThinkingLevel,
  Type,
} from '@google/genai';
import type { IncomingMessage } from 'http';
import type { Server as HttpServer } from 'http';
import { WebSocket, WebSocketServer } from 'ws';
import type {
  AiHudCommand,
  DetectedObject,
  GeminiModelId,
  GeminiModelInfo,
  SpatialCoords,
  VisionAnalysisResult,
} from '../src/types/nexus.ts';
import {
  sanitizeDetectedObjects,
  sanitizeOcrBlocks,
  validateAiCommands,
  validateSingleCommand,
} from './commandValidator.ts';
import { sessionStore } from './sessionStore.ts';
import { getMemoryPromptContext, isCoreSessionAuthorized } from './personalCore.ts';

function getApiKeys(): string[] {
  const configured = [runtimeGeminiKeys.join(','), process.env.GEMINI_API_KEYS || '', process.env.GEMINI_API_KEY || '']
    .flatMap((value) => value.split(/[;,\\s]+/))
    .map((value) => value.trim())
    .filter(Boolean);
  return [...new Set(configured)];
}

let runtimeGeminiKeys: string[] = [];
let activeGeminiKeyIndex = 0;

/** Runtime-only key pool configured from the authenticated settings UI. Never logs or returns secrets. */
export function setRuntimeGeminiKeys(keys: string[]): number {
  runtimeGeminiKeys = [...new Set(keys.map((key) => key.trim()).filter(Boolean))].slice(0, 10);
  activeGeminiKeyIndex = 0;
  return runtimeGeminiKeys.length;
}

function getApiKey(): string {
  const keys = getApiKeys();
  if (!keys.length) return '';
  activeGeminiKeyIndex %= keys.length;
  return keys[activeGeminiKeyIndex];
}

function rotateGeminiKey(): void {
  const keys = getApiKeys();
  if (keys.length > 1) activeGeminiKeyIndex = (activeGeminiKeyIndex + 1) % keys.length;
}

function createClients(apiKey = getApiKey()) {
  const headers = { 'User-Agent': 'aistudio-build' };

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: { headers },
  });

  const liveAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers },
  });

  const ttsAi = new GoogleGenAI({
    apiKey,
    apiVersion: 'v1beta',
    httpOptions: { headers },
  });

  return { ai, liveAi, ttsAi };
}

function getClients() {
  return createClients(getApiKey());
}

export const MODEL_CATALOG: GeminiModelInfo[] = [
  {
    id: 'gemini-4-live',
    label: 'Gemini 4 Live (Голос + Видео)',
    description: 'Нативный двусторонний голосовой и видеопоток в реальном времени с минимальной задержкой через Live API.',
    capabilities: {
      vision: true,
      liveAudioVideo: true,
      reasoning: true,
      structuredCommands: true,
    },
    latencyProfile: 'ultra-low',
  },
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite (Ультрабыстрый Lite)',
    description: 'Ультрабыстрая модель с минимальной задержкой для потокового HUD-анализа сцены, OCR и распознавания объектов.',
    capabilities: {
      vision: true,
      liveAudioVideo: false,
      reasoning: false,
      structuredCommands: true,
    },
    latencyProfile: 'ultra-low',
  },
];

export function isApiKeyConfigured(): boolean {
  return getApiKeys().length > 0;
}

function formatGeminiError(err: unknown): { status: number; message: string; code: string } {
  const raw = err instanceof Error ? err.message : String(err);
  if (!isApiKeyConfigured()) {
    return {
      status: 503,
      code: 'API_KEY_MISSING',
      message: 'API-ключ Google Gemini не настроен на сервере. Добавьте GEMINI_API_KEY в Settings > Secrets.',
    };
  }
  if (/PERMISSION_DENIED|403|API_KEY_INVALID/i.test(raw)) {
    return {
      status: 403,
      code: 'API_KEY_INVALID',
      message: 'Ошибка авторизации Gemini API (403/API_KEY_INVALID). Проверьте GEMINI_API_KEY в Settings > Secrets.',
    };
  }
  if (/RESOURCE_EXHAUSTED|429/i.test(raw)) {
    return {
      status: 429,
      code: 'RESOURCE_EXHAUSTED',
      message: 'Превышен лимит запросов Gemini API (429). Попробуйте уменьшить частоту анализа или выбрать другую модель.',
    };
  }
  if (/NOT_FOUND|404/i.test(raw)) {
    return {
      status: 404,
      code: 'MODEL_NOT_FOUND',
      message: `Выбранная модель недоступна (404): ${raw}`,
    };
  }
  return {
    status: 500,
    code: 'GEMINI_ERROR',
    message: raw || 'Неизвестная ошибка при обращении к Gemini API.',
  };
}

const HUD_TOOL_DECLARATIONS: FunctionDeclaration[] = [
  {
    name: 'dispatch_hud_command',
    description:
      'Отправляет структурированную визуальную команду на HUD-интерфейс или 3D-слой пользователя (подсветка объекта, панель характеристик, стрелка, измерение, размещение 3D-модели, аннотация).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description:
            'Одно из разрешённых действий: highlight_object, show_label, show_information_panel, place_3d_model, show_arrow, draw_path, show_measurement, create_annotation, remove_overlay, focus_camera, explain_object',
        },
        target: { type: Type.STRING, description: 'ID или название целевого объекта в кадре' },
        label: { type: Type.STRING, description: 'Короткий заголовок метки' },
        title: { type: Type.STRING, description: 'Заголовок информационной панели' },
        description: { type: Type.STRING, description: 'Краткое описание объекта или подсказки' },
        body: { type: Type.STRING, description: 'Подробный текст информационной панели' },
        explanation: { type: Type.STRING, description: 'Пояснение устройства или назначения предмета' },
        usage: { type: Type.STRING, description: 'Для чего используется предмет' },
        safetyNote: { type: Type.STRING, description: 'Важное предупреждение или совет по безопасности' },
        confidence: { type: Type.NUMBER, description: 'Уверенность от 0 до 1' },
        overlay: { type: Type.BOOLEAN, description: 'Отобразить ли поверх изображения' },
        modelId: {
          type: Type.STRING,
          description:
            'Для place_3d_model: идентификатор встроенной сборки (electric_motor, planetary_gear, sensor_array, spatial_frame) или имя загруженной пользователем модели',
        },
        scale: { type: Type.NUMBER, description: 'Масштаб 3D-объекта (по умолчанию 1)' },
        reason: { type: Type.STRING, description: 'Причина предложения 3D-модели' },
        text: { type: Type.STRING, description: 'Текст аннотации' },
        valueText: { type: Type.STRING, description: 'Текст измерения для show_measurement' },
        position: {
          type: Type.OBJECT,
          properties: {
            x: { type: Type.NUMBER },
            y: { type: Type.NUMBER },
            z: { type: Type.NUMBER },
          },
          required: ['x', 'y'],
        },
        from: {
          type: Type.OBJECT,
          properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
          required: ['x', 'y'],
        },
        to: {
          type: Type.OBJECT,
          properties: { x: { type: Type.NUMBER }, y: { type: Type.NUMBER } },
          required: ['x', 'y'],
        },
        bbox: {
          type: Type.OBJECT,
          properties: {
            x: { type: Type.NUMBER },
            y: { type: Type.NUMBER },
            width: { type: Type.NUMBER },
            height: { type: Type.NUMBER },
          },
          required: ['x', 'y', 'width', 'height'],
        },
        clearAll: { type: Type.BOOLEAN },
      },
      required: ['action'],
    },
  },
];

export interface AnalyzeFrameInput {
  imageBase64: string;
  mimeType?: string;
  model?: GeminiModelId;
  trackedObjectsSummary?: string;
  spatialSummary?: string;
  loadedModelsSummary?: string;
  recentChatSummary?: string;
  memoryContext?: string;
}

export async function analyzeFrame(input: AnalyzeFrameInput): Promise<VisionAnalysisResult> {
  if (!isApiKeyConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  const { ai } = getClients();
  const startedAt = Date.now();

  const visionModel: GeminiModelId = 'gemini-3.5-flash-lite';

  const systemInstruction = `Ты — ядро компьютерного зрения системы NEXUS AI VISION.
Анализируй кадр с камеры реального времени максимально точно и честно.
Правила:
1. Никогда не выдумывай объекты, которых нет на изображении. Если сцена пустая, тёмная, размытая или объект не распознан, верни пустой массив objects и честно опиши статус в sceneSummary.
2. Координаты bbox (x, y, width, height) нормализованы в диапазоне от 0.0 до 1.0 относительно верхнего левого угла кадра.
3. Распознавай видимый текст (OCR), действия/жесты человека (если видны), тип окружения и объекты.
4. Если виден технический предмет (двигатель, механизм, плата, инструмент, конструкция), можешь указать suggested3dModel: 'electric_motor' | 'planetary_gear' | 'sensor_array' | 'spatial_frame' или предложить команду highlight_object.
5. Отвечай строго на русском языке (кроме оригинального OCR-текста).
6. Выдавай только чётко различимые объекты с высокой уверенностью (confidence >= 0.70).`;

  const contextLines = [
    input.trackedObjectsSummary ? `Ранее отслеживаемые объекты: ${input.trackedObjectsSummary}` : '',
    input.spatialSummary ? `Пространственные координаты: ${input.spatialSummary}` : '',
    input.loadedModelsSummary ? `Загруженные 3D-модели пользователя: ${input.loadedModelsSummary}` : '',
    input.recentChatSummary ? `Контекст диалога: ${input.recentChatSummary}` : '',
    sessionStore.getMemoryPromptContext(),
    input.memoryContext || '',
  ]
    .filter(Boolean)
    .join('\n');

  const promptText = `Проанализируй текущее изображение с камеры.${contextLines ? `\n\nДополнительный контекст:\n${contextLines}` : ''}`;

  const config: Record<string, unknown> = {
    systemInstruction,
    responseMimeType: 'application/json',
    responseSchema: {
      type: Type.OBJECT,
      properties: {
        sceneSummary: {
          type: Type.STRING,
          description: 'Краткое точное описание происходящего в кадре.',
        },
        environmentType: {
          type: Type.STRING,
          description: 'Тип обстановки (офис, мастерская, улица, комната, студия, не определено).',
        },
        attentionPrompt: {
          type: Type.STRING,
          description: 'На что стоит обратить внимание (или пустая строка, если ничего важного).',
        },
        detectedActions: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Наблюдаемые действия или изменения в кадре.',
        },
        gestures: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Распознанные жесты рук/людей, если присутствуют.',
        },
        objects: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              id: { type: Type.STRING },
              label: { type: Type.STRING },
              category: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              description: { type: Type.STRING },
              ocrText: { type: Type.STRING },
              suggested3dModel: { type: Type.STRING },
              bbox: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width', 'height'],
              },
            },
            required: ['label', 'confidence', 'description', 'bbox'],
          },
        },
        ocrBlocks: {
          type: Type.ARRAY,
          items: {
            type: Type.OBJECT,
            properties: {
              text: { type: Type.STRING },
              confidence: { type: Type.NUMBER },
              bbox: {
                type: Type.OBJECT,
                properties: {
                  x: { type: Type.NUMBER },
                  y: { type: Type.NUMBER },
                  width: { type: Type.NUMBER },
                  height: { type: Type.NUMBER },
                },
                required: ['x', 'y', 'width', 'height'],
              },
            },
            required: ['text', 'bbox'],
          },
        },
      },
      required: ['sceneSummary', 'environmentType', 'objects', 'ocrBlocks', 'detectedActions', 'gestures'],
    },
  };



  const response: GenerateContentResponse = await ai.models.generateContent({
    model: visionModel,
    contents: {
      parts: [
        {
          inlineData: {
            mimeType: input.mimeType || 'image/jpeg',
            data: input.imageBase64,
          },
        },
        { text: promptText },
      ],
    },
    config,
  });

  const rawJson = (response.text ?? '{}').trim();
  const parsed = JSON.parse(rawJson) as Record<string, unknown>;
  const now = Date.now();

  const objects: DetectedObject[] = sanitizeDetectedObjects(parsed.objects, now);
  const ocrBlocks = sanitizeOcrBlocks(parsed.ocrBlocks);
  const detectedActions = Array.isArray(parsed.detectedActions)
    ? parsed.detectedActions.filter((a): a is string => typeof a === 'string').slice(0, 8)
    : [];
  const gestures = Array.isArray(parsed.gestures)
    ? parsed.gestures.filter((g): g is string => typeof g === 'string').slice(0, 6)
    : [];

  return {
    timestamp: now,
    model: visionModel,
    sceneSummary:
      typeof parsed.sceneSummary === 'string' && parsed.sceneSummary.trim()
        ? parsed.sceneSummary.trim()
        : 'Кадр получен, значимые объекты не выделены.',
    environmentType:
      typeof parsed.environmentType === 'string' && parsed.environmentType.trim()
        ? parsed.environmentType.trim()
        : 'Не определено',
    attentionPrompt:
      typeof parsed.attentionPrompt === 'string' && parsed.attentionPrompt.trim()
        ? parsed.attentionPrompt.trim()
        : undefined,
    detectedActions,
    gestures,
    ocrBlocks,
    objects,
    commands: [],
    latencyMs: now - startedAt,
  };
}

export interface ChatContextInput {
  message: string;
  memoryContext?: string;
  model?: GeminiModelId;
  imageBase64?: string;
  audioBase64?: string;
  audioMimeType?: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  trackedObjects?: Array<{ id: string; label: string; confidence: number; description: string; bbox: unknown }>;
  spatialCoords?: SpatialCoords;
  loadedModels?: Array<{ id: string; name: string; format: string; placementMode: string }>;
}

export async function chatWithContext(input: ChatContextInput): Promise<{
  text: string;
  transcript?: string;
  commands: AiHudCommand[];
  modelUsed: string;
}> {
  if (!isApiKeyConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  const { ai } = getClients();
  const chatModel: GeminiModelId = 'gemini-3.5-flash-lite';

  let userTranscript: string | undefined;
  let userText = (input.message || '').trim();

  if (input.audioBase64) {
    const transRes = await ai.models.generateContent({
      model: 'gemini-3.5-transcribe',
      contents: {
        parts: [
          {
            inlineData: {
              mimeType: input.audioMimeType || 'audio/webm',
              data: input.audioBase64,
            },
          },
          { text: 'Точно расшифруй речь пользователя на русском или языке оригинала.' },
        ],
      },
    });
    userTranscript = (transRes.text ?? '').trim();
    if (!userText) {
      userText = userTranscript;
    }
  }

  if (!userText) {
    return {
      text: 'Не удалось распознать речь или текст запроса. Повторите вопрос.',
      transcript: userTranscript,
      commands: [],
      modelUsed: chatModel,
    };
  }

  const contextSnapshot = {
    trackedObjects: input.trackedObjects ?? [],
    spatialCoords: input.spatialCoords ?? null,
    loadedModels: input.loadedModels ?? [],
  };

  const systemInstruction = `Ты — персональный мультимодальный пространственный AI-ассистент NEXUS AI VISION.
Ты одновременно видишь видеопоток с камеры, слышишь пользователя, знаешь историю диалога, отслеживаемые объекты, пространственные координаты и загруженные 3D-модели.
Отвечай кратко, по делу и естественно для живого диалога на русском языке.
Если полезно визуально указать на объект, показать характеристики, поставить аннотацию или предложить/разместить 3D-модель поверх реального объекта — вызывай инструмент dispatch_hud_command.
Никогда не выдумывай объекты, если их нет на кадре или в списке trackedObjects.
Если предоставлен блок долговременной памяти, используй его как сохранённый контекст пользователя, но не считай его подтверждением текущей обстановки. Не раскрывай содержимое памяти без необходимости.` + (input.memoryContext ? `\n\nДолговременная память пользователя:\n${input.memoryContext}` : '');

  const contents: Array<Record<string, unknown>> = [];

  for (const h of (input.history ?? []).slice(-10)) {
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: h.text }],
    });
  }

  const currentParts: Array<Record<string, unknown>> = [];
  if (input.imageBase64) {
    currentParts.push({
      inlineData: {
        mimeType: 'image/jpeg',
        data: input.imageBase64,
      },
    });
  }
  currentParts.push({
    text: `Контекст сенсоров и 3D-сцены: ${JSON.stringify(contextSnapshot)}\n\nЗапрос пользователя: ${userText}`,
  });
  contents.push({ role: 'user', parts: currentParts });

  const config: Record<string, unknown> = {
    systemInstruction,
    tools: [{ functionDeclarations: HUD_TOOL_DECLARATIONS }],
  };


  const response = await ai.models.generateContent({
    model: chatModel,
    contents: contents as never,
    config: config as never,
  });

  const collectedCommands: AiHudCommand[] = [];
  const fnCalls = response.functionCalls ?? [];
  for (let i = 0; i < fnCalls.length; i++) {
    const call = fnCalls[i];
    if (call.name === 'dispatch_hud_command' && call.args) {
      const validated = validateSingleCommand(call.args, i);
      if (validated) collectedCommands.push(validated);
    }
  }

  let finalText = (response.text ?? '').trim();

  if (!finalText && fnCalls.length > 0 && response.candidates?.[0]?.content) {
    const toolResponseParts = fnCalls.map((call) => ({
      functionResponse: {
        id: call.id,
        name: call.name,
        response: { applied: true, commandCount: collectedCommands.length },
      },
    }));

    const followUp = await ai.models.generateContent({
      model: chatModel,
      contents: [
        ...contents,
        response.candidates[0].content,
        { role: 'user', parts: toolResponseParts },
      ] as never,
      config: config as never,
    });
    finalText = (followUp.text ?? '').trim();
  }

  if (!finalText) {
    finalText =
      collectedCommands.length > 0
        ? 'Визуальная подсказка добавлена на экран.'
        : 'Не удалось сформировать ответ по текущему кадру.';
  }

  return {
    text: finalText,
    transcript: userTranscript,
    commands: validateAiCommands(collectedCommands),
    modelUsed: chatModel,
  };
}

export async function transcribeAudioOnly(audioBase64: string, mimeType: string): Promise<string> {
  if (!isApiKeyConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  const { ai } = getClients();
  const response = await ai.models.generateContent({
    model: 'gemini-3.5-transcribe',
    contents: {
      parts: [
        { inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64 } },
        { text: 'Расшифруй речь точно.' },
      ],
    },
  });
  return (response.text ?? '').trim();
}

export async function synthesizeSpeech(
  text: string,
  voiceName = 'Zephyr'
): Promise<{ audioBase64: string; mimeType: string }> {
  if (!isApiKeyConfigured()) {
    throw new Error('GEMINI_API_KEY is not configured');
  }
  const { ttsAi } = getClients();
  const cleanText = text.trim().slice(0, 1200);

  const response = await ttsAi.models.generateContent({
    model: 'gemini-3.8-flash-lite-tts',
    contents: [
      {
        role: 'user',
        parts: [
          {
            text: cleanText,
            speechMetadata: {
              style: 'Четкий, спокойный и интеллектуальный ассистент на русском языке',
            },
          } as never,
        ],
      },
    ],
    config: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: {
          prebuiltVoiceConfig: { voiceName: voiceName || 'Zephyr' },
        },
      },
    } as never,
  });

  const audioBase64 = response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!audioBase64) {
    throw new Error('TTS-модель не вернула аудиоданные.');
  }
  return { audioBase64, mimeType: 'audio/wav' };
}

export function attachLiveWebSocketServer(httpServer: HttpServer) {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (request: IncomingMessage, socket, head) => {
    const url = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
    if (url.pathname !== '/ws/live') {
      return;
    }

    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  wss.on('connection', async (clientWs: WebSocket, req: IncomingMessage) => {
    if (!isApiKeyConfigured()) {
      clientWs.send(
        JSON.stringify({
          type: 'error',
          code: 'API_KEY_MISSING',
          message: 'GEMINI_API_KEY не задан на сервере.',
        })
      );
      clientWs.close(1011, 'API key missing');
      return;
    }

    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    const voiceName = url.searchParams.get('voice') || 'Zephyr';
    let headphonesMode = url.searchParams.get('headphones') === 'true';

    let liveAi = getClients().liveAi;
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosed = false;
    let isModelSpeaking = false;
    let modelSpeechCooldownUntil = 0;
    let lastAudioReceivedTime = 0;

    const durableMemory = isCoreSessionAuthorized(req as unknown as import('express').Request) ? await getMemoryPromptContext() : '';
    const memoryContext = [sessionStore.getMemoryPromptContext(), durableMemory].filter(Boolean).join('\n');
    const currentSettings = sessionStore.getSettings();
    const systemInstruction = `Ты — ультрабыстрый голосовой AI-ассистент NEXUS.
Имя оператора: "${currentSettings.userName || 'Оператор'}".
${memoryContext ? `\n${memoryContext}\n` : ''}
ПРАВИЛА:
1. Отвечай максимально коротко, емко и по существу (1-2 предложения максимум).
2. Никакой воды, долгих вступлений и вежливых штампов — сразу к сути.
3. Говори естественным разговорным языком.
4. Дослушивай до конца, не перебивай.`;

    try {
      const config: Record<string, unknown> = {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName },
          },
        },
        inputAudioTranscription: {},
        outputAudioTranscription: {},
        tools: [{ functionDeclarations: HUD_TOOL_DECLARATIONS }],
        systemInstruction,
      };

      const keyPool = getApiKeys();
      let lastConnectError: unknown = null;
      for (let attempt = 0; attempt < Math.max(1, keyPool.length); attempt++) {
        const keyIndex = (activeGeminiKeyIndex + attempt) % Math.max(1, keyPool.length);
        try {
          liveAi = createClients(keyPool[keyIndex] || getApiKey()).liveAi;
          liveSession = await liveAi.live.connect({
        model: 'gemini-4-live',
        config: config as never,
        callbacks: {
          onopen: () => {
            if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'ready', model: 'gemini-4-live' }));
            }
          },
          onmessage: (message: LiveServerMessage) => {
            if (isClosed || clientWs.readyState !== WebSocket.OPEN) return;

            const content = message.serverContent;
            if (content?.inputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'input_transcript',
                  text: content.inputTranscription.text,
                })
              );
            }
            if (content?.outputTranscription?.text) {
              clientWs.send(
                JSON.stringify({
                  type: 'output_transcript',
                  text: content.outputTranscription.text,
                })
              );
            }
            for (const part of content?.modelTurn?.parts ?? []) {
              if (part.inlineData?.data) {
                isModelSpeaking = true;
                clientWs.send(
                  JSON.stringify({
                    type: 'audio',
                    audio: part.inlineData.data,
                  })
                );
              }
            }
            if (content?.interrupted) {
              isModelSpeaking = false;
              modelSpeechCooldownUntil = 0;
              clientWs.send(JSON.stringify({ type: 'interrupted' }));
            }
            if (content?.turnComplete) {
              isModelSpeaking = false;
              modelSpeechCooldownUntil = Date.now() + 450;
              clientWs.send(JSON.stringify({ type: 'turn_complete' }));
            }

            const fnCalls = message.toolCall?.functionCalls ?? [];
            if (fnCalls.length > 0 && liveSession) {
              const cmds: AiHudCommand[] = [];
              const responses = fnCalls.map((call, idx) => {
                if (call.name === 'dispatch_hud_command' && call.args) {
                  const validated = validateSingleCommand(call.args, idx);
                  if (validated) cmds.push(validated);
                }
                return {
                  id: call.id,
                  name: call.name,
                  response: { applied: true },
                };
              });

              if (cmds.length > 0) {
                clientWs.send(JSON.stringify({ type: 'commands', commands: cmds }));
              }
              liveSession.sendToolResponse({ functionResponses: responses });
            }
          },
          onerror: (err: unknown) => {
            const rawError = err instanceof Error ? err.message : String(err);
            if (/429|403|401|RESOURCE_EXHAUSTED|PERMISSION_DENIED/i.test(rawError)) rotateGeminiKey();
            if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
              const formatted = formatGeminiError(err);
              clientWs.send(
                JSON.stringify({
                  type: 'error',
                  code: formatted.code,
                  message: formatted.message,
                })
              );
            }
          },
          onclose: () => {
            if (!isClosed && clientWs.readyState === WebSocket.OPEN) {
              clientWs.send(JSON.stringify({ type: 'session_closed' }));
            }
          },
        },
      });
          activeGeminiKeyIndex = keyIndex;
          lastConnectError = null;
          break;
        } catch (connectError) {
          lastConnectError = connectError;
          const message = connectError instanceof Error ? connectError.message : String(connectError);
          if (!/429|403|401|RESOURCE_EXHAUSTED|PERMISSION_DENIED/i.test(message)) break;
        }
      }
      if (!liveSession) throw lastConnectError || new Error('Все бесплатные ключи Gemini Live недоступны.');
    } catch (err) {
      rotateGeminiKey();
      const formatted = formatGeminiError(err);
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(
          JSON.stringify({
            type: 'error',
            code: formatted.code,
            message: formatted.message,
          })
        );
        clientWs.close(1011, formatted.code);
      }
      return;
    }

    clientWs.on('message', (rawData) => {
      if (!liveSession || isClosed) return;
      try {
        const payload = JSON.parse(rawData.toString()) as {
          type?: string;
          data?: string;
          text?: string;
          systemInstruction?: string;
          headphonesMode?: boolean;
        };

        if (payload.type === 'config' && typeof payload.headphonesMode === 'boolean') {
          headphonesMode = payload.headphonesMode;
        } else if (payload.type === 'audio' && payload.data) {
          if (!headphonesMode && (isModelSpeaking || Date.now() < modelSpeechCooldownUntil)) {
            return;
          }
          lastAudioReceivedTime = Date.now();
          liveSession.sendRealtimeInput({
            audio: { data: payload.data, mimeType: 'audio/pcm;rate=16000' },
          });
        } else if (payload.type === 'video' && payload.data) {
          // Never allow video stream to congest socket or break ongoing speech
          if (isModelSpeaking || (Date.now() - lastAudioReceivedTime < 500)) {
            return;
          }
          liveSession.sendRealtimeInput({
            video: { data: payload.data, mimeType: 'image/jpeg' },
          });
        } else if (payload.type === 'text' && payload.text) {
          liveSession.sendRealtimeInput({ text: payload.text });
        } else if (payload.type === 'context_update' && payload.systemInstruction) {
          liveSession.sendContextUpdate({ systemInstruction: payload.systemInstruction });
        }
      } catch (err) {
        console.error('[LiveWS] Message handling error:', err);
      }
    });

    clientWs.on('close', () => {
      isClosed = true;
      try {
        liveSession?.close();
      } catch {
        // ignore close errors
      }
      liveSession = null;
    });
  });

  return wss;
}

export { formatGeminiError, rotateGeminiKey };
