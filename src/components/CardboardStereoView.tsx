import React, { useEffect, useRef } from 'react';
import { useNexusStore } from '../store/useNexusStore';

interface CardboardStereoViewProps {
  videoRef: React.RefObject<HTMLVideoElement | null>;
  active: boolean;
}

type EyeCanvas = HTMLCanvasElement | null;

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

function estimateDepth(boxHeight: number, measured?: number): number {
  if (measured && Number.isFinite(measured)) return clamp(measured, 0.45, 12);
  // Monocular size prior only. This is a visual estimate, not calibrated metric depth.
  return clamp(1.9 / Math.sqrt(Math.max(0.025, boxHeight)), 0.65, 8);
}

export const CardboardStereoView: React.FC<CardboardStereoViewProps> = ({ videoRef, active }) => {
  const leftRef = useRef<EyeCanvas>(null);
  const rightRef = useRef<EyeCanvas>(null);
  const { trackedObjects, yoloState, cameraActualResolution, ocrBlocks, hudCommands } = useNexusStore();
  const objectsRef = useRef({ trackedObjects, yoloState, cameraActualResolution, ocrBlocks, hudCommands });
  objectsRef.current = { trackedObjects, yoloState, cameraActualResolution, ocrBlocks, hudCommands };

  useEffect(() => {
    if (!active) return;
    let raf = 0;
    let previousTime = 0;
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    const smoothedDepth = new Map<string, number>();

    const drawEye = (canvas: HTMLCanvasElement, eye: -1 | 1, time: number) => {
      const video = videoRef.current;
      const rect = canvas.getBoundingClientRect();
      const width = Math.max(1, Math.round(rect.width * dpr));
      const height = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const w = rect.width;
      const h = rect.height;
      ctx.fillStyle = '#02050b';
      ctx.fillRect(0, 0, w, h);

      let scale = 1;
      let cropX = 0;
      let cropY = 0;
      if (video && video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
        scale = Math.max(w / video.videoWidth, h / video.videoHeight);
        const renderW = video.videoWidth * scale;
        const renderH = video.videoHeight * scale;
        cropX = (renderW - w) / 2;
        cropY = (renderH - h) / 2;
        // Background is assigned a far depth plane. Object labels receive stronger depth-dependent parallax.
        const backgroundDisparity = clamp((w * 0.064) / 5.5, 1, 12);
        const eyeShift = eye * backgroundDisparity * 0.5;
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, w, h);
        ctx.clip();
        ctx.drawImage(video, -cropX + eyeShift, -cropY, renderW, renderH);
        ctx.restore();
      }

      const state = objectsRef.current;
      const combined = [
        ...state.trackedObjects.slice(0, 10).map((obj) => ({
          id: obj.id, label: obj.label, bbox: obj.bbox, confidence: obj.confidence,
          color: obj.isHighlighted ? '#fbbf24' : '#22d3ee', measured: obj.depthEstimateMeters,
        })),
        ...state.yoloState.objects.slice(0, 6).map((obj) => ({
          id: obj.id, label: obj.label, bbox: obj.bbox, confidence: obj.confidence,
          color: obj.color || '#a78bfa', measured: undefined,
        })),
      ];

      const seen = new Set<string>();
      for (const obj of combined) {
        if (seen.has(obj.id) || obj.confidence < 0.55) continue;
        seen.add(obj.id);
        const depthRaw = estimateDepth(obj.bbox.height, obj.measured);
        const oldDepth = smoothedDepth.get(obj.id) ?? depthRaw;
        const depth = oldDepth + (depthRaw - oldDepth) * 0.28;
        smoothedDepth.set(obj.id, depth);
        const focalPx = w * 1.12;
        const disparity = clamp((0.064 * focalPx) / depth, 1, 46);
        const eyeOffset = eye * disparity * 0.5;
        const x = obj.bbox.x * (video?.videoWidth || state.cameraActualResolution.width || w) * scale - cropX + eyeOffset;
        const y = obj.bbox.y * (video?.videoHeight || state.cameraActualResolution.height || h) * scale - cropY;
        const boxW = obj.bbox.width * (video?.videoWidth || state.cameraActualResolution.width || w) * scale;
        const boxH = obj.bbox.height * (video?.videoHeight || state.cameraActualResolution.height || h) * scale;
        if (x + boxW < 0 || x > w || y + boxH < 0 || y > h) continue;
        const visibleX = clamp(x, 2, w - 2);
        const visibleY = clamp(y, 2, h - 2);
        const labelScale = clamp(1.35 / Math.sqrt(depth), 0.55, 1.2);
        ctx.save();
        ctx.strokeStyle = obj.color;
        ctx.lineWidth = 1.4;
        ctx.shadowColor = obj.color;
        ctx.shadowBlur = 9;
        ctx.strokeRect(visibleX, visibleY, Math.max(12, Math.min(boxW, w - visibleX - 2)), Math.max(12, Math.min(boxH, h - visibleY - 2)));
        const corner = 7;
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(visibleX, visibleY + corner); ctx.lineTo(visibleX, visibleY); ctx.lineTo(visibleX + corner, visibleY);
        ctx.moveTo(visibleX + boxW - corner, visibleY); ctx.lineTo(visibleX + boxW, visibleY); ctx.lineTo(visibleX + boxW, visibleY + corner);
        ctx.stroke();
        ctx.shadowBlur = 0;
        ctx.font = `600 ${Math.max(8, 10 * labelScale)}px ui-monospace, monospace`;
        const tag = `${obj.label} · ${depth.toFixed(1)}m`;
        const tagW = Math.min(w - 12, ctx.measureText(tag).width + 12);
        const tagY = visibleY > 24 ? visibleY - 17 * labelScale : visibleY + 3;
        ctx.fillStyle = 'rgba(2,8,18,.78)';
        ctx.fillRect(visibleX, tagY, tagW, 15 * labelScale);
        ctx.fillStyle = obj.color;
        ctx.fillText(tag, visibleX + 5, tagY + 10 * labelScale, tagW - 8);
        ctx.restore();
      }
      for (let index = 0; index < state.ocrBlocks.slice(0, 8).length; index++) {
        const item = state.ocrBlocks[index];
        const depth = 2.2;
        const disparity = clamp((0.064 * w * 1.12) / depth, 1, 46);
        const px = item.bbox.x * (video?.videoWidth || w) * scale - cropX + eye * disparity * 0.5;
        const py = item.bbox.y * (video?.videoHeight || h) * scale - cropY;
        ctx.save();
        ctx.font = '9px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(2,18,12,.82)';
        ctx.fillRect(clamp(px, 2, w - 140), clamp(py, 14, h - 14), Math.min(136, ctx.measureText(item.text).width + 8), 13);
        ctx.fillStyle = '#6ee7b7';
        ctx.fillText(item.text.slice(0, 42), clamp(px, 6, w - 136), clamp(py + 10, 24, h - 4), 128);
        ctx.restore();
      }

      for (const command of state.hudCommands.slice(0, 6)) {
        const position = command.position || (command.bbox ? { x: command.bbox.x + command.bbox.width / 2, y: command.bbox.y + command.bbox.height / 2, z: 2 } : null);
        if (!position || !command.label) continue;
        const depth = clamp(position.z || 2.5, 0.65, 8);
        const disparity = clamp((0.064 * w * 1.12) / depth, 1, 46);
        const px = position.x * w + eye * disparity * 0.5;
        const py = position.y * h;
        ctx.save();
        ctx.font = '600 10px ui-monospace, monospace';
        ctx.fillStyle = 'rgba(30,20,4,.84)';
        ctx.fillRect(clamp(px, 4, w - 150), clamp(py, 16, h - 18), 146, 16);
        ctx.fillStyle = '#fbbf24';
        ctx.fillText(command.label.slice(0, 34), clamp(px + 5, 9, w - 145), clamp(py + 11, 27, h - 7), 136);
        ctx.restore();
      }

      if (time - previousTime > 500) {
        for (const key of smoothedDepth.keys()) if (!seen.has(key)) smoothedDepth.delete(key);
      }
    };

    const render = (time: number) => {
      if (!active) return;
      if (leftRef.current) drawEye(leftRef.current, -1, time);
      if (rightRef.current) drawEye(rightRef.current, 1, time);
      previousTime = time;
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);
    return () => cancelAnimationFrame(raf);
  }, [active, videoRef]);

  if (!active) return null;
  return (
    <div className="fixed inset-0 z-[5] flex bg-black overflow-hidden">
      <canvas ref={leftRef} className="w-1/2 h-full object-cover" aria-label="Левый стереоканал" />
      <canvas ref={rightRef} className="w-1/2 h-full object-cover" aria-label="Правый стереоканал" />
      <div className="absolute inset-y-0 left-1/2 w-px bg-white/25 shadow-[0_0_14px_rgba(34,211,238,.45)]" />
      <div className="absolute inset-0 pointer-events-none" style={{ background: 'radial-gradient(ellipse at center, transparent 48%, rgba(0,0,0,.72) 100%)' }} />
      <div className="absolute bottom-2 left-1/2 -translate-x-1/2 rounded bg-black/65 border border-cyan-400/30 px-2 py-1 text-[8px] font-mono text-cyan-200 pointer-events-none">
        CARDBOARD · L / R · MONOCULAR DEPTH PARALLAX
      </div>
    </div>
  );
};
