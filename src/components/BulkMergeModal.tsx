import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Link2,
  RotateCcw,
  Scissors,
  Sparkles,
  X,
} from 'lucide-react';
import type { BoundaryCheckResult, SceneMediaSlot, TimestampRow } from '../types';
import {
  buildBulkMergeGroups,
  computeBulkMergeStats,
  computeMergeAfterByCount,
  computeMergeAfterByDuration,
  type BulkMergeGroup,
  type BulkMergeMode,
  type TrailingRemainderMode,
} from '../utils/bulkMerge';
import { formatDurationSec, formatMs } from '../utils/time';

interface BulkMergeModalProps {
  open: boolean;
  rows: TimestampRow[];
  boundaryChecks: Map<number, BoundaryCheckResult>;
  sceneMediaMap: Record<string, SceneMediaSlot[]>;
  onApply: (groups: BulkMergeGroup[], summaryLabel: string) => void;
  onClose: () => void;
}

export function BulkMergeModal({
  open,
  rows,
  boundaryChecks,
  sceneMediaMap,
  onApply,
  onClose,
}: BulkMergeModalProps) {
  const [mode, setMode] = useState<BulkMergeMode>('by_count');

  // Mode 1: Per-N Rows settings
  const [groupSize, setGroupSize] = useState<number>(2);
  const [remainderMode, setRemainderMode] = useState<TrailingRemainderMode>('keep_separate');

  // Mode 2: Smart Target Duration settings
  const [targetSec, setTargetSec] = useState<number>(10);
  const [maxSec, setMaxSec] = useState<number>(13);
  const [preferSafeBoundaries, setPreferSafeBoundaries] = useState<boolean>(true);

  // Interactive per-boundary override state (Mode 3 built into preview)
  const [mergeAfter, setMergeAfter] = useState<boolean[]>([]);
  const [isCustomized, setIsCustomized] = useState<boolean>(false);

  const hasBoundaryChecks = boundaryChecks.size > 0;

  // Compute automatic mergeAfter whenever modal opens or mode/settings change
  const autoMergeAfter = useMemo(() => {
    if (rows.length <= 1) return [];
    if (mode === 'by_count') {
      return computeMergeAfterByCount(rows.length, groupSize, remainderMode);
    }
    return computeMergeAfterByDuration(rows, {
      targetSec,
      maxSec: Math.max(targetSec, maxSec),
      preferSafeBoundaries: hasBoundaryChecks && preferSafeBoundaries,
      boundaryChecks,
    });
  }, [
    rows,
    mode,
    groupSize,
    remainderMode,
    targetSec,
    maxSec,
    preferSafeBoundaries,
    hasBoundaryChecks,
    boundaryChecks,
  ]);

  // Reset live mergeAfter whenever modal opens or automatic parameters change
  useEffect(() => {
    if (!open) return;
    setMergeAfter(autoMergeAfter);
    setIsCustomized(false);
  }, [open, autoMergeAfter]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const groups = useMemo(
    () => buildBulkMergeGroups(rows, mergeAfter, boundaryChecks, sceneMediaMap),
    [rows, mergeAfter, boundaryChecks, sceneMediaMap]
  );

  const stats = useMemo(
    () => computeBulkMergeStats(rows, groups, mergeAfter, boundaryChecks),
    [rows, groups, mergeAfter, boundaryChecks]
  );

  const hasAnyMerge = mergeAfter.some(Boolean);
  const affectedMediaGroups = useMemo(
    () => groups.filter((g) => g.isMerged && g.attachedMediaSceneCount > 0).length,
    [groups]
  );

  const handleToggleBoundary = (boundaryIdx: number) => {
    if (boundaryIdx < 0 || boundaryIdx >= rows.length - 1) return;
    setMergeAfter((prev) => {
      const next = [...prev];
      next[boundaryIdx] = !next[boundaryIdx];
      return next;
    });
    setIsCustomized(true);
  };

  const handleResetToAuto = () => {
    setMergeAfter(autoMergeAfter);
    setIsCustomized(false);
  };

  const handleConfirmApply = () => {
    if (!hasAnyMerge || groups.length === rows.length) return;
    const label = isCustomized
      ? 'Gabung Massal (Custom)'
      : mode === 'by_count'
        ? `Gabung Massal (per ${groupSize} baris)`
        : `Gabung Massal Pintar (~${targetSec} dtk)`;
    onApply(groups, label);
    onClose();
  };

  if (!open) return null;

  const hasOddRemainder = mode === 'by_count' && rows.length % groupSize !== 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="bulk-merge-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[93vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white shadow-xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#DADDE1] bg-white px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#E7F3FF] text-[#1877F2]">
                <Layers className="h-3.5 w-3.5" />
              </span>
              <h3 id="bulk-merge-modal-title" className="text-sm font-bold text-[#050505]">
                Gabung Massal Timestamp
              </h3>
              <span className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 py-0.5 font-mono text-[11px] font-bold text-[#1877F2] tabular-nums">
                {stats.originalCount} segmen → {stats.resultingCount} segmen
              </span>
            </div>
            <p className="mt-1 text-xs text-[#65676B]">
              Gabungkan banyak timestamp VO sekaligus secara otomatis, lalu sesuaikan manual di
              pratinjau bila perlu sebelum diterapkan.
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#E4E6EB] p-1.5 text-[#050505] hover:bg-[#D8DADF]"
            aria-label="Tutup modal gabung massal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Mode Tabs & Controls */}
        <div className="space-y-3 border-b border-[#DADDE1] bg-[#F7F8FA] px-4 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            {/* Mode Switcher */}
            <div className="inline-flex rounded-md border border-[#DADDE1] bg-[#E4E6EB] p-0.5">
              <button
                type="button"
                onClick={() => setMode('by_count')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-bold transition-colors ${
                  mode === 'by_count'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                <Layers className="h-3.5 w-3.5" />
                <span>Per N Baris (1+2, 3+4, ...)</span>
              </button>
              <button
                type="button"
                onClick={() => setMode('by_duration')}
                className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 text-xs font-bold transition-colors ${
                  mode === 'by_duration'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Target Durasi Pintar</span>
              </button>
            </div>

            {isCustomized && (
              <button
                type="button"
                onClick={handleResetToAuto}
                className="inline-flex items-center gap-1 rounded-md border border-[#DADDE1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB]"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                <span>Reset ke Pola Otomatis</span>
              </button>
            )}
          </div>

          {/* Mode-Specific Controls */}
          {mode === 'by_count' ? (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#DADDE1] bg-white px-3 py-2.5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-bold text-[#050505]">Gabungkan setiap:</span>
                {[2, 3, 4].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setGroupSize(preset)}
                    className={`rounded-md border px-2.5 py-1 text-xs font-bold tabular-nums ${
                      groupSize === preset
                        ? 'border-[#1877F2] bg-[#E7F3FF] text-[#1877F2]'
                        : 'border-[#DADDE1] bg-[#F7F8FA] text-[#050505] hover:bg-[#E4E6EB]'
                    }`}
                  >
                    {preset} Baris
                  </button>
                ))}
                <div className="flex items-center gap-1.5 pl-1">
                  <label htmlFor="bulk-merge-custom-n" className="text-xs text-[#65676B]">
                    Custom:
                  </label>
                  <input
                    id="bulk-merge-custom-n"
                    type="number"
                    min={2}
                    max={15}
                    value={groupSize}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        setGroupSize(Math.max(2, Math.min(15, Math.round(val))));
                      }
                    }}
                    className="h-7 w-14 rounded border border-[#DADDE1] bg-white px-2 text-center font-mono text-xs font-bold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <label
                  htmlFor="bulk-merge-remainder"
                  className="text-xs font-bold text-[#050505] whitespace-nowrap"
                >
                  Baris sisa akhir:
                </label>
                <select
                  id="bulk-merge-remainder"
                  value={remainderMode}
                  onChange={(e) => setRemainderMode(e.target.value as TrailingRemainderMode)}
                  className="h-7 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                >
                  <option value="keep_separate">Biarkan berdiri sendiri (Default)</option>
                  <option value="merge_into_last">Gabungkan ke grup terakhir</option>
                </select>
                {hasOddRemainder && (
                  <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#B45309] tabular-nums">
                    Sisa {rows.length % groupSize} baris
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-2 rounded-md border border-[#DADDE1] bg-white px-3 py-2.5">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-xs font-bold text-[#050505]">
                    <Clock className="h-3.5 w-3.5 text-[#1877F2]" />
                    <span>Target ideal:</span>
                  </span>
                  {[8, 10, 12, 15].map((sec) => (
                    <button
                      key={sec}
                      type="button"
                      onClick={() => {
                        setTargetSec(sec);
                        setMaxSec(sec + 3);
                      }}
                      className={`rounded-md border px-2 py-1 text-xs font-bold tabular-nums ${
                        targetSec === sec
                          ? 'border-[#1877F2] bg-[#E7F3FF] text-[#1877F2]'
                          : 'border-[#DADDE1] bg-[#F7F8FA] text-[#050505] hover:bg-[#E4E6EB]'
                      }`}
                    >
                      ~{sec} dtk
                    </button>
                  ))}
                  <input
                    type="number"
                    min={3}
                    max={45}
                    step={1}
                    value={targetSec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        const clamped = Math.max(3, Math.min(45, val));
                        setTargetSec(clamped);
                        if (maxSec < clamped) setMaxSec(clamped + 2);
                      }
                    }}
                    className="h-7 w-14 rounded border border-[#DADDE1] bg-white px-2 text-center font-mono text-xs font-bold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                    aria-label="Target durasi ideal dalam detik"
                  />
                  <span className="text-xs text-[#65676B]">dtk</span>
                </div>

                <div className="flex items-center gap-1.5">
                  <label htmlFor="bulk-merge-max-sec" className="text-xs font-bold text-[#050505]">
                    Maksimal:
                  </label>
                  <input
                    id="bulk-merge-max-sec"
                    type="number"
                    min={targetSec}
                    max={90}
                    step={1}
                    value={maxSec}
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      if (Number.isFinite(val)) {
                        setMaxSec(Math.max(targetSec, Math.min(90, val)));
                      }
                    }}
                    className="h-7 w-14 rounded border border-[#DADDE1] bg-white px-2 text-center font-mono text-xs font-bold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  />
                  <span className="text-xs text-[#65676B]">dtk</span>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#EBEDF0] pt-2">
                <label
                  className={`inline-flex items-center gap-2 text-xs font-semibold ${
                    hasBoundaryChecks
                      ? 'cursor-pointer text-[#050505]'
                      : 'cursor-not-allowed text-[#9CA3AF]'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!hasBoundaryChecks}
                    checked={hasBoundaryChecks && preferSafeBoundaries}
                    onChange={(e) => setPreferSafeBoundaries(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#16A34A]"
                  />
                  <span>
                    Utamakan potong di batas jeda hening Aman (hijau) &amp; hilangkan batas berisiko
                  </span>
                </label>

                {!hasBoundaryChecks && (
                  <span className="text-[11px] text-[#65676B]">
                    (Jalankan &ldquo;PERIKSA SEMUA BATAS&rdquo; dulu untuk mengaktifkan opsi ini)
                  </span>
                )}
              </div>
            </div>
          )}

          {/* 4 Summary KPIs */}
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-1.5">
              <div className="text-[11px] font-semibold text-[#65676B]">Total Segmen</div>
              <div className="font-mono text-xs font-bold text-[#050505] tabular-nums">
                {stats.originalCount} → <span className="text-[#1877F2]">{stats.resultingCount}</span>
              </div>
            </div>
            <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-1.5">
              <div className="text-[11px] font-semibold text-[#65676B]">Rata-rata Durasi</div>
              <div className="font-mono text-xs font-bold text-[#050505] tabular-nums">
                {formatDurationSec(stats.avgBeforeMs)} →{' '}
                <span className="text-[#16A34A]">{formatDurationSec(stats.avgAfterMs)}</span>
              </div>
            </div>
            <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-1.5">
              <div className="text-[11px] font-semibold text-[#65676B]">Rentang Durasi Baru</div>
              <div className="font-mono text-xs font-bold text-[#050505] tabular-nums">
                {formatDurationSec(stats.minAfterMs)} – {formatDurationSec(stats.maxAfterMs)}
              </div>
            </div>
            <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-1.5">
              <div className="text-[11px] font-semibold text-[#65676B]">Grup Digabung</div>
              <div className="flex items-center gap-1.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                <span>{stats.mergedGroupCount} grup</span>
                {stats.eliminatedRiskyBoundaries > 0 && (
                  <span className="rounded bg-[#DCFCE7] px-1 text-[10px] text-[#166534]">
                    -{stats.eliminatedRiskyBoundaries} batas kuning
                  </span>
                )}
              </div>
            </div>
          </div>

          {affectedMediaGroups > 0 && (
            <div className="flex items-start gap-2 rounded-md border border-[#FCD34D] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#D97706]" />
              <span>
                <strong>Info Media Langkah 2:</strong> Ada {affectedMediaGroups} grup yang sudah
                memiliki media di Langkah 2. Seluruh media dari baris yang digabung akan{' '}
                <strong>otomatis disatukan berurutan</strong> dan durasinya diseimbangkan (tidak ada
                media yang terhapus).
              </span>
            </div>
          )}
        </div>

        {/* Interactive Live Preview List (Mode 3: click any divider to split/merge!) */}
        <div className="flex-1 overflow-y-auto bg-[#F0F2F5] p-4">
          <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="font-bold text-[#050505]">
              Pratinjau Hasil Penggabungan{' '}
              {isCustomized && (
                <span className="ml-1 rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-bold text-[#B45309]">
                  Diedit Manual
                </span>
              )}
            </span>
            <span className="text-[11px] text-[#65676B]">
              Tip: Klik <strong className="text-[#050505]">Pisah di sini</strong> atau{' '}
              <strong className="text-[#1877F2]">+ Gabung dengan grup bawah</strong> untuk ubah grup
              tertentu.
            </span>
          </div>

          <div className="space-y-2">
            {groups.map((group, gIdx) => {
              const lastSourceIdx = group.sourceIndices[group.sourceIndices.length - 1];
              const canMergeWithNextGroup = gIdx < groups.length - 1;

              return (
                <div key={`grp_${group.sourceIndices[0]}`}>
                  {/* Resulting Group Card */}
                  <div
                    className={`rounded-lg border bg-white ${
                      group.isMerged ? 'border-[#BFD7F5]' : 'border-[#DADDE1]'
                    }`}
                  >
                    {/* Card Header */}
                    <div
                      className={`flex flex-wrap items-center justify-between gap-2 border-b px-3 py-2 ${
                        group.isMerged
                          ? 'border-[#DBEAFE] bg-[#F7FAFF]'
                          : 'border-[#EBEDF0] bg-[#FAFAFA]'
                      }`}
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="rounded bg-[#1877F2] px-1.5 py-0.5 font-mono text-[11px] font-bold text-white tabular-nums">
                          Adegan #{gIdx + 1}
                        </span>
                        <span
                          className={`rounded border px-1.5 py-0.5 font-mono text-[10px] font-bold tabular-nums ${
                            group.isMerged
                              ? 'border-[#BFD7F5] bg-white text-[#1877F2]'
                              : 'border-[#DADDE1] bg-white text-[#65676B]'
                          }`}
                        >
                          {group.isMerged
                            ? `Gabungan ${group.sourceNumbersLabel}`
                            : `Tetap ${group.sourceNumbersLabel}`}
                        </span>
                        <span className="font-mono text-xs font-semibold text-[#050505] tabular-nums">
                          {formatMs(group.startMs)} – {formatMs(group.endMs)}
                        </span>
                      </div>

                      <div className="flex items-center gap-1.5">
                        <span className="rounded border border-[#DADDE1] bg-white px-2 py-0.5 font-mono text-[11px] font-bold text-[#050505] tabular-nums">
                          {formatDurationSec(group.durationMs)}
                        </span>
                        {group.endBoundaryStatus === 'safe' && (
                          <span
                            title="Batas akhir grup berada di jeda hening aman"
                            className="inline-flex items-center gap-0.5 rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-bold text-[#166534]"
                          >
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Batas Aman</span>
                          </span>
                        )}
                        {group.endBoundaryStatus === 'needs_review' && (
                          <span
                            title="Batas akhir grup berstatus perlu cek"
                            className="inline-flex items-center gap-0.5 rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-bold text-[#B45309]"
                          >
                            <AlertTriangle className="h-3 w-3" />
                            <span>Perlu Cek</span>
                          </span>
                        )}
                      </div>
                    </div>

                    {/* Constituent Source Rows with inline "Pisah di sini" buttons */}
                    <div className="divide-y divide-dashed divide-[#E5E7EB] px-3 py-1.5">
                      {group.sourceRows.map((srcRow, localIdx) => {
                        const globalIdx = group.sourceIndices[localIdx];
                        const isLastInGroup = localIdx === group.sourceRows.length - 1;
                        return (
                          <div key={srcRow.id} className="py-1.5">
                            <div className="flex items-start justify-between gap-2">
                              <div className="min-w-0 flex-1">
                                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                                  <span className="font-mono font-bold text-[#65676B] tabular-nums">
                                    Asal #{globalIdx + 1}
                                  </span>
                                  <span className="font-mono text-[#65676B] tabular-nums">
                                    ({formatMs(srcRow.startMs)}–{formatMs(srcRow.endMs)} ·{' '}
                                    {formatDurationSec(srcRow.endMs - srcRow.startMs)})
                                  </span>
                                </div>
                                <p className="mt-0.5 text-xs leading-snug text-[#050505]">
                                  {srcRow.text}
                                </p>
                              </div>

                              {!isLastInGroup && (
                                <button
                                  type="button"
                                  onClick={() => handleToggleBoundary(globalIdx)}
                                  title={`Pisahkan antara baris #${globalIdx + 1} dan #${globalIdx + 2}`}
                                  className="mt-0.5 inline-flex shrink-0 items-center gap-1 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2 py-1 text-[10px] font-bold text-[#DC2626] hover:bg-[#FEE2E2] whitespace-nowrap"
                                >
                                  <Scissors className="h-3 w-3" />
                                  <span>Pisah di sini</span>
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* Divider button between adjacent groups to merge them with 1 click */}
                  {canMergeWithNextGroup && (
                    <div className="my-1 flex items-center justify-center">
                      <button
                        type="button"
                        onClick={() => handleToggleBoundary(lastSourceIdx)}
                        className="inline-flex items-center gap-1 rounded-full border border-[#DADDE1] bg-white px-2.5 py-0.5 text-[10px] font-bold text-[#65676B] hover:border-[#1877F2] hover:bg-[#E7F3FF] hover:text-[#1877F2]"
                      >
                        <Link2 className="h-3 w-3" />
                        <span>
                          Gabungkan Adegan #{gIdx + 1} + #{gIdx + 2}
                        </span>
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-white px-4 py-3">
          <div className="text-[11px] text-[#65676B]">
            Otomatis tersimpan di riwayat <span className="font-semibold text-[#050505]">Undo</span>{' '}
            — klik Undo kapan saja untuk mengembalikan timestamp semula.
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="inline-flex h-9 items-center rounded-md bg-[#E4E6EB] px-3.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF]"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={!hasAnyMerge}
              onClick={handleConfirmApply}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#1877F2] px-4 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
            >
              <Layers className="h-3.5 w-3.5" />
              <span>
                {hasAnyMerge
                  ? `Terapkan Penggabungan (${stats.originalCount} → ${stats.resultingCount} Segmen)`
                  : 'Belum Ada Baris yang Digabung'}
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
