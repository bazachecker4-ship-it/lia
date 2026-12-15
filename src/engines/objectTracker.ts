import type { DetectedObject, NormalizedBBox } from '../types/nexus';

function computeIoU(a: NormalizedBBox, b: NormalizedBBox): number {
  const xA = Math.max(a.x, b.x);
  const yA = Math.max(a.y, b.y);
  const xB = Math.min(a.x + a.width, b.x + b.width);
  const yB = Math.min(a.y + a.height, b.y + b.height);

  const interArea = Math.max(0, xB - xA) * Math.max(0, yB - yA);
  if (interArea <= 0) return 0;

  const boxAArea = a.width * a.height;
  const boxBArea = b.width * b.height;
  return interArea / Math.max(1e-6, boxAArea + boxBArea - interArea);
}

function centerDistance(a: NormalizedBBox, b: NormalizedBBox): number {
  const ax = a.x + a.width / 2;
  const ay = a.y + a.height / 2;
  const bx = b.x + b.width / 2;
  const by = b.y + b.height / 2;
  return Math.hypot(ax - bx, ay - by);
}

export class ObjectTrackingEngine {
  private tracked = new Map<string, DetectedObject>();
  private nextId = 1;
  private readonly staleMs = 6000; // Faster cleanup for dynamic objects

  update(incoming: DetectedObject[], now = Date.now()): {
    activeObjects: DetectedObject[];
    newlyAppeared: DetectedObject[];
    disappearedLabels: string[];
  } {
    const matchedIds = new Set<string>();
    const newlyAppeared: DetectedObject[] = [];

    for (const det of incoming) {
      let bestMatch: DetectedObject | null = null;
      let bestScore = 0;

      for (const existing of this.tracked.values()) {
        if (matchedIds.has(existing.id)) continue;
        const sameLabel = existing.label.toLowerCase() === det.label.toLowerCase();
        const iou = computeIoU(existing.bbox, det.bbox);
        const dist = centerDistance(existing.bbox, det.bbox);
        // Generous score weights for fast moving objects and camera shake
        const score = iou * 0.45 + (sameLabel ? 0.45 : 0) - dist * 0.3;

        if (score > bestScore && (iou > 0.05 || (sameLabel && dist < 0.6))) {
          bestScore = score;
          bestMatch = existing;
        }
      }

      if (bestMatch) {
        matchedIds.add(bestMatch.id);
        const dt = Math.max(0.05, (now - bestMatch.lastSeenAt) / 1000);
        
        // Kalman-style velocity smoothing alpha = 0.65 for instant bounding box tracking during shake/speed
        const rawDx = (det.center.x - bestMatch.center.x) / dt;
        const rawDy = (det.center.y - bestMatch.center.y) / dt;
        const prevDx = bestMatch.velocity?.dx ?? 0;
        const prevDy = bestMatch.velocity?.dy ?? 0;
        const dx = prevDx * 0.35 + rawDx * 0.65;
        const dy = prevDy * 0.35 + rawDy * 0.65;

        // Predictive velocity extrapolation for zero lag during high-speed movement
        const predictedBbox: NormalizedBBox = {
          x: Math.max(0, Math.min(1 - det.bbox.width, det.bbox.x + dx * 0.08)),
          y: Math.max(0, Math.min(1 - det.bbox.height, det.bbox.y + dy * 0.08)),
          width: det.bbox.width,
          height: det.bbox.height,
        };

        const updatedHistory = [
          ...bestMatch.history.slice(-7),
          {
            timestamp: now,
            note: det.description,
            confidence: det.confidence,
          },
        ];

        const updated: DetectedObject = {
          ...bestMatch,
          label: det.label,
          category: det.category,
          confidence: det.confidence,
          bbox: predictedBbox,
          center: {
            x: predictedBbox.x + predictedBbox.width / 2,
            y: predictedBbox.y + predictedBbox.height / 2,
          },
          description: det.description,
          ocrText: det.ocrText ?? bestMatch.ocrText,
          suggested3dModel: det.suggested3dModel ?? bestMatch.suggested3dModel,
          lastSeenAt: now,
          observationCount: bestMatch.observationCount + 1,
          history: updatedHistory,
          velocity: { dx, dy },
        };
        this.tracked.set(bestMatch.id, updated);
      } else {
        const assignedId = `obj_${this.nextId++}`;
        const created: DetectedObject = {
          ...det,
          id: assignedId,
          firstSeenAt: now,
          lastSeenAt: now,
          observationCount: 1,
          history: [{ timestamp: now, note: det.description, confidence: det.confidence }],
          velocity: { dx: 0, dy: 0 },
        };
        this.tracked.set(assignedId, created);
        matchedIds.add(assignedId);
        newlyAppeared.push(created);
      }
    }

    const disappearedLabels: string[] = [];
    for (const [id, obj] of this.tracked.entries()) {
      if (now - obj.lastSeenAt > this.staleMs) {
        disappearedLabels.push(obj.label);
        this.tracked.delete(id);
      }
    }

    const activeObjects = Array.from(this.tracked.values()).sort(
      (a, b) => b.lastSeenAt - a.lastSeenAt || b.confidence - a.confidence
    );

    return { activeObjects, newlyAppeared, disappearedLabels };
  }

  highlightObject(targetIdOrLabel: string, highlighted = true) {
    const query = targetIdOrLabel.toLowerCase();
    for (const [id, obj] of this.tracked.entries()) {
      if (id.toLowerCase() === query || obj.label.toLowerCase().includes(query)) {
        this.tracked.set(id, { ...obj, isHighlighted: highlighted });
      }
    }
  }

  getAll(): DetectedObject[] {
    return Array.from(this.tracked.values());
  }

  clear() {
    this.tracked.clear();
  }
}
