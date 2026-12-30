import { Check, CheckCircle2, AlertTriangle, X, SlidersHorizontal } from 'lucide-react';
import type { AppliedBoundaryRecord, BoundaryCheckResult, TimestampRow } from '../types';
import { formatMs } from '../utils/time';

export interface BatchSuggestionItem {
  boundaryIndex: number;
  boundaryKey: string;
  leftRow: TimestampRow;
  rightRow: TimestampRow;
  check: BoundaryCheckResult;
  targetMs: number;
  deltaMs: number;
  isProblematic: boolean; // true when suggestedMs === null and using exploratory marker
  appliedRecord: AppliedBoundaryRecord | null;
}

interface BatchBoundaryModalProps {
  open: boolean;
  totalBoundaries: number;
  safeCount: number;
  items: BatchSuggestionItem[];
  selectedKeys: Set<string>;
  onToggleKey: (key: string) => void;
  onSelectAll: () => void;
  onSelectOnlySafe: () => void;
  onClearSelection: () => void;
  onInspectBoundary: (boundaryIndex: number) => void;
  onApplySelected: () => void;
  onClose: () => void;
}

export function BatchBoundaryModal({
  open,
  totalBoundaries,
  safeCount,
  items,
  selectedKeys,
  onToggleKey,
  onSelectAll,
  onSelectOnlySafe,
  onClearSelection,
  onInspectBoundary,
  onApplySelected,
  onClose,
}: BatchBoundaryModalProps) {
  if (!open) return null;

  const selectableItems = items.filter((item) => !item.appliedRecord);
  const selectedSelectableCount = selectableItems.filter((item) =>
    selectedKeys.has(item.boundaryKey)
  ).length;
  const safeSuggestionCount = selectableItems.filter((i) => !i.isProblematic).length;
  const problematicCount = selectableItems.filter((i) => i.isProblematic).length;
  const allSelected =
    selectableItems.length > 0 && selectedSelectableCount === selectableItems.length;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-label="Ringkasan Pemeriksaan & Pilih Batas"
    >
      <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-lg border border-[#DADDE1] bg-white">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#DADDE1] px-5 py-3.5">
          <div>
            <h2 className="text-base font-bold text-[#050505]">
              Ringkasan Pemeriksaan Batas ({totalBoundaries} Batas)
            </h2>
            <div className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-[#65676B] tabular-nums">
              <span className="font-semibold text-[#16A34A]">{safeCount} Sudah Aman</span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#1877F2]">
                {safeSuggestionCount} Saran Aman (&ge; 160 ms)
              </span>
              <span aria-hidden="true">·</span>
              <span className="font-semibold text-[#D97706]">
                {problematicCount} Bermasalah / Eksploratif
              </span>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#65676B] hover:bg-[#E4E6EB] hover:text-[#050505]"
            aria-label="Tutup dialog ringkasan"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Checklist Master Control Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DADDE1] bg-[#F7F8FA] px-5 py-2.5">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-[#050505]">
            <input
              type="checkbox"
              checked={allSelected}
              disabled={selectableItems.length === 0}
              onChange={() => (allSelected ? onClearSelection() : onSelectAll())}
              className="h-4 w-4 rounded border-[#BCC0C4] accent-[#1877F2]"
            />
            <span>
              Pilih Semua Saran ({selectableItems.length})
            </span>
          </label>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={selectableItems.length === 0}
              onClick={onSelectAll}
              className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 py-1 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-40 whitespace-nowrap"
            >
              Pilih Semua
            </button>
            {safeSuggestionCount > 0 && problematicCount > 0 && (
              <button
                type="button"
                onClick={onSelectOnlySafe}
                className="rounded border border-[#86EFAC] bg-[#F0FDF4] px-2.5 py-1 text-xs font-semibold text-[#166534] hover:bg-[#DCFCE7] whitespace-nowrap"
              >
                Hanya Saran Aman ({safeSuggestionCount})
              </button>
            )}
            <button
              type="button"
              disabled={selectedSelectableCount === 0}
              onClick={onClearSelection}
              className="rounded bg-[#E4E6EB] px-2.5 py-1 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              Batal Pilih Semua
            </button>
          </div>
        </div>

        {/* Scrollable Checklist Items */}
        <div className="flex-1 overflow-y-auto divide-y divide-[#DADDE1]">
          {items.length === 0 ? (
            <div className="px-5 py-10 text-center text-sm text-[#65676B]">
              Semua batas sudah berada pada zona jeda hening aman (&ge; 160 ms) atau tidak ada saran
              penyesuaian yang tersedia.
            </div>
          ) : (
            items.map((item) => {
              const isApplied = Boolean(item.appliedRecord);
              const isChecked = !isApplied && selectedKeys.has(item.boundaryKey);
              const sign = item.deltaMs >= 0 ? '+' : '';

              return (
                <div
                  key={item.boundaryKey}
                  className={`flex items-start gap-3 px-5 py-3 ${
                    isApplied
                      ? 'bg-[#F0FDF4]/60'
                      : isChecked
                        ? 'bg-[#E7F3FF]/50'
                        : item.isProblematic
                          ? 'bg-[#FFFBEB]/40 hover:bg-[#FEF3C7]/40'
                          : 'bg-white hover:bg-[#F7F8FA]'
                  }`}
                >
                  <input
                    type="checkbox"
                    checked={isChecked}
                    disabled={isApplied}
                    onChange={() => onToggleKey(item.boundaryKey)}
                    aria-label={`Pilih batas adegan ${item.boundaryIndex + 1} ke ${item.boundaryIndex + 2}`}
                    className="mt-1 h-4 w-4 shrink-0 rounded border-[#BCC0C4] accent-[#1877F2] disabled:cursor-not-allowed disabled:opacity-50"
                  />

                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="font-bold text-[#050505]">
                          Adegan #{item.boundaryIndex + 1} → #{item.boundaryIndex + 2}
                        </span>
                        <span aria-hidden="true" className="text-[#8A8D91]">
                          ·
                        </span>
                        <span className="font-mono font-semibold text-[#050505] tabular-nums">
                          {isApplied && item.appliedRecord
                            ? `${formatMs(item.appliedRecord.oldMs)} → ${formatMs(item.appliedRecord.newMs)}`
                            : `${formatMs(item.check.currentMs)} → ${formatMs(item.targetMs)}`}
                        </span>
                        {!isApplied && (
                          <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                            ({sign}
                            {item.deltaMs} ms)
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2 shrink-0">
                        {isApplied && item.appliedRecord ? (
                          <span className="inline-flex items-center gap-1 rounded border border-[#86EFAC] bg-[#DCFCE7] px-2 py-0.5 text-[11px] font-bold text-[#166534] whitespace-nowrap">
                            <Check className="h-3 w-3" />
                            <span>Sudah Diterapkan ({formatMs(item.appliedRecord.newMs)})</span>
                          </span>
                        ) : item.isProblematic ? (
                          <span className="inline-flex items-center gap-1 rounded border border-[#F59E0B] bg-[#FEF3C7] px-2 py-0.5 text-[11px] font-bold text-[#B45309] whitespace-nowrap">
                            <AlertTriangle className="h-3 w-3" />
                            <span>Perlu Cek / Eksploratif</span>
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded border border-[#86EFAC] bg-[#F0FDF4] px-2 py-0.5 text-[11px] font-bold text-[#16A34A] whitespace-nowrap">
                            <CheckCircle2 className="h-3 w-3" />
                            <span>Saran Aman ({item.check.silenceDurationMs} ms)</span>
                          </span>
                        )}

                        <button
                          type="button"
                          onClick={() => onInspectBoundary(item.boundaryIndex)}
                          className="inline-flex items-center gap-1 rounded border border-[#DADDE1] bg-white px-2 py-1 text-[11px] font-semibold text-[#050505] hover:bg-[#E4E6EB] whitespace-nowrap"
                        >
                          <SlidersHorizontal className="h-3 w-3" />
                          <span>Waveform</span>
                        </button>
                      </div>
                    </div>

                    <p className="mt-1 text-xs text-[#65676B]">{item.check.reason}</p>

                    <div className="mt-1.5 grid grid-cols-1 gap-1.5 text-[11px] text-[#050505] sm:grid-cols-2">
                      <div className="truncate rounded border border-[#DADDE1] bg-white px-2 py-1">
                        <span className="font-semibold text-[#65676B]">Kiri: </span>
                        {item.leftRow.text}
                      </div>
                      <div className="truncate rounded border border-[#DADDE1] bg-white px-2 py-1">
                        <span className="font-semibold text-[#65676B]">Kanan: </span>
                        {item.rightRow.text}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#DADDE1] bg-[#F7F8FA] px-5 py-3">
          <div className="text-xs text-[#65676B] tabular-nums">
            Dipilih: <strong className="text-[#050505]">{selectedSelectableCount}</strong> dari{' '}
            {selectableItems.length} saran yang belum diterapkan (tercatat sebagai 1 langkah Undo).
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
            >
              Tutup
            </button>
            <button
              type="button"
              disabled={selectedSelectableCount === 0}
              onClick={onApplySelected}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-4 py-2 text-sm font-bold text-white hover:bg-[#166FE5] disabled:cursor-not-allowed disabled:opacity-45 whitespace-nowrap"
            >
              <Check className="h-4 w-4" />
              <span>Terapkan ({selectedSelectableCount}) Batas Terpilih</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
