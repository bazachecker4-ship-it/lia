import type {
  AiHudActionType,
  AiHudCommand,
  DetectedObject,
  NormalizedBBox,
  NormalizedPoint,
  OcrBlock,
} from '../src/types/nexus.ts';

const ALLOWED_ACTIONS = new Set<AiHudActionType>([
  'highlight_object',
  'show_label',
  'show_information_panel',
  'place_3d_model',
  'show_arrow',
  'draw_path',
  'show_measurement',
  'create_annotation',
  'remove_overlay',
  'focus_camera',
  'explain_object',
]);

function clamp01(val: unknown, fallback = 0.5): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  return Math.max(0, Math.min(1, n));
}

function clampNum(val: unknown, min: number, max: number, fallback: number): number {
  const n = typeof val === 'number' && Number.isFinite(val) ? val : fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeText(val: unknown, maxLen = 500): string {
  if (typeof val !== 'string') return '';
  return val.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, maxLen);
}

function sanitizeColor(val: unknown): string | undefined {
  if (typeof val !== 'string') return undefined;
  const trimmed = val.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed;
  return undefined;
}

function sanitizePoint(raw: unknown): NormalizedPoint | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.x !== 'number' || typeof obj.y !== 'number') return undefined;
  return {
    x: clamp01(obj.x),
    y: clamp01(obj.y),
  };
}

function sanitizeBBox(raw: unknown): NormalizedBBox | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const obj = raw as Record<string, unknown>;
  const x = clamp01(obj.x, 0.25);
  const y = clamp01(obj.y, 0.25);
  const width = clampNum(obj.width, 0.02, 1 - x, 0.2);
  const height = clampNum(obj.height, 0.02, 1 - y, 0.2);
  return { x, y, width, height };
}

