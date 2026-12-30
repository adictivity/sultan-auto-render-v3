import { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Clipboard,
  Download,
  Equal,
  FileVideo,
  Film,
  FolderUp,
  Image as ImageIcon,
  Loader2,
  Lock,
  Pencil,
  Play,
  Redo2,
  RefreshCw,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Tag,
  Trash2,
  Undo2,
  Unlock,
  Upload,
  Wand2,
  X,
} from 'lucide-react';
import type {
  CameraMotionConfig,
  SceneMediaSlot,
  SceneRenderResult,
  TimestampRow,
  VideoSettings,
  VoMetadata,
} from '../types';
import {
  CAMERA_MOTION_PRESETS,
  CAMERA_SPEED_STEPS,
  ZOOM_QUICK_LEVELS,
  cloneCameraMotion,
  createGlobalFollowMotion,
  describeCameraMotion,
  formatSpeedFull,
  resolveGlobalCameraMotion,
  summarizeSlotMotionBadge,
} from '../utils/cameraMotion';
import { QuickMotionPopover, type QuickMotionTargetContext } from './QuickMotionPopover';
import { CameraKeyframeModal, type KeyframeModalSlotRef } from './CameraKeyframeModal';
import {
  applyManualSlotDuration,
  computeSceneRenderFingerprint,
  formatDefaultSceneOutputName,
  formatSecondsComma,
  getSceneDurationSummary,
  parseSecondsInput,
  reorderSlots,
  resolveSceneOutputFilename,
} from '../utils/duration';
import { formatVideoResolutionLabel } from '../utils/videoConfig';
import { formatDurationSec, formatMs } from '../utils/time';

type SceneFilterMode = 'all' | 'empty' | 'ready';
type ActiveMotionPanel = null | 'global' | 'autovariasi' | 'reset';
type ResetKindFilter = 'both' | 'image' | 'video';

interface SceneCardListProps {
  vo: VoMetadata | null;
  timestamps: TimestampRow[];
  sceneMediaMap: Record<string, SceneMediaSlot[]>;
  sceneRenders: Record<string, SceneRenderResult>;
  renderingScenes: Record<string, boolean>;
  downloadingScenes: Record<string, boolean>;
  renderErrors: Record<string, string>;
  uploadingScenes: Record<string, boolean>;
  videoSettings: VideoSettings;
  bulkPrefix: string;
  customSceneNames: Record<string, string>;
  undoCount: number;
  redoCount: number;
  onUndo: () => void;
  onRedo: () => void;
  onUpdateGlobalCameraMotion: (
    motion: CameraMotionConfig,
    scope: 'global_default' | 'all_override' | { sceneId: string }
  ) => void;
  onUpdateSlotMotion: (sceneId: string, slotId: string, motion: CameraMotionConfig) => void;
  onBatchUpdateSlotMotions: (
    targets: Array<{ sceneId: string; slotId: string }>,
    motion: CameraMotionConfig,
    toastMsg?: string
  ) => void;
  onApplyAutoVariasi: (params: {
    zoomPercent: number;
    speed: number;
    scope: 'all' | 'selected' | { sceneId: string };
    selectedTargets: Array<{ sceneId: string; slotId: string }>;
    skipVideo: boolean;
  }) => void;
  onResetMotions: (params: {
    scope: 'all' | 'selected' | { sceneId: string };
    selectedTargets: Array<{ sceneId: string; slotId: string }>;
    kindFilter: ResetKindFilter;
  }) => void;
  onChangeBulkPrefix: (nextPrefix: string) => void;
  onApplyPrefixToAll: () => void;
  onChangeSceneCustomName: (sceneId: string, rawBaseName: string, sceneIndex: number) => void;
  onResetSceneCustomName: (sceneId: string) => void;
  onAddFilesToScene: (sceneId: string, files: FileList | File[]) => void;
  onBulkAssignOnePerScene: (files: FileList | File[]) => void;
  onOpenAutoAssignModal: () => void;
  onReplaceSlotFile: (sceneId: string, slotId: string, file: File) => void;
  onRetrySlotUpload: (sceneId: string, slotId: string) => void;
  onRetrySceneUploads: (sceneId: string) => void;
  onUpdateSceneSlots: (sceneId: string, nextSlots: SceneMediaSlot[], toastMsg?: string) => void;
  onEvenDistributeScene: (sceneId: string) => void;
  onRequestDeleteSlot: (sceneId: string, slotId: string, filename: string) => void;
  onRequestClearSceneMedia: (sceneId: string) => void;
  onOpenEditModal: (sceneIndex: number) => void;
  onOpenPreviewModal: (sceneIndex: number, tab: 'simulation' | 'rendered') => void;
  onPlayAudioRange: (startMs: number, endMs: number, key: string) => void;
  onPauseAudio: () => void;
  onStopAudio: () => void;
  onRenderScene: (sceneIndex: number) => void;
  onDownloadSceneMp4: (sceneIndex: number) => void;
  onBack: () => void;
  onNext: () => void;
}

