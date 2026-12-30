import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Layers,
  ListChecks,
  Pause,
  Play,
  RotateCcw,
  Scissors,
  Search,
  SlidersHorizontal,
  Square,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type { AppliedBoundaryRecord, BoundaryCheckResult, TimestampRow } from '../types';
import { formatDurationSec, formatMs } from '../utils/time';

interface TimestampEditorProps {
  rows: TimestampRow[];
  hasAudio: boolean;
  boundaryChecks: Map<number, BoundaryCheckResult>;
  appliedBoundaries: Record<string, AppliedBoundaryRecord>;
  selectedBoundaryKeys: Set<string>;
  selectableSuggestionCount: number;
  selectedSuggestionCount: number;
  activePlaybackKey: string | null;
  isPlaying: boolean;
  isDirty: boolean;
  undoCount: number;
  onToggleSelectBoundary: (boundaryKey: string) => void;
  onSelectAllSuggestions: () => void;
  onClearSelectedSuggestions: () => void;
  onApplySelectedSuggestions: () => void;
  onOpenBatchModal: () => void;
  onOpenBulkMergeModal: () => void;
  onPlaySegment: (row: TimestampRow, idx: number) => void;
  onPauseAudio: () => void;
  onStopAudio: () => void;
  onUpdateText: (id: string, text: string) => void;
  onOpenBoundaryModal: (boundaryIndex: number) => void;
  onQuickApplySafeSuggestion: (boundaryIndex: number, suggestedMs: number) => void;
  onRequestApplyProblematicSuggestion: (
    boundaryIndex: number,
    targetMs: number | null,
    reason: string
  ) => void;
  onRevertAppliedBoundary: (boundaryIndex: number, boundaryKey: string) => void;
  onOpenSplitModal: (segmentIndex: number) => void;
  onRequestDeleteRow: (row: TimestampRow, idx: number) => void;
  onApplyAllChanges: () => void;
  onCancelChanges: () => void;
  onUndo: () => void;
}

type FilterMode = 'all' | 'needs_review' | 'applied' | 'safe';

export function makeBoundaryKey(leftId: string, rightId: string): string {
  return `${leftId}__${rightId}`;
}

