import type { Express, Request, Response, NextFunction } from 'express';
import { Pool } from 'pg';
import { timingSafeEqual, randomUUID } from 'node:crypto';

const pool = process.env.DATABASE_URL
  ? new Pool({
      connectionString: process.env.DATABASE_URL,
      max: Number(process.env.PG_POOL_MAX || 5),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 5_000,
      ...(process.env.PGSSL === 'true' ? { ssl: { rejectUnauthorized: false } } : {}),
    })
  : null;

type ProviderId = 'gemini-live' | 'openai-compatible' | 'openrouter' | 'minicpm-o';
type MemoryKind = 'profile' | 'fact' | 'preference' | 'episode' | 'procedure';

const providerCatalog = [
  { id: 'gemini-live', label: 'Gemini Live', transport: 'websocket', realtimeAudio: true, vision: true, available: Boolean(process.env.GEMINI_API_KEY), note: 'Существующий realtime-провайдер LIA; сохраняется без изменений.' },
  { id: 'openai-compatible', label: 'OpenAI-compatible', transport: 'http', realtimeAudio: false, vision: true, available: Boolean(process.env.OPENAI_API_KEY && process.env.OPENAI_BASE_URL), note: 'Текст и изображения через совместимый Chat Completions API.' },
  { id: 'openrouter', label: 'OpenRouter', transport: 'http', realtimeAudio: false, vision: true, available: Boolean(process.env.OPENROUTER_API_KEY), note: 'Каталог моделей OpenRouter; требуется OPENROUTER_API_KEY и выбранная модель.' },
  { id: 'minicpm-o', label: 'MiniCPM-o 4.5', transport: 'http', realtimeAudio: false, vision: true, available: Boolean(process.env.MINICPM_BASE_URL), note: 'Удалённый inference endpoint. Не запускается внутри веб-контейнера.' },
] as const;

let runtimeMiniCpmEndpoint: {
  baseUrl: string;
  apiKey: string;
  model: string;
  hardware: Record<string, string | number>;
  registeredAt: number;
} | null = null;

function getMiniCpmConfig() {
  return runtimeMiniCpmEndpoint || {
    baseUrl: process.env.MINICPM_BASE_URL || '',
    apiKey: process.env.MINICPM_API_KEY || '',
    model: process.env.MINICPM_MODEL || 'MiniCPM-o-4_5',
    hardware: {},
    registeredAt: 0,
  };
}

function getProviderCatalog() {
  const mini = getMiniCpmConfig();
  return providerCatalog.map((provider) => provider.id === 'minicpm-o'
    ? { ...provider, available: Boolean(mini.baseUrl), endpoint: mini.baseUrl || null, model: mini.model, hardware: mini.hardware, registeredAt: mini.registeredAt || null, note: runtimeMiniCpmEndpoint ? 'Локальная модель подключена через защищённый Cloudflare Tunnel.' : provider.note }
    : provider);
}

function suppliedSessionToken(req: Request): string {
  const bearer = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  if (bearer) return bearer;
  const cookie = req.headers.cookie || '';
  const match = cookie.match(/(?:^|;\s*)lia_session=([^;]+)/);
  return match ? decodeURIComponent(match[1]) : '';
}