export function SceneCardList({
  vo,
  timestamps,
  sceneMediaMap,
  sceneRenders,
  renderingScenes,
  downloadingScenes,
  renderErrors,
  uploadingScenes,
  videoSettings,
  bulkPrefix,
  customSceneNames,
  undoCount,
  redoCount,
  onUndo,
  onRedo,
  onUpdateGlobalCameraMotion,
  onUpdateSlotMotion,
  onBatchUpdateSlotMotions,
  onApplyAutoVariasi,
  onResetMotions,
  onChangeBulkPrefix,
  onApplyPrefixToAll,
  onChangeSceneCustomName,
  onResetSceneCustomName,
  onAddFilesToScene,
  onBulkAssignOnePerScene,
  onOpenAutoAssignModal,
  onReplaceSlotFile,
  onRetrySlotUpload,
  onRetrySceneUploads,
  onUpdateSceneSlots,
  onEvenDistributeScene,
  onRequestDeleteSlot,
  onRequestClearSceneMedia,
  onOpenEditModal,
  onOpenPreviewModal,
  onPlayAudioRange,
  onPauseAudio,
  onStopAudio,
  onRenderScene,
  onDownloadSceneMp4,
  onBack,
  onNext,
}: SceneCardListProps) {
  const [filterMode, setFilterMode] = useState<SceneFilterMode>('all');

  // v3 Camera Motion UI state
  const [activeMotionPanel, setActiveMotionPanel] = useState<ActiveMotionPanel>(null);
  const [selectedSlotKeys, setSelectedSlotKeys] = useState<Set<string>>(() => new Set());
  const [copiedMotion, setCopiedMotion] = useState<CameraMotionConfig | null>(null);

  // Panel: Gerak Global draft (default: Diam 100%, Speed 1,00x)
  const [globalPresetId, setGlobalPresetId] = useState<string>(
    () => resolveGlobalCameraMotion(videoSettings).presetId
  );
  const [globalZoomPct, setGlobalZoomPct] = useState<number>(() => {
    const g = resolveGlobalCameraMotion(videoSettings);
    const maxZ = g.keyframes.reduce((m, k) => Math.max(m, k.zoom), 100);
    return Math.round(Math.max(100, Math.min(200, maxZ)));
  });
  const [globalSpeed, setGlobalSpeed] = useState<number>(
    () => resolveGlobalCameraMotion(videoSettings).speed || 1
  );
  const [globalScope, setGlobalScope] = useState<string>('global_default');

  // Panel: Auto-Variasi draft (default Zoom 100%, Speed 1,00x)
  const [autoVarZoomPct, setAutoVarZoomPct] = useState<number>(100);
  const [autoVarSpeed, setAutoVarSpeed] = useState<number>(1.0);
  const [autoVarScope, setAutoVarScope] = useState<string>('all');
  const [autoVarSkipVideo, setAutoVarSkipVideo] = useState<boolean>(false);

  // Panel: Reset Gerak draft
  const [resetKindFilter, setResetKindFilter] = useState<ResetKindFilter>('both');
  const [resetSceneId, setResetSceneId] = useState<string>('');

  // Quick Motion Popover & Keyframe Editor Modal state
  const [qpState, setQpState] = useState<{
    context: QuickMotionTargetContext;
    initialMotion: CameraMotionConfig;
    targets?: Array<{ sceneId: string; slotId: string }>;
  } | null>(null);

  const [kfModalState, setKfModalState] = useState<{
    sceneId: string;
    slotId: string;
    overrideDraft?: CameraMotionConfig | null;
    autoPlay?: boolean;
  } | null>(null);

  // Shared hidden file inputs so we don't mount dozens of heavy DOM inputs
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const addFilesInputRef = useRef<HTMLInputElement>(null);
  const addFolderInputRef = useRef<HTMLInputElement>(null);
  const replaceSlotInputRef = useRef<HTMLInputElement>(null);

  const [pickerSceneId, setPickerSceneId] = useState<string | null>(null);
  const [replaceTarget, setReplaceTarget] = useState<{ sceneId: string; slotId: string } | null>(
    null
  );

  // Per-slot inline duration draft text & validation error
  const [draftDurations, setDraftDurations] = useState<Record<string, string>>({});
  const [slotErrors, setSlotErrors] = useState<Record<string, string>>({});

  // Per-scene output filename draft while typing (sanitized on blur / Enter)
  const [nameDrafts, setNameDrafts] = useState<Record<string, string>>({});

  // Drag-and-drop state (external files onto card/slot OR internal slot reorder)
  const [cardDropSceneId, setCardDropSceneId] = useState<string | null>(null);
  const [dragState, setDragState] = useState<{ sceneId: string; fromIdx: number } | null>(null);
  const [dragOverSlotKey, setDragOverSlotKey] = useState<string | null>(null);

  // Keep inline duration drafts in sync with current slot durations
  useEffect(() => {
    const synced: Record<string, string> = {};
    for (const slots of Object.values(sceneMediaMap)) {
      for (const s of slots) {
        synced[s.slotId] = formatSecondsComma(s.durationMs);
      }
    }
    setDraftDurations(synced);
  }, [sceneMediaMap]);

  // Clear local filename input drafts whenever prefix or custom map updates externally
  useEffect(() => {
    setNameDrafts({});
  }, [bulkPrefix, customSceneNames]);

  // Keep resetSceneId valid when timestamps change
  useEffect(() => {
    if (timestamps.length > 0 && (!resetSceneId || !timestamps.some((t) => t.id === resetSceneId))) {
      setResetSceneId(timestamps[0].id);
    }
  }, [timestamps, resetSceneId]);

  // Keep Global Motion draft in sync with external videoSettings updates (e.g. Undo/Redo/Reset)
  const effectiveGlobalMotion = useMemo(
    () => resolveGlobalCameraMotion(videoSettings),
    [videoSettings]
  );
  useEffect(() => {
    setGlobalPresetId(effectiveGlobalMotion.presetId);
    const maxZ = effectiveGlobalMotion.keyframes.reduce((m, k) => Math.max(m, k.zoom), 100);
    setGlobalZoomPct(Math.round(Math.max(100, Math.min(200, maxZ))));
    setGlobalSpeed(effectiveGlobalMotion.speed || 1);
  }, [effectiveGlobalMotion]);

  // Prune any selected slot keys that no longer exist
  const validSlotKeySet = useMemo(() => {
    const set = new Set<string>();
    for (const row of timestamps) {
      const slots = sceneMediaMap[row.id] ?? [];
      for (const s of slots) set.add(`${row.id}::${s.slotId}`);
    }
    return set;
  }, [timestamps, sceneMediaMap]);

  useEffect(() => {
    setSelectedSlotKeys((prev) => {
      if (prev.size === 0) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const k of prev) {
        if (validSlotKeySet.has(k)) next.add(k);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [validSlotKeySet]);

  const allSlotRefs: KeyframeModalSlotRef[] = useMemo(() => {
    const list: KeyframeModalSlotRef[] = [];
    timestamps.forEach((row, sceneIndex) => {
      const slots = sceneMediaMap[row.id] ?? [];
      let cursorMs = row.startMs;
      slots.forEach((slot, slotIndex) => {
        const slotStartInVoMs = cursorMs;
        const slotEndInVoMs = Math.min(row.endMs, cursorMs + Math.max(100, slot.durationMs));
        cursorMs = slotEndInVoMs;
        list.push({
          sceneId: row.id,
          sceneIndex,
          slotIndex,
          slot,
          slotStartInVoMs,
          slotEndInVoMs,
        });
      });
    });
    return list;
  }, [timestamps, sceneMediaMap]);

  const selectedTargets = useMemo(() => {
    const arr: Array<{ sceneId: string; slotId: string }> = [];
    for (const key of selectedSlotKeys) {
      const sep = key.indexOf('::');
      if (sep <= 0) continue;
      arr.push({ sceneId: key.slice(0, sep), slotId: key.slice(sep + 2) });
    }
    return arr;
  }, [selectedSlotKeys]);

  const activeKfSlotRef: KeyframeModalSlotRef | null = useMemo(() => {
    if (!kfModalState) return null;
    return (
      allSlotRefs.find(
        (ref) => ref.sceneId === kfModalState.sceneId && ref.slot.slotId === kfModalState.slotId
      ) ?? null
    );
  }, [kfModalState, allSlotRefs]);

  const toggleSlotSelection = (sceneId: string, slotId: string) => {
    const key = `${sceneId}::${slotId}`;
    setSelectedSlotKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleSceneSelection = (sceneId: string, slots: SceneMediaSlot[]) => {
    if (slots.length === 0) return;
    const keys = slots.map((s) => `${sceneId}::${s.slotId}`);
    const allSelected = keys.every((k) => selectedSlotKeys.has(k));
    setSelectedSlotKeys((prev) => {
      const next = new Set(prev);
      for (const k of keys) {
        if (allSelected) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  };

  const selectAllSlots = () => {
    setSelectedSlotKeys(new Set(validSlotKeySet));
  };

  const clearSlotSelection = () => {
    setSelectedSlotKeys(new Set());
  };

  const handleApplyGlobalPanel = () => {
    const preset =
      CAMERA_MOTION_PRESETS.find((p) => p.id === globalPresetId) ??
      CAMERA_MOTION_PRESETS.find((p) => p.id === 'static')!;
    const targetZ = preset.id === 'static' ? 100 : globalZoomPct;
    const built = preset.build(targetZ, globalSpeed);
    if (globalScope === 'global_default') {
      onUpdateGlobalCameraMotion(built, 'global_default');
    } else if (globalScope === 'all_override') {
      onUpdateGlobalCameraMotion(built, 'all_override');
    } else {
      onUpdateGlobalCameraMotion(built, { sceneId: globalScope });
    }
  };

  const handleApplyAutoVariasiPanel = () => {
    const scopeParam: 'all' | 'selected' | { sceneId: string } =
      autoVarScope === 'all'
        ? 'all'
        : autoVarScope === 'selected'
          ? 'selected'
          : { sceneId: autoVarScope };
    onApplyAutoVariasi({
      zoomPercent: autoVarZoomPct,
      speed: autoVarSpeed,
      scope: scopeParam,
      selectedTargets,
      skipVideo: autoVarSkipVideo,
    });
  };

  // Single Source of Truth for scene classification, filter counts, and rendered card list
  const classifiedScenes = useMemo(() => {
    return timestamps.map((row, idx) => {
      const slots = sceneMediaMap[row.id] ?? [];
      const targetMs = Math.max(100, row.endMs - row.startMs);
      const durSummary = getSceneDurationSummary(slots, targetMs);
      const hasMedia = slots.length > 0;
      const storedRender = sceneRenders[row.id];
      const currentFp =
        vo && hasMedia ? computeSceneRenderFingerprint(row, slots, videoSettings, vo.hash) : '';
      const freshRender =
        storedRender && currentFp && storedRender.fingerprint === currentFp ? storedRender : null;
      const defaultBaseName = formatDefaultSceneOutputName(bulkPrefix, idx);
      const customBaseName = customSceneNames[row.id];
      const isCustomName = Boolean(customBaseName && customBaseName !== defaultBaseName);
      const outputFilename = resolveSceneOutputFilename(bulkPrefix, customBaseName, idx);
      const outputBaseName = outputFilename.replace(/\.mp4$/i, '');

      return {
        row,
        idx,
        slots,
        targetMs,
        durSummary,
        hasMedia,
        freshRender,
        isCustomName,
        outputBaseName,
        outputFilename,
      };
    });
  }, [timestamps, sceneMediaMap, sceneRenders, vo, videoSettings, bulkPrefix, customSceneNames]);

  const totalCount = classifiedScenes.length;
  const filledCount = classifiedScenes.filter((s) => s.hasMedia).length;
  const emptyCount = totalCount - filledCount;
  const customNameCount = classifiedScenes.filter((s) => s.isCustomName).length;

  const visibleScenes = useMemo(() => {
    if (filterMode === 'empty') return classifiedScenes.filter((s) => !s.hasMedia);
    if (filterMode === 'ready') return classifiedScenes.filter((s) => s.hasMedia);
    return classifiedScenes;
  }, [classifiedScenes, filterMode]);

  const handleApplyInlineDuration = (
    sceneId: string,
    slots: SceneMediaSlot[],
    slot: SceneMediaSlot,
    targetMs: number
  ) => {
    const raw = draftDurations[slot.slotId] ?? formatSecondsComma(slot.durationMs);
    const parsedMs = parseSecondsInput(raw);
    if (parsedMs === null) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot.slotId]: 'Format tidak valid (contoh: 1,500 atau 2.5).',
      }));
      return;
    }

    const res = applyManualSlotDuration(slots, slot.slotId, parsedMs, targetMs);
    if (!res.ok) {
      setSlotErrors((prev) => ({
        ...prev,
        [slot.slotId]: res.error || 'Durasi tidak valid.',
      }));
      return;
    }

    setSlotErrors((prev) => {
      const next = { ...prev };
      delete next[slot.slotId];
      return next;
    });
    onUpdateSceneSlots(
      sceneId,
      res.slots,
      `✓ Durasi "${slot.filename}" diatur ke ${formatSecondsComma(parsedMs)} dtk`
    );
  };

  const handleCancelInlineDuration = (slot: SceneMediaSlot) => {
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

  const commitNameDraft = (sceneId: string, sceneIndex: number) => {
    const draft = nameDrafts[sceneId];
    if (draft === undefined) return;
    onChangeSceneCustomName(sceneId, draft, sceneIndex);
    setNameDrafts((prev) => {
      const copy = { ...prev };
      delete copy[sceneId];
      return copy;
    });
  };

  const examplePrefixFilename = `${formatDefaultSceneOutputName(bulkPrefix, 0)}.mp4`;

  return (
    <div className="space-y-3">
      {/* Shared Hidden File Inputs */}
      <input
        ref={bulkInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
        multiple
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files.length > 0) {
            onBulkAssignOnePerScene(e.target.files);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={addFilesInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
        multiple
        className="hidden"
        onChange={(e) => {
          if (pickerSceneId && e.target.files && e.target.files.length > 0) {
            onAddFilesToScene(pickerSceneId, e.target.files);
          }
          setPickerSceneId(null);
          e.target.value = '';
        }}
      />
      <input
        ref={addFolderInputRef}
        type="file"
        multiple
        webkitdirectory=""
        className="hidden"
        onChange={(e) => {
          if (pickerSceneId && e.target.files && e.target.files.length > 0) {
            onAddFilesToScene(pickerSceneId, e.target.files);
          }
          setPickerSceneId(null);
          e.target.value = '';
        }}
      />
      <input
        ref={replaceSlotInputRef}
        type="file"
        accept=".jpg,.jpeg,.png,.webp,.mp4,image/jpeg,image/png,image/webp,video/mp4"
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (replaceTarget && file) {
            onReplaceSlotFile(replaceTarget.sceneId, replaceTarget.slotId, file);
          }
          setReplaceTarget(null);
          e.target.value = '';
        }}
      />

      {/* Step 2 Compact Header + Filters + Bulk Prefix Bar */}
      <section className="rounded-lg border border-[#DADDE1] bg-white">
        {/* Row 1: Progress, Filters & Bulk Upload */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 px-4 py-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-bold text-[#050505]">Langkah 2: Susun Media</h2>
            <span className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 py-0.5 text-xs font-bold text-[#1877F2] tabular-nums">
              {filledCount} dari {totalCount} adegan terisi media
            </span>

            {/* Mutually Exclusive Quick Filter Tabs */}
            <div className="flex items-center gap-1 rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-0.5">
              <button
                type="button"
                onClick={() => setFilterMode('all')}
                className={`rounded px-2 py-1 text-xs font-semibold whitespace-nowrap ${
                  filterMode === 'all'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                Semua ({totalCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('empty')}
                className={`rounded px-2 py-1 text-xs font-semibold whitespace-nowrap ${
                  filterMode === 'empty'
                    ? 'bg-[#D97706] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                Belum Ada Media ({emptyCount})
              </button>
              <button
                type="button"
                onClick={() => setFilterMode('ready')}
                className={`rounded px-2 py-1 text-xs font-semibold whitespace-nowrap ${
                  filterMode === 'ready'
                    ? 'bg-[#16A34A] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                Siap Render ({filledCount})
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={undoCount === 0}
              onClick={onUndo}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>Undo{undoCount > 0 ? ` (${undoCount})` : ''}</span>
            </button>

            <button
              type="button"
              disabled={redoCount === 0}
              onClick={onRedo}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              <Redo2 className="h-3.5 w-3.5" />
              <span>Redo{redoCount > 0 ? ` (${redoCount})` : ''}</span>
            </button>

            <button
              type="button"
              disabled={timestamps.length === 0}
              onClick={onOpenAutoAssignModal}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
            >
              <Sparkles className="h-3.5 w-3.5" />
              <span>Auto-Pasang Media (Excel/CSV)</span>
            </button>

            <button
              type="button"
              disabled={timestamps.length === 0}
              onClick={() => bulkInputRef.current?.click()}
              className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-40 whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Unggah Massal (Natural Sort)</span>
            </button>
          </div>
        </div>

        {/* Row 2: Compact Bulk Output Filename Prefix Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <label
              htmlFor="bulk-prefix-input"
              className="inline-flex items-center gap-1 font-bold text-[#050505] whitespace-nowrap"
            >
              <Tag className="h-3.5 w-3.5 text-[#1877F2]" />
              <span>Prefix Massal:</span>
            </label>
            <input
              id="bulk-prefix-input"
              type="text"
              value={bulkPrefix}
              onChange={(e) => onChangeBulkPrefix(e.target.value)}
              placeholder="Contoh: SULTAN (opsional)"
              className="h-7 w-44 rounded border border-[#DADDE1] bg-white px-2 font-mono text-xs text-[#050505] focus:border-[#1877F2] focus:outline-none"
            />
            <button
              type="button"
              disabled={timestamps.length === 0}
              onClick={onApplyPrefixToAll}
              className="inline-flex h-7 items-center gap-1 rounded bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Terapkan Prefix ke Semua</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px] text-[#65676B]">
            <span>
              Format:{' '}
              <span className="rounded border border-[#DADDE1] bg-white px-1.5 py-0.5 font-mono font-semibold text-[#050505]">
                {examplePrefixFilename}
              </span>
            </span>
            {customNameCount > 0 && (
              <span className="rounded border border-[#F59E0B] bg-[#FEF3C7] px-1.5 py-0.5 font-semibold text-[#B45309]">
                {customNameCount} adegan nama custom
              </span>
            )}
          </div>
        </div>

        {/* Row 3 (v3): Compact Camera Motion Toolbar (Gerak Global, Auto-Variasi, Reset Gerak) */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-white px-4 py-2 text-xs">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1 font-bold text-[#050505] whitespace-nowrap">
              <Camera className="h-3.5 w-3.5 text-[#1877F2]" />
              <span>Gerak Kamera:</span>
            </span>
            <span className="rounded border border-[#DADDE1] bg-[#F0F2F5] px-2 py-0.5 font-mono text-[11px] font-semibold text-[#050505] whitespace-nowrap">
              Global: {describeCameraMotion(effectiveGlobalMotion)}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setActiveMotionPanel((prev) => (prev === 'global' ? null : 'global'))
              }
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-bold whitespace-nowrap ${
                activeMotionPanel === 'global'
                  ? 'border-[#1877F2] bg-[#1877F2] text-white'
                  : 'border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2] hover:bg-[#DBE7F2]'
              }`}
            >
              <SlidersHorizontal className="h-3 w-3" />
              <span>Gerak Global</span>
            </button>

            <button
              type="button"
              disabled={allSlotRefs.length === 0}
              onClick={() =>
                setActiveMotionPanel((prev) => (prev === 'autovariasi' ? null : 'autovariasi'))
              }
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-bold whitespace-nowrap disabled:opacity-40 ${
                activeMotionPanel === 'autovariasi'
                  ? 'border-[#1877F2] bg-[#1877F2] text-white'
                  : 'border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2] hover:bg-[#DBE7F2]'
              }`}
            >
              <Wand2 className="h-3 w-3" />
              <span>Auto-Variasi</span>
            </button>

            <button
              type="button"
              onClick={() =>
                setActiveMotionPanel((prev) => (prev === 'reset' ? null : 'reset'))
              }
              className={`inline-flex h-7 items-center gap-1 rounded-md border px-2.5 text-xs font-bold whitespace-nowrap ${
                activeMotionPanel === 'reset'
                  ? 'border-[#DC2626] bg-[#DC2626] text-white'
                  : 'border-[#FCA5A5] bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA]'
              }`}
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Gerak</span>
            </button>
          </div>
        </div>

        {/* Expandable Panel: GERAK GLOBAL */}
        {activeMotionPanel === 'global' && (
          <div className="border-t border-[#BFD7F5] bg-[#F8FAFC] px-4 py-3">
            <div className="flex items-center justify-between gap-2 pb-2">
              <span className="text-xs font-bold text-[#050505]">Pengaturan Gerak Global</span>
              <button
                type="button"
                onClick={() => setActiveMotionPanel(null)}
                aria-label="Tutup panel Gerak Global"
                title="Tutup"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <label className="block text-[11px] font-bold text-[#050505]">Pola Gerak</label>
                <select
                  value={globalPresetId}
                  onChange={(e) => setGlobalPresetId(e.target.value)}
                  className="mt-1 h-7 w-full rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                >
                  {CAMERA_MOTION_PRESETS.filter((p) => p.id !== 'global').map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#050505]">Zoom / Skala (100%–200%)</span>
                  <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                    {globalPresetId === 'static' ? '100%' : `${globalZoomPct}%`}
                  </span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={200}
                  step={1}
                  disabled={globalPresetId === 'static'}
                  value={globalPresetId === 'static' ? 100 : globalZoomPct}
                  onChange={(e) => setGlobalZoomPct(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1877F2] disabled:opacity-40"
                />
                <div className="mt-1 flex flex-wrap gap-1">
                  {ZOOM_QUICK_LEVELS.map((z) => (
                    <button
                      key={z}
                      type="button"
                      disabled={globalPresetId === 'static'}
                      onClick={() => setGlobalZoomPct(z)}
                      className={`h-5 rounded border px-1.5 font-mono text-[10px] font-bold tabular-nums disabled:opacity-40 ${
                        globalZoomPct === z && globalPresetId !== 'static'
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#65676B] hover:text-[#050505]'
                      }`}
                    >
                      {z}%
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#050505]">Cakupan</label>
                <select
                  value={globalScope}
                  onChange={(e) => setGlobalScope(e.target.value)}
                  className="mt-1 h-7 w-full rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                >
                  <option value="global_default">Global (Media yang Ikuti Global)</option>
                  <option value="all_override">Semua Media (Timpa Custom)</option>
                  {timestamps.map((r, i) => (
                    <option key={r.id} value={r.id}>
                      Adegan #{i + 1} ({(sceneMediaMap[r.id] ?? []).length} media)
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] pt-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-[11px] font-bold text-[#050505] whitespace-nowrap">
                  Speed ({formatSpeedFull(globalSpeed)}):
                </span>
                {CAMERA_SPEED_STEPS.map((step) => {
                  const active = Math.abs(globalSpeed - step.value) < 0.01;
                  return (
                    <button
                      key={step.value}
                      type="button"
                      disabled={globalPresetId === 'static'}
                      onClick={() => setGlobalSpeed(step.value)}
                      title={step.full}
                      className={`inline-flex h-7 items-center justify-center rounded border px-2 font-mono text-[11px] font-bold tabular-nums whitespace-nowrap disabled:opacity-40 ${
                        active
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                      }`}
                    >
                      {step.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                onClick={handleApplyGlobalPanel}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Terapkan</span>
              </button>
            </div>
          </div>
        )}

        {/* Expandable Panel: AUTO-VARIASI */}
        {activeMotionPanel === 'autovariasi' && (
          <div className="border-t border-[#BFD7F5] bg-[#F8FAFC] px-4 py-3">
            <div className="flex items-center justify-between gap-2 pb-2">
              <span className="text-xs font-bold text-[#050505]">Auto-Variasi Gerak Kamera</span>
              <button
                type="button"
                onClick={() => setActiveMotionPanel(null)}
                aria-label="Tutup panel Auto-Variasi"
                title="Tutup"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
              <div>
                <div className="flex items-center justify-between text-[11px]">
                  <span className="font-bold text-[#050505]">Level Zoom (100%–200%)</span>
                  <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                    {autoVarZoomPct}%
                  </span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={200}
                  step={1}
                  value={autoVarZoomPct}
                  onChange={(e) => setAutoVarZoomPct(Number(e.target.value))}
                  className="mt-1.5 w-full accent-[#1877F2]"
                />
                <div className="mt-1 flex flex-wrap gap-1">
                  {ZOOM_QUICK_LEVELS.map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => setAutoVarZoomPct(z)}
                      className={`h-5 rounded border px-1.5 font-mono text-[10px] font-bold tabular-nums ${
                        autoVarZoomPct === z
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#65676B] hover:text-[#050505]'
                      }`}
                    >
                      {z}%
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-[#050505]">Cakupan</label>
                <select
                  value={autoVarScope}
                  onChange={(e) => setAutoVarScope(e.target.value)}
                  className="mt-1 h-7 w-full rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                >
                  <option value="all">Global (Semua Adegan)</option>
                  <option value="selected">
                    Media yang Dicentang ({selectedTargets.length} terpilih)
                  </option>
                  {timestamps.map((r, i) => (
                    <option key={r.id} value={r.id}>
                      Adegan #{i + 1} ({(sceneMediaMap[r.id] ?? []).length} media)
                    </option>
                  ))}
                </select>
              </div>

              <div className="flex items-end pb-1">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded border border-[#DADDE1] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#050505]">
                  <input
                    type="checkbox"
                    checked={autoVarSkipVideo}
                    onChange={(e) => setAutoVarSkipVideo(e.target.checked)}
                    className="h-3.5 w-3.5 accent-[#1877F2]"
                  />
                  <span>Lewati Video MP4</span>
                </label>
              </div>
            </div>

            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] pt-2.5">
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-[11px] font-bold text-[#050505] whitespace-nowrap">
                  Speed ({formatSpeedFull(autoVarSpeed)}):
                </span>
                {CAMERA_SPEED_STEPS.map((step) => {
                  const active = Math.abs(autoVarSpeed - step.value) < 0.01;
                  return (
                    <button
                      key={step.value}
                      type="button"
                      onClick={() => setAutoVarSpeed(step.value)}
                      title={step.full}
                      className={`inline-flex h-7 items-center justify-center rounded border px-2 font-mono text-[11px] font-bold tabular-nums whitespace-nowrap ${
                        active
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                      }`}
                    >
                      {step.label}
                    </button>
                  );
                })}
              </div>

              <button
                type="button"
                disabled={autoVarScope === 'selected' && selectedTargets.length === 0}
                onClick={handleApplyAutoVariasiPanel}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
              >
                <Wand2 className="h-3.5 w-3.5" />
                <span>Terapkan Auto-Variasi</span>
              </button>
            </div>
          </div>
        )}

        {/* Expandable Panel: RESET GERAK */}
        {activeMotionPanel === 'reset' && (
          <div className="border-t border-[#FCA5A5] bg-[#FEF2F2]/60 px-4 py-3">
            <div className="flex items-center justify-between gap-2 pb-2">
              <span className="text-xs font-bold text-[#DC2626]">Reset Pengaturan Gerak Kamera</span>
              <button
                type="button"
                onClick={() => setActiveMotionPanel(null)}
                aria-label="Tutup panel Reset Gerak"
                title="Tutup"
                className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                <span className="mr-1 text-[11px] font-bold text-[#050505]">Filter Media:</span>
                {(
                  [
                    { id: 'both', label: 'Gambar & Video' },
                    { id: 'image', label: 'Hanya Gambar' },
                    { id: 'video', label: 'Hanya Video MP4' },
                  ] as const
                ).map((opt) => (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setResetKindFilter(opt.id)}
                    className={`h-7 rounded border px-2.5 text-xs font-semibold whitespace-nowrap ${
                      resetKindFilter === opt.id
                        ? 'border-[#1877F2] bg-[#1877F2] text-white'
                        : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                    }`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() =>
                    onResetMotions({
                      scope: 'all',
                      selectedTargets,
                      kindFilter: resetKindFilter,
                    })
                  }
                  className="inline-flex h-7 items-center gap-1 rounded-md bg-[#DC2626] px-2.5 text-xs font-bold text-white hover:bg-[#B91C1C] whitespace-nowrap"
                >
                  <RotateCcw className="h-3 w-3" />
                  <span>Reset Semua Pengaturan</span>
                </button>

                <button
                  type="button"
                  disabled={selectedTargets.length === 0}
                  onClick={() =>
                    onResetMotions({
                      scope: 'selected',
                      selectedTargets,
                      kindFilter: resetKindFilter,
                    })
                  }
                  className="inline-flex h-7 items-center gap-1 rounded-md border border-[#FCA5A5] bg-white px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] disabled:opacity-40 whitespace-nowrap"
                >
                  <span>Reset Dicentang ({selectedTargets.length})</span>
                </button>

                {timestamps.length > 0 && (
                  <div className="inline-flex items-center gap-1">
                    <select
                      value={resetSceneId}
                      onChange={(e) => setResetSceneId(e.target.value)}
                      className="h-7 rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505]"
                    >
                      {timestamps.map((r, i) => (
                        <option key={r.id} value={r.id}>
                          Adegan #{i + 1}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      disabled={!resetSceneId}
                      onClick={() =>
                        onResetMotions({
                          scope: { sceneId: resetSceneId },
                          selectedTargets,
                          kindFilter: resetKindFilter,
                        })
                      }
                      className="inline-flex h-7 items-center gap-1 rounded-md border border-[#FCA5A5] bg-white px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] disabled:opacity-40 whitespace-nowrap"
                    >
                      <span>Reset Adegan</span>
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Multi-Select Sticky Action Bar (when >= 1 media checkbox checked) */}
      {selectedTargets.length > 0 && (
        <div className="sticky top-[56px] z-20 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#1877F2] bg-[#E7F3FF] px-3.5 py-2 shadow-sm">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2 py-0.5 font-bold text-white tabular-nums">
              <CheckSquare className="h-3.5 w-3.5" />
              <span>{selectedTargets.length} media terpilih</span>
            </span>
            <button
              type="button"
              onClick={selectAllSlots}
              className="rounded border border-[#BFD7F5] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#1877F2] hover:bg-[#DBE7F2]"
            >
              Pilih Semua ({validSlotKeySet.size})
            </button>
            <button
              type="button"
              onClick={clearSlotSelection}
              className="rounded border border-[#DADDE1] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#65676B] hover:text-[#050505]"
            >
              Batal Pilih
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() =>
                setQpState({
                  context: { type: 'batch', slotCount: selectedTargets.length },
                  initialMotion: createGlobalFollowMotion(),
                  targets: selectedTargets,
                })
              }
              className="inline-flex h-7 items-center gap-1 rounded-md bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
            >
              <Camera className="h-3.5 w-3.5" />
              <span>Atur Gerak Terpilih</span>
            </button>

            {copiedMotion && (
              <button
                type="button"
                onClick={() =>
                  onBatchUpdateSlotMotions(
                    selectedTargets,
                    cloneCameraMotion(copiedMotion),
                    `✓ Gerak "${describeCameraMotion(copiedMotion)}" ditempel ke ${selectedTargets.length} media`
                  )
                }
                className="inline-flex h-7 items-center gap-1 rounded-md border border-[#BFD7F5] bg-white px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
              >
                <Clipboard className="h-3.5 w-3.5" />
                <span>Tempel Gerak</span>
              </button>
            )}

            <button
              type="button"
              onClick={() =>
                onResetMotions({
                  scope: 'selected',
                  selectedTargets,
                  kindFilter: 'both',
                })
              }
              className="inline-flex h-7 items-center gap-1 rounded-md border border-[#FCA5A5] bg-white px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] whitespace-nowrap"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Dicentang</span>
            </button>

            <button
              type="button"
              onClick={clearSlotSelection}
              aria-label="Tutup bar pilihan"
              title="Tutup"
              className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {/* Scene Cards List */}
      {visibleScenes.length === 0 ? (
        <div className="rounded-lg border border-[#DADDE1] bg-white p-8 text-center text-sm text-[#65676B]">
          {timestamps.length === 0
            ? 'Belum ada timestamp adegan. Kembali ke Langkah 1 untuk menganalisis audio VO terlebih dahulu.'
            : 'Tidak ada adegan pada filter yang dipilih.'}
        </div>
      ) : (
        <div className="space-y-2.5">
          {visibleScenes.map(
            ({
              row,
              idx,
              slots,
              targetMs,
              durSummary,
              hasMedia,
              freshRender,
              isCustomName,
              outputBaseName,
              outputFilename,
            }) => {
              const isUploading = Boolean(uploadingScenes[row.id]);
              const isRendering = Boolean(renderingScenes[row.id]);
              const isDownloading = Boolean(downloadingScenes[row.id]);
              const renderErr = renderErrors[row.id];
              const isCardDrop = cardDropSceneId === row.id;
              const nameInputValue = nameDrafts[row.id] ?? outputBaseName;
              const failedSlots = slots.filter(
                (s) => s.uploadStatus === 'error' || (!s.serverFileId && s.uploadStatus !== 'uploading')
              );

              return (
                <article
                  key={row.id}
                  onDragOver={(e) => {
                    if (e.dataTransfer.types.includes('Files')) {
                      e.preventDefault();
                      setCardDropSceneId(row.id);
                    }
                  }}
                  onDragLeave={() => {
                    if (cardDropSceneId === row.id) setCardDropSceneId(null);
                  }}
                  onDrop={(e) => {
                    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                      e.preventDefault();
                      setCardDropSceneId(null);
                      onAddFilesToScene(row.id, e.dataTransfer.files);
                    }
                  }}
                  className={`rounded-lg border bg-white ${
                    isCardDrop ? 'border-[#1877F2] bg-[#F0F7FF]' : 'border-[#DADDE1]'
                  }`}
                >
                  {/* BARIS 1: Compact Single-Row Card Header + Custom Output Filename Input */}
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DADDE1] px-3.5 py-2">
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="rounded bg-[#1877F2] px-2 py-0.5 font-mono font-bold text-white tabular-nums">
                        Adegan #{idx + 1}
                      </span>
                      <span className="font-mono font-semibold text-[#050505] tabular-nums">
                        {formatMs(row.startMs)} – {formatMs(row.endMs)}
                      </span>
                      <span className="font-mono text-[#65676B] tabular-nums">
                        ({formatDurationSec(targetMs)})
                      </span>

                      <span
                        className={`rounded border px-1.5 py-0.5 font-mono text-[11px] font-bold tabular-nums ${
                          !hasMedia
                            ? 'border-[#DADDE1] bg-[#F0F2F5] text-[#65676B]'
                            : durSummary.isExact
                              ? 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                              : 'border-[#F59E0B] bg-[#FEF3C7] text-[#B45309]'
                        }`}
                      >
                        {hasMedia
                          ? durSummary.remainingMs > 5
                            ? `${formatSecondsComma(durSummary.usedMs)} / ${formatSecondsComma(durSummary.targetMs)} dtk (+${formatSecondsComma(durSummary.remainingMs)} sisa)`
                            : `${formatSecondsComma(durSummary.usedMs)} / ${formatSecondsComma(durSummary.targetMs)} dtk`
                          : 'Belum ada media'}
                      </span>

                      {freshRender && (
                        <span className="inline-flex items-center gap-1 rounded border border-[#86EFAC] bg-[#DCFCE7] px-1.5 py-0.5 text-[11px] font-bold text-[#166534]">
                          <CheckCircle2 className="h-3 w-3" />
                          <span>✓ Selesai Render</span>
                        </span>
                      )}
                    </div>

                    {/* Right: Compact Output Filename Input (auto .mp4) */}
                    <div className="flex items-center gap-1">
                      <FileVideo className="h-3.5 w-3.5 shrink-0 text-[#65676B]" />
                      <div className="flex items-center overflow-hidden rounded border border-[#DADDE1] bg-white focus-within:border-[#1877F2]">
                        <input
                          type="text"
                          value={nameInputValue}
                          aria-label={`Nama file output Adegan ${idx + 1}`}
                          onChange={(e) =>
                            setNameDrafts((prev) => ({ ...prev, [row.id]: e.target.value }))
                          }
                          onBlur={() => commitNameDraft(row.id, idx)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              commitNameDraft(row.id, idx);
                              (e.target as HTMLInputElement).blur();
                            } else if (e.key === 'Escape') {
                              setNameDrafts((prev) => {
                                const copy = { ...prev };
                                delete copy[row.id];
                                return copy;
                              });
                            }
                          }}
                          title={`Nama file output MP4: ${outputFilename}`}
                          className="h-6 w-36 sm:w-44 bg-transparent px-1.5 font-mono text-[11px] font-semibold text-[#050505] focus:outline-none"
                        />
                        <span className="border-l border-[#DADDE1] bg-[#F0F2F5] px-1.5 py-0.5 font-mono text-[10px] font-bold text-[#65676B]">
                          .mp4
                        </span>
                      </div>
                      {isCustomName && (
                        <button
                          type="button"
                          onClick={() => onResetSceneCustomName(row.id)}
                          title={`Nama custom aktif (tidak tertimpa prefix). Klik untuk kembali ke "${formatDefaultSceneOutputName(bulkPrefix, idx)}.mp4"`}
                          className="inline-flex h-6 items-center gap-0.5 rounded border border-[#F59E0B] bg-[#FEF3C7] px-1.5 text-[10px] font-bold text-[#B45309] hover:bg-[#FDE68A]"
                        >
                          <span>Custom</span>
                          <RotateCcw className="h-2.5 w-2.5" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* BARIS 2: Full-Width Compact Narration Strip */}
                  <div className="border-b border-[#DADDE1] bg-[#FAFBFC] px-3.5 py-2 text-xs sm:text-[13px] leading-snug text-[#050505]">
                    {row.text}
                  </div>

                  {/* BARIS 3: Compact Action Toolbar (h-8 text-xs, strict semantic colors) */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-[#DADDE1] px-3.5 py-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Primary Blue: Putar Adegan */}
                      <button
                        type="button"
                        disabled={!hasMedia && !vo}
                        onClick={() => onOpenPreviewModal(idx, 'simulation')}
                        className="inline-flex h-8 items-center gap-1 rounded-md bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5" />
                        <span>Putar Adegan</span>
                      </button>

                      {/* Light Blue: Tambah Media, Folder, Edit Media */}
                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => {
                          setPickerSceneId(row.id);
                          addFilesInputRef.current?.click();
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap"
                      >
                        {isUploading ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Upload className="h-3.5 w-3.5" />
                        )}
                        <span>Tambah Media</span>
                      </button>

                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => {
                          setPickerSceneId(row.id);
                          addFolderInputRef.current?.click();
                        }}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap"
                      >
                        <FolderUp className="h-3.5 w-3.5" />
                        <span>Folder</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => onOpenEditModal(idx)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                      >
                        <SlidersHorizontal className="h-3.5 w-3.5" />
                        <span>Edit Media</span>
                      </button>

                      {/* Orange: Bagi Rata */}
                      <button
                        type="button"
                        disabled={slots.length === 0}
                        onClick={() => onEvenDistributeScene(row.id)}
                        className="inline-flex h-8 items-center gap-1 rounded-md border border-[#F59E0B] bg-[#FEF3C7] px-2.5 text-xs font-bold text-[#D97706] hover:bg-[#FDE68A] disabled:opacity-40 whitespace-nowrap"
                      >
                        <Equal className="h-3.5 w-3.5" />
                        <span>Bagi Rata</span>
                      </button>

                      {/* v3 Per-Scene Camera Motion Controls */}
                      {hasMedia && (
                        <>
                          <span className="mx-0.5 h-5 w-px bg-[#DADDE1]" />
                          <button
                            type="button"
                            onClick={() =>
                              setQpState({
                                context: {
                                  type: 'scene_group',
                                  sceneId: row.id,
                                  sceneIndex: idx,
                                  slotCount: slots.length,
                                },
                                initialMotion: createGlobalFollowMotion(),
                              })
                            }
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-[#BFD7F5] bg-white px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#E7F3FF] whitespace-nowrap"
                          >
                            <Camera className="h-3.5 w-3.5" />
                            <span>Gerak Adegan</span>
                          </button>

                          <button
                            type="button"
                            onClick={() =>
                              onResetMotions({
                                scope: { sceneId: row.id },
                                selectedTargets,
                                kindFilter: 'both',
                              })
                            }
                            title="Reset gerak kamera semua media di adegan ini ke Global"
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-[#FCA5A5] bg-white px-2 text-xs font-semibold text-[#DC2626] hover:bg-[#FEE2E2] whitespace-nowrap"
                          >
                            <RotateCcw className="h-3 w-3" />
                            <span>Reset Adegan</span>
                          </button>

                          <button
                            type="button"
                            onClick={() => toggleSceneSelection(row.id, slots)}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] hover:bg-[#F0F2F5] whitespace-nowrap"
                          >
                            <CheckSquare className="h-3 w-3 text-[#1877F2]" />
                            <span>
                              {slots.every((s) => selectedSlotKeys.has(`${row.id}::${s.slotId}`))
                                ? 'Batal Pilih'
                                : 'Pilih Semua'}
                            </span>
                          </button>
                        </>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {/* Primary Blue: Render Video */}
                      <button
                        type="button"
                        disabled={!hasMedia || !vo || isRendering || isUploading}
                        onClick={() => onRenderScene(idx)}
                        className="inline-flex h-8 items-center gap-1 rounded-md bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
                      >
                        {isRendering ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Film className="h-3.5 w-3.5" />
                        )}
                        <span>{isRendering ? 'Merender...' : 'Render Video'}</span>
                      </button>

                      {/* Green: Putar MP4 & Unduh MP4 (Verified Blob Fetch) */}
                      {freshRender && (
                        <>
                          <button
                            type="button"
                            onClick={() => onOpenPreviewModal(idx, 'rendered')}
                            className="inline-flex h-8 items-center gap-1 rounded-md border border-[#16A34A] bg-[#ECFDF5] px-2.5 text-xs font-bold text-[#16A34A] hover:bg-[#DCFCE7] whitespace-nowrap"
                          >
                            <Play className="h-3.5 w-3.5" />
                            <span>Putar MP4</span>
                          </button>

                          <button
                            type="button"
                            disabled={isDownloading}
                            onClick={() => onDownloadSceneMp4(idx)}
                            title={`Unduh ${outputFilename}`}
                            className="inline-flex h-8 items-center gap-1 rounded-md bg-[#16A34A] px-2.5 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-45 whitespace-nowrap"
                          >
                            {isDownloading ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>{isDownloading ? 'Unduh...' : 'Unduh MP4'}</span>
                          </button>
                        </>
                      )}

                      {/* Red: Hapus Semua */}
                      {hasMedia && (
                        <button
                          type="button"
                          onClick={() => onRequestClearSceneMedia(row.id)}
                          title="Hapus semua media di adegan ini"
                          className="inline-flex h-8 items-center gap-1 rounded-md bg-[#FEE2E2] px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] whitespace-nowrap"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                          <span>Hapus Semua</span>
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Live Rendering Progress Banner */}
                  {isRendering && (
                    <div className="flex items-center justify-between border-b border-[#BFD7F5] bg-[#F0F7FF] px-3.5 py-1.5 text-xs font-semibold text-[#1877F2]">
                      <span>
                        Merender & memverifikasi MP4 "{outputFilename}" (
                        {formatVideoResolutionLabel(videoSettings)} · {videoSettings.fps} fps ·
                        H.264/AAC)...
                      </span>
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    </div>
                  )}

                  {/* Honest Render / MP4 Download Error Banner */}
                  {renderErr && (
                    <div className="border-b border-[#FCA5A5] bg-[#FEE2E2] px-3.5 py-1.5 text-xs font-semibold text-[#DC2626]">
                      {renderErr}
                    </div>
                  )}

                  {/* Failed Upload Recovery Banner (Media stays saved locally in browser) */}
                  {failedSlots.length > 0 && (
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-1.5 text-xs">
                      <div className="flex items-center gap-1.5 font-semibold text-[#DC2626]">
                        <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                        <span>
                          {failedSlots.length} media tersimpan lokal namun belum terunggah ke server.
                        </span>
                      </div>
                      <button
                        type="button"
                        disabled={isUploading}
                        onClick={() => onRetrySceneUploads(row.id)}
                        className="inline-flex items-center gap-1 rounded bg-[#1877F2] px-2.5 py-1 text-[11px] font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
                      >
                        <RotateCcw className="h-3 w-3" />
                        <span>Coba Lagi Unggah ({failedSlots.length})</span>
                      </button>
                    </div>
                  )}

                  {/* BARIS 4: Compact Media Slot Grid */}
                  <div className="p-3">
                    {slots.length === 0 ? (
                      <div
                        onClick={() => {
                          setPickerSceneId(row.id);
                          addFilesInputRef.current?.click();
                        }}
                        className="flex cursor-pointer flex-wrap items-center justify-between gap-2 rounded-md border border-dashed border-[#BCC0C4] bg-[#F7F8FA] px-3 py-2.5 hover:border-[#1877F2] hover:bg-[#F0F7FF]"
                      >
                        <div className="flex items-center gap-2 text-xs text-[#65676B]">
                          <ImageIcon className="h-4 w-4 text-[#8A8D91]" />
                          <span>
                            Belum ada media. Klik atau <b>tarik & lepas</b> file JPG/PNG/WEBP/MP4 ke
                            sini.
                          </span>
                        </div>
                        <span className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 py-0.5 text-[11px] font-bold text-[#1877F2]">
                          + Pilih Media
                        </span>
                      </div>
                    ) : (
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-4">
                        {slots.map((slot, sIdx) => {
                          const slotKey = `${row.id}__${slot.slotId}`;
                          const selectKey = `${row.id}::${slot.slotId}`;
                          const isSelected = selectedSlotKeys.has(selectKey);
                          const motionBadge = summarizeSlotMotionBadge(slot.motion, videoSettings);
                          const hasCustomMotion = motionBadge.isCustom;
                          const motionPillLabel = motionBadge.text;
                          const draftVal =
                            draftDurations[slot.slotId] ?? formatSecondsComma(slot.durationMs);
                          const isEdited = draftVal !== formatSecondsComma(slot.durationMs);
                          const slotErr = slotErrors[slot.slotId];
                          const isDragOver = dragOverSlotKey === slotKey;

                          return (
                            <div
                              key={slot.slotId}
                              draggable
                              onDragStart={(e) => {
                                setDragState({ sceneId: row.id, fromIdx: sIdx });
                                e.dataTransfer.effectAllowed = 'move';
                                e.dataTransfer.setData('text/plain', String(sIdx));
                              }}
                              onDragEnd={() => {
                                setDragState(null);
                                setDragOverSlotKey(null);
                              }}
                              onDragOver={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDragOverSlotKey(slotKey);
                              }}
                              onDragLeave={() => {
                                if (dragOverSlotKey === slotKey) setDragOverSlotKey(null);
                              }}
                              onDrop={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                setDragOverSlotKey(null);
                                setCardDropSceneId(null);

                                // External file dropped onto this specific slot -> REPLACE FILE in place!
                                if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
                                  const dropped = e.dataTransfer.files[0];
                                  if (dropped) {
                                    onReplaceSlotFile(row.id, slot.slotId, dropped);
                                  }
                                  return;
                                }

                                // Internal reorder within the same scene
                                if (
                                  dragState &&
                                  dragState.sceneId === row.id &&
                                  dragState.fromIdx !== sIdx
                                ) {
                                  const reordered = reorderSlots(slots, dragState.fromIdx, sIdx);
                                  onUpdateSceneSlots(row.id, reordered);
                                }
                                setDragState(null);
                              }}
                              className={`flex flex-col rounded-md border p-2 ${
                                isDragOver
                                  ? 'border-[#1877F2] bg-[#E7F3FF]/70'
                                  : isSelected
                                    ? 'border-[#1877F2] bg-[#F0F7FF] ring-1 ring-[#1877F2]'
                                    : 'border-[#DADDE1] bg-[#F7F8FA]'
                              }`}
                            >
                              {/* Compact Thumbnail (h-24) + Checkbox + #Index + < > Reorder + Upload Status */}
                              <div className="relative h-24 w-full overflow-hidden rounded border border-[#DADDE1] bg-[#0F172A]">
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

                                {/* Top-left badge: checkbox + #index + upload status */}
                                <div className="absolute left-1 top-1 flex items-center gap-1">
                                  <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={() => toggleSlotSelection(row.id, slot.slotId)}
                                    onClick={(e) => e.stopPropagation()}
                                    aria-label={`Pilih media ${slot.filename}`}
                                    title="Centang untuk edit atau reset gerak massal"
                                    className="h-3.5 w-3.5 cursor-pointer rounded accent-[#1877F2]"
                                  />
                                  <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">
                                    #{sIdx + 1} {slot.kind === 'video' ? 'MP4' : 'IMG'}
                                  </span>
                                  {slot.uploadStatus === 'uploading' && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-[#1877F2] px-1 py-0.5 text-[9px] font-bold text-white">
                                      <Loader2 className="h-2.5 w-2.5 animate-spin" />
                                    </span>
                                  )}
                                  {slot.uploadStatus === 'error' && (
                                    <span className="rounded bg-[#DC2626] px-1 py-0.5 text-[9px] font-bold text-white">
                                      Gagal
                                    </span>
                                  )}
                                  {slot.serverFileId &&
                                    slot.uploadStatus !== 'uploading' &&
                                    slot.uploadStatus !== 'error' && (
                                      <span className="rounded bg-[#16A34A] px-1 py-0.5 text-[9px] font-bold text-white">
                                        Siap
                                      </span>
                                    )}
                                </div>

                                {/* Top-right compact < > reorder buttons */}
                                <div className="absolute right-1 top-1 flex items-center gap-0.5">
                                  <button
                                    type="button"
                                    disabled={sIdx === 0}
                                    onClick={() =>
                                      onUpdateSceneSlots(row.id, reorderSlots(slots, sIdx, sIdx - 1))
                                    }
                                    title="Geser ke kiri"
                                    className="rounded bg-black/70 p-0.5 text-white hover:bg-black disabled:opacity-35"
                                  >
                                    <ChevronLeft className="h-3 w-3" />
                                  </button>
                                  <button
                                    type="button"
                                    disabled={sIdx === slots.length - 1}
                                    onClick={() =>
                                      onUpdateSceneSlots(row.id, reorderSlots(slots, sIdx, sIdx + 1))
                                    }
                                    title="Geser ke kanan"
                                    className="rounded bg-black/70 p-0.5 text-white hover:bg-black disabled:opacity-35"
                                  >
                                    <ChevronRight className="h-3 w-3" />
                                  </button>
                                </div>
                              </div>

                              {/* Compact Filename */}
                              <div
                                className="mt-1.5 truncate text-[11px] font-bold text-[#050505]"
                                title={slot.filename}
                              >
                                {slot.filename}
                              </div>

                              {/* Per-slot upload error + retry button */}
                              {(slot.uploadStatus === 'error' ||
                                (!slot.serverFileId && slot.uploadStatus !== 'uploading')) && (
                                <div className="mt-1 rounded border border-[#FCA5A5] bg-[#FEF2F2] p-1.5 text-[10px] text-[#DC2626]">
                                  <div className="line-clamp-2 break-words font-semibold">
                                    {slot.uploadError || 'Belum terunggah ke server.'}
                                  </div>
                                  <button
                                    type="button"
                                    disabled={isUploading}
                                    onClick={() => onRetrySlotUpload(row.id, slot.slotId)}
                                    className="mt-1 inline-flex items-center gap-1 rounded bg-[#1877F2] px-1.5 py-0.5 text-[10px] font-bold text-white hover:bg-[#166FE5] disabled:opacity-45"
                                  >
                                    <RotateCcw className="h-2.5 w-2.5" />
                                    <span>Coba Lagi</span>
                                  </button>
                                </div>
                              )}

                              {/* Compact Inline Duration Input + Lock */}
                              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                                <input
                                  type="text"
                                  inputMode="decimal"
                                  value={draftVal}
                                  aria-label={`Durasi detik media ${slot.filename}`}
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
                                    if (e.key === 'Enter') {
                                      handleApplyInlineDuration(row.id, slots, slot, targetMs);
                                    } else if (e.key === 'Escape') {
                                      handleCancelInlineDuration(slot);
                                    }
                                  }}
                                  className="h-6 w-[62px] rounded border border-[#DADDE1] bg-white px-1.5 font-mono text-[11px] font-semibold text-[#050505] tabular-nums focus:border-[#1877F2] focus:outline-none"
                                />
                                <span className="text-[10px] text-[#65676B]">dtk</span>

                                <button
                                  type="button"
                                  onClick={() => {
                                    const next = slots.map((s) =>
                                      s.slotId === slot.slotId ? { ...s, locked: !s.locked } : s
                                    );
                                    onUpdateSceneSlots(row.id, next);
                                  }}
                                  title={
                                    slot.locked
                                      ? 'Terkunci (klik untuk buka kunci durasi)'
                                      : 'Bebas (klik untuk kunci durasi)'
                                  }
                                  className={`inline-flex h-6 w-6 items-center justify-center rounded border ${
                                    slot.locked
                                      ? 'border-[#F59E0B] bg-[#FEF3C7] text-[#B45309]'
                                      : 'border-[#DADDE1] bg-white text-[#65676B] hover:text-[#050505]'
                                  }`}
                                >
                                  {slot.locked ? (
                                    <Lock className="h-3 w-3" />
                                  ) : (
                                    <Unlock className="h-3 w-3" />
                                  )}
                                </button>

                                {isEdited && (
                                  <>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleApplyInlineDuration(row.id, slots, slot, targetMs)
                                      }
                                      title="Terapkan durasi"
                                      className="inline-flex h-6 items-center rounded bg-[#1877F2] px-1.5 text-[10px] font-bold text-white hover:bg-[#166FE5]"
                                    >
                                      <Check className="h-3 w-3" />
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => handleCancelInlineDuration(slot)}
                                      title="Batalkan perubahan"
                                      className="inline-flex h-6 items-center rounded bg-[#E4E6EB] px-1.5 text-[10px] font-semibold text-[#050505] hover:bg-[#D8DADF]"
                                    >
                                      ✕
                                    </button>
                                  </>
                                )}
                              </div>

                              {slotErr && (
                                <div className="mt-1 rounded border border-[#FCA5A5] bg-[#FEE2E2] px-1.5 py-0.5 text-[10px] font-semibold text-[#DC2626]">
                                  {slotErr}
                                </div>
                              )}

                              {/* Compact Bottom Action Bar: Ganti + Hapus */}
                              <div className="mt-1.5 flex items-center justify-between gap-1 border-t border-[#DADDE1] pt-1.5">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setReplaceTarget({ sceneId: row.id, slotId: slot.slotId });
                                    replaceSlotInputRef.current?.click();
                                  }}
                                  title="Ganti file lewat browser file atau tarik file baru langsung ke kotak ini"
                                  className="inline-flex h-6 items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 text-[11px] font-semibold text-[#1877F2] hover:bg-[#DBE7F2]"
                                >
                                  <RefreshCw className="h-2.5 w-2.5" />
                                  <span>Ganti</span>
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    onRequestDeleteSlot(row.id, slot.slotId, slot.filename)
                                  }
                                  title="Hapus slot media ini"
                                  className="inline-flex h-6 items-center gap-1 rounded bg-[#FEE2E2] px-2 text-[11px] font-semibold text-[#DC2626] hover:bg-[#FECACA]"
                                >
                                  <Trash2 className="h-2.5 w-2.5" />
                                  <span>Hapus</span>
                                </button>
                              </div>

                              {/* v3 Compact Per-Media Camera Motion Bar: Motion Pill + Play Icon + Edit Icon (+ Reset) */}
                              <div className="mt-1.5 flex items-center gap-1 border-t border-[#DADDE1] pt-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setQpState({
                                      context: {
                                        type: 'single',
                                        sceneId: row.id,
                                        sceneIndex: idx,
                                        slotId: slot.slotId,
                                        filename: slot.filename,
                                      },
                                      initialMotion: slot.motion
                                        ? cloneCameraMotion(slot.motion)
                                        : createGlobalFollowMotion(),
                                    })
                                  }
                                  title={`Gerak kamera: ${motionPillLabel}`}
                                  className={`flex h-6 min-w-0 flex-1 items-center justify-between gap-1 rounded border px-1.5 text-[10px] font-bold ${
                                    hasCustomMotion
                                      ? 'border-[#1877F2] bg-[#E7F3FF] text-[#1877F2]'
                                      : 'border-[#DADDE1] bg-white text-[#050505] hover:border-[#1877F2]'
                                  }`}
                                >
                                  <span className="truncate">{motionPillLabel}</span>
                                  <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() => {
                                    onStopAudio();
                                    setKfModalState({
                                      sceneId: row.id,
                                      slotId: slot.slotId,
                                      overrideDraft: null,
                                      autoPlay: true,
                                    });
                                  }}
                                  title="Putar pratinjau gerak kamera + audio VO media ini"
                                  aria-label={`Putar pratinjau ${slot.filename}`}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2] hover:bg-[#1877F2] hover:text-white"
                                >
                                  <Play className="h-3 w-3 fill-current" />
                                </button>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setKfModalState({
                                      sceneId: row.id,
                                      slotId: slot.slotId,
                                      overrideDraft: null,
                                      autoPlay: false,
                                    })
                                  }
                                  title="Edit Keyframe & Preset kamera"
                                  aria-label={`Edit Keyframe ${slot.filename}`}
                                  className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[#DADDE1] bg-white text-[#050505] hover:border-[#1877F2] hover:bg-[#E7F3FF] hover:text-[#1877F2]"
                                >
                                  <Pencil className="h-3 w-3" />
                                </button>

                                {hasCustomMotion && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      onUpdateSlotMotion(
                                        row.id,
                                        slot.slotId,
                                        createGlobalFollowMotion()
                                      )
                                    }
                                    title="Reset media ini ke Global"
                                    aria-label={`Reset gerak ${slot.filename}`}
                                    className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded border border-[#FCA5A5] bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA]"
                                  >
                                    <RotateCcw className="h-3 w-3" />
                                  </button>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </article>
              );
            }
          )}
        </div>
      )}

      {/* Sequential Step 2 Footer Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-3.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex h-9 items-center gap-2 rounded-md bg-[#E4E6EB] px-4 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>← Kembali ke Input & Timestamp</span>
        </button>

        <button
          type="button"
          onClick={onNext}
          className="inline-flex h-9 items-center gap-2 rounded-md bg-[#1877F2] px-5 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
        >
          <span>Lanjut ke Pengaturan Video →</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* v3 Quick Motion Popover (Per-Media / Per-Adegan / Multi-Select Batch) */}
      <QuickMotionPopover
        open={Boolean(qpState)}
        context={qpState?.context ?? null}
        initialMotion={qpState?.initialMotion ?? createGlobalFollowMotion()}
        copiedMotion={copiedMotion}
        onCopyMotion={(m) => setCopiedMotion(cloneCameraMotion(m))}
        onApply={(motion) => {
          if (!qpState) return;
          if (qpState.context.type === 'single') {
            onUpdateSlotMotion(qpState.context.sceneId, qpState.context.slotId, motion);
          } else if (qpState.context.type === 'scene_group') {
            onUpdateGlobalCameraMotion(motion, { sceneId: qpState.context.sceneId });
          } else if (qpState.context.type === 'batch' && qpState.targets) {
            onBatchUpdateSlotMotions(qpState.targets, motion);
          }
        }}
        onOpenKeyframeEditor={
          qpState?.context.type === 'single'
            ? (carryDraft) => {
                const ctx = qpState.context;
                if (ctx.type !== 'single') return;
                setQpState(null);
                setKfModalState({
                  sceneId: ctx.sceneId,
                  slotId: ctx.slotId,
                  overrideDraft: cloneCameraMotion(carryDraft),
                  autoPlay: false,
                });
              }
            : undefined
        }
        onClose={() => setQpState(null)}
      />

      {/* v3 Camera Keyframe & Preset Editor Modal */}
      <CameraKeyframeModal
        open={Boolean(activeKfSlotRef)}
        slotRef={activeKfSlotRef}
        allSlotRefs={allSlotRefs}
        videoSettings={videoSettings}
        hasAudio={Boolean(vo)}
        onPlayAudioRange={onPlayAudioRange}
        onPauseAudio={onPauseAudio}
        onStopAudio={onStopAudio}
        overrideInitialDraft={kfModalState?.overrideDraft ?? null}
        autoPlayOnOpen={Boolean(kfModalState?.autoPlay)}
        onApplyToSlot={(sceneId, slotId, motion) => onUpdateSlotMotion(sceneId, slotId, motion)}
        onApplyToScene={(sceneId, motion) => onUpdateGlobalCameraMotion(motion, { sceneId })}
        onApplyToGlobal={(motion) => onUpdateGlobalCameraMotion(motion, 'global_default')}
        onCopyMotion={(m) => setCopiedMotion(cloneCameraMotion(m))}
        onNavigateSlot={(target) =>
          setKfModalState({
            sceneId: target.sceneId,
            slotId: target.slot.slotId,
            overrideDraft: null,
            autoPlay: false,
          })
        }
        onClose={() => setKfModalState(null)}
      />
    </div>
  );
}
