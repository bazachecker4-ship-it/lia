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
} from './server/geminiProxy.ts';
import { sessionStore } from './server/sessionStore.ts';
import { chatWithOpenRouter, getMemoryPromptContext, isCoreSessionAuthorized, mountPersonalCore } from './server/personalCore.ts';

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