export function validateSingleCommand(raw: unknown, idx = 0): AiHudCommand | null {
  if (!raw || typeof raw !== 'object') return null;
  const data = raw as Record<string, unknown>;
  const action = sanitizeText(data.action, 48) as AiHudActionType;
  if (!ALLOWED_ACTIONS.has(action)) {
    return null;
  }

  const now = Date.now();
  const cmd: AiHudCommand = {
    id: sanitizeText(data.id, 64) || `cmd_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
    action,
    createdAt: now,
  };

  if (data.target !== undefined) cmd.target = sanitizeText(data.target, 80);
  if (data.label !== undefined) cmd.label = sanitizeText(data.label, 120);
  if (data.title !== undefined) cmd.title = sanitizeText(data.title, 120);
  if (data.description !== undefined) cmd.description = sanitizeText(data.description, 600);
  if (data.body !== undefined) cmd.body = sanitizeText(data.body, 1000);
  if (data.explanation !== undefined) cmd.explanation = sanitizeText(data.explanation, 1000);
  if (data.usage !== undefined) cmd.usage = sanitizeText(data.usage, 500);
  if (data.safetyNote !== undefined) cmd.safetyNote = sanitizeText(data.safetyNote, 400);
  if (typeof data.confidence === 'number') cmd.confidence = clamp01(data.confidence, 0.8);
  if (typeof data.overlay === 'boolean') cmd.overlay = data.overlay;
  const color = sanitizeColor(data.color);
  if (color) cmd.color = color;

  const bbox = sanitizeBBox(data.bbox);
  if (bbox) cmd.bbox = bbox;

  if (data.position && typeof data.position === 'object') {
    const pos = data.position as Record<string, unknown>;
    if (typeof pos.x === 'number' && typeof pos.y === 'number') {
      cmd.position = {
        x: clampNum(pos.x, -10, 10, 0.5),
        y: clampNum(pos.y, -10, 10, 0.5),
        ...(typeof pos.z === 'number' ? { z: clampNum(pos.z, -20, 20, -1.5) } : {}),
      };
    }
  }

  const from = sanitizePoint(data.from);
  if (from) cmd.from = from;
  const to = sanitizePoint(data.to);
  if (to) cmd.to = to;

  if (Array.isArray(data.points)) {
    const pts = data.points
      .slice(0, 32)
      .map(sanitizePoint)
      .filter((p): p is NormalizedPoint => p !== undefined);
    if (pts.length >= 2) cmd.points = pts;
  }

  if (data.valueText !== undefined) cmd.valueText = sanitizeText(data.valueText, 80);
  if (data.text !== undefined) cmd.text = sanitizeText(data.text, 240);
  if (data.modelId !== undefined) cmd.modelId = sanitizeText(data.modelId, 80);
  if (typeof data.scale === 'number') cmd.scale = clampNum(data.scale, 0.05, 10, 1);
  if (data.reason !== undefined) cmd.reason = sanitizeText(data.reason, 300);
  if (typeof data.clearAll === 'boolean') cmd.clearAll = data.clearAll;

  if (Array.isArray(data.specs)) {
    cmd.specs = data.specs
      .slice(0, 12)
      .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object'))
      .map((s) => ({
        key: sanitizeText(s.key, 60),
        value: sanitizeText(s.value, 140),
      }))
      .filter((s) => s.key.length > 0 && s.value.length > 0);
  }

  return cmd;
}

export function validateAiCommands(rawCommands: unknown): AiHudCommand[] {
  if (!Array.isArray(rawCommands)) return [];
  const valid: AiHudCommand[] = [];
  for (let i = 0; i < Math.min(rawCommands.length, 16); i++) {
    const cmd = validateSingleCommand(rawCommands[i], i);
    if (cmd) valid.push(cmd);
  }
  return valid;
}

export function sanitizeDetectedObjects(rawObjects: unknown, timestamp: number): DetectedObject[] {
  if (!Array.isArray(rawObjects)) return [];
  const result: DetectedObject[] = [];

  for (let i = 0; i < Math.min(rawObjects.length, 20); i++) {
    const item = rawObjects[i];
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const label = sanitizeText(obj.label, 80);
    if (!label) continue;

    const bbox = sanitizeBBox(obj.bbox) ?? { x: 0.3, y: 0.3, width: 0.3, height: 0.3 };
    const confidence = clamp01(obj.confidence, 0.75);
    const id = sanitizeText(obj.id, 64) || `det_${i + 1}`;
    const description = sanitizeText(obj.description, 400) || label;
    const category = sanitizeText(obj.category, 40) || 'object';
    const ocrText = obj.ocrText ? sanitizeText(obj.ocrText, 240) : undefined;
    const suggested3dModel = obj.suggested3dModel
      ? sanitizeText(obj.suggested3dModel, 64)
      : undefined;

    result.push({
      id,
      label,
      category,
      confidence,
      bbox,
      center: {
        x: bbox.x + bbox.width / 2,
        y: bbox.y + bbox.height / 2,
      },
      description,
      ...(ocrText ? { ocrText } : {}),
      ...(suggested3dModel ? { suggested3dModel } : {}),
      firstSeenAt: timestamp,
      lastSeenAt: timestamp,
      observationCount: 1,
      history: [{ timestamp, note: description, confidence }],
    });
  }
  return result;
}

export function sanitizeOcrBlocks(rawBlocks: unknown): OcrBlock[] {
  if (!Array.isArray(rawBlocks)) return [];
  const result: OcrBlock[] = [];
  for (let i = 0; i < Math.min(rawBlocks.length, 24); i++) {
    const item = rawBlocks[i];
    if (!item || typeof item !== 'object') continue;
    const b = item as Record<string, unknown>;
    const text = sanitizeText(b.text, 300);
    if (!text) continue;
    result.push({
      text,
      bbox: sanitizeBBox(b.bbox) ?? { x: 0.1, y: 0.1, width: 0.4, height: 0.08 },
      confidence: clamp01(b.confidence, 0.85),
    });
  }
  return result;
}
