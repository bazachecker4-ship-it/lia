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

function computeEstimatedDepth(bbox: NormalizedBBox): number {
  const area = Math.max(0.002, bbox.width * bbox.height);
  const depth = 0.52 / Math.sqrt(area);
  return Math.round(Math.max(0.35, Math.min(6.5, depth)) * 10) / 10;
}

export class ObjectTrackingEngine {
  private tracked = new Map<string, DetectedObject>();
  private nextId = 1;
  private readonly staleMs = 3500; // Fast cleanup to avoid ghost objects and reduce memory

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

        // Smooth bounding box tracking without velocity overshoot
        const smoothAlpha = Math.hypot(det.center.x - bestMatch.center.x, det.center.y - bestMatch.center.y) > 0.12 ? 0.78 : 0.52;
        const smoothedBbox: NormalizedBBox = {
          x: Math.max(0, Math.min(1 - det.bbox.width, bestMatch.bbox.x + (det.bbox.x - bestMatch.bbox.x) * smoothAlpha)),
          y: Math.max(0, Math.min(1 - det.bbox.height, bestMatch.bbox.y + (det.bbox.y - bestMatch.bbox.y) * smoothAlpha)),
          width: bestMatch.bbox.width + (det.bbox.width - bestMatch.bbox.width) * smoothAlpha,
          height: bestMatch.bbox.height + (det.bbox.height - bestMatch.bbox.height) * smoothAlpha,
        };

        const depthMeters = computeEstimatedDepth(smoothedBbox);
        const updatedHistory = [
          ...bestMatch.history.slice(-2),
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
          bbox: smoothedBbox,
          center: {
            x: smoothedBbox.x + smoothedBbox.width / 2,
            y: smoothedBbox.y + smoothedBbox.height / 2,
          },
          depthEstimateMeters: depthMeters,
          spatialDepthZ: depthMeters,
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
        const depthMeters = computeEstimatedDepth(det.bbox);
        const created: DetectedObject = {
          ...det,
          id: assignedId,
          depthEstimateMeters: depthMeters,
          spatialDepthZ: depthMeters,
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

    // Hard memory cap: keep at most 12 most recently seen objects to prevent memory bloat
    if (this.tracked.size > 12) {
      const sortedBySeen = Array.from(this.tracked.entries()).sort(
        (a, b) => a[1].lastSeenAt - b[1].lastSeenAt
      );
      while (this.tracked.size > 12 && sortedBySeen.length > 0) {
        const oldest = sortedBySeen.shift();
        if (oldest) this.tracked.delete(oldest[0]);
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
