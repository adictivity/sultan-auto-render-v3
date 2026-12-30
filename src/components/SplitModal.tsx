import { useEffect, useMemo, useState } from 'react';
import { Layers, Pause, Play, Scissors, Square, X } from 'lucide-react';
import type { AcousticCalibration, SplitActionMode, TimestampRow } from '../types';
import { formatDurationSec, formatMs } from '../utils/time';
import { alignWordsToTokens } from '../utils/wordAlign';
import { findWordSplitPoint } from '../utils/silence';
import { WaveformCanvas } from './WaveformCanvas';

interface SplitModalProps {
  open: boolean;
  segmentIndex: number;
  totalSegments: number;
  segment: TimestampRow;
  prevSegment: TimestampRow | null;
  nextSegment: TimestampRow | null;
  pcm: Int16Array | null;
  calibration: AcousticCalibration | null;
  playheadMs: number | null;
  activePlaybackKey: string | null;
  isPlaying: boolean;
  onPlayRange: (startMs: number, endMs: number, key: string) => void;
  onPauseAudio: () => void;
  onStopAudio: () => void;
  onApplySplit: (payload: {
    splitMs: number;
    leftText: string;
    rightText: string;
    actionMode: SplitActionMode;
  }) => void;
  onClose: () => void;
}

export function SplitModal({
  open,
  segmentIndex,
  totalSegments,
  segment,
  prevSegment,
  nextSegment,
  pcm,
  calibration,
  playheadMs,
  activePlaybackKey,
  isPlaying,
  onPlayRange,
  onPauseAudio,
  onStopAudio,
  onApplySplit,
  onClose,
}: SplitModalProps) {
  // 1:1 text-synchronized word alignment (never raw scene.words[wordIdx])
  const alignedTokens = useMemo(
    () => alignWordsToTokens(segment.text, segment.words, segment.startMs, segment.endMs),
    [segment.text, segment.words, segment.startMs, segment.endMs]
  );

  const canSplitByWord = alignedTokens.length >= 2;
  const canMergePrev = segmentIndex > 0 && prevSegment !== null;
  const canMergeNext = segmentIndex < totalSegments - 1 && nextSegment !== null;

  const defaultWordIdx = Math.max(0, Math.floor(alignedTokens.length / 2) - 1);

  const [selectedWordIdx, setSelectedWordIdx] = useState(defaultWordIdx);
  const [splitMs, setSplitMs] = useState(Math.round((segment.startMs + segment.endMs) / 2));
  const [snapNote, setSnapNote] = useState('');
  const [actionMode, setActionMode] = useState<SplitActionMode>(
    canSplitByWord
      ? 'split_two'
      : canMergePrev
        ? 'merge_whole_prev'
        : canMergeNext
          ? 'merge_whole_next'
          : 'split_two'
  );

  const minSplitMs = segment.startMs + 80;
  const maxSplitMs = Math.max(minSplitMs, segment.endMs - 80);

  const computeAndSnapForWord = (wordIdx: number) => {
    if (alignedTokens.length < 2) {
      const mid = Math.round((segment.startMs + segment.endMs) / 2);
      setSplitMs(mid);
      setSnapNote('Segmen hanya terdiri dari 1 kata (dapat digabung utuh ke segmen sekitar).');
      return;
    }

    const clampedIdx = Math.max(0, Math.min(alignedTokens.length - 2, wordIdx));
    const leftWord = alignedTokens[clampedIdx];
    const rightWord = alignedTokens[clampedIdx + 1];

    // Right-Biased inter-word target: stay >= 65ms after leftWord and snap ~50ms before
    // rightWord onset so Bagian 2 begins immediately with zero lingering silence.
    const gapMs = rightWord.startMs - leftWord.endMs;
    const targetMs =
      gapMs >= 115
        ? Math.max(leftWord.endMs + 65, rightWord.startMs - 50)
        : Math.round((leftWord.endMs + rightWord.startMs) / 2);

    const snapped = findWordSplitPoint(targetMs, minSplitMs, maxSplitMs, pcm, calibration);

    setSplitMs(snapped.snappedMs);
    if (snapped.snappedToSilence && snapped.valleyDurationMs) {
      setSnapNote(
        `Right-Biased snap ke ujung kanan jeda ${snapped.valleyDurationMs} ms (~50 ms sebelum "${rightWord.displayWord}").`
      );
    } else {
      setSnapNote(
        `Right-Biased snap ke lembah energi terendah menjelang kata "${rightWord.displayWord}".`
      );
    }
  };

  useEffect(() => {
    if (!open) return;
    const initIdx = Math.max(0, Math.floor(alignedTokens.length / 2) - 1);
    setSelectedWordIdx(initIdx);
    setActionMode(
      alignedTokens.length >= 2
        ? 'split_two'
        : canMergePrev
          ? 'merge_whole_prev'
          : canMergeNext
            ? 'merge_whole_next'
            : 'split_two'
    );
    computeAndSnapForWord(initIdx);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, segment.id]);

  if (!open) return null;

  const isWholeMergeMode = actionMode === 'merge_whole_prev' || actionMode === 'merge_whole_next';

  const leftText = canSplitByWord
    ? alignedTokens
        .slice(0, selectedWordIdx + 1)
        .map((t) => t.displayWord)
        .join(' ')
    : segment.text;

  const rightText = canSplitByWord
    ? alignedTokens
        .slice(selectedWordIdx + 1)
        .map((t) => t.displayWord)
        .join(' ')
    : '';

  const mergedPrevPartialText = prevSegment
    ? `${prevSegment.text} ${leftText}`.replace(/\s+/g, ' ').trim()
    : leftText;
  const mergedNextPartialText = nextSegment
    ? `${rightText} ${nextSegment.text}`.replace(/\s+/g, ' ').trim()
    : rightText;
  const mergedPrevWholeText = prevSegment
    ? `${prevSegment.text} ${segment.text}`.replace(/\s+/g, ' ').trim()
    : segment.text;
  const mergedNextWholeText = nextSegment
    ? `${segment.text} ${nextSegment.text}`.replace(/\s+/g, ' ').trim()
    : segment.text;

  const canApply = isWholeMergeMode
    ? (actionMode === 'merge_whole_prev' && canMergePrev) ||
      (actionMode === 'merge_whole_next' && canMergeNext)
    : canSplitByWord &&
      (actionMode === 'split_two' ||
        (actionMode === 'split_merge_prev' && canMergePrev) ||
        (actionMode === 'split_merge_next' && canMergeNext));

  const visibleSilences = (calibration?.verifiedSilences ?? []).filter(
    (s) => s.endMs >= segment.startMs && s.startMs <= segment.endMs
  );

  const togglePlay = (key: string, startMs: number, endMs: number) => {
    if (isPlaying && activePlaybackKey === key) {
      onPauseAudio();
    } else {
      onPlayRange(startMs, endMs, key);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Pecah & Gabung Audio Berbasis Kata"
    >
      <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-lg border border-[#DADDE1] bg-white">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#DADDE1] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-[#E7F3FF] text-[#1877F2]">
              {isWholeMergeMode ? <Layers className="h-4 w-4" /> : <Scissors className="h-4 w-4" />}
            </span>
            <div>
              <h2 className="text-base font-bold text-[#050505]">
                Pecah & Gabung Audio — Adegan #{segmentIndex + 1}
              </h2>
              <p className="text-xs text-[#65676B]">
                Pecah kalimat berbasis kata atau gabungkan sebagian/seluruh kalimat ini ke timestamp
                sebelumnya maupun sesudahnya.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => {
              onStopAudio();
              onClose();
            }}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#65676B] hover:bg-[#E4E6EB] hover:text-[#050505]"
            aria-label="Tutup modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 p-5">
          {/* 5 Split & Merge Action Choices */}
          <fieldset className="space-y-2">
            <legend className="text-xs font-bold text-[#050505]">
              Pilih Mode Aksi Pecah / Gabung
            </legend>
            <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-3">
              {/* (a) Pecah Jadi 2 Timestamp Baru */}
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  !canSplitByWord
                    ? 'cursor-not-allowed border-[#DADDE1] bg-[#F7F8FA] text-[#8A8D91]'
                    : actionMode === 'split_two'
                      ? 'cursor-pointer border-[#1877F2] bg-[#E7F3FF] text-[#050505]'
                      : 'cursor-pointer border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="radio"
                  name="split_action"
                  disabled={!canSplitByWord}
                  checked={actionMode === 'split_two'}
                  onChange={() => setActionMode('split_two')}
                  className="mt-0.5 accent-[#1877F2]"
                />
                <span>
                  <strong className="block font-bold">Pecah Jadi 2 Timestamp Baru</strong>
                  <span className="text-[#65676B]">
                    Pisahkan pada kata terpilih menjadi 2 baris berurutan.
                  </span>
                </span>
              </label>

              {/* (b) Pecah & Gabung Bagian Awal ke Timestamp Sebelumnya */}
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  !canSplitByWord || !canMergePrev
                    ? 'cursor-not-allowed border-[#DADDE1] bg-[#F7F8FA] text-[#8A8D91]'
                    : actionMode === 'split_merge_prev'
                      ? 'cursor-pointer border-[#1877F2] bg-[#E7F3FF] text-[#050505]'
                      : 'cursor-pointer border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="radio"
                  name="split_action"
                  disabled={!canSplitByWord || !canMergePrev}
                  checked={actionMode === 'split_merge_prev'}
                  onChange={() => setActionMode('split_merge_prev')}
                  className="mt-0.5 accent-[#1877F2]"
                />
                <span>
                  <strong className="block font-bold">
                    Pecah & Gabung Bagian Awal ke Sebelumnya
                  </strong>
                  <span className="text-[#65676B]">
                    {canMergePrev
                      ? `Bagian kiri pindah ke akhir Adegan #${segmentIndex}.`
                      : 'Nonaktif untuk Adegan #1.'}
                  </span>
                </span>
              </label>

              {/* (c) Pecah & Gabung Bagian Akhir ke Timestamp Sesudahnya */}
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  !canSplitByWord || !canMergeNext
                    ? 'cursor-not-allowed border-[#DADDE1] bg-[#F7F8FA] text-[#8A8D91]'
                    : actionMode === 'split_merge_next'
                      ? 'cursor-pointer border-[#1877F2] bg-[#E7F3FF] text-[#050505]'
                      : 'cursor-pointer border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="radio"
                  name="split_action"
                  disabled={!canSplitByWord || !canMergeNext}
                  checked={actionMode === 'split_merge_next'}
                  onChange={() => setActionMode('split_merge_next')}
                  className="mt-0.5 accent-[#1877F2]"
                />
                <span>
                  <strong className="block font-bold">
                    Pecah & Gabung Bagian Akhir ke Sesudahnya
                  </strong>
                  <span className="text-[#65676B]">
                    {canMergeNext
                      ? `Bagian kanan pindah ke awal Adegan #${segmentIndex + 2}.`
                      : 'Nonaktif untuk Adegan terakhir.'}
                  </span>
                </span>
              </label>

              {/* (d) Gabung Utuh ke Timestamp Sebelumnya */}
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  !canMergePrev
                    ? 'cursor-not-allowed border-[#DADDE1] bg-[#F7F8FA] text-[#8A8D91]'
                    : actionMode === 'merge_whole_prev'
                      ? 'cursor-pointer border-[#16A34A] bg-[#F0FDF4] text-[#050505]'
                      : 'cursor-pointer border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="radio"
                  name="split_action"
                  disabled={!canMergePrev}
                  checked={actionMode === 'merge_whole_prev'}
                  onChange={() => setActionMode('merge_whole_prev')}
                  className="mt-0.5 accent-[#16A34A]"
                />
                <span>
                  <strong className="block font-bold">
                    Gabung Utuh ke Sebelumnya (Merger 1 Kalimat)
                  </strong>
                  <span className="text-[#65676B]">
                    {canMergePrev
                      ? `Gabung seluruh teks & audio ke Adegan #${segmentIndex}.`
                      : 'Nonaktif untuk Adegan #1.'}
                  </span>
                </span>
              </label>

              {/* (e) Gabung Utuh ke Timestamp Sesudahnya */}
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs ${
                  !canMergeNext
                    ? 'cursor-not-allowed border-[#DADDE1] bg-[#F7F8FA] text-[#8A8D91]'
                    : actionMode === 'merge_whole_next'
                      ? 'cursor-pointer border-[#16A34A] bg-[#F0FDF4] text-[#050505]'
                      : 'cursor-pointer border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="radio"
                  name="split_action"
                  disabled={!canMergeNext}
                  checked={actionMode === 'merge_whole_next'}
                  onChange={() => setActionMode('merge_whole_next')}
                  className="mt-0.5 accent-[#16A34A]"
                />
                <span>
                  <strong className="block font-bold">
                    Gabung Utuh ke Sesudahnya (Merger 1 Kalimat)
                  </strong>
                  <span className="text-[#65676B]">
                    {canMergeNext
                      ? `Gabung seluruh teks & audio ke Adegan #${segmentIndex + 2}.`
                      : 'Nonaktif untuk Adegan terakhir.'}
                  </span>
                </span>
              </label>
            </div>
          </fieldset>

          {/* Word Selector & Split Waveform (shown for split modes) */}
          {!isWholeMergeMode && (
            <>
              <div>
                <div className="mb-2 flex items-center justify-between text-xs text-[#65676B]">
                  <span className="font-semibold text-[#050505]">
                    Pilih Kata Batas Potong (klik kata terakhir untuk Bagian 1)
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatMs(segment.startMs)} – {formatMs(segment.endMs)}
                  </span>
                </div>

                {canSplitByWord ? (
                  <div className="flex flex-wrap gap-1.5 rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
                    {alignedTokens.map((tok, idx) => {
                      const isLastToken = idx === alignedTokens.length - 1;
                      const isLeft = idx <= selectedWordIdx;
                      const isCutAfter = idx === selectedWordIdx;

                      return (
                        <button
                          key={`${tok.index}_${tok.displayWord}`}
                          type="button"
                          disabled={isLastToken}
                          onClick={() => {
                            setSelectedWordIdx(idx);
                            computeAndSnapForWord(idx);
                          }}
                          title={
                            isLastToken
                              ? 'Kata terakhir tidak bisa menjadi batas potong'
                              : `Potong setelah "${tok.displayWord}" (${formatMs(tok.endMs)})`
                          }
                          className={`rounded border px-2.5 py-1 text-sm font-medium ${
                            isCutAfter
                              ? 'border-[#1877F2] bg-[#1877F2] text-white'
                              : isLeft
                                ? 'border-[#BFD7F5] bg-[#E7F3FF] text-[#050505] hover:bg-[#DBE7F2]'
                                : isLastToken
                                  ? 'cursor-not-allowed border-[#DADDE1] bg-white text-[#65676B]'
                                  : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#E4E6EB]'
                          }`}
                        >
                          {tok.displayWord}
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-md border border-[#F59E0B] bg-[#FEF3C7] p-3 text-xs font-medium text-[#92400E]">
                    Segmen ini hanya memiliki 1 kata. Gunakan mode &quot;Gabung Utuh&quot; untuk
                    menggabungkannya ke timestamp sebelumnya atau sesudahnya.
                  </div>
                )}
              </div>

              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#65676B]">
                  <span>{snapNote}</span>
                  <span className="font-mono font-semibold text-[#1877F2] tabular-nums">
                    Titik Potong: {formatMs(splitMs)}
                  </span>
                </div>
                <WaveformCanvas
                  pcm={pcm}
                  sampleRate={calibration?.sampleRate ?? 16000}
                  viewStartMs={segment.startMs}
                  viewEndMs={segment.endMs}
                  markerMs={splitMs}
                  minMarkerMs={minSplitMs}
                  maxMarkerMs={maxSplitMs}
                  playheadMs={isPlaying ? playheadMs : null}
                  verifiedSilences={visibleSilences}
                  height={126}
                  onChangeMarker={(ms) => {
                    setSplitMs(ms);
                    setSnapNote('Titik potong disesuaikan manual pada waveform.');
                  }}
                />
              </div>
            </>
          )}

          {/* Live Result Preview Cards (adapts dynamically to all 5 modes) */}
          <div className="space-y-2">
            <div className="text-xs font-bold text-[#050505]">
              Pratinjau Hasil Teks & Timestamp
            </div>

            {actionMode === 'split_two' && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-md border border-[#BFD7F5] bg-[#F0F7FF] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1877F2]">
                    <span>Adegan #{segmentIndex + 1} (Bagian 1)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(segment.startMs)} – {formatMs(splitMs)} (
                      {formatDurationSec(splitMs - segment.startMs)})
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{leftText || '—'}</p>
                </div>

                <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#050505]">
                    <span>Adegan #{segmentIndex + 2} (Bagian 2 Baru)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(splitMs)} – {formatMs(segment.endMs)} (
                      {formatDurationSec(segment.endMs - splitMs)})
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">
                    {rightText || '—'}
                  </p>
                </div>
              </div>
            )}

            {actionMode === 'split_merge_prev' && prevSegment && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#166534]">
                    <span>Adegan #{segmentIndex} (Hasil Gabungan)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(prevSegment.startMs)} – {formatMs(splitMs)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">
                    {mergedPrevPartialText}
                  </p>
                </div>

                <div className="rounded-md border border-[#BFD7F5] bg-[#F0F7FF] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1877F2]">
                    <span>Adegan #{segmentIndex + 1} (Sisa Kanan)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(splitMs)} – {formatMs(segment.endMs)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{rightText}</p>
                </div>
              </div>
            )}

            {actionMode === 'split_merge_next' && nextSegment && (
              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div className="rounded-md border border-[#BFD7F5] bg-[#F0F7FF] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1877F2]">
                    <span>Adegan #{segmentIndex + 1} (Sisa Kiri)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(segment.startMs)} – {formatMs(splitMs)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{leftText}</p>
                </div>

                <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#166534]">
                    <span>Adegan #{segmentIndex + 2} (Hasil Gabungan)</span>
                    <span className="font-mono tabular-nums">
                      {formatMs(splitMs)} – {formatMs(nextSegment.endMs)}
                    </span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">
                    {mergedNextPartialText}
                  </p>
                </div>
              </div>
            )}

            {actionMode === 'merge_whole_prev' && prevSegment && (
              <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#166534]">
                  <span>
                    Hasil Merger 1 Kalimat — Adegan #{segmentIndex} (Menggabungkan Adegan #
                    {segmentIndex} + #{segmentIndex + 1})
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatMs(prevSegment.startMs)} – {formatMs(segment.endMs)} (
                    {formatDurationSec(segment.endMs - prevSegment.startMs)})
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-[#050505]">{mergedPrevWholeText}</p>
              </div>
            )}

            {actionMode === 'merge_whole_next' && nextSegment && (
              <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs font-bold text-[#166534]">
                  <span>
                    Hasil Merger 1 Kalimat — Adegan #{segmentIndex + 1} (Menggabungkan Adegan #
                    {segmentIndex + 1} + #{segmentIndex + 2})
                  </span>
                  <span className="font-mono tabular-nums">
                    {formatMs(segment.startMs)} – {formatMs(nextSegment.endMs)} (
                    {formatDurationSec(nextSegment.endMs - segment.startMs)})
                  </span>
                </div>
                <p className="mt-2 text-sm leading-relaxed text-[#050505]">{mergedNextWholeText}</p>
              </div>
            )}
          </div>

          {/* Direct Original-Quality Audio Audition Controls (Play/Pause + Stop) */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
            <div className="flex flex-wrap items-center gap-2">
              {!isWholeMergeMode ? (
                <>
                  <button
                    type="button"
                    onClick={() => togglePlay('split_part1', segment.startMs, splitMs)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                  >
                    {isPlaying && activePlaybackKey === 'split_part1' ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>Putar Bagian 1</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => togglePlay('split_part2', splitMs, segment.endMs)}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                  >
                    {isPlaying && activePlaybackKey === 'split_part2' ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>Putar Bagian 2</span>
                  </button>

                  <button
                    type="button"
                    onClick={() =>
                      togglePlay(
                        'split_around',
                        Math.max(segment.startMs, splitMs - 900),
                        Math.min(segment.endMs, splitMs + 900)
                      )
                    }
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#166FE5] whitespace-nowrap"
                  >
                    {isPlaying && activePlaybackKey === 'split_around' ? (
                      <Pause className="h-3.5 w-3.5" />
                    ) : (
                      <Play className="h-3.5 w-3.5" />
                    )}
                    <span>Sekitar Titik Potong</span>
                  </button>

                  {actionMode === 'split_merge_prev' && prevSegment && (
                    <button
                      type="button"
                      onClick={() =>
                        togglePlay('split_merged_prev', prevSegment.startMs, splitMs)
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803D] whitespace-nowrap"
                    >
                      {isPlaying && activePlaybackKey === 'split_merged_prev' ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      <span>Putar Hasil Gabungan Sebelumnya</span>
                    </button>
                  )}

                  {actionMode === 'split_merge_next' && nextSegment && (
                    <button
                      type="button"
                      onClick={() =>
                        togglePlay('split_merged_next', splitMs, nextSegment.endMs)
                      }
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#15803D] whitespace-nowrap"
                    >
                      {isPlaying && activePlaybackKey === 'split_merged_next' ? (
                        <Pause className="h-3.5 w-3.5" />
                      ) : (
                        <Play className="h-3.5 w-3.5" />
                      )}
                      <span>Putar Hasil Gabungan Sesudahnya</span>
                    </button>
                  )}
                </>
              ) : (
                <>
                  {actionMode === 'merge_whole_prev' && prevSegment && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          togglePlay('merge_whole_prev_full', prevSegment.startMs, segment.endMs)
                        }
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] whitespace-nowrap"
                      >
                        {isPlaying && activePlaybackKey === 'merge_whole_prev_full' ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>Putar Hasil Gabungan Utuh</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          togglePlay(
                            'merge_whole_prev_seam',
                            Math.max(prevSegment.startMs, segment.startMs - 1400),
                            Math.min(segment.endMs, segment.startMs + 1400)
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                      >
                        {isPlaying && activePlaybackKey === 'merge_whole_prev_seam' ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>Dengar Sambungan Kalimat</span>
                      </button>
                    </>
                  )}

                  {actionMode === 'merge_whole_next' && nextSegment && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          togglePlay('merge_whole_next_full', segment.startMs, nextSegment.endMs)
                        }
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] whitespace-nowrap"
                      >
                        {isPlaying && activePlaybackKey === 'merge_whole_next_full' ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>Putar Hasil Gabungan Utuh</span>
                      </button>

                      <button
                        type="button"
                        onClick={() =>
                          togglePlay(
                            'merge_whole_next_seam',
                            Math.max(segment.startMs, segment.endMs - 1400),
                            Math.min(nextSegment.endMs, segment.endMs + 1400)
                          )
                        }
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                      >
                        {isPlaying && activePlaybackKey === 'merge_whole_next_seam' ? (
                          <Pause className="h-3.5 w-3.5" />
                        ) : (
                          <Play className="h-3.5 w-3.5" />
                        )}
                        <span>Dengar Sambungan Kalimat</span>
                      </button>
                    </>
                  )}
                </>
              )}

              <button
                type="button"
                onClick={onStopAudio}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#FA383E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626] whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-5 py-3">
          <button
            type="button"
            onClick={() => {
              onStopAudio();
              onClose();
            }}
            className="rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
          >
            Batalkan
          </button>
          <button
            type="button"
            disabled={!canApply}
            onClick={() => {
              onStopAudio();
              onApplySplit({
                splitMs,
                leftText,
                rightText,
                actionMode,
              });
            }}
            className="rounded-md bg-[#1877F2] px-4 py-2 text-sm font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
          >
            Terapkan
          </button>
        </div>
      </div>
    </div>
  );
}