export function TimestampEditor({
  rows,
  hasAudio,
  boundaryChecks,
  appliedBoundaries,
  selectedBoundaryKeys,
  selectableSuggestionCount,
  selectedSuggestionCount,
  activePlaybackKey,
  isPlaying,
  isDirty,
  undoCount,
  onToggleSelectBoundary,
  onSelectAllSuggestions,
  onClearSelectedSuggestions,
  onApplySelectedSuggestions,
  onOpenBatchModal,
  onOpenBulkMergeModal,
  onPlaySegment,
  onPauseAudio,
  onStopAudio,
  onUpdateText,
  onOpenBoundaryModal,
  onQuickApplySafeSuggestion,
  onRequestApplyProblematicSuggestion,
  onRevertAppliedBoundary,
  onOpenSplitModal,
  onRequestDeleteRow,
  onApplyAllChanges,
  onCancelChanges,
  onUndo,
}: TimestampEditorProps) {
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<FilterMode>('all');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingText, setEditingText] = useState('');

  const classifiedRows = useMemo(() => {
    return rows.map((row, idx) => {
      const hasNextBoundary = idx < rows.length - 1;
      const bKey = hasNextBoundary ? makeBoundaryKey(row.id, rows[idx + 1].id) : null;
      const check = hasNextBoundary ? (boundaryChecks.get(idx) ?? null) : null;
      const appliedRec = bKey ? (appliedBoundaries[bKey] ?? null) : null;

      // Single Source of Truth: mutually exclusive final status for every row
      let category: 'applied' | 'needs_review' | 'safe' | 'unchecked' | 'end_of_audio';
      if (!hasNextBoundary) {
        category = 'end_of_audio';
      } else if (appliedRec) {
        category = 'applied';
      } else if (check?.status === 'needs_review') {
        category = 'needs_review';
      } else if (check?.status === 'safe') {
        category = 'safe';
      } else {
        category = 'unchecked';
      }

      const hasSafeSuggestion = Boolean(
        category === 'needs_review' && check && check.suggestedMs !== null
      );
      const firstExploratory =
        category === 'needs_review' && check && check.suggestedMs === null
          ? check.exploratoryMarkers[0] ?? null
          : null;
      const isProblematicRow = Boolean(
        category === 'needs_review' && check && check.suggestedMs === null
      );
      const hasSelectableSuggestion = Boolean(
        hasNextBoundary &&
          category === 'needs_review' &&
          (hasSafeSuggestion || firstExploratory !== null)
      );

      return {
        row,
        idx,
        hasNextBoundary,
        bKey,
        check,
        appliedRec,
        category,
        hasSafeSuggestion,
        firstExploratory,
        isProblematicRow,
        hasSelectableSuggestion,
      };
    });
  }, [rows, boundaryChecks, appliedBoundaries]);

  // Compute header summary & tab filter counts directly from classifiedRows (zero overlap, 100% synced)
  const summary = useMemo(() => {
    let safe = 0;
    let needsReview = 0;
    let readySuggestions = 0;
    let applied = 0;
    let checkedCount = 0;

    for (const item of classifiedRows) {
      if (item.category === 'applied') {
        applied++;
        checkedCount++;
      } else if (item.category === 'needs_review') {
        needsReview++;
        checkedCount++;
        if (item.hasSafeSuggestion) readySuggestions++;
      } else if (item.category === 'safe') {
        safe++;
        checkedCount++;
      }
    }

    return {
      totalRows: classifiedRows.length,
      totalBoundaries: Math.max(0, classifiedRows.length - 1),
      checkedCount,
      safe,
      needsReview,
      readySuggestions,
      applied,
    };
  }, [classifiedRows]);

  // Filter table rows using the EXACT same classifiedRows categories as the tab counters
  const filteredItems = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return classifiedRows.filter((item) => {
      if (filterMode === 'needs_review' && item.category !== 'needs_review') return false;
      if (filterMode === 'applied' && item.category !== 'applied') return false;
      if (filterMode === 'safe' && item.category !== 'safe') return false;
      if (q && !item.row.text.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [classifiedRows, searchQuery, filterMode]);

  const allSuggestionsSelected =
    selectableSuggestionCount > 0 && selectedSuggestionCount === selectableSuggestionCount;

  const commitInlineEdit = (id: string) => {
    const trimmed = editingText.trim();
    if (trimmed) {
      onUpdateText(id, trimmed);
    }
    setEditingId(null);
    setEditingText('');
  };

  return (
    <section className="rounded-lg border border-[#DADDE1] bg-white">
      {/* Main Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DADDE1] px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <h2 className="text-sm font-bold text-[#050505]">Preview & Edit Timestamp</h2>
          <span className="text-xs text-[#65676B] tabular-nums">
            {summary.totalRows} segmen
            {summary.checkedCount > 0 && (
              <>
                {' · '}
                <span className="font-semibold text-[#16A34A]">{summary.safe} Aman</span>
                {' · '}
                <span className="font-semibold text-[#D97706]">
                  {summary.needsReview} Perlu Cek
                  {summary.readySuggestions > 0 ? ` (${summary.readySuggestions} saran siap)` : ''}
                </span>
              </>
            )}
            {summary.applied > 0 && (
              <>
                {' · '}
                <span className="font-semibold text-[#1877F2]">
                  {summary.applied} Diterapkan
                </span>
              </>
            )}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={rows.length < 2}
            onClick={onOpenBulkMergeModal}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-40 whitespace-nowrap"
          >
            <Layers className="h-3.5 w-3.5" />
            <span>Gabung Massal</span>
          </button>

          <button
            type="button"
            disabled={undoCount === 0}
            onClick={onUndo}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
          >
            <Undo2 className="h-3.5 w-3.5" />
            <span>Undo{undoCount > 0 ? ` (${undoCount})` : ''}</span>
          </button>

          <button
            type="button"
            disabled={!isDirty}
            onClick={onCancelChanges}
            className="rounded-md bg-[#E4E6EB] px-3 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
          >
            Batalkan
          </button>

          <button
            type="button"
            disabled={!isDirty}
            onClick={onApplyAllChanges}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Terapkan</span>
          </button>
        </div>
      </div>

      {/* Batch Checklist Action Bar (visible once boundaries are checked or suggestions exist) */}
      {summary.checkedCount > 0 && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DADDE1] bg-[#F0F7FF] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2.5">
            <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-bold text-[#050505]">
              <input
                type="checkbox"
                checked={allSuggestionsSelected}
                disabled={selectableSuggestionCount === 0}
                onChange={() =>
                  allSuggestionsSelected
                    ? onClearSelectedSuggestions()
                    : onSelectAllSuggestions()
                }
                className="h-4 w-4 rounded border-[#BCC0C4] accent-[#1877F2] disabled:opacity-40"
              />
              <span>Pilih Semua Saran ({selectableSuggestionCount})</span>
            </label>

            <button
              type="button"
              disabled={selectableSuggestionCount === 0 || allSuggestionsSelected}
              onClick={onSelectAllSuggestions}
              className="rounded border border-[#BFD7F5] bg-white px-2.5 py-1 text-xs font-semibold text-[#1877F2] hover:bg-[#E7F3FF] disabled:opacity-40 whitespace-nowrap"
            >
              Centang Semua
            </button>

            <button
              type="button"
              disabled={selectedSuggestionCount === 0}
              onClick={onClearSelectedSuggestions}
              className="rounded bg-[#E4E6EB] px-2.5 py-1 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              Kosongkan
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onOpenBatchModal}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
            >
              <ListChecks className="h-3.5 w-3.5" />
              <span>Ringkasan Batas</span>
            </button>

            <button
              type="button"
              disabled={selectedSuggestionCount === 0}
              onClick={onApplySelectedSuggestions}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3.5 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] disabled:cursor-not-allowed disabled:opacity-40 whitespace-nowrap"
            >
              <CheckCircle2 className="h-3.5 w-3.5" />
              <span>Terapkan Saran Terpilih ({selectedSuggestionCount})</span>
            </button>
          </div>
        </div>
      )}

      {/* Filter & Search bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DADDE1] bg-[#F7F8FA] px-4 py-2.5">
        <div className="relative min-w-[220px] flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#65676B]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Cari teks kalimat..."
            className="w-full rounded-md border border-[#DADDE1] bg-white py-1.5 pl-8 pr-3 text-xs text-[#050505] placeholder:text-[#8A8D91] focus:border-[#1877F2] focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1 rounded-md border border-[#DADDE1] bg-white p-0.5">
          {(
            [
              { id: 'all', label: `Semua (${summary.totalRows})` },
              { id: 'needs_review', label: `Perlu Cek (${summary.needsReview})` },
              { id: 'applied', label: `Diterapkan (${summary.applied})` },
              { id: 'safe', label: `Aman (${summary.safe})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilterMode(tab.id)}
              className={`rounded px-2.5 py-1 text-xs font-semibold whitespace-nowrap ${
                filterMode === tab.id
                  ? 'bg-[#1877F2] text-white'
                  : 'text-[#65676B] hover:bg-[#F0F2F5] hover:text-[#050505]'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>

      {/* Rows Table */}
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-[#DADDE1] bg-[#F7F8FA] text-[11px] font-bold text-[#65676B]">
              <th className="w-10 px-2.5 py-2.5 text-center">Pilih</th>
              <th className="w-11 px-2 py-2.5 text-center">#</th>
              <th className="w-44 px-3 py-2.5">Waktu (MM:SS.mmm)</th>
              <th className="px-3 py-2.5">Kalimat Narasi</th>
              <th className="w-60 px-3 py-2.5">Status & Saran Batas</th>
              <th className="w-[320px] px-3 py-2.5 text-right">Aksi</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#DADDE1]">
            {filteredItems.length === 0 ? (
              <tr>
                <td colSpan={6} className="px-4 py-8 text-center text-sm text-[#65676B]">
                  {searchQuery.trim()
                    ? `Tidak ada baris yang cocok dengan pencarian "${searchQuery.trim()}" pada tab ini.`
                    : 'Tidak ada baris timestamp pada kategori filter ini.'}
                </td>
              </tr>
            ) : (
              filteredItems.map(
                ({
                  row,
                  idx,
                  hasNextBoundary,
                  bKey,
                  check,
                  appliedRec,
                  category,
                  hasSafeSuggestion,
                  firstExploratory,
                  isProblematicRow,
                  hasSelectableSuggestion,
                }) => {
                  const rowKey = `row_${row.id}`;
                  const isRowPlaying = isPlaying && activePlaybackKey === rowKey;
                  const isEditing = editingId === row.id;
                  const isSelected = Boolean(
                    bKey && category === 'needs_review' && selectedBoundaryKeys.has(bKey)
                  );

                  return (
                    <tr
                      key={row.id}
                      className={`align-top ${
                        isRowPlaying
                          ? 'bg-[#E7F3FF]/60'
                          : category === 'applied'
                            ? 'bg-[#F0FDF4]/55 hover:bg-[#ECFDF5]/80'
                            : isSelected
                              ? 'bg-[#E7F3FF]/45'
                              : category === 'needs_review'
                                ? 'bg-[#FFFBEB]/60 hover:bg-[#FEF3C7]/40'
                                : 'bg-white hover:bg-[#F7F8FA]'
                      }`}
                    >
                    {/* Individual Checkbox */}
                    <td className="px-2.5 py-3 text-center">
                      {hasNextBoundary && (hasSelectableSuggestion || appliedRec) ? (
                        <input
                          type="checkbox"
                          checked={isSelected}
                          disabled={Boolean(appliedRec) || !hasSelectableSuggestion}
                          onChange={() => bKey && onToggleSelectBoundary(bKey)}
                          aria-label={`Pilih saran batas adegan ${idx + 1} ke ${idx + 2}`}
                          title={
                            appliedRec
                              ? 'Batas ini sudah diterapkan dan terkunci dari pilihan ulang'
                              : 'Centang untuk penerapan massal'
                          }
                          className="mt-0.5 h-4 w-4 rounded border-[#BCC0C4] accent-[#1877F2] disabled:cursor-not-allowed disabled:opacity-40"
                        />
                      ) : (
                        <span className="text-xs text-[#BCC0C4]">—</span>
                      )}
                    </td>

                    {/* Index */}
                    <td className="px-2 py-3 text-center font-mono text-xs font-semibold text-[#65676B] tabular-nums">
                      {idx + 1}
                    </td>

                    {/* Time range */}
                    <td className="px-3 py-3 font-mono text-xs text-[#050505] tabular-nums whitespace-nowrap">
                      <div className="font-semibold">
                        {formatMs(row.startMs)} – {formatMs(row.endMs)}
                      </div>
                      <div className="mt-0.5 text-[11px] text-[#65676B]">
                        {formatDurationSec(row.endMs - row.startMs)}
                      </div>
                    </td>

                    {/* Sentence Text (click to edit inline) */}
                    <td className="px-3 py-2.5">
                      {isEditing ? (
                        <div className="space-y-1.5">
                          <textarea
                            rows={2}
                            value={editingText}
                            onChange={(e) => setEditingText(e.target.value)}
                            className="w-full rounded border border-[#1877F2] bg-white p-2 text-sm text-[#050505] focus:outline-none"
                            autoFocus
                          />
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => commitInlineEdit(row.id)}
                              className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2.5 py-1 text-xs font-semibold text-white hover:bg-[#166FE5]"
                            >
                              <Check className="h-3 w-3" />
                              Simpan
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingId(null);
                                setEditingText('');
                              }}
                              className="inline-flex items-center gap-1 rounded bg-[#E4E6EB] px-2.5 py-1 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF]"
                            >
                              <X className="h-3 w-3" />
                              Batal
                            </button>
                          </div>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(row.id);
                            setEditingText(row.text);
                          }}
                          title="Klik untuk mengedit teks kalimat"
                          className="w-full text-left text-sm leading-relaxed text-[#050505] hover:text-[#1877F2]"
                        >
                          {row.text}
                        </button>
                      )}
                    </td>

                    {/* Boundary Status & Action (Clear Before vs After Visual Distinction) */}
                    <td className="px-3 py-2.5 text-xs">
                      {!hasNextBoundary ? (
                        <span className="text-[#65676B]">Akhir Audio</span>
                      ) : appliedRec ? (
                        /* ===== AFTER APPLIED: Locked green/blue status badge + old->new + disabled button + Edit Ulang / Urungkan ===== */
                        <div className="space-y-1.5">
                          <div
                            className={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-[11px] font-bold whitespace-nowrap ${
                              appliedRec.wasProblematic
                                ? 'border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2]'
                                : 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                            }`}
                          >
                            <Check className="h-3 w-3 shrink-0" />
                            <span>Sudah Diterapkan ({formatMs(appliedRec.newMs)})</span>
                          </div>

                          <div className="font-mono text-[11px] text-[#65676B] tabular-nums">
                            {formatMs(appliedRec.oldMs)} → {formatMs(appliedRec.newMs)}
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            <button
                              type="button"
                              disabled
                              className="inline-flex cursor-default items-center gap-1 rounded border border-[#BBF7D0] bg-[#ECFDF5] px-2 py-1 text-[11px] font-semibold text-[#15803D]/75 whitespace-nowrap"
                            >
                              <Check className="h-3 w-3" />
                              <span>Diterapkan</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => onOpenBoundaryModal(idx)}
                              className="rounded border border-[#DADDE1] bg-white px-2 py-1 text-[11px] font-semibold text-[#050505] hover:bg-[#E4E6EB] whitespace-nowrap"
                            >
                              Edit Ulang
                            </button>

                            <button
                              type="button"
                              onClick={() => bKey && onRevertAppliedBoundary(idx, bKey)}
                              className="inline-flex items-center gap-1 rounded bg-[#E4E6EB] px-2 py-1 text-[11px] font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Urungkan</span>
                            </button>
                          </div>
                        </div>
                      ) : !check ? (
                        <span className="text-[#65676B]">Belum dicek</span>
                      ) : check.status === 'safe' ? (
                        <div>
                          <div className="font-bold text-[#16A34A]">AMAN</div>
                          {check.silenceDurationMs && (
                            <div className="mt-0.5 font-mono text-[11px] text-[#65676B] tabular-nums">
                              Jeda {check.silenceDurationMs} ms
                            </div>
                          )}
                        </div>
                      ) : hasSafeSuggestion ? (
                        /* ===== BEFORE APPLIED (Verified Safe Suggestion): Solid Green "Terapkan Saran" ===== */
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-bold text-[#D97706]">PERLU CEK</span>
                            <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                              → {formatMs(check.suggestedMs!)}
                            </span>
                          </div>
                          <button
                            type="button"
                            onClick={() => onQuickApplySafeSuggestion(idx, check.suggestedMs!)}
                            className="inline-flex items-center gap-1 rounded bg-[#16A34A] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#15803D] whitespace-nowrap"
                            title={check.reason}
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" />
                            <span>Terapkan Saran</span>
                          </button>
                        </div>
                      ) : isProblematicRow ? (
                        /* ===== BEFORE APPLIED (Problematic / Exploratory): Solid Orange "Periksa & Terapkan" ===== */
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1 font-bold text-[#D97706]">
                            <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                            <span>BERMASALAH / PERLU CEK</span>
                          </div>
                          {firstExploratory && (
                            <div className="font-mono text-[11px] text-[#92400E] tabular-nums">
                              Eksploratif: {formatMs(firstExploratory.ms)} ({firstExploratory.durationMs} ms)
                            </div>
                          )}
                          <button
                            type="button"
                            onClick={() =>
                              onRequestApplyProblematicSuggestion(
                                idx,
                                firstExploratory ? firstExploratory.ms : null,
                                check.reason
                              )
                            }
                            className="inline-flex items-center gap-1 rounded bg-[#D97706] px-2.5 py-1.5 text-[11px] font-bold text-white hover:bg-[#B45309] whitespace-nowrap"
                            title={check.reason}
                          >
                            <AlertTriangle className="h-3.5 w-3.5" />
                            <span>Periksa & Terapkan</span>
                          </button>
                        </div>
                      ) : null}
                    </td>

                    {/* Per-row Actions: Play/Pause, Stop, Edit Batas, Pecah Audio, Hapus */}
                    <td className="px-3 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={!hasAudio}
                          onClick={() => (isRowPlaying ? onPauseAudio() : onPlaySegment(row, idx))}
                          title={isRowPlaying ? 'Pause segmen' : 'Putar segmen ini'}
                          className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
                        >
                          {isRowPlaying ? (
                            <Pause className="h-3.5 w-3.5" />
                          ) : (
                            <Play className="h-3.5 w-3.5" />
                          )}
                          <span>{isRowPlaying ? 'Pause' : 'Play'}</span>
                        </button>

                        <button
                          type="button"
                          disabled={!hasAudio || !isRowPlaying}
                          onClick={onStopAudio}
                          title="Stop pemutaran segmen"
                          className="inline-flex items-center gap-1 rounded bg-[#FA383E] px-2 py-1.5 text-xs font-semibold text-white hover:bg-[#DC2626] disabled:opacity-35 whitespace-nowrap"
                        >
                          <Square className="h-3 w-3" />
                          <span>Stop</span>
                        </button>

                        {hasNextBoundary && (
                          <button
                            type="button"
                            disabled={!hasAudio}
                            onClick={() => onOpenBoundaryModal(idx)}
                            className="inline-flex items-center gap-1 rounded border border-[#F59E0B] bg-[#FEF3C7] px-2.5 py-1.5 text-xs font-semibold text-[#B45309] hover:bg-[#FDE68A] disabled:opacity-40 whitespace-nowrap"
                          >
                            <SlidersHorizontal className="h-3.5 w-3.5" />
                            <span>Edit Batas</span>
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={!hasAudio}
                          onClick={() => onOpenSplitModal(idx)}
                          className="inline-flex items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-40 whitespace-nowrap"
                        >
                          <Scissors className="h-3.5 w-3.5" />
                          <span>Pecah Audio</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => onRequestDeleteRow(row, idx)}
                          title="Hapus baris timestamp"
                          className="inline-flex h-7 w-7 items-center justify-center rounded bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA]"
                          aria-label={`Hapus segmen ${idx + 1}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                  );
                }
              )
            )}
          </tbody>
        </table>
      </div>
    </section>
  );
}
