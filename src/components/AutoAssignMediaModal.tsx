import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Film,
  FolderUp,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Sparkles,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import type { SceneMediaSlot, TimestampRow } from '../types';
import {
  buildApplyPayloads,
  computeAutoMediaMatchPlan,
  type AutoAssignScenePayload,
  type ExistingSceneMode,
  type MediaPriorityMode,
} from '../utils/autoMediaMatch';
import {
  filterSupportedMediaFiles,
  formatSecondsComma,
  getMediaKindFromFile,
} from '../utils/duration';
import {
  parseScheduleFile,
  type ParsedScheduleWorkbook,
} from '../utils/scheduleImport';
import { formatMs } from '../utils/time';

type PreviewFilter = 'all' | 'ready' | 'missing';

interface AutoAssignMediaModalProps {
  open: boolean;
  timestamps: TimestampRow[];
  sceneMediaMap: Record<string, SceneMediaSlot[]>;
  onApply: (
    payloads: AutoAssignScenePayload[],
    meta: {
      workbookFilename: string;
      sheetNames: string[];
      missingCount: number;
      videoCount: number;
      imageCount: number;
    }
  ) => Promise<void> | void;
  onClose: () => void;
}

export function AutoAssignMediaModal({
  open,
  timestamps,
  sceneMediaMap,
  onApply,
  onClose,
}: AutoAssignMediaModalProps) {
  const scheduleInputRef = useRef<HTMLInputElement>(null);
  const mediaFolderInputRef = useRef<HTMLInputElement>(null);
  const mediaFilesInputRef = useRef<HTMLInputElement>(null);

  const [workbook, setWorkbook] = useState<ParsedScheduleWorkbook | null>(null);
  const [parsingSchedule, setParsingSchedule] = useState(false);
  const [scheduleError, setScheduleError] = useState<string | null>(null);
  const [isScheduleDropActive, setIsScheduleDropActive] = useState(false);

  const [multiSheetMode, setMultiSheetMode] = useState(false);
  const [selectedSheetNames, setSelectedSheetNames] = useState<string[]>([]);

  const [localMediaFiles, setLocalMediaFiles] = useState<File[]>([]);
  const [rejectedMediaCount, setRejectedMediaCount] = useState(0);
  const [isMediaDropActive, setIsMediaDropActive] = useState(false);

  const [priorityMode, setPriorityMode] = useState<MediaPriorityMode>('video_fallback_image');
  const [existingSceneMode, setExistingSceneMode] = useState<ExistingSceneMode>('replace');
  const [allowSequentialFallback, setAllowSequentialFallback] = useState(true);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>('all');
  const [applying, setApplying] = useState(false);

  // Close on Escape key
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !applying) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, applying, onClose]);

  const validSheets = useMemo(
    () => (workbook ? workbook.sheets.filter((s) => s.isValidSchedule) : []),
    [workbook]
  );

  const ignoredSheets = useMemo(
    () => (workbook ? workbook.sheets.filter((s) => !s.isValidSchedule) : []),
    [workbook]
  );

  const selectedSheets = useMemo(() => {
    if (!workbook) return [];
    const nameSet = new Set(selectedSheetNames);
    return validSheets.filter((s) => nameSet.has(s.name));
  }, [workbook, validSheets, selectedSheetNames]);

  const mediaPoolStats = useMemo(() => {
    let videoCount = 0;
    let imageCount = 0;
    for (const f of localMediaFiles) {
      if (getMediaKindFromFile(f) === 'video') videoCount++;
      else imageCount++;
    }
    return { videoCount, imageCount, total: localMediaFiles.length };
  }, [localMediaFiles]);

  const matchSummary = useMemo(() => {
    if (selectedSheets.length === 0) return null;
    return computeAutoMediaMatchPlan({
      timestamps,
      existingSceneMediaMap: sceneMediaMap,
      selectedSheets,
      localFiles: localMediaFiles,
      priorityMode,
      existingSceneMode,
      allowSequentialFallback,
    });
  }, [
    timestamps,
    sceneMediaMap,
    selectedSheets,
    localMediaFiles,
    priorityMode,
    existingSceneMode,
    allowSequentialFallback,
  ]);

  const filteredScenePlans = useMemo(() => {
    if (!matchSummary) return [];
    if (previewFilter === 'ready') {
      return matchSummary.scenePlans.filter(
        (p) => !p.willSkipExisting && p.matchedSlots.length > 0
      );
    }
    if (previewFilter === 'missing') {
      return matchSummary.scenePlans.filter(
        (p) => p.missingShots.length > 0 || p.matchMethod === 'unmatched'
      );
    }
    return matchSummary.scenePlans;
  }, [matchSummary, previewFilter]);

  const handleLoadScheduleFile = async (file: File) => {
    setParsingSchedule(true);
    setScheduleError(null);
    try {
      const parsed = await parseScheduleFile(file);
      const valid = parsed.sheets.filter((s) => s.isValidSchedule);
      setWorkbook(parsed);
      if (valid.length === 0) {
        setSelectedSheetNames([]);
        setScheduleError(
          'File berhasil dibaca, namun tidak ditemukan sheet yang memiliki kolom jadwal visual (Nama Gambar/Nama Video & Timestamp Narasi).'
        );
      } else {
        // Default to the first valid schedule sheet (e.g. PART 1)
        setSelectedSheetNames([valid[0].name]);
        setMultiSheetMode(false);
      }
    } catch (err) {
      setWorkbook(null);
      setSelectedSheetNames([]);
      setScheduleError(
        err instanceof Error ? err.message : 'Gagal membaca file jadwal Excel/CSV.'
      );
    } finally {
      setParsingSchedule(false);
    }
  };

  const handleToggleSheet = (sheetName: string) => {
    if (!multiSheetMode) {
      setSelectedSheetNames([sheetName]);
      return;
    }
    setSelectedSheetNames((prev) => {
      if (prev.includes(sheetName)) {
        // Keep at least 1 sheet selected
        if (prev.length <= 1) return prev;
        return prev.filter((n) => n !== sheetName);
      }
      return [...prev, sheetName];
    });
  };

  const handleAddLocalMedia = (rawFiles: FileList | File[]) => {
    const { valid, rejected } = filterSupportedMediaFiles(rawFiles);
    if (rejected.length > 0) {
      setRejectedMediaCount((prev) => prev + rejected.length);
    }
    if (valid.length === 0) return;

    setLocalMediaFiles((prev) => {
      // Merge additive folders (e.g. separate Gambar folder + Video folder) deduplicating by lowercase filename
      const byName = new Map<string, File>();
      for (const f of prev) {
        byName.set(f.name.trim().toLowerCase(), f);
      }
      for (const f of valid) {
        byName.set(f.name.trim().toLowerCase(), f);
      }
      return Array.from(byName.values());
    });
  };

  const handleClearMediaPool = () => {
    setLocalMediaFiles([]);
    setRejectedMediaCount(0);
  };

  const handleConfirmApply = async () => {
    if (!matchSummary || !workbook) return;
    const payloads = buildApplyPayloads(matchSummary);
    if (payloads.length === 0) return;

    setApplying(true);
    try {
      await onApply(payloads, {
        workbookFilename: workbook.filename,
        sheetNames: selectedSheets.map((s) => s.name),
        missingCount: matchSummary.missingShotCount,
        videoCount: matchSummary.matchedVideoCount,
        imageCount: matchSummary.matchedImageCount,
      });
      onClose();
    } finally {
      setApplying(false);
    }
  };

  if (!open) return null;

  const canApply = Boolean(
    matchSummary && matchSummary.applicableSceneCount > 0 && matchSummary.totalMatchedFiles > 0 && !applying
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="auto-assign-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget && !applying) onClose();
      }}
    >
      <div className="flex max-h-[93vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white shadow-xl">
        {/* Hidden Inputs */}
        <input
          ref={scheduleInputRef}
          type="file"
          accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              void handleLoadScheduleFile(file);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={mediaFolderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleAddLocalMedia(e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={mediaFilesInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              handleAddLocalMedia(e.target.files);
              e.target.value = '';
            }
          }}
        />

        {/* Modal Header */}
        <div className="flex items-start justify-between gap-3 border-b border-[#DADDE1] bg-white px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex h-6 w-6 items-center justify-center rounded-md bg-[#E7F3FF] text-[#1877F2]">
                <Sparkles className="h-3.5 w-3.5" />
              </span>
              <h3 id="auto-assign-modal-title" className="text-sm font-bold text-[#050505]">
                Auto-Pasang Media dari Jadwal Excel / CSV
              </h3>
              <span className="rounded border border-[#DADDE1] bg-[#F0F2F5] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#65676B] tabular-nums">
                {timestamps.length} timestamp VO aktif
              </span>
            </div>
            <p className="mt-1 text-xs text-[#65676B]">
              Panggil otomatis filename gambar &amp; video ke timestamp VO yang sesuai beserta urutan
              dan durasi dari kolom <span className="font-semibold text-[#050505]">Durasi (Detik)</span>.
            </p>
          </div>

          <button
            type="button"
            disabled={applying}
            onClick={onClose}
            className="rounded-md bg-[#E4E6EB] p-1.5 text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40"
            aria-label="Tutup modal auto-pasang media"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Scrollable Content */}
        <div className="flex-1 space-y-3 overflow-y-auto bg-[#F0F2F5] p-4">
          {/* Two-Column Input Setup */}
          <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
            {/* CARD 1: Schedule Upload & Sheet Picker */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsScheduleDropActive(true);
              }}
              onDragLeave={() => setIsScheduleDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsScheduleDropActive(false);
                const file = e.dataTransfer.files?.[0];
                if (file) void handleLoadScheduleFile(file);
              }}
              className={`rounded-lg border bg-white p-3.5 transition-colors ${
                isScheduleDropActive ? 'border-[#1877F2] bg-[#E7F3FF]/40' : 'border-[#DADDE1]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1877F2] text-[11px] font-bold text-white">
                    1
                  </span>
                  <h4 className="text-xs font-bold text-[#050505]">
                    File Jadwal Produksi (.xlsx / .csv)
                  </h4>
                </div>
                {workbook && (
                  <button
                    type="button"
                    onClick={() => scheduleInputRef.current?.click()}
                    className="text-[11px] font-bold text-[#1877F2] hover:underline"
                  >
                    Ganti File
                  </button>
                )}
              </div>

              {!workbook ? (
                <div className="mt-2.5">
                  <button
                    type="button"
                    disabled={parsingSchedule}
                    onClick={() => scheduleInputRef.current?.click()}
                    className="flex w-full flex-col items-center justify-center gap-1.5 rounded-md border border-dashed border-[#BFD7F5] bg-[#F7FAFF] px-3 py-5 text-center hover:bg-[#E7F3FF] disabled:opacity-50"
                  >
                    {parsingSchedule ? (
                      <Loader2 className="h-5 w-5 animate-spin text-[#1877F2]" />
                    ) : (
                      <FileSpreadsheet className="h-6 w-6 text-[#1877F2]" />
                    )}
                    <span className="text-xs font-bold text-[#1877F2]">
                      {parsingSchedule
                        ? 'Membaca struktur Excel/CSV...'
                        : 'Pilih atau Tarik File Excel (.xlsx) / CSV ke Sini'}
                    </span>
                    <span className="text-[11px] text-[#65676B]">
                      Mendukung multi-sheet (PART 1, PART 2, ...) dengan kolom Timestamp Narasi, Nama
                      Gambar, Nama Video &amp; Durasi
                    </span>
                  </button>
                </div>
              ) : (
                <div className="mt-2.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2 rounded-md border border-[#86EFAC] bg-[#F0FDF4] px-2.5 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <FileSpreadsheet className="h-4 w-4 shrink-0 text-[#16A34A]" />
                      <div className="min-w-0">
                        <div className="truncate text-xs font-bold text-[#050505]">
                          {workbook.filename}
                        </div>
                        <div className="text-[11px] text-[#166534]">
                          {validSheets.length} sheet jadwal visual terdeteksi
                          {ignoredSheets.length > 0
                            ? ` · ${ignoredSheets.length} sheet non-jadwal dilewati`
                            : ''}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* Sheet Selector */}
                  {validSheets.length > 0 && (
                    <div className="space-y-1.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-bold text-[#050505]">
                          Pilih Sheet Part:
                        </span>
                        {validSheets.length > 1 && (
                          <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11px] font-semibold text-[#65676B]">
                            <input
                              type="checkbox"
                              checked={multiSheetMode}
                              onChange={(e) => {
                                const next = e.target.checked;
                                setMultiSheetMode(next);
                                if (!next && selectedSheetNames.length > 1) {
                                  setSelectedSheetNames([selectedSheetNames[0]]);
                                }
                              }}
                              className="h-3.5 w-3.5 accent-[#1877F2]"
                            />
                            <span>Gabung beberapa sheet</span>
                          </label>
                        )}
                      </div>

                      <div className="flex flex-wrap gap-1.5">
                        {validSheets.map((sheet) => {
                          const isSelected = selectedSheetNames.includes(sheet.name);
                          return (
                            <button
                              key={sheet.name}
                              type="button"
                              onClick={() => handleToggleSheet(sheet.name)}
                              className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-semibold transition-colors ${
                                isSelected
                                  ? 'border-[#1877F2] bg-[#1877F2] text-white'
                                  : 'border-[#DADDE1] bg-[#F7F8FA] text-[#050505] hover:border-[#1877F2] hover:bg-[#E7F3FF]'
                              }`}
                            >
                              <span>{sheet.name}</span>
                              <span
                                className={`rounded px-1 py-0.2 font-mono text-[10px] tabular-nums ${
                                  isSelected
                                    ? 'bg-white/20 text-white'
                                    : 'bg-white text-[#65676B]'
                                }`}
                              >
                                {sheet.shots.length} media · {sheet.voGroupCount} VO
                              </span>
                            </button>
                          );
                        })}
                      </div>

                      {multiSheetMode && selectedSheetNames.length > 1 && (
                        <p className="text-[11px] text-[#65676B]">
                          Mode gabungan aktif: timestamp sheet berikutnya otomatis digeser berurutan
                          mengikuti durasi sheet sebelumnya.
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {scheduleError && (
                <div className="mt-2.5 flex items-start gap-1.5 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] px-2.5 py-2 text-xs text-[#B91C1C]">
                  <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                  <span>{scheduleError}</span>
                </div>
              )}
            </div>

            {/* CARD 2: Local Media Folder / Multi-File Picker */}
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsMediaDropActive(true);
              }}
              onDragLeave={() => setIsMediaDropActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsMediaDropActive(false);
                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                  handleAddLocalMedia(e.dataTransfer.files);
                }
              }}
              className={`rounded-lg border bg-white p-3.5 transition-colors ${
                isMediaDropActive ? 'border-[#1877F2] bg-[#E7F3FF]/40' : 'border-[#DADDE1]'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <span className="inline-flex h-5 w-5 items-center justify-center rounded-full bg-[#1877F2] text-[11px] font-bold text-white">
                    2
                  </span>
                  <h4 className="text-xs font-bold text-[#050505]">
                    Folder / File Media Lokal (Gambar &amp; Video)
                  </h4>
                </div>
                {localMediaFiles.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearMediaPool}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#DC2626] hover:underline"
                  >
                    <Trash2 className="h-3 w-3" />
                    <span>Kosongkan</span>
                  </button>
                )}
              </div>

              <div className="mt-2.5 flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => mediaFolderInputRef.current?.click()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                >
                  <FolderUp className="h-4 w-4" />
                  <span>
                    {localMediaFiles.length > 0 ? 'Tambah Folder Media' : 'Pilih Folder Media'}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => mediaFilesInputRef.current?.click()}
                  className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5 text-xs font-bold text-[#050505] hover:bg-[#E4E6EB] whitespace-nowrap"
                >
                  <Upload className="h-4 w-4" />
                  <span>Pilih Banyak File</span>
                </button>
              </div>

              {localMediaFiles.length > 0 ? (
                <div className="mt-2.5 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-[#86EFAC] bg-[#F0FDF4] px-2.5 py-2 text-xs">
                    <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A]" />
                    <span className="font-bold text-[#050505] tabular-nums">
                      {mediaPoolStats.total} file media termuat
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#1877F2] tabular-nums">
                      <Film className="h-3 w-3" />
                      {mediaPoolStats.videoCount} Video MP4
                    </span>
                    <span className="inline-flex items-center gap-1 rounded bg-white px-1.5 py-0.5 text-[11px] font-semibold text-[#16A34A] tabular-nums">
                      <ImageIcon className="h-3 w-3" />
                      {mediaPoolStats.imageCount} Gambar
                    </span>
                  </div>
                  <p className="text-[11px] text-[#65676B]">
                    Tip: Jika folder Gambar &amp; folder Video terpisah, klik{' '}
                    <span className="font-semibold text-[#050505]">Tambah Folder Media</span> lagi —
                    file akan otomatis digabungkan.
                    {rejectedMediaCount > 0
                      ? ` (${rejectedMediaCount} file non-media diabaikan)`
                      : ''}
                  </p>
                </div>
              ) : (
                <p className="mt-2.5 text-[11px] text-[#65676B]">
                  Pilih folder berisi file seperti{' '}
                  <span className="font-mono font-semibold text-[#050505]">PART1_GAMBAR1.png</span>{' '}
                  atau{' '}
                  <span className="font-mono font-semibold text-[#050505]">PART1_VIDEO1.mp4</span>{' '}
                  (atau tarik langsung file ke kotak ini). Mendukung `.png`, `.jpg`, `.jpeg`, `.webp`,
                  `.mp4`.
                </p>
              )}
            </div>
          </div>

          {/* Matching Options Bar */}
          <div className="rounded-lg border border-[#DADDE1] bg-white px-3.5 py-2.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <div className="flex items-center gap-2">
                  <label
                    htmlFor="auto-assign-priority"
                    className="text-xs font-bold text-[#050505] whitespace-nowrap"
                  >
                    Prioritas Media:
                  </label>
                  <select
                    id="auto-assign-priority"
                    value={priorityMode}
                    onChange={(e) => setPriorityMode(e.target.value as MediaPriorityMode)}
                    className="h-8 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  >
                    <option value="video_fallback_image">
                      Prioritas Video MP4 → Fallback Gambar (Default)
                    </option>
                    <option value="image_only">Hanya Gambar (PNG / JPG / WEBP)</option>
                    <option value="video_only">Hanya Video (MP4)</option>
                    <option value="image_fallback_video">
                      Prioritas Gambar → Fallback Video MP4
                    </option>
                  </select>
                </div>

                <div className="flex items-center gap-2">
                  <label
                    htmlFor="auto-assign-existing"
                    className="text-xs font-bold text-[#050505] whitespace-nowrap"
                  >
                    Adegan Terisi:
                  </label>
                  <select
                    id="auto-assign-existing"
                    value={existingSceneMode}
                    onChange={(e) => setExistingSceneMode(e.target.value as ExistingSceneMode)}
                    className="h-8 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  >
                    <option value="replace">Timpa media pada adegan yang cocok</option>
                    <option value="fill_empty">Hanya isi adegan yang masih kosong</option>
                  </select>
                </div>
              </div>

              <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs font-semibold text-[#65676B]">
                <input
                  type="checkbox"
                  checked={allowSequentialFallback}
                  onChange={(e) => setAllowSequentialFallback(e.target.checked)}
                  className="h-3.5 w-3.5 accent-[#1877F2]"
                />
                <span>Fallback urutan jika timestamp berubah</span>
              </label>
            </div>
          </div>

          {/* Live Matching Preview */}
          {matchSummary ? (
            <div className="rounded-lg border border-[#DADDE1] bg-white">
              {/* Summary KPIs */}
              <div className="grid grid-cols-2 gap-2 border-b border-[#DADDE1] bg-[#F7F8FA] p-3 sm:grid-cols-4">
                <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] font-semibold text-[#65676B]">Adegan VO Cocok</div>
                  <div className="mt-0.5 text-sm font-bold text-[#050505] tabular-nums">
                    {matchSummary.matchedSceneCount} / {matchSummary.totalScenes}
                    {matchSummary.skippedExistingSceneCount > 0 && (
                      <span className="ml-1 text-[11px] font-semibold text-[#65676B]">
                        ({matchSummary.skippedExistingSceneCount} dilewati)
                      </span>
                    )}
                  </div>
                </div>

                <div className="rounded-md border border-[#BFD7F5] bg-[#F7FAFF] px-2.5 py-2">
                  <div className="text-[11px] font-semibold text-[#1877F2]">Media Siap Dipasang</div>
                  <div className="mt-0.5 text-sm font-bold text-[#1877F2] tabular-nums">
                    {matchSummary.totalMatchedFiles} file
                    <span className="ml-1 text-[11px] font-semibold text-[#65676B]">
                      ({matchSummary.matchedVideoCount} MP4 · {matchSummary.matchedImageCount} Gbr)
                    </span>
                  </div>
                </div>

                <div
                  className={`rounded-md border px-2.5 py-2 ${
                    matchSummary.missingShotCount > 0
                      ? 'border-[#FCD34D] bg-[#FFFBEB]'
                      : 'border-[#86EFAC] bg-[#F0FDF4]'
                  }`}
                >
                  <div
                    className={`text-[11px] font-semibold ${
                      matchSummary.missingShotCount > 0 ? 'text-[#B45309]' : 'text-[#166534]'
                    }`}
                  >
                    File Belum Ditemukan
                  </div>
                  <div
                    className={`mt-0.5 text-sm font-bold tabular-nums ${
                      matchSummary.missingShotCount > 0 ? 'text-[#B45309]' : 'text-[#16A34A]'
                    }`}
                  >
                    {matchSummary.missingShotCount} media
                  </div>
                </div>

                <div className="rounded-md border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] font-semibold text-[#65676B]">
                    File Ekstra di Folder
                  </div>
                  <div className="mt-0.5 text-sm font-bold text-[#050505] tabular-nums">
                    {matchSummary.unusedLocalFileCount} file
                  </div>
                </div>
              </div>

              {/* Warning if schedule has unmatched VO groups (e.g. wrong PART sheet selected) */}
              {matchSummary.unmatchedScheduleGroups.length > 0 && (
                <div className="flex items-start gap-2 border-b border-[#FCD34D] bg-[#FFFBEB] px-3.5 py-2 text-xs text-[#92400E]">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                  <div>
                    <span className="font-bold">
                      {matchSummary.unmatchedScheduleGroups.length} grup narasi di sheet terpilih
                      tidak cocok dengan timestamp VO saat ini.
                    </span>{' '}
                    Pastikan Anda memilih sheet <span className="font-semibold">PART</span> yang
                    sesuai dengan file VO yang sedang diedit.
                  </div>
                </div>
              )}

              {/* Preview Filter Toolbar */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DADDE1] px-3.5 py-2">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#050505]">
                  <Layers className="h-3.5 w-3.5 text-[#1877F2]" />
                  <span>Pratinjau Penempatan per Timestamp VO</span>
                </div>

                <div className="flex items-center gap-1 rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-0.5">
                  <button
                    type="button"
                    onClick={() => setPreviewFilter('all')}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      previewFilter === 'all'
                        ? 'bg-[#1877F2] text-white'
                        : 'text-[#65676B] hover:text-[#050505]'
                    }`}
                  >
                    Semua ({matchSummary.scenePlans.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewFilter('ready')}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      previewFilter === 'ready'
                        ? 'bg-[#16A34A] text-white'
                        : 'text-[#65676B] hover:text-[#050505]'
                    }`}
                  >
                    Siap Dipasang ({matchSummary.applicableSceneCount})
                  </button>
                  <button
                    type="button"
                    onClick={() => setPreviewFilter('missing')}
                    className={`rounded px-2 py-0.5 text-[11px] font-semibold ${
                      previewFilter === 'missing'
                        ? 'bg-[#D97706] text-white'
                        : 'text-[#65676B] hover:text-[#050505]'
                    }`}
                  >
                    Perlu Cek (
                    {
                      matchSummary.scenePlans.filter(
                        (p) => p.missingShots.length > 0 || p.matchMethod === 'unmatched'
                      ).length
                    }
                    )
                  </button>
                </div>
              </div>

              {/* Per-Scene Preview List */}
              <div className="max-h-[340px] divide-y divide-[#EBEDF0] overflow-y-auto">
                {filteredScenePlans.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-[#65676B]">
                    Tidak ada adegan pada filter ini.
                  </div>
                ) : (
                  filteredScenePlans.map((plan) => (
                    <div
                      key={plan.sceneId}
                      className={`px-3.5 py-2.5 ${plan.willSkipExisting ? 'bg-[#F7F8FA] opacity-70' : 'bg-white'}`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="rounded bg-[#E4E6EB] px-1.5 py-0.5 font-mono text-[11px] font-bold text-[#050505] tabular-nums">
                            #{plan.sceneIndex + 1}
                          </span>
                          <span className="font-mono text-xs font-semibold text-[#050505] tabular-nums">
                            {formatMs(plan.row.startMs)} – {formatMs(plan.row.endMs)}
                          </span>
                          <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                            ({formatSecondsComma(plan.targetMs)} dtk)
                          </span>
                          {plan.sheetName && selectedSheets.length > 1 && (
                            <span className="rounded border border-[#DADDE1] bg-[#F0F2F5] px-1.5 py-0.5 text-[10px] font-bold text-[#050505]">
                              {plan.sheetName}
                            </span>
                          )}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5">
                          {plan.willSkipExisting && (
                            <span className="rounded border border-[#DADDE1] bg-[#E4E6EB] px-1.5 py-0.5 text-[10px] font-bold text-[#65676B]">
                              Dilewati (sudah ada media)
                            </span>
                          )}
                          {plan.durationAdjusted && plan.matchedSlots.length > 0 && !plan.willSkipExisting && (
                            <span
                              title={`Selisih durasi jadwal vs VO sebesar ${formatSecondsComma(Math.abs(plan.durationDeltaMs))} dtk disesuaikan proporsional`}
                              className="rounded border border-[#FCD34D] bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-semibold text-[#B45309]"
                            >
                              Durasi disesuaikan halus
                            </span>
                          )}
                          <span
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-bold ${
                              plan.matchMethod === 'exact_time'
                                ? 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                                : plan.matchMethod === 'text_match'
                                  ? 'border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2]'
                                  : plan.matchMethod === 'overlap_time' ||
                                      plan.matchMethod === 'sequential'
                                    ? 'border-[#FCD34D] bg-[#FEF3C7] text-[#B45309]'
                                    : 'border-[#DADDE1] bg-[#F0F2F5] text-[#65676B]'
                            }`}
                          >
                            {plan.matchLabel}
                          </span>
                        </div>
                      </div>

                      <p className="mt-1 truncate text-[11px] text-[#65676B]">{plan.row.text}</p>

                      {/* Matched & Missing Media Chips */}
                      {plan.shots.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {plan.shots.map((item, sIdx) => {
                            if (item.status === 'matched' && item.file) {
                              const isVideo = item.matchedKind === 'video';
                              return (
                                <div
                                  key={`${plan.sceneId}_${sIdx}`}
                                  title={item.shot.description || item.file.name}
                                  className={`inline-flex items-center gap-1.5 rounded-md border px-2 py-1 text-[11px] ${
                                    isVideo
                                      ? 'border-[#BFD7F5] bg-[#E7F3FF] text-[#050505]'
                                      : 'border-[#86EFAC] bg-[#F0FDF4] text-[#050505]'
                                  }`}
                                >
                                  <span className="font-mono text-[10px] font-bold text-[#65676B]">
                                    #{sIdx + 1}
                                  </span>
                                  {isVideo ? (
                                    <Film className="h-3 w-3 shrink-0 text-[#1877F2]" />
                                  ) : (
                                    <ImageIcon className="h-3 w-3 shrink-0 text-[#16A34A]" />
                                  )}
                                  <span className="max-w-[200px] truncate font-mono font-semibold">
                                    {item.file.name}
                                  </span>
                                  <span className="rounded bg-white/80 px-1 py-0.2 font-mono text-[10px] font-bold text-[#050505] tabular-nums">
                                    {formatSecondsComma(item.assignedDurationMs)} dtk
                                  </span>
                                  {item.isFallback && (
                                    <span className="rounded bg-amber-100 px-1 text-[9px] font-bold text-amber-800">
                                      Fallback
                                    </span>
                                  )}
                                  {item.extensionAdjusted && (
                                    <span className="rounded bg-sky-100 px-1 text-[9px] font-bold text-sky-800">
                                      Ext cocok
                                    </span>
                                  )}
                                </div>
                              );
                            }

                            return (
                              <div
                                key={`${plan.sceneId}_miss_${sIdx}`}
                                className="inline-flex items-center gap-1 rounded-md border border-dashed border-[#FCA5A5] bg-[#FEF2F2] px-2 py-1 text-[11px] text-[#B91C1C]"
                              >
                                <AlertTriangle className="h-3 w-3 shrink-0" />
                                <span className="font-mono font-semibold">
                                  {item.expectedPrimary || '(nama file kosong)'}
                                </span>
                                {item.expectedFallback && (
                                  <span className="font-mono text-[10px] text-[#DC2626]/80">
                                    / {item.expectedFallback}
                                  </span>
                                )}
                                <span className="text-[10px]">tidak ditemukan</span>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))
                )}
              </div>
            </div>
          ) : (
            <div className="flex items-center gap-2.5 rounded-lg border border-[#DADDE1] bg-white px-4 py-5 text-xs text-[#65676B]">
              <Info className="h-4 w-4 shrink-0 text-[#1877F2]" />
              <span>
                Unggah file jadwal <span className="font-semibold text-[#050505]">.xlsx</span> atau{' '}
                <span className="font-semibold text-[#050505]">.csv</span> di kotak langkah 1 untuk
                melihat pratinjau pencocokan otomatis ke {timestamps.length} timestamp VO Anda.
              </span>
            </div>
          )}
        </div>

        {/* Modal Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-white px-4 py-3">
          <div className="text-[11px] text-[#65676B]">
            Otomatis tersimpan ke riwayat <span className="font-semibold text-[#050505]">Undo</span>{' '}
            dan langsung diunggah ke server seperti unggah manual.
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={applying}
              onClick={onClose}
              className="inline-flex h-9 items-center rounded-md bg-[#E4E6EB] px-3.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={!canApply}
              onClick={() => void handleConfirmApply()}
              className="inline-flex h-9 items-center gap-1.5 rounded-md bg-[#1877F2] px-4 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
            >
              {applying ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>Memasang &amp; Mengunggah...</span>
                </>
              ) : (
                <>
                  <Sparkles className="h-3.5 w-3.5" />
                  <span>
                    {matchSummary && matchSummary.totalMatchedFiles > 0
                      ? `Terapkan & Unggah (${matchSummary.totalMatchedFiles} Media ke ${matchSummary.applicableSceneCount} Adegan)`
                      : 'Terapkan & Unggah Media'}
                  </span>
                </>
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