function authorized(req: Request): boolean {
  const expected = process.env.LIA_ACCESS_TOKEN;
  if (!expected) return false;
  const supplied = suppliedSessionToken(req);
  const a = Buffer.from(expected);
  const b = Buffer.from(supplied);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function isCoreSessionAuthorized(req: Request): boolean {
  return authorized(req);
}

export async function getMemoryPromptContext(ownerId = 'primary'): Promise<string> {
  if (!pool) return '';
  await ready();
  const result = await pool.query(
    `SELECT title, content FROM lia_memory
     WHERE owner_id = $1 AND (expires_at IS NULL OR expires_at > NOW())
     ORDER BY updated_at DESC LIMIT 20`,
    [ownerId]
  );
  return result.rows.map((row: { title: string; content: string }) => `- ${row.title}: ${row.content}`).join('\n');
}

function requireCoreAuth(req: Request, res: Response, next: NextFunction) {
  if (authorized(req)) return next();
  res.status(401).json({ error: 'Требуется Bearer-токен LIA_ACCESS_TOKEN.' });
}

async function ensureSchema() {
  if (!pool) return;
  await pool.query(`
    CREATE TABLE IF NOT EXISTS lia_memory (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('profile','fact','preference','episode','procedure')),
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      source TEXT NOT NULL DEFAULT 'manual',
      confidence REAL NOT NULL DEFAULT 1,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      expires_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS lia_memory_owner_updated_idx ON lia_memory(owner_id, updated_at DESC);
    CREATE INDEX IF NOT EXISTS lia_memory_search_idx ON lia_memory USING GIN (
      to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(content,''))
    );
    CREATE TABLE IF NOT EXISTS lia_conversations (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT 'Новый диалог',
      summary TEXT NOT NULL DEFAULT '',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
    CREATE INDEX IF NOT EXISTS lia_conversations_owner_idx ON lia_conversations(owner_id, updated_at DESC);
  `);
}

let schemaReady: Promise<void> | null = null;
function ready() {
  if (!pool) throw new Error('DATABASE_URL не настроен. Подключите PostgreSQL BasicDeploy.');
  if (!schemaReady) schemaReady = ensureSchema();
  return schemaReady;
}

function owner(req: Request) {
  return (req.headers['x-lia-owner'] as string | undefined)?.trim().slice(0, 120) || 'primary';
}

export async function chatWithOpenRouter(input: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  imageBase64?: string;
  memoryContext?: string;
  trackedObjects?: unknown[];
  spatialCoords?: unknown;
  loadedModels?: unknown[];
}) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error('OPENROUTER_API_KEY не настроен.');
  const model = process.env.OPENROUTER_MODEL || 'openrouter/free';
  const context = [
    input.memoryContext ? `Долговременная память пользователя:\n${input.memoryContext}` : '',
    input.trackedObjects?.length ? `Отслеживаемые объекты: ${JSON.stringify(input.trackedObjects).slice(0, 4000)}` : '',
    input.spatialCoords ? `Пространственные координаты: ${JSON.stringify(input.spatialCoords)}` : '',
    input.loadedModels?.length ? `Загруженные 3D-модели: ${JSON.stringify(input.loadedModels).slice(0, 2000)}` : '',
  ].filter(Boolean).join('\n');
  const userText = `${context ? context + '\n\n' : ''}${input.message}`;
  const userContent = input.imageBase64
    ? [
        { type: 'text', text: userText },
        { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${input.imageBase64}` } },
      ]
    : userText;
  const messages = [
    { role: 'system', content: 'Ты LIA, персональный мультимодальный ассистент. Отвечай на русском языке, кратко и точно. Используй память как контекст, но не выдавай её за наблюдение с камеры. Не выдумывай доступ к сенсорам и устройствам.' },
    ...(input.history || []).slice(-10).map((item) => ({ role: item.role, content: item.text.slice(0, 4000) })),
    { role: 'user', content: userContent },
  ];
  const response = await fetch(`${(process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1').replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${apiKey}`,
      'HTTP-Referer': process.env.OPENROUTER_SITE_URL || 'https://tdcx5ow4.basicdeploy.com',
      'X-Title': 'LIA Personal Assistant',
    },
    body: JSON.stringify({ model, messages, temperature: 0.4 }),
    signal: AbortSignal.timeout(60_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || data?.error || `OpenRouter вернул HTTP ${response.status}`);
  const text = data?.choices?.[0]?.message?.content;
  return {
    text: typeof text === 'string' ? text : Array.isArray(text) ? text.map((part: { text?: string }) => part.text || '').join('') : '',
    commands: [],
    modelUsed: data?.model || model,
    provider: 'openrouter',
  };
}

export async function chatWithMiniCPM(input: {
  message: string;
  history?: Array<{ role: 'user' | 'assistant'; text: string }>;
  imageBase64?: string;
  memoryContext?: string;
  trackedObjects?: unknown[];
  spatialCoords?: unknown;
  loadedModels?: unknown[];
}) {
  const mini = getMiniCpmConfig();
  const base = mini.baseUrl;
  if (!base) throw new Error('MINICPM_BASE_URL не настроен.');
  const key = mini.apiKey;
  const model = mini.model;
  const context = [
    input.memoryContext ? `Долговременная память пользователя:\n${input.memoryContext}` : '',
    input.trackedObjects?.length ? `Объекты в кадре: ${JSON.stringify(input.trackedObjects).slice(0, 4000)}` : '',
    input.spatialCoords ? `Пространственные координаты: ${JSON.stringify(input.spatialCoords)}` : '',
    input.loadedModels?.length ? `3D-сцена: ${JSON.stringify(input.loadedModels).slice(0, 2000)}` : '',
  ].filter(Boolean).join('\n');
  const userText = `${context ? context + '\n\n' : ''}${input.message}`;
  const content = input.imageBase64 ? [
    { type: 'text', text: userText },
    { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${input.imageBase64}` } },
  ] : userText;
  const response = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}) },
    body: JSON.stringify({
      model,
      messages: [
        { role: 'system', content: 'Ты LIA, локальный мультимодальный помощник. Отвечай по-русски, кратко и точно. Используй долговременную память как контекст, не выдумывай данные сенсоров.' },
        ...(input.history || []).slice(-10).map((item) => ({ role: item.role, content: item.text.slice(0, 4000) })),
        { role: 'user', content },
      ],
      temperature: 0.35,
    }),
    signal: AbortSignal.timeout(90_000),
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data?.error?.message || data?.error || `MiniCPM вернул HTTP ${response.status}`);
  const text = data?.choices?.[0]?.message?.content;
  return {
    text: typeof text === 'string' ? text : Array.isArray(text) ? text.map((part: { text?: string }) => part.text || '').join('') : '',
    commands: [],
    modelUsed: data?.model || model,
    provider: 'minicpm-o',
  };
}
export function mountPersonalCore(app: Express) {
  app.get('/api/core/session', (req, res) => {
    res.json({ authenticated: authorized(req) });
  });

  app.post('/api/core/session', (req, res) => {
    const expected = process.env.LIA_ACCESS_TOKEN || '';
    const supplied = typeof req.body?.token === 'string' ? req.body.token : '';
    const a = Buffer.from(expected);
    const b = Buffer.from(supplied);
    if (!expected || a.length !== b.length || !timingSafeEqual(a, b)) {
      return res.status(401).json({ error: 'Неверный ключ доступа.' });
    }
    res.setHeader('Set-Cookie', `lia_session=${encodeURIComponent(expected)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=2592000`);
    return res.json({ authenticated: true });
  });

  app.delete('/api/core/session', (_req, res) => {
    res.setHeader('Set-Cookie', 'lia_session=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0');
    res.json({ authenticated: false });
  });

  app.get('/api/core/status', (_req, res) => {
    res.json({
      ok: true,
      database: pool ? 'configured' : 'missing',
      providers: getProviderCatalog(),
      features: { durableMemory: Boolean(pool), conversationArchive: Boolean(pool), semanticSearch: false, vectorEmbeddings: false },
      security: { memoryApiRequiresToken: true, tokenConfigured: Boolean(process.env.LIA_ACCESS_TOKEN) },
    });
  });

  app.get('/api/core/providers', (_req, res) => res.json({ providers: getProviderCatalog() }));

  // Local agent registers its short-lived Cloudflare Quick Tunnel URL.
  // The endpoint is memory-only; the API key is never returned to the browser.
  app.post('/api/core/minicpm-endpoint', requireCoreAuth, (req, res) => {
    const rawBase = typeof req.body?.baseUrl === 'string' ? req.body.baseUrl.trim() : '';
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey.trim() : '';
    const model = typeof req.body?.model === 'string' ? req.body.model.trim().slice(0, 80) : 'MiniCPM-o-4_5';
    let parsed: URL;
    try { parsed = new URL(rawBase); } catch { return res.status(400).json({ error: 'Некорректный baseUrl.' }); }
    if (parsed.protocol !== 'https:' || !/^[a-z0-9-]+\.trycloudflare\.com$/i.test(parsed.hostname) || parsed.pathname !== '/v1' || parsed.search || parsed.hash) {
      return res.status(400).json({ error: 'Разрешён только HTTPS Quick Tunnel hostname trycloudflare.com с путём /v1.' });
    }
    if (!/^[a-f0-9]{64}$/i.test(apiKey)) return res.status(400).json({ error: 'Некорректный ключ локального inference API.' });
    const rawHardware = req.body?.hardware && typeof req.body.hardware === 'object' ? req.body.hardware : {};
    const hardware: Record<string, string | number> = {};
    for (const key of ['os', 'cpu_threads', 'ram_gib', 'free_disk_gib', 'gpu', 'vram_mib', 'context_tokens', 'threads', 'gpu_layers']) {
      const value = rawHardware[key];
      if (typeof value === 'string') hardware[key] = value.slice(0, 160);
      else if (typeof value === 'number' && Number.isFinite(value)) hardware[key] = value;
    }
    runtimeMiniCpmEndpoint = { baseUrl: parsed.toString().replace(/\/$/, ''), apiKey, model, hardware, registeredAt: Date.now() };
    return res.json({ ok: true, provider: 'minicpm-o', endpoint: runtimeMiniCpmEndpoint.baseUrl, model, hardware, registeredAt: runtimeMiniCpmEndpoint.registeredAt });
  });

  app.post('/api/core/chat', async (req, res) => {
    const provider = String(req.body?.provider || 'openai-compatible') as ProviderId;
    const message = typeof req.body?.message === 'string' ? req.body.message.trim().slice(0, 12000) : '';
    if (!message) return res.status(400).json({ error: 'Передайте непустое message.' });
    if (provider === 'gemini-live') return res.status(409).json({ error: 'Gemini Live использует существующий WebSocket /api/live. Этот endpoint предназначен для HTTP-провайдеров.' });
    const mini = provider === 'minicpm-o' ? getMiniCpmConfig() : null;
    const base = provider === 'minicpm-o' ? mini!.baseUrl : provider === 'openrouter' ? (process.env.OPENROUTER_BASE_URL || 'https://openrouter.ai/api/v1') : process.env.OPENAI_BASE_URL;
    const key = provider === 'minicpm-o' ? mini!.apiKey : provider === 'openrouter' ? process.env.OPENROUTER_API_KEY : process.env.OPENAI_API_KEY;
    const model = provider === 'minicpm-o' ? mini!.model : provider === 'openrouter' ? (process.env.OPENROUTER_MODEL || 'openrouter/free') : (process.env.OPENAI_MODEL || 'gpt-4o-mini');
    if (!base) return res.status(503).json({ error: `Провайдер ${provider} не настроен.` });
    try {
      const response = await fetch(`${base.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(key ? { Authorization: `Bearer ${key}` } : {}), ...(provider === 'openrouter' ? { 'HTTP-Referer': process.env.OPENROUTER_SITE_URL || 'https://tdcx5ow4.basicdeploy.com', 'X-Title': 'LIA Personal Assistant' } : {}) },
        body: JSON.stringify({
          model,
          messages: [
            { role: 'system', content: 'Ты LIA, персональный мультимодальный ассистент. Отвечай на языке пользователя. Не выдумывай доступ к камере, микрофону или памяти.' },
            { role: 'user', content: message },
          ],
          temperature: 0.4,
        }),
        signal: AbortSignal.timeout(60_000),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) return res.status(response.status).json({ error: data?.error?.message || data?.error || 'Ошибка AI-провайдера.' });
      res.json({ provider, model, text: data?.choices?.[0]?.message?.content || '', usage: data?.usage || null });
    } catch (error) {
      res.status(502).json({ error: error instanceof Error ? error.message : 'Не удалось связаться с AI-провайдером.' });
    }
  });

  app.get('/api/core/memory', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const q = typeof req.query.q === 'string' ? req.query.q.trim().slice(0, 200) : '';
      const params: unknown[] = [owner(req)];
      const where = q ? `AND to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(content,'')) @@ plainto_tsquery('simple', $2)` : '';
      if (q) params.push(q);
      const result = await pool!.query(
        `SELECT id, kind, title, content, source, confidence, created_at, updated_at, expires_at
         FROM lia_memory WHERE owner_id = $1 AND (expires_at IS NULL OR expires_at > NOW()) ${where}
         ORDER BY updated_at DESC LIMIT 100`, params
      );
      res.json({ entries: result.rows });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка чтения памяти.' });
    }
  });

  app.post('/api/core/memory', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const kind = String(req.body?.kind || 'fact') as MemoryKind;
      const allowed: MemoryKind[] = ['profile', 'fact', 'preference', 'episode', 'procedure'];
      const title = typeof req.body?.title === 'string' ? req.body.title.trim().slice(0, 160) : '';
      const content = typeof req.body?.content === 'string' ? req.body.content.trim().slice(0, 5000) : '';
      if (!allowed.includes(kind) || !title || !content) return res.status(400).json({ error: 'Укажите допустимый kind, title и content.' });
      if (/private key|seed phrase|mnemonic|password|парол|сид[- ]?фраз|приватн(ый|ого) ключ/i.test(title + ' ' + content)) {
        return res.status(400).json({ error: 'Память не сохраняет пароли, seed-фразы и приватные ключи.' });
      }
      const id = randomUUID();
      const result = await pool!.query(
        `INSERT INTO lia_memory(id, owner_id, kind, title, content, source, confidence)
         VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [id, owner(req), kind, title, content, String(req.body?.source || 'manual').slice(0, 40), Math.max(0, Math.min(1, Number(req.body?.confidence ?? 1)))]
      );
      res.status(201).json({ entry: result.rows[0] });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка сохранения памяти.' });
    }
  });

  app.delete('/api/core/memory/:id', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const result = await pool!.query('DELETE FROM lia_memory WHERE id = $1 AND owner_id = $2', [req.params.id, owner(req)]);
      res.json({ ok: (result.rowCount || 0) > 0 });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка удаления памяти.' });
    }
  });

  app.delete('/api/core/memory', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const result = await pool!.query('DELETE FROM lia_memory WHERE owner_id = $1', [owner(req)]);
      res.json({ ok: true, deleted: result.rowCount || 0 });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка очистки памяти.' });
    }
  });

  app.get('/api/core/conversations', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const result = await pool!.query(
        'SELECT id, title, summary, created_at, updated_at FROM lia_conversations WHERE owner_id = $1 ORDER BY updated_at DESC LIMIT 100',
        [owner(req)]
      );
      res.json({ conversations: result.rows });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка чтения истории.' });
    }
  });

  app.post('/api/core/conversations', requireCoreAuth, async (req, res) => {
    try {
      await ready();
      const id = randomUUID();
      const title = String(req.body?.title || 'Новый диалог').trim().slice(0, 160);
      const summary = String(req.body?.summary || '').trim().slice(0, 5000);
      const result = await pool!.query(
        'INSERT INTO lia_conversations(id, owner_id, title, summary) VALUES($1,$2,$3,$4) RETURNING *',
        [id, owner(req), title, summary]
      );
      res.status(201).json({ conversation: result.rows[0] });
    } catch (error) {
      res.status(503).json({ error: error instanceof Error ? error.message : 'Ошибка сохранения истории.' });
    }
  });

  app.get('/api/core/health', async (_req, res) => {
    try {
      await ready();
      await pool!.query('SELECT 1');
      res.json({ ok: true, database: 'connected', timestamp: new Date().toISOString() });
    } catch (error) {
      res.status(503).json({ ok: false, database: pool ? 'unavailable' : 'missing', error: error instanceof Error ? error.message : 'Database unavailable' });
    }
  });
}
