import { Pause, Play, Square } from 'lucide-react';
import type { VoMetadata } from '../types';
import { formatMs } from '../utils/time';

interface VoPlayerProps {
  vo: VoMetadata;
  isPlayingFull: boolean;
  currentMs: number;
  playbackRate: number;
  onPlayPause: () => void;
  onStop: () => void;
  onSeek: (ms: number) => void;
  onChangeRate: (rate: number) => void;
}

const RATES = [0.75, 1, 1.25, 1.5, 2];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function VoPlayer({
  vo,
  isPlayingFull,
  currentMs,
  playbackRate,
  onPlayPause,
  onStop,
  onSeek,
  onChangeRate,
}: VoPlayerProps) {
  const durationMs = Math.max(1, vo.durationMs);
  const clampedMs = Math.max(0, Math.min(durationMs, currentMs));

  return (
    <div className="rounded-lg border border-[#DADDE1] bg-[#F7F8FA] p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {/* Playback controls */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={onPlayPause}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#166FE5] whitespace-nowrap shrink-0"
          >
            {isPlayingFull ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
            <span>{isPlayingFull ? 'Pause' : 'Play VO'}</span>
          </button>

          <button
            type="button"
            onClick={onStop}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#FA383E] px-3 py-2 text-xs font-semibold text-white hover:bg-[#DC2626] whitespace-nowrap shrink-0"
          >
            <Square className="h-3.5 w-3.5" />
            <span>Stop</span>
          </button>
        </div>

        {/* File metadata (clean unboxed text with middot separators) */}
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#65676B]">
          <span className="max-w-[280px] truncate font-semibold text-[#050505]" title={vo.filename}>
            {vo.filename}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono tabular-nums">{formatMs(vo.durationMs)}</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">{formatBytes(vo.size)}</span>
          <span aria-hidden="true">·</span>
          <span className="font-mono text-[11px] tabular-nums" title={`SHA-256: ${vo.hash}`}>
            SHA-256 {vo.hash.slice(0, 10)}
          </span>
        </div>

        {/* Speed selector */}
        <div className="flex items-center gap-1 shrink-0">
          <span className="mr-1 text-xs font-medium text-[#65676B]">Kecepatan</span>
          {RATES.map((rate) => (
            <button
              key={rate}
              type="button"
              onClick={() => onChangeRate(rate)}
              className={`rounded px-2 py-1 text-xs font-semibold tabular-nums whitespace-nowrap shrink-0 ${
                playbackRate === rate
                  ? 'bg-[#1877F2] text-white'
                  : 'bg-[#E4E6EB] text-[#050505] hover:bg-[#D8DADF]'
              }`}
            >
              {rate}x
            </button>
          ))}
        </div>
      </div>

      {/* Time scrubber */}
      <div className="mt-3 flex items-center gap-3">
        <span className="w-[74px] font-mono text-xs font-semibold text-[#050505] tabular-nums shrink-0">
          {formatMs(clampedMs)}
        </span>
        <input
          type="range"
          min={0}
          max={durationMs}
          step={10}
          value={clampedMs}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Posisi waktu pemutar VO"
          className="h-2 flex-1 cursor-pointer rounded-sm bg-[#DADDE1]"
        />
        <span className="w-[74px] text-right font-mono text-xs text-[#65676B] tabular-nums shrink-0">
          {formatMs(durationMs)}
        </span>
      </div>
    </div>
  );
}
