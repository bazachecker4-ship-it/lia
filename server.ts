import 'dotenv/config';
import express from 'express';
import http from 'http';
import { timingSafeEqual } from 'node:crypto';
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

  // Single-operator deployment protection. Credentials are checked on the server;
  // no password or provider key is ever sent to the frontend.
  const accessPassword = process.env.LIA_ACCESS_PASSWORD || '';
  if (accessPassword) {
    app.use((req, res, next) => {
      const header = req.headers.authorization || '';
      if (!header.startsWith('Basic ')) {
        res.setHeader('WWW-Authenticate', 'Basic realm="LIA", charset="UTF-8"');
        res.status(401).send('Authentication required');
        return;
      }
      let decoded = '';
      try { decoded = Buffer.from(header.slice(6), 'base64').toString('utf8'); } catch { decoded = ''; }
      const splitAt = decoded.indexOf(':');
      const username = splitAt >= 0 ? decoded.slice(0, splitAt) : '';
      const supplied = Buffer.from(splitAt >= 0 ? decoded.slice(splitAt + 1) : '');
      const expected = Buffer.from(accessPassword);
      const validPassword = supplied.length === expected.length && timingSafeEqual(supplied, expected);
      if (username !== 'operator' || !validPassword) {
        res.setHeader('WWW-Authenticate', 'Basic realm="LIA", charset="UTF-8"');
        res.status(401).send('Invalid credentials');
        return;
      }
      next();
    });
  }

  // Keep the existing NEXUS Probe Agent alive on its own internal port.
  app.all(['/health', '/probe'], async (req, res) => {
    try {
      const target = `http://127.0.0.1:8081${req.originalUrl}`;
      const headers: Record<string, string> = {};
      if (req.method !== 'GET' && req.method !== 'HEAD') headers['content-type'] = 'application/json';
      if (req.originalUrl.startsWith('/probe')) headers.authorization = `Bearer ${process.env.NEXUS_PROBE_TOKEN || ''}`;
      const upstream = await fetch(target, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : JSON.stringify(req.body || {}),
      });
      res.status(upstream.status);
      res.setHeader('content-type', upstream.headers.get('content-type') || 'application/json');
      res.send(await upstream.text());
    } catch {
      res.status(503).json({ error: 'probe_agent_unavailable' });
    }
  });

  // Health & AI capability status (never exposes actual API key)
  app.get('/api/health', (_req, res) => {
    res.json({
      ok: true,
      apiKeyConfigured: isApiKeyConfigured(),
      models: MODEL_CATALOG,
      settings: sessionStore.getSettings(),
      timestamp: Date.now(),
      memoryEntries: sessionStore.listMemory().length,
      runtime: { node: process.version, platform: process.platform },
    });
  });

  app.get('/api/providers', (_req, res) => {
    res.json({
      providers: [
        { id: 'gemini', label: 'Google Gemini Live', configured: isApiKeyConfigured(), capabilities: ['text', 'vision', 'audio', 'realtime', 'websocket'] },
        { id: 'minicpm', label: 'MiniCPM-o 4.5 (remote inference)', configured: Boolean(process.env.MINICPM_API_URL), capabilities: ['text', 'vision', 'audio'], realtime: false },
        { id: 'openai-compatible', label: 'OpenAI-compatible / Qwen / hosted models', configured: Boolean(process.env.OPENAI_BASE_URL && process.env.OPENAI_API_KEY), capabilities: ['text', 'vision'] },
      ],
      note: 'MiniCPM-o and OpenAI-compatible providers require a remote inference endpoint. They are not run inside this 256 MB container.',
    });
  });

  app.post('/api/providers/chat', async (req, res) => {
    try {
      const provider = req.body?.provider === 'minicpm' ? 'minicpm' : 'openai-compatible';
      const baseUrl = provider === 'minicpm' ? process.env.MINICPM_API_URL : process.env.OPENAI_BASE_URL;
      const apiKey = provider === 'minicpm' ? process.env.MINICPM_API_KEY : process.env.OPENAI_API_KEY;
      const model = provider === 'minicpm' ? (process.env.MINICPM_MODEL || 'MiniCPM-o-4_5') : (process.env.OPENAI_MODEL || '');
      const messages = Array.isArray(req.body?.messages) ? req.body.messages.slice(-30) : [];
      if (!baseUrl || !model) {
        res.status(503).json({ error: `${provider} provider is not configured on the server.` });
        return;
      }
      if (!messages.length) {
        res.status(400).json({ error: 'messages is required' });
        return;
      }
      const endpoint = `${baseUrl.replace(/\/$/, '')}/chat/completions`;
      const upstream = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
        body: JSON.stringify({ model, messages, stream: false, max_tokens: 1200 }),
        signal: AbortSignal.timeout(90000),
      });
      const payload = await upstream.json().catch(() => ({}));
      if (!upstream.ok) {
        res.status(upstream.status >= 500 ? 502 : upstream.status).json({ error: payload?.error?.message || `Upstream provider returned ${upstream.status}` });
        return;
      }
      res.json({ provider, model, text: payload?.choices?.[0]?.message?.content || '', usage: payload?.usage || null });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Provider request failed' });
    }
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
  app.get('/api/memory', (_req, res) => {
    res.json({ entries: sessionStore.listMemory() });
  });

  app.get('/api/memory/search', (req, res) => {
    const query = typeof req.query.q === 'string' ? req.query.q.slice(0, 160) : '';
    res.json({ entries: sessionStore.searchMemory(query) });
  });

  app.post('/api/memory', (req, res) => {
    const entry = sessionStore.addMemory(req.body || {});
    res.status(201).json({ entry });
  });

  app.delete('/api/memory/:id', (req, res) => {
    const ok = sessionStore.deleteMemory(req.params.id);
    res.json({ ok });
  });

  app.delete('/api/memory', (_req, res) => {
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

      const result = await analyzeFrame({
        imageBase64,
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

      const result = await chatWithContext({
        message: typeof message === 'string' ? message : '',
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
