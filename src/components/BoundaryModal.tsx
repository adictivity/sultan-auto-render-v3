import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightToLine,
  Check,
  CheckCircle2,
  Play,
  Square,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import type {
  AcousticCalibration,
  AppliedBoundaryRecord,
  BoundaryCheckResult,
  TimestampRow,
} from '../types';
import { formatMs } from '../utils/time';
import { MIN_RAW_SILENCE_MS, ONSET_MARGIN_MS } from '../utils/silence';
import { WaveformCanvas } from './WaveformCanvas';

interface BoundaryModalProps {
  open: boolean;
  boundaryIndex: number;
  leftSegment: TimestampRow;
  rightSegment: TimestampRow;
  checkResult: BoundaryCheckResult | null;
  appliedRecord: AppliedBoundaryRecord | null;
  pcm: Int16Array | null;
  calibration: AcousticCalibration | null;
  playheadMs: number | null;
  isPlaying: boolean;
  onPlayRange: (startMs: number, endMs: number, key: string) => void;
  onStopAudio: () => void;
  onApply: (newBoundaryMs: number, isProblematic: boolean) => void;
  onClose: () => void;
}

const ZOOM_HALF_WINDOWS_MS = [1200, 2500, 5000, 10000];

export function BoundaryModal({
  open,
  boundaryIndex,
  leftSegment,
  rightSegment,
  checkResult,
  appliedRecord,
  pcm,
  calibration,
  playheadMs,
  isPlaying,
  onPlayRange,
  onStopAudio,
  onApply,
  onClose,
}: BoundaryModalProps) {
  const [draftMs, setDraftMs] = useState(leftSegment.endMs);
  const [zoomIdx, setZoomIdx] = useState(1); // ±2.5s default
  const [confirmProblematicOpen, setConfirmProblematicOpen] = useState(false);

  const minAllowedMs = leftSegment.startMs + 120;
  const maxAllowedMs = rightSegment.endMs - 120;

  useEffect(() => {
    if (open) {
      setDraftMs(leftSegment.endMs);
      setZoomIdx(1);
      setConfirmProblematicOpen(false);
    }
  }, [open, leftSegment.endMs, boundaryIndex]);

  const halfWindowMs = ZOOM_HALF_WINDOWS_MS[zoomIdx] ?? 2500;
  const totalDurMs = calibration?.durationMs ?? rightSegment.endMs + 2000;

  const { viewStartMs, viewEndMs } = useMemo(() => {
    const center = draftMs;
    const rawStart = Math.max(0, center - halfWindowMs);
    const rawEnd = Math.min(Math.max(totalDurMs, rightSegment.endMs), rawStart + halfWindowMs * 2);
    const adjustedStart = Math.max(0, rawEnd - halfWindowMs * 2);
    return { viewStartMs: adjustedStart, viewEndMs: Math.max(adjustedStart + 500, rawEnd) };
  }, [draftMs, halfWindowMs, totalDurMs, rightSegment.endMs]);

  const visibleSilences = useMemo(() => {
    if (!calibration) return [];
    return calibration.verifiedSilences.filter(
      (s) => s.endMs >= viewStartMs && s.startMs <= viewEndMs
    );
  }, [calibration, viewStartMs, viewEndMs]);

  const visibleExploratory = useMemo(() => {
    if (checkResult && checkResult.exploratoryMarkers.length > 0) {
      return checkResult.exploratoryMarkers;
    }
    if (!calibration) return [];
    return calibration.exploratorySilences
      .filter((s) => s.endMs >= viewStartMs && s.startMs <= viewEndMs)
      .map((s) => ({
        ms: s.bestCutMs,
        startMs: s.startMs,
        endMs: s.endMs,
        durationMs: s.durationMs,
        energyDb: s.minEnergyDb,
        label: `Lembah ${s.durationMs} ms`,
      }));
  }, [checkResult, calibration, viewStartMs, viewEndMs]);

  // Determine whether the current draftMs lies inside a verified >= 160 ms safe interior
  const draftInsideVerifiedSilence = useMemo(() => {
    if (!calibration) return null;
    return (
      calibration.verifiedSilences.find(
        (s) => draftMs >= s.safeStartMs && draftMs <= s.safeEndMs
      ) ?? null
    );
  }, [calibration, draftMs]);

  // Safe zone range & Right-Biased snap target (~50 ms before Sentence B onset)
  const safeZoneBounds = useMemo(() => {
    if (
      checkResult?.safeSilenceStartMs !== null &&
      checkResult?.safeSilenceStartMs !== undefined &&
      checkResult?.safeSilenceEndMs !== null &&
      checkResult?.safeSilenceEndMs !== undefined
    ) {
      return {
        startMs: checkResult.safeSilenceStartMs,
        endMs: checkResult.safeSilenceEndMs,
        rightSnapMs: checkResult.suggestedMs ?? checkResult.safeSilenceEndMs,
      };
    }
    if (draftInsideVerifiedSilence) {
      return {
        startMs: draftInsideVerifiedSilence.safeStartMs,
        endMs: draftInsideVerifiedSilence.safeEndMs,
        rightSnapMs: draftInsideVerifiedSilence.bestCutMs,
      };
    }
    return null;
  }, [checkResult, draftInsideVerifiedSilence]);

  if (!open) return null;

  const clampDraft = (ms: number) => Math.max(minAllowedMs, Math.min(maxAllowedMs, Math.round(ms)));
  const suggestedMs = checkResult?.suggestedMs ?? null;
  const isDraftProblematic = Boolean(calibration && !draftInsideVerifiedSilence);

  const problematicWarningReason = checkResult?.reason
    ? checkResult.reason
    : `Posisi batas ${formatMs(draftMs)} tidak berada di dalam zona jeda hening terverifikasi (>= ${MIN_RAW_SILENCE_MS} ms). Pastikan audio tidak terpotong di tengah kata sebelum menerapkan.`;

  const handleRequestApply = () => {
    onStopAudio();
    if (isDraftProblematic || (checkResult?.status === 'needs_review' && !draftInsideVerifiedSilence)) {
      setConfirmProblematicOpen(true);
      return;
    }
    onApply(draftMs, false);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Edit Batas Timestamp"
    >
      <div className="max-h-[92vh] w-full max-w-4xl overflow-y-auto rounded-lg border border-[#DADDE1] bg-white">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#DADDE1] px-5 py-3.5">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-base font-bold text-[#050505]">
                Edit Batas Adegan #{boundaryIndex + 1} → #{boundaryIndex + 2}
              </h2>
              {appliedRecord && (
                <span className="inline-flex items-center gap-1 rounded border border-[#86EFAC] bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-bold text-[#166534]">
                  <Check className="h-3 w-3" />
                  <span>
                    Sudah Diterapkan ({formatMs(appliedRecord.oldMs)} → {formatMs(appliedRecord.newMs)})
                  </span>
                </span>
              )}
            </div>
            <p className="mt-0.5 text-xs text-[#65676B]">
              Geser garis biru pada waveform atau gunakan tombol dengar untuk memverifikasi jeda hening (Right-Biased ~{ONSET_MARGIN_MS} ms sebelum kalimat berikutnya).
            </p>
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
          {/* Adjacent sentences comparison */}
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
              <div className="flex items-center justify-between text-xs text-[#65676B]">
                <span className="font-semibold text-[#050505]">Segmen Kiri (#{boundaryIndex + 1})</span>
                <span className="font-mono tabular-nums">
                  {formatMs(leftSegment.startMs)} – {formatMs(draftMs)}
                </span>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{leftSegment.text}</p>
            </div>

            <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
              <div className="flex items-center justify-between text-xs text-[#65676B]">
                <span className="font-semibold text-[#050505]">Segmen Kanan (#{boundaryIndex + 2})</span>
                <span className="font-mono tabular-nums">
                  {formatMs(draftMs)} – {formatMs(rightSegment.endMs)}
                </span>
              </div>
              <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{rightSegment.text}</p>
            </div>
          </div>

          {/* Diagnostic bar + Right-Biased quick snap button + clickable safe/exploratory suggestions */}
          {(checkResult || safeZoneBounds) && (
            <div
              className={`space-y-2 rounded-md border px-3.5 py-2.5 text-xs ${
                draftInsideVerifiedSilence
                  ? 'border-[#86EFAC] bg-[#F0FDF4] text-[#166534]'
                  : 'border-[#F59E0B] bg-[#FEF3C7] text-[#92400E]'
              }`}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold">
                    {draftInsideVerifiedSilence
                      ? `Posisi saat ini (${formatMs(draftMs)}) berada di zona jeda hening aman ${draftInsideVerifiedSilence.durationMs} ms (>= ${MIN_RAW_SILENCE_MS} ms).`
                      : checkResult?.reason}
                  </div>
                  {safeZoneBounds && (
                    <div className="font-mono text-[11px] opacity-85 tabular-nums">
                      Zona Aman: {formatMs(safeZoneBounds.startMs)} – {formatMs(safeZoneBounds.endMs)}
                    </div>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                  {safeZoneBounds && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftMs(clampDraft(safeZoneBounds.rightSnapMs));
                        setConfirmProblematicOpen(false);
                      }}
                      title="Geser garis batas ke ujung kanan zona aman (~50 ms sebelum awal kalimat berikutnya)"
                      className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                    >
                      <ArrowRightToLine className="h-3.5 w-3.5" />
                      <span>Rapatkan ke Awal Kalimat Berikutnya</span>
                    </button>
                  )}

                  {suggestedMs !== null && (
                    <button
                      type="button"
                      onClick={() => {
                        setDraftMs(clampDraft(suggestedMs));
                        setConfirmProblematicOpen(false);
                      }}
                      className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] whitespace-nowrap shrink-0"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      <span>Pilih Saran ({formatMs(suggestedMs)})</span>
                    </button>
                  )}
                </div>
              </div>

              {/* Clickable exploratory markers for conscious waveform inspection */}
              {checkResult && suggestedMs === null && checkResult.exploratoryMarkers.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 border-t border-[#F59E0B]/30 pt-2">
                  <span className="font-semibold text-[#92400E]">Usulan Eksploratif:</span>
                  {checkResult.exploratoryMarkers.map((marker, idx) => (
                    <button
                      key={`${marker.ms}_${idx}`}
                      type="button"
                      onClick={() => setDraftMs(clampDraft(marker.ms))}
                      className={`rounded border px-2 py-1 font-mono text-[11px] font-semibold tabular-nums whitespace-nowrap ${
                        Math.abs(draftMs - marker.ms) <= 15
                          ? 'border-[#D97706] bg-[#D97706] text-white'
                          : 'border-[#F59E0B] bg-white text-[#92400E] hover:bg-[#FDE68A]'
                      }`}
                    >
                      {formatMs(marker.ms)} ({marker.durationMs} ms)
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Zoom & legend bar */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-3 text-[#65676B]">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#16A34A]/40 border border-[#16A34A]" />
                Zona Hening Aman (&ge; 160 ms)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#D97706]/30 border border-[#D97706]" />
                Lembah Eksploratif (&lt; 160 ms)
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-2.5 w-2.5 rounded-xs bg-[#1877F2]" />
                Batas Aktif:{' '}
                <strong className="font-mono text-[#050505] tabular-nums">{formatMs(draftMs)}</strong>
              </span>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={zoomIdx <= 0}
                onClick={() => setZoomIdx((z) => Math.max(0, z - 1))}
                className="inline-flex items-center gap-1 rounded bg-[#E4E6EB] px-2.5 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
              >
                <ZoomIn className="h-3.5 w-3.5" />
                <span>Zoom In</span>
              </button>
              <button
                type="button"
                disabled={zoomIdx >= ZOOM_HALF_WINDOWS_MS.length - 1}
                onClick={() => setZoomIdx((z) => Math.min(ZOOM_HALF_WINDOWS_MS.length - 1, z + 1))}
                className="inline-flex items-center gap-1 rounded bg-[#E4E6EB] px-2.5 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
              >
                <ZoomOut className="h-3.5 w-3.5" />
                <span>Zoom Out</span>
              </button>
            </div>
          </div>

          {/* Interactive Waveform */}
          <WaveformCanvas
            pcm={pcm}
            sampleRate={calibration?.sampleRate ?? 16000}
            viewStartMs={viewStartMs}
            viewEndMs={viewEndMs}
            markerMs={draftMs}
            minMarkerMs={minAllowedMs}
            maxMarkerMs={maxAllowedMs}
            suggestedMs={suggestedMs}
            playheadMs={isPlaying ? playheadMs : null}
            verifiedSilences={visibleSilences}
            exploratoryMarkers={visibleExploratory}
            height={188}
            onChangeMarker={(ms) => {
              setDraftMs(clampDraft(ms));
              setConfirmProblematicOpen(false);
            }}
          />

          {/* Audio audition + manual fine tune controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() =>
                  onPlayRange(Math.max(leftSegment.startMs, draftMs - 1500), draftMs, 'boundary_left')
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F3FF] border border-[#BFD7F5] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Akhir Segmen Kiri</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onPlayRange(draftMs, Math.min(rightSegment.endMs, draftMs + 1500), 'boundary_right')
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-[#E7F3FF] border border-[#BFD7F5] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Awal Segmen Kanan</span>
              </button>

              <button
                type="button"
                onClick={() =>
                  onPlayRange(
                    Math.max(leftSegment.startMs, draftMs - 1200),
                    Math.min(rightSegment.endMs, draftMs + 1200),
                    'boundary_cross'
                  )
                }
                className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#166FE5] whitespace-nowrap"
              >
                <Play className="h-3.5 w-3.5" />
                <span>Lintas Batas</span>
              </button>

              <button
                type="button"
                onClick={onStopAudio}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#FA383E] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626] whitespace-nowrap"
              >
                <Square className="h-3.5 w-3.5" />
                <span>Stop</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {[-50, -10, 10, 50].map((delta) => (
                <button
                  key={delta}
                  type="button"
                  onClick={() => {
                    setDraftMs((prev) => clampDraft(prev + delta));
                    setConfirmProblematicOpen(false);
                  }}
                  className="rounded bg-[#E4E6EB] px-2 py-1.5 font-mono text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] tabular-nums whitespace-nowrap"
                >
                  {delta > 0 ? `+${delta}ms` : `${delta}ms`}
                </button>
              ))}
            </div>
          </div>

          {/* Explicit Inline Confirmation for Problematic / Exploratory Boundary */}
          {confirmProblematicOpen && (
            <div className="rounded-md border border-[#D97706] bg-[#FEF3C7] p-4">
              <div className="flex items-start gap-3">
                <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-[#D97706] text-white">
                  <AlertTriangle className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1 space-y-2">
                  <h3 className="text-sm font-bold text-[#92400E]">
                    Konfirmasi Penerapan Batas Bermasalah / Eksploratif
                  </h3>
                  <div className="rounded border border-[#F59E0B] bg-white px-3 py-2 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    Adegan #{boundaryIndex + 1} → #{boundaryIndex + 2}:{' '}
                    <span className="text-[#65676B]">{formatMs(leftSegment.endMs)}</span> →{' '}
                    <span className="text-[#D97706]">{formatMs(draftMs)}</span>
                  </div>
                  <p className="text-xs leading-relaxed text-[#92400E]">
                    <strong>Alasan Peringatan:</strong> {problematicWarningReason}
                  </p>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmProblematicOpen(false);
                        onApply(draftMs, true);
                      }}
                      className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-bold text-white hover:bg-[#B45309] whitespace-nowrap"
                    >
                      Ya, Terapkan Batas
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmProblematicOpen(false)}
                      className="rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                    >
                      Batalkan
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}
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
            onClick={handleRequestApply}
            className={`rounded-md px-4 py-2 text-sm font-bold text-white whitespace-nowrap ${
              isDraftProblematic
                ? 'bg-[#D97706] hover:bg-[#B45309]'
                : 'bg-[#1877F2] hover:bg-[#166FE5]'
            }`}
          >
            {isDraftProblematic ? 'Periksa & Terapkan Batas' : 'Terapkan Batas'}
          </button>
        </div>
      </div>
    </div>
  );
}
