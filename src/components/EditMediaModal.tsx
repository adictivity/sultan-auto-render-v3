import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  Check,
  Equal,
  Film,
  FolderUp,
  GripVertical,
  Image as ImageIcon,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import type { SceneMediaSlot, TimestampRow } from '../types';
import {
  applyManualSlotDuration,
  formatSecondsComma,
  getSceneDurationSummary,
  parseSecondsInput,
} from '../utils/duration';
import { formatMs } from '../utils/time';

interface EditMediaModalProps {
  open: boolean;
  row: TimestampRow | null;
  sceneIndex: number;
  slots: SceneMediaSlot[];
  uploading: boolean;
  onAddFiles: (sceneId: string, files: FileList | File[]) => void;
  onReplaceSlotFile: (sceneId: string, slotId: string, file: File) => void;
  onRetrySlotUpload: (sceneId: string, slotId: string) => void;
  onRetrySceneUploads: (sceneId: string) => void;
  onUpdateSlots: (sceneId: string, nextSlots: SceneMediaSlot[], toastMsg?: string) => void;
  onEvenDistribute: (sceneId: string) => void;
  onRequestDeleteSlot: (sceneId: string, slotId: string, filename: string) => void;
  onRequestClearSceneMedia: (sceneId: string) => void;
  onOpenPreview: (sceneIndex: number) => void;
  onClose: () => void;
}

