import 'dotenv/config';
import express from 'express';
import http from 'http';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  analyzeFrame,
  attachLiveWebSocketServer,
  chatWithContext,
  formatGeminiError,
  isApiKeyConfigured,
  MODEL_CATALOG,
  synthesizeSpeech,
  transcribeAudioOnly,
  rotateGeminiKey,
  setRuntimeGeminiKeys,
} from './server/geminiProxy.ts';
import { sessionStore } from './server/sessionStore.ts';
import { chatWithMiniCPM, chatWithOpenRouter, getMemoryPromptContext, isCoreSessionAuthorized, mountPersonalCore } from './server/personalCore.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 8080;

  app.set('trust proxy', true);
  app.use((_req, res, next) => {
    res.setHeader('Permissions-Policy', 'camera=*, microphone=*');
    next();
  });
  app.use(express.json({ limit: '12mb' }));
  mountPersonalCore(app);

  // Health & AI capability status (never exposes actual API key)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      apiKeyConfigured: isApiKeyConfigured(),
      models: MODEL_CATALOG,
      settings: sessionStore.getSettings(),
      timestamp: Date.now(),
    });
  });

  app.get('/api/models', (_req, res) => {
    res.json({
      apiKeyConfigured: isApiKeyConfigured(),
      models: MODEL_CATALOG,
    });
  });

  app.get('/api/settings', (_req, res) => {
    res.json({ settings: sessionStore.getSettings() });
  });

  app.put('/api/settings', (req, res) => {
    const updated = sessionStore.updateSettings(req.body || {});
    res.json({ settings: updated });
  });

  // Configure Gemini keys from the settings UI. Access is gated by the HttpOnly LIA session.
  // Keys live only in server memory; they are never returned, logged, or written to disk.
  app.post('/api/core/gemini-keys', (req, res) => {
    if (!isCoreSessionAuthorized(req)) {
      return res.status(401).json({ error: 'Сначала подключите защищённую сессию LIA в разделе «Память».' });
    }
    const raw = req.body?.keys;
    const keys = (Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[;,\\s]+/) : [])
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim())
      .filter((value) => value.length >= 20 && value.length <= 256);
    if (!keys.length) return res.status(400).json({ error: 'Введите хотя бы один корректный API-ключ Gemini.' });
    const count = setRuntimeGeminiKeys(keys);
    return res.json({ ok: true, configured: true, keyCount: count, storage: 'runtime-memory' });
  });

  // Long-Term Memory API
  app.get('/api/memory', (req, res) => {
    if (!isCoreSessionAuthorized(req)) return res.status(401).json({ error: 'Требуется подключение к постоянной памяти.' });
    res.json({ entries: sessionStore.listMemory() });
  });

  app.post('/api/memory', (req, res) => {
    if (!isCoreSessionAuthorized(req)) return res.status(401).json({ error: 'Требуется подключение к постоянной памяти.' });
    const entry = sessionStore.addMemory(req.body || {});
    res.status(201).json({ entry });
  });

  app.delete('/api/memory/:id', (req, res) => {
    if (!isCoreSessionAuthorized(req)) return res.status(401).json({ error: 'Требуется подключение к постоянной памяти.' });
    const ok = sessionStore.deleteMemory(req.params.id);
    res.json({ ok });
  });

  app.delete('/api/memory', (req, res) => {
    if (!isCoreSessionAuthorized(req)) return res.status(401).json({ error: 'Требуется подключение к постоянной памяти.' });
    sessionStore.clearMemory();
    res.json({ ok: true });
  });

  // 3D Asset metadata management
  app.get('/api/models-3d', (_req, res) => {
    res.json({ models: sessionStore.listModels() });
  });

  app.post('/api/models-3d', (req, res) => {
    const result = sessionStore.registerModel(req.body || {});
    if (!result.ok) {
      res.status(400).json({ error: result.error });
      return;
    }
    res.status(201).json({ model: result.model });
  });

  app.patch('/api/models-3d/:id', (req, res) => {
    const updated = sessionStore.updateModel(req.params.id, req.body || {});
    if (!updated) {
      res.status(404).json({ error: '3D-модель не найдена.' });
      return;
    }
    res.json({ model: updated });
  });

  app.delete('/api/models-3d/:id', (req, res) => {
    const deleted = sessionStore.deleteModel(req.params.id);
    if (!deleted) {
      res.status(404).json({ error: '3D-модель не найдена.' });
      return;
    }
    res.json({ ok: true });
  });

  // Gemini Vision frame analysis endpoint
  app.post('/api/gemini/vision', async (req, res) => {
    try {
      const { imageBase64, mimeType, model, trackedObjectsSummary, spatialSummary, loadedModelsSummary, recentChatSummary } =
        req.body || {};
      if (typeof imageBase64 !== 'string' || imageBase64.length < 32) {
        res.status(400).json({ error: 'Требуется корректный кадр изображения (imageBase64).' });
        return;
      }

      const preferLocalModel = Boolean(process.env.MINICPM_BASE_URL) && process.env.LIA_LOCAL_MODEL_FIRST !== 'false';
      if (preferLocalModel || (!isApiKeyConfigured() && process.env.OPENROUTER_API_KEY)) {
        const startedAt = Date.now();
        const memoryContext = isCoreSessionAuthorized(req) ? await getMemoryPromptContext() : '';
        const visionInput = {
          message: 'Проанализируй изображение с камеры. Верни только JSON без Markdown с полями sceneSummary (строка), environmentType (строка), attentionPrompt (строка), detectedActions (массив строк), gestures (массив строк), objects (массив объектов с label, category, confidence, description и bbox{x,y,width,height} в диапазоне 0..1), ocrBlocks (массив объектов с text, confidence и bbox{x,y,width,height}). Не добавляй объекты, которых точно не видно. Указывай только уверенность от 0.70.',
          imageBase64,
          memoryContext,
        };
        const vision = preferLocalModel ? await chatWithMiniCPM(visionInput) : await chatWithOpenRouter(visionInput);
        let parsed: any = {};
        try {
          const raw = vision.text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
          parsed = JSON.parse(raw);
        } catch {
          parsed = { sceneSummary: vision.text };
        }
        const now = Date.now();
        const clamp = (value: unknown) => Math.max(0, Math.min(1, Number(value) || 0));
        const objects = Array.isArray(parsed.objects) ? parsed.objects.slice(0, 20).filter((item: any) => item && typeof item.label === 'string' && Number(item.confidence) >= 0.7).map((item: any, index: number) => {
          const bbox = { x: clamp(item.bbox?.x), y: clamp(item.bbox?.y), width: clamp(item.bbox?.width), height: clamp(item.bbox?.height) };
          return {
            id: `or_${now}_${index}`, label: item.label.slice(0, 100), category: String(item.category || 'unknown').slice(0, 60),
            confidence: clamp(item.confidence), bbox, center: { x: clamp(bbox.x + bbox.width / 2), y: clamp(bbox.y + bbox.height / 2) },
            description: String(item.description || '').slice(0, 500), firstSeenAt: now, lastSeenAt: now, observationCount: 1,
            history: [{ timestamp: now, note: 'OpenRouter vision analysis', confidence: clamp(item.confidence) }],
          };
        }) : [];
        const ocrBlocks = Array.isArray(parsed.ocrBlocks) ? parsed.ocrBlocks.slice(0, 20).filter((item: any) => item && typeof item.text === 'string').map((item: any) => ({
          text: item.text.slice(0, 500), confidence: clamp(item.confidence),
          bbox: { x: clamp(item.bbox?.x), y: clamp(item.bbox?.y), width: clamp(item.bbox?.width), height: clamp(item.bbox?.height) },
        })) : [];
        res.json({
          timestamp: now, model: vision.modelUsed,
          sceneSummary: String(parsed.sceneSummary || 'Кадр получен, значимые объекты не выделены.').slice(0, 300),
          environmentType: String(parsed.environmentType || 'Не определено').slice(0, 60),
          attentionPrompt: typeof parsed.attentionPrompt === 'string' ? parsed.attentionPrompt.slice(0, 180) : undefined,
          detectedActions: Array.isArray(parsed.detectedActions) ? parsed.detectedActions.filter((v: unknown) => typeof v === 'string').slice(0, 8) : [],
          gestures: Array.isArray(parsed.gestures) ? parsed.gestures.filter((v: unknown) => typeof v === 'string').slice(0, 6) : [],
          ocrBlocks, objects, commands: [], latencyMs: Date.now() - startedAt,
        });
        return;
      }

      const memoryContext = isCoreSessionAuthorized(req) ? await getMemoryPromptContext() : '';
      const result = await analyzeFrame({
        imageBase64,
        memoryContext,
        mimeType,
        model,
        trackedObjectsSummary,
        spatialSummary,
        loadedModelsSummary,
        recentChatSummary,
      });
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // Gemini Multimodal Contextual Chat endpoint (text + frame + optional audio + tools)
  app.post('/api/gemini/chat', async (req, res) => {
    try {
      const {
        message,
        model,
        imageBase64,
        audioBase64,
        audioMimeType,
        history,
        trackedObjects,
        spatialCoords,
        loadedModels,
      } = req.body || {};

      if (!message && !audioBase64) {
        res.status(400).json({ error: 'Необходимо передать текстовое сообщение или аудиозапись.' });
        return;
      }

      const memoryContext = isCoreSessionAuthorized(req) ? await getMemoryPromptContext() : '';
      if (process.env.MINICPM_BASE_URL && process.env.LIA_LOCAL_MODEL_FIRST !== 'false' && !audioBase64) {
        const result = await chatWithMiniCPM({
          message: typeof message === 'string' ? message : '',
          history,
          imageBase64,
          memoryContext,
          trackedObjects,
          spatialCoords,
          loadedModels,
        });
        res.json({ ...result, transcript: undefined });
        return;
      }
      if (!isApiKeyConfigured() && process.env.OPENROUTER_API_KEY) {
        if (audioBase64) {
          res.status(503).json({ error: 'Для голосового режима требуется GEMINI_API_KEY или отдельный сервис распознавания речи. OpenRouter подключён для текста и изображений.' });
          return;
        }
        const memoryContext = isCoreSessionAuthorized(req) ? await getMemoryPromptContext() : '';
        const result = await chatWithOpenRouter({
          message: typeof message === 'string' ? message : '',
          history,
          imageBase64,
          memoryContext,
          trackedObjects,
          spatialCoords,
          loadedModels,
        });
        res.json({ ...result, transcript: undefined });
        return;
      }

      const result = await chatWithContext({
        message: typeof message === 'string' ? message : '',
        memoryContext,
        model,
        imageBase64,
        audioBase64,
        audioMimeType,
        history,
        trackedObjects,
        spatialCoords,
        loadedModels,
      });

      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      if (formatted.status === 429 || formatted.status === 403) rotateGeminiKey();
      if ((formatted.status === 429 || formatted.status === 403 || formatted.status === 503) && process.env.OPENROUTER_API_KEY && !req.body?.audioBase64) {
        try {
          const result = await chatWithOpenRouter({
            message: typeof req.body?.message === 'string' ? req.body.message : '',
            history: req.body?.history,
            imageBase64: req.body?.imageBase64,
            memoryContext: isCoreSessionAuthorized(req) ? await getMemoryPromptContext() : '',
            trackedObjects: req.body?.trackedObjects,
            spatialCoords: req.body?.spatialCoords,
            loadedModels: req.body?.loadedModels,
          });
          res.json({ ...result, fallbackReason: formatted.code });
          return;
        } catch {
          // Preserve the original Gemini error if the free fallback is also unavailable.
        }
      }
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // Audio transcription endpoint
  app.post('/api/gemini/transcribe', async (req, res) => {
    try {
      const { audioBase64, mimeType } = req.body || {};
      if (typeof audioBase64 !== 'string' || !audioBase64) {
        res.status(400).json({ error: 'Отсутствуют аудиоданные.' });
        return;
      }
      const text = await transcribeAudioOnly(audioBase64, mimeType);
      res.json({ text });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  // Speech synthesis endpoint (fallback voice output)
  app.post('/api/gemini/tts', async (req, res) => {
    try {
      const { text, voiceName } = req.body || {};
      if (typeof text !== 'string' || !text.trim()) {
        res.status(400).json({ error: 'Отсутствует текст для синтеза речи.' });
        return;
      }
      const result = await synthesizeSpeech(text, voiceName);
      res.json(result);
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message, code: formatted.code });
    }
  });

  const server = http.createServer(app);
  attachLiveWebSocketServer(server);

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: false,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.resolve(__dirname, 'dist');
    app.use(express.static(distPath));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`NEXUS AI VISION server running on http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start NEXUS AI VISION server:', err);
  process.exit(1);
});
