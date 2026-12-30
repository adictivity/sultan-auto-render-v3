import { useEffect, useRef } from 'react';
import type { ExploratoryMarker, SilenceInterval } from '../types';
import { formatMs } from '../utils/time';

interface WaveformCanvasProps {
  pcm: Int16Array | null;
  sampleRate: number;
  viewStartMs: number;
  viewEndMs: number;
  markerMs: number;
  minMarkerMs: number;
  maxMarkerMs: number;
  suggestedMs?: number | null;
  playheadMs?: number | null;
  verifiedSilences?: SilenceInterval[];
  exploratoryMarkers?: ExploratoryMarker[];
  height?: number;
  onChangeMarker: (ms: number) => void;
}

export function WaveformCanvas({
  pcm,
  sampleRate,
  viewStartMs,
  viewEndMs,
  markerMs,
  minMarkerMs,
  maxMarkerMs,
  suggestedMs = null,
  playheadMs = null,
  verifiedSilences = [],
  exploratoryMarkers = [],
  height = 176,
  onChangeMarker,
}: WaveformCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const draggingRef = useRef(false);

  const msToX = (ms: number, width: number) => {
    const span = Math.max(1, viewEndMs - viewStartMs);
    return ((ms - viewStartMs) / span) * width;
  };

  const xToMs = (x: number, width: number) => {
    const span = Math.max(1, viewEndMs - viewStartMs);
    const raw = viewStartMs + (x / Math.max(1, width)) * span;
    return Math.round(Math.max(minMarkerMs, Math.min(maxMarkerMs, raw)));
  };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const rect = canvas.getBoundingClientRect();
    const width = Math.max(300, Math.floor(rect.width));
    const dpr = Math.min(2, window.devicePixelRatio || 1);

    if (canvas.width !== Math.floor(width * dpr) || canvas.height !== Math.floor(height * dpr)) {
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
    }

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);

    const rulerH = 22;
    const waveTop = rulerH;
    const waveH = height - rulerH;
    const midY = waveTop + waveH / 2;

    // Top time ruler background
    ctx.fillStyle = '#F7F8FA';
    ctx.fillRect(0, 0, width, rulerH);
    ctx.strokeStyle = '#DADDE1';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, rulerH + 0.5);
    ctx.lineTo(width, rulerH + 0.5);
    ctx.stroke();

    // Draw verified silence zones (>= 160 ms)
    for (const sil of verifiedSilences) {
      if (sil.endMs < viewStartMs || sil.startMs > viewEndMs) continue;
      // Full raw silence tint
      const rawX1 = Math.max(0, msToX(sil.startMs, width));
      const rawX2 = Math.min(width, msToX(sil.endMs, width));
      ctx.fillStyle = 'rgba(66, 183, 42, 0.12)';
      ctx.fillRect(rawX1, waveTop, Math.max(1, rawX2 - rawX1), waveH);

      // Safe interior zone (+65ms tail / -45ms onset)
      const safeX1 = Math.max(0, msToX(sil.safeStartMs, width));
      const safeX2 = Math.min(width, msToX(sil.safeEndMs, width));
      ctx.fillStyle = 'rgba(22, 163, 74, 0.24)';
      ctx.fillRect(safeX1, waveTop, Math.max(2, safeX2 - safeX1), waveH);
    }

    // Draw exploratory markers (amber) when checking tight / no >=160ms silence
    for (const exp of exploratoryMarkers) {
      if (exp.endMs < viewStartMs || exp.startMs > viewEndMs) continue;
      const x1 = Math.max(0, msToX(exp.startMs, width));
      const x2 = Math.min(width, msToX(exp.endMs, width));
      ctx.fillStyle = 'rgba(217, 119, 6, 0.16)';
      ctx.fillRect(x1, waveTop, Math.max(2, x2 - x1), waveH);

      const cx = msToX(exp.ms, width);
      ctx.save();
      ctx.strokeStyle = '#D97706';
      ctx.setLineDash([3, 3]);
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx, waveTop);
      ctx.lineTo(cx, height);
      ctx.stroke();
      ctx.restore();
    }

    // Center axis line
    ctx.strokeStyle = '#E4E6EB';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(width, midY);
    ctx.stroke();

    // Waveform peaks from 16 kHz mono Int16 PCM
    if (pcm && pcm.length > 0) {
      const startSample = Math.max(0, Math.floor((viewStartMs / 1000) * sampleRate));
      const endSample = Math.min(pcm.length, Math.ceil((viewEndMs / 1000) * sampleRate));
      const totalSamples = Math.max(1, endSample - startSample);
      const samplesPerPx = totalSamples / width;
      const ampScale = (waveH / 2) * 0.88;

      ctx.fillStyle = '#4B5563';
      for (let x = 0; x < width; x++) {
        const s0 = startSample + Math.floor(x * samplesPerPx);
        const s1 = Math.min(pcm.length, Math.max(s0 + 1, startSample + Math.floor((x + 1) * samplesPerPx)));
        let minV = 0;
        let maxV = 0;
        for (let s = s0; s < s1; s++) {
          const v = pcm[s] / 32768;
          if (v < minV) minV = v;
          if (v > maxV) maxV = v;
        }
        const yTop = midY - maxV * ampScale;
        const yBot = midY - minV * ampScale;
        const barH = Math.max(1, yBot - yTop);
        ctx.fillRect(x, yTop, 1, barH);
      }
    } else {
      ctx.fillStyle = '#65676B';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Memuat waveform 16 kHz...', width / 2, midY + 4);
    }

    // Time ticks along ruler
    const spanMs = Math.max(100, viewEndMs - viewStartMs);
    const tickCount = 6;
    ctx.fillStyle = '#65676B';
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'left';
    for (let i = 0; i <= tickCount; i++) {
      const t = viewStartMs + (spanMs * i) / tickCount;
      const x = msToX(t, width);
      ctx.strokeStyle = '#DADDE1';
      ctx.beginPath();
      ctx.moveTo(x, rulerH - 5);
      ctx.lineTo(x, rulerH);
      ctx.stroke();
      const label = formatMs(t);
      const tx = i === tickCount ? x - 56 : i === 0 ? 4 : x - 26;
      ctx.fillText(label, Math.max(4, Math.min(width - 60, tx)), 14);
    }

    // System suggested cut line (green dashed)
    if (suggestedMs !== null && suggestedMs >= viewStartMs && suggestedMs <= viewEndMs) {
      const sx = msToX(suggestedMs, width);
      ctx.save();
      ctx.strokeStyle = '#16A34A';
      ctx.setLineDash([5, 3]);
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(sx, waveTop);
      ctx.lineTo(sx, height);
      ctx.stroke();
      ctx.restore();

      ctx.fillStyle = '#16A34A';
      ctx.fillRect(Math.min(width - 54, Math.max(2, sx - 24)), waveTop + 3, 48, 16);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 10px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SARAN', Math.min(width - 30, Math.max(26, sx)), waveTop + 14);
    }

    // Live audio playhead (red)
    if (playheadMs !== null && playheadMs >= viewStartMs && playheadMs <= viewEndMs) {
      const px = msToX(playheadMs, width);
      ctx.strokeStyle = '#FA383E';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, waveTop);
      ctx.lineTo(px, height);
      ctx.stroke();
    }

    // Current draggable boundary handle (Facebook Blue #1877F2)
    if (markerMs >= viewStartMs && markerMs <= viewEndMs) {
      const mx = msToX(markerMs, width);
      ctx.strokeStyle = '#1877F2';
      ctx.lineWidth = 2.5;
      ctx.beginPath();
      ctx.moveTo(mx, waveTop);
      ctx.lineTo(mx, height);
      ctx.stroke();

      // Top grab diamond/handle
      ctx.fillStyle = '#1877F2';
      ctx.beginPath();
      ctx.moveTo(mx - 7, waveTop);
      ctx.lineTo(mx + 7, waveTop);
      ctx.lineTo(mx, waveTop + 10);
      ctx.closePath();
      ctx.fill();
    }

    ctx.restore();
  }, [
    pcm,
    sampleRate,
    viewStartMs,
    viewEndMs,
    markerMs,
    suggestedMs,
    playheadMs,
    verifiedSilences,
    exploratoryMarkers,
    height,
  ]);

  const updateFromClientX = (clientX: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = Math.max(0, Math.min(rect.width, clientX - rect.left));
    onChangeMarker(xToMs(x, rect.width));
  };

  return (
    <div className="overflow-hidden rounded-md border border-[#DADDE1] bg-white select-none">
      <canvas
        ref={canvasRef}
        style={{ height: `${height}px`, width: '100%', display: 'block' }}
        className="cursor-ew-resize"
        onPointerDown={(e) => {
          draggingRef.current = true;
          e.currentTarget.setPointerCapture(e.pointerId);
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (!draggingRef.current) return;
          updateFromClientX(e.clientX);
        }}
        onPointerUp={(e) => {
          draggingRef.current = false;
          if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
          }
        }}
      />
    </div>
  );
}