export function EditMediaModal({
  open,
  row,
  sceneIndex,
  slots,
  uploading,
  onAddFiles,
  onReplaceSlotFile,
  onRetrySlotUpload,
  onRetrySceneUploads,
  onUpdateSlots,
  onEvenDistribute,
  onRequestDeleteSlot,
  onRequestClearSceneMedia,
  onOpenPreview,
  onClose,
}: EditMediaModalProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const replaceInputRef = useRef<HTMLInputElement>(null);
  const [replaceTargetSlotId, setReplaceTargetSlotId] = useState<string | null>(null);

  // Per-slot draft duration text & inline error
  const [draftDurations, setDraftDurations] = useState<Record<string, string>>({});
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});

  // Drag-and-drop state (internal reorder OR external file drop)
  const [dragFromIdx, setDragFromIdx] = useState<number | null>(null);
  const [dragOverIdx, setDragOverIdx] = useState<number | null>(null);
  const [isCardDropActive, setIsCardDropActive] = useState(false);

  // Sync draft inputs whenever modal opens or slot durations update externally
  useEffect(() => {
    if (!open) return;
    const nextDrafts: Record<string, string> = {};
    for (const s of slots) {
      nextDrafts[s.slotId] = formatSecondsComma(s.durationMs);
    }
    setDraftDurations(nextDrafts);
    setSlotErrors({});
  }, [open, slots]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !row) return null;

  const targetMs = Math.max(100, row.endMs - row.startMs);
  const summary = getSceneDurationSummary(slots, targetMs);

  const handleApplySlotDuration = (slot: SceneMediaSlot) => {
    const raw = draftDurations[slot.slotId] ?? formatSecondsComma(slot.durationMs);
    const parsedMs = parseSecondsInput(raw);
    if (parsedMs === null) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot.slotId]: 'Format durasi tidak valid. Gunakan angka detik (contoh: 1,500 atau 2.5).',
      }));
      return;
    }

    const res = applyManualSlotDuration(slots, slot.slotId, parsedMs, targetMs);
    if (!res.ok) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot.slotId]: res.error || 'Durasi tidak dapat diterapkan.',
      }));
      return;
    }

    setSlotErrors((prev) => {
      const next = { ...prev };
      delete next[slot.slotId];
      return next;
    });
    onUpdateSlots(
      row.id,
      res.slots,
      `✓ Durasi "${slot.filename}" diatur ke ${formatSecondsComma(parsedMs)} dtk & sisa durasi diseimbangkan otomatis.`
    );
  };

  const handleCancelSlotDuration = (slot: SceneMediaSlot) => {
    setDraftDurations((prev) => ({
      ...prev,
      [slot.slotId]: formatSecondsComma(slot.durationMs),
    }));
    setSlotErrors((prev) => {
      const next = { ...prev };
      delete next[slot.slotId];
      return next;
    });
  };

  const handleToggleLock = (slotId: string) => {
    const next = slots.map((s) => (s.slotId === slotId ? { ...s, locked: !s.locked } : s));
    onUpdateSlots(row.id, next);
  };

  const handleToggleFit = (slotId: string) => {
    const next = slots.map((s) =>
      s.slotId === slotId ? { ...s, fit: s.fit === 'cover' ? ('contain' as const) : ('cover' as const) } : s
    );
    onUpdateSlots(row.id, next);
  };

  const handleMoveSlot = (fromIdx: number, toIdx: number) => {
    if (toIdx < 0 || toIdx >= slots.length || fromIdx === toIdx) return;
    const copy = [...slots];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    onUpdateSlots(row.id, copy);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="edit-media-modal-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
        {/* Hidden inputs */}
        <input
          ref={fileInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
          multiple
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onAddFiles(row.id, e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={folderInputRef}
          type="file"
          multiple
          webkitdirectory=""
          className="hidden"
          onChange={(e) => {
            if (e.target.files && e.target.files.length > 0) {
              onAddFiles(row.id, e.target.files);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={replaceInputRef}
          type="file"
          accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file && replaceTargetSlotId) {
              onReplaceSlotFile(row.id, replaceTargetSlotId, file);
            }
            setReplaceTargetSlotId(null);
            e.target.value = '';
          }}
        />

        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#DADDE1] px-4 py-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 id="edit-media-modal-title" className="text-sm font-bold text-[#050505]">
                Edit Media Adegan #{sceneIndex + 1}
              </h3>
              <span className="font-mono text-xs text-[#65676B] tabular-nums">
                {formatMs(row.startMs)} – {formatMs(row.endMs)}
              </span>
              <span
                className={`rounded border px-2 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                  slots.length === 0
                    ? 'border-[#DADDE1] bg-[#F0F2F5] text-[#65676B]'
                    : summary.isExact
                      ? 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                      : 'border-[#F59E0B] bg-[#FEF3C7] text-[#B45309]'
                }`}
              >
                Terpakai {formatSecondsComma(summary.usedMs)} dtk / Target{' '}
                {formatSecondsComma(summary.targetMs)} dtk
              </span>
            </div>
            <p className="mt-1 truncate text-xs text-[#65676B]">{row.text}</p>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#E4E6EB] p-1.5 text-[#050505] hover:bg-[#D8DADF]"
            aria-label="Tutup modal edit media"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Action Toolbar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DADDE1] bg-[#F7F8FA] px-4 py-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={uploading}
              onClick={() => fileInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Tambah Media</span>
            </button>

            <button
              type="button"
              disabled={uploading}
              onClick={() => folderInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap"
            >
              <FolderUp className="h-3.5 w-3.5" />
              <span>Unggah Folder</span>
            </button>

            <button
              type="button"
              disabled={slots.length === 0}
              onClick={() => onEvenDistribute(row.id)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              <Equal className="h-3.5 w-3.5" />
              <span>Bagi Rata Durasi</span>
            </button>

            <button
              type="button"
              disabled={slots.length === 0}
              onClick={() => onOpenPreview(sceneIndex)}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
            >
              <Play className="h-3.5 w-3.5" />
              <span>Putar Adegan</span>
            </button>
          </div>

          <button
            type="button"
            disabled={slots.length === 0}
            onClick={() => onRequestClearSceneMedia(row.id)}
            className="inline-flex items-center gap-1.5 rounded-md bg-[#FEE2E2] px-3 py-1.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] disabled:opacity-40 whitespace-nowrap"
          >
            <Trash2 className="h-3.5 w-3.5" />
            <span>Hapus Semua Media</span>
          </button>
        </div>

        {/* Body + Global Dropzone */}
        <div
          className={`flex-1 overflow-y-auto p-4 ${
            isCardDropActive ? 'bg-[#E7F3FF]/60' : 'bg-white'
          }`}
          onDragOver={(e) => {
            if (e.dataTransfer.types.includes('Files')) {
              e.preventDefault();
              setIsCardDropActive(true);
            }
          }}
          onDragLeave={(e) => {
            if (e.currentTarget === e.target) setIsCardDropActive(false);
          }}
          onDrop={(e) => {
            setIsCardDropActive(false);
            if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
              e.preventDefault();
              onAddFiles(row.id, e.dataTransfer.files);
            }
          }}
        >
          {slots.length === 0 ? (
            <div className="flex flex-col items-center justify-center rounded-lg border-2 border-dashed border-[#BCC0C4] bg-[#F7F8FA] px-6 py-12 text-center">
              <Upload className="h-8 w-8 text-[#1877F2]" />
              <div className="mt-2 text-sm font-bold text-[#050505]">
                Tarik & lepas file gambar/video ke sini
              </div>
              <p className="mt-1 text-xs text-[#65676B]">
                Mendukung multi-file & unggah folder (.jpg, .jpeg, .png, .webp, .mp4) dengan urutan
                otomatis Natural Sort.
              </p>
            </div>
          ) : (
            <div className="space-y-2.5">
              {(() => {
                const failedSlots = slots.filter(
                  (s) => s.uploadStatus === 'error' || (!s.serverFileId && s.uploadStatus !== 'uploading')
                );
                if (failedSlots.length === 0) return null;
                return (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] px-3 py-2 text-xs">
                    <div className="flex items-center gap-1.5 font-semibold text-[#DC2626]">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {failedSlots.length} file belum terunggah ke server (tetap tersimpan lokal).
                      </span>
                    </div>
                    <button
                      type="button"
                      disabled={uploading}
                      onClick={() => onRetrySceneUploads(row.id)}
                      className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#166FE5] disabled:opacity-45"
                    >
                      <RotateCcw className="h-3 w-3" />
                      <span>Coba Lagi Unggah ({failedSlots.length})</span>
                    </button>
                  </div>
                );
              })()}
              {slots.map((slot, idx) => {
                const draftVal = draftDurations[slot.slotId] ?? formatSecondsComma(slot.durationMs);
                const isEdited = draftVal !== formatSecondsComma(slot.durationMs);
                const slotErr = slotErrors[slot.slotId];

                return (
                  <div
                    key={slot.slotId}
                    draggable
                    onDragStart={(e) => {
                      setDragFromIdx(idx);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', String(idx));
                    }}
                    onDragEnd={() => {
                      setDragFromIdx(null);
                      setDragOverIdx(null);
                    }}
                    onDragOver={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverIdx(idx);
                    }}
                    onDragLeave={() => {
                      if (dragOverIdx === idx) setDragOverIdx(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      setDragOverIdx(null);
                      setIsCardDropActive(false);

                      // External file dropped directly on this slot -> REPLACE FILE in place!
                      if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                        const droppedFile = e.dataTransfer.files[0];
                        if (droppedFile) {
                          onReplaceSlotFile(row.id, slot.slotId, droppedFile);
                        }
                        return;
                      }

                      // Internal slot drag -> REORDER
                      if (dragFromIdx !== null && dragFromIdx !== idx) {
                        handleMoveSlot(dragFromIdx, idx);
                      }
                      setDragFromIdx(null);
                    }}
                    className={`rounded-lg border p-3 ${
                      dragOverIdx === idx
                        ? 'border-[#1877F2] bg-[#E7F3FF]/60'
                        : 'border-[#DADDE1] bg-white'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-3">
                      {/* Drag handle + order controls */}
                      <div className="flex flex-col items-center gap-1">
                        <GripVertical className="h-4 w-4 cursor-grab text-[#8A8D91]" />
                        <span className="font-mono text-[11px] font-bold text-[#65676B]">
                          #{idx + 1}
                        </span>
                        <div className="flex items-center gap-0.5">
                          <button
                            type="button"
                            disabled={idx === 0}
                            onClick={() => handleMoveSlot(idx, idx - 1)}
                            title="Geser ke atas"
                            className="rounded bg-[#E4E6EB] p-1 text-[#050505] hover:bg-[#D8DADF] disabled:opacity-35"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            disabled={idx === slots.length - 1}
                            onClick={() => handleMoveSlot(idx, idx + 1)}
                            title="Geser ke bawah"
                            className="rounded bg-[#E4E6EB] p-1 text-[#050505] hover:bg-[#D8DADF] disabled:opacity-35"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {/* Thumbnail (also drop target hint) */}
                      <div
                        title="Tarik file baru ke slot ini untuk mengganti file"
                        className="relative h-20 w-32 shrink-0 overflow-hidden rounded-md border border-[#DADDE1] bg-[#0F172A]"
                      >
                        {slot.objectUrl ? (
                          slot.kind === 'image' ? (
                            <img
                              src={slot.objectUrl}
                              alt={slot.filename}
                              className={`h-full w-full ${
                                slot.fit === 'cover' ? 'object-cover' : 'object-contain'
                              }`}
                            />
                          ) : (
                            <video
                              src={slot.objectUrl}
                              muted
                              className={`h-full w-full ${
                                slot.fit === 'cover' ? 'object-cover' : 'object-contain'
                              }`}
                            />
                          )
                        ) : (
                          <div className="flex h-full w-full items-center justify-center text-[#94A3B8]">
                            <ImageIcon className="h-5 w-5" />
                          </div>
                        )}
                        <div className="absolute bottom-1 left-1 rounded bg-black/75 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          {slot.kind === 'video' ? 'MP4' : 'IMG'}
                        </div>
                      </div>

                      {/* Metadata & Duration Input */}
                      <div className="min-w-[210px] flex-1 space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {slot.kind === 'video' ? (
                            <Film className="h-3.5 w-3.5 shrink-0 text-[#1877F2]" />
                          ) : (
                            <ImageIcon className="h-3.5 w-3.5 shrink-0 text-[#16A34A]" />
                          )}
                          <span className="truncate text-xs font-bold text-[#050505]">
                            {slot.filename}
                          </span>
                          <span className="text-[11px] text-[#65676B] whitespace-nowrap">
                            ({(slot.size / 1024).toFixed(0)} KB)
                          </span>
                          {slot.uploadStatus === 'uploading' && (
                            <span className="inline-flex items-center gap-1 rounded bg-[#E7F3FF] px-1.5 py-0.5 text-[10px] font-bold text-[#1877F2]">
                              <Loader2 className="h-2.5 w-2.5 animate-spin" />
                              <span>Mengunggah...</span>
                            </span>
                          )}
                          {slot.serverFileId && slot.uploadStatus !== 'uploading' && slot.uploadStatus !== 'error' && (
                            <span className="rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-bold text-[#166534]">
                              Siap di server
                            </span>
                          )}
                          {slot.uploadStatus === 'error' && (
                            <span className="rounded bg-[#FEE2E2] px-1.5 py-0.5 text-[10px] font-bold text-[#DC2626]">
                              Gagal unggah
                            </span>
                          )}
                        </div>

                        {(slot.uploadStatus === 'error' ||
                          (!slot.serverFileId && slot.uploadStatus !== 'uploading')) && (
                          <div className="flex flex-wrap items-center justify-between gap-2 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2.5 py-1.5 text-[11px] text-[#DC2626]">
                            <span className="break-words font-semibold">
                              {slot.uploadError || 'File tersimpan lokal, belum terunggah ke server.'}
                            </span>
                            <button
                              type="button"
                              disabled={uploading}
                              onClick={() => onRetrySlotUpload(row.id, slot.slotId)}
                              className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2 py-1 text-[11px] font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
                            >
                              <RotateCcw className="h-3 w-3" />
                              <span>Coba Lagi Unggah</span>
                            </button>
                          </div>
                        )}

                        {/* Duration controls in seconds + Lock + Terapkan / Batalkan */}
                        <div className="flex flex-wrap items-center gap-1.5">
                          <label className="text-[11px] font-semibold text-[#65676B]">
                            Durasi (dtk):
                          </label>
                          <input
                            type="text"
                            inputMode="decimal"
                            value={draftVal}
                            onChange={(e) => {
                              setDraftDurations((prev) => ({
                                ...prev,
                                [slot.slotId]: e.target.value,
                              }));
                              if (slotErrors[slot.slotId]) {
                                setSlotErrors((prev) => {
                                  const next = { ...prev };
                                  delete next[slot.slotId];
                                  return next;
                                });
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') handleApplySlotDuration(slot);
                              if (e.key === 'Escape') handleCancelSlotDuration(slot);
                            }}
                            className="w-24 rounded border border-[#DADDE1] bg-white px-2 py-1 font-mono text-xs font-semibold text-[#050505] tabular-nums focus:border-[#1877F2] focus:outline-none"
                          />

                          <button
                            type="button"
                            onClick={() => handleToggleLock(slot.slotId)}
                            title={
                              slot.locked
                                ? 'Durasi terkunci — klik untuk membuka kunci'
                                : 'Durasi fleksibel — klik untuk mengunci durasi'
                            }
                            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-semibold whitespace-nowrap ${
                              slot.locked
                                ? 'border-[#F59E0B] bg-[#FEF3C7] text-[#B45309]'
                                : 'border-[#DADDE1] bg-[#F0F2F5] text-[#65676B] hover:text-[#050505]'
                            }`}
                          >
                            {slot.locked ? (
                              <Lock className="h-3 w-3" />
                            ) : (
                              <Unlock className="h-3 w-3" />
                            )}
                            <span>{slot.locked ? 'Terkunci' : 'Bebas'}</span>
                          </button>

                          <button
                            type="button"
                            disabled={!isEdited}
                            onClick={() => handleApplySlotDuration(slot)}
                            className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
                          >
                            <Check className="h-3 w-3" />
                            <span>Terapkan</span>
                          </button>

                          {isEdited && (
                            <button
                              type="button"
                              onClick={() => handleCancelSlotDuration(slot)}
                              className="rounded bg-[#E4E6EB] px-2 py-1 text-[11px] font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                            >
                              Batalkan
                            </button>
                          )}
                        </div>

                        {slotErr && (
                          <div className="rounded border border-[#FCA5A5] bg-[#FEE2E2] px-2.5 py-1 text-[11px] font-semibold text-[#DC2626]">
                            {slotErr}
                          </div>
                        )}
                      </div>

                      {/* Slot File Actions: Ganti File, Fit, Delete */}
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            setReplaceTargetSlotId(slot.slotId);
                            replaceInputRef.current?.click();
                          }}
                          title="Ganti file lewat browser file atau tarik file baru langsung ke slot ini"
                          className="inline-flex items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          <span>Ganti File</span>
                        </button>

                        <button
                          type="button"
                          onClick={() => handleToggleFit(slot.slotId)}
                          className="rounded bg-[#E4E6EB] px-2.5 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                        >
                          {slot.fit === 'cover' ? 'Cover' : 'Contain'}
                        </button>

                        <button
                          type="button"
                          onClick={() => onRequestDeleteSlot(row.id, slot.slotId, slot.filename)}
                          title="Hapus media ini"
                          className="inline-flex h-7 w-7 items-center justify-center rounded bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between gap-3 border-t border-[#DADDE1] bg-[#F7F8FA] px-4 py-3 text-xs text-[#65676B]">
          <span>
            Tip: Tarik file baru langsung ke salah satu slot untuk <b>Ganti File</b> tanpa mengubah
            urutan & durasinya.
          </span>
          <button
            type="button"
            onClick={onClose}
            className="rounded-md bg-[#1877F2] px-4 py-1.5 text-xs font-bold text-white hover:bg-[#166FE5]"
          >
            Selesai Edit
          </button>
        </div>
      </div>
    </div>
  );
}
