import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Pause,
  Pencil,
  Play,
  Plus,
  Redo2,
  RotateCcw,
  Square,
  Star,
  Trash2,
  Undo2,
  X,
} from 'lucide-react';
import type {
  CameraMotionConfig,
  FavoriteMotionPreset,
  MotionEasing,
  SceneMediaSlot,
  VideoSettings,
} from '../types';
import {
  CAMERA_MOTION_PRESETS,
  CAMERA_SPEED_STEPS,
  ZOOM_QUICK_LEVELS,
  cloneCameraMotion,
  computeSafeCssTransform,
  createGlobalFollowMotion,
  describeCameraMotion,
  evaluateCameraMotionAt,
  formatSpeedFull,
  formatSpeedShort,
  getMotionMaxZoom,
  loadFavoriteMotionPresets,
  resolveEffectiveSlotMotion,
  resolveGlobalCameraMotion,
  saveFavoriteMotionPresets,
} from '../utils/cameraMotion';
import { formatSecondsComma } from '../utils/duration';
import { getGradientCss, resolveVideoDimensions } from '../utils/videoConfig';

export interface KeyframeModalSlotRef {
  sceneId: string;
  sceneIndex: number;
  slotIndex: number;
  slot: SceneMediaSlot;
  slotStartInVoMs: number;
  slotEndInVoMs: number;
}

interface CameraKeyframeModalProps {
  open: boolean;
  slotRef: KeyframeModalSlotRef | null;
  allSlotRefs: KeyframeModalSlotRef[];
  videoSettings: VideoSettings;
  hasAudio?: boolean;
  onPlayAudioRange?: (startMs: number, endMs: number, key: string) => void;
  onPauseAudio?: () => void;
  onStopAudio?: () => void;
  overrideInitialDraft?: CameraMotionConfig | null;
  autoPlayOnOpen?: boolean;
  onApplyToSlot: (sceneId: string, slotId: string, motion: CameraMotionConfig) => void;
  onApplyToScene: (sceneId: string, motion: CameraMotionConfig) => void;
  onApplyToGlobal: (motion: CameraMotionConfig) => void;
  onCopyMotion: (motion: CameraMotionConfig) => void;
  onNavigateSlot: (target: KeyframeModalSlotRef) => void;
  onClose: () => void;
}

type EditorTab = 'keyframe' | 'preset' | 'fav';

export function CameraKeyframeModal({
  open,
  slotRef,
  allSlotRefs,
  videoSettings,
  hasAudio = false,
  onPlayAudioRange,
  onPauseAudio,
  onStopAudio,
  overrideInitialDraft,
  autoPlayOnOpen = false,
  onApplyToSlot,
  onApplyToScene,
  onApplyToGlobal,
  onCopyMotion,
  onNavigateSlot,
  onClose,
}: CameraKeyframeModalProps) {
  const [draft, setDraft] = useState<CameraMotionConfig>(() =>
    resolveGlobalCameraMotion(videoSettings)
  );
  const [kfUndoStack, setKfUndoStack] = useState<CameraMotionConfig[]>([]);
  const [kfRedoStack, setKfRedoStack] = useState<CameraMotionConfig[]>([]);
  const [selectedKfIdx, setSelectedKfIdx] = useState(0);
  const [activeTab, setActiveTab] = useState<EditorTab>('keyframe');

  // Playback state (Play / Pause / Stop)
  const [progressPct, setProgressPct] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const rafRef = useRef<number>(0);
  const lastTsRef = useRef<number>(0);
  const progressRef = useRef<number>(0);
  const videoPreviewRef = useRef<HTMLVideoElement>(null);
  const bgVideoPreviewRef = useRef<HTMLVideoElement>(null);

  // Favorites state
  const [favorites, setFavorites] = useState<FavoriteMotionPreset[]>(() =>
    loadFavoriteMotionPresets()
  );
  const [addFavOpen, setAddFavOpen] = useState(false);
  const [addFavName, setAddFavName] = useState('');
  const [editingFavId, setEditingFavId] = useState<string | null>(null);
  const [editFavName, setEditFavName] = useState('');

  // Inline applied feedback pill
  const [appliedPill, setAppliedPill] = useState<string | null>(null);
  const appliedTimerRef = useRef<number | null>(null);

  const slotKey = slotRef ? `${slotRef.sceneId}::${slotRef.slot.slotId}` : '';

  const pausePlayback = () => {
    setIsPlaying(false);
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    videoPreviewRef.current?.pause();
    bgVideoPreviewRef.current?.pause();
    onPauseAudio?.();
  };

  const syncVideoElementTime = (pct: number) => {
    if (!slotRef || slotRef.slot.kind !== 'video') return;
    const durSec = Math.max(0.1, slotRef.slot.durationMs / 1000);
    const targetSec = (pct / 100) * durSec;
    const syncOne = (el: HTMLVideoElement | null) => {
      if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return;
      const clamped =
        videoSettings.shortClipRule === 'loop'
          ? targetSec % el.duration
          : Math.min(Math.max(0, el.duration - 0.04), targetSec);
      if (Math.abs(el.currentTime - clamped) > 0.12) {
        try {
          el.currentTime = clamped;
        } catch {
          // Ignore seek errors before metadata loads
        }
      }
    };
    syncOne(videoPreviewRef.current);
    syncOne(bgVideoPreviewRef.current);
  };

  const stopPlayback = () => {
    setIsPlaying(false);
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    videoPreviewRef.current?.pause();
    bgVideoPreviewRef.current?.pause();
    onStopAudio?.();
    progressRef.current = 0;
    setProgressPct(0);
    syncVideoElementTime(0);
  };

  const handleCloseModal = () => {
    stopPlayback();
    onClose();
  };

  const startPlayback = (fromStart: boolean) => {
    if (!slotRef) return;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);

    let startPct = progressRef.current;
    if (fromStart || progressRef.current >= 99.5) {
      startPct = 0;
      progressRef.current = 0;
      setProgressPct(0);
      syncVideoElementTime(0);
    }

    setIsPlaying(true);
    lastTsRef.current = performance.now();

    // Play exact VO audio slice for this media slot (matching CompactPreviewPlayer)
    if (hasAudio && onPlayAudioRange) {
      const slotDur = Math.max(100, slotRef.slot.durationMs);
      const fromMs = Math.round(slotRef.slotStartInVoMs + (startPct / 100) * slotDur);
      const toMs = Math.max(fromMs + 50, Math.round(slotRef.slotEndInVoMs));
      onPlayAudioRange(fromMs, toMs, `kf_modal_${slotKey}`);
    }

    if (slotRef.slot.kind === 'video') {
      const fgVid = videoPreviewRef.current;
      if (fgVid) {
        fgVid.muted = hasAudio ? videoSettings.muteClipAudioWhenVoActive : false;
        if (!fgVid.muted) fgVid.volume = 0.45;
        fgVid.play().catch(() => {});
      }
      bgVideoPreviewRef.current?.play().catch(() => {});
    }

    const durMs = Math.max(200, slotRef.slot.durationMs);
    const tick = (now: number) => {
      const dt = Math.max(0, now - lastTsRef.current);
      lastTsRef.current = now;
      const next = progressRef.current + (dt / durMs) * 100;
      if (next >= 100) {
        progressRef.current = 100;
        setProgressPct(100);
        setIsPlaying(false);
        rafRef.current = 0;
        videoPreviewRef.current?.pause();
        bgVideoPreviewRef.current?.pause();
        onStopAudio?.();
        return;
      }
      progressRef.current = next;
      setProgressPct(next);
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  };

  // Initialize draft when opening or switching slot
  useEffect(() => {
    if (!open || !slotRef) return;
    pausePlayback();
    const base = overrideInitialDraft
      ? overrideInitialDraft.mode === 'global'
        ? resolveGlobalCameraMotion(videoSettings)
        : cloneCameraMotion(overrideInitialDraft)
      : resolveEffectiveSlotMotion(slotRef.slot.motion, videoSettings);
    base.mode = 'custom';
    setDraft(base);
    setKfUndoStack([]);
    setKfRedoStack([]);
    setSelectedKfIdx(0);
    progressRef.current = 0;
    setProgressPct(0);
    setActiveTab('keyframe');
    setAddFavOpen(false);
    setEditingFavId(null);
    setAppliedPill(null);

    if (autoPlayOnOpen) {
      const id = window.setTimeout(() => startPlayback(true), 60);
      return () => window.clearTimeout(id);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, slotKey, autoPlayOnOpen]);

  // Cleanup RAF & audio on unmount/close
  useEffect(() => {
    if (!open) {
      setIsPlaying(false);
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
      videoPreviewRef.current?.pause();
      bgVideoPreviewRef.current?.pause();
    }
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
      if (appliedTimerRef.current) window.clearTimeout(appliedTimerRef.current);
    };
  }, [open]);

  // Escape to close
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onStopAudio?.();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, onStopAudio]);

  const currentFlatIdx = useMemo(() => {
    if (!slotRef) return -1;
    return allSlotRefs.findIndex(
      (r) => r.sceneId === slotRef.sceneId && r.slot.slotId === slotRef.slot.slotId
    );
  }, [allSlotRefs, slotRef]);

  const stageDims = useMemo(() => resolveVideoDimensions(videoSettings), [videoSettings]);
  const stageAspectStyle = useMemo(
    () => ({ aspectRatio: `${stageDims.width} / ${stageDims.height}` }),
    [stageDims]
  );

  const sortedKeyframes = useMemo(
    () => [...draft.keyframes].sort((a, b) => a.t - b.t),
    [draft.keyframes]
  );
  const safeSelectedIdx = Math.max(0, Math.min(sortedKeyframes.length - 1, selectedKfIdx));
  const activeKf = sortedKeyframes[safeSelectedIdx] ?? {
    t: 0,
    zoom: 100,
    panX: 0,
    panY: 0,
    easing: 'ease_in_out' as MotionEasing,
  };

  const evalFrame = useMemo(
    () => evaluateCameraMotionAt(draft, progressPct / 100),
    [draft, progressPct]
  );

  if (!open || !slotRef) return null;

  const pushModalHistory = (snapshot?: CameraMotionConfig) => {
    const snap = cloneCameraMotion(snapshot ?? draft);
    setKfUndoStack((prev) => [...prev.slice(-29), snap]);
    setKfRedoStack([]);
  };

  const handleModalUndo = () => {
    if (kfUndoStack.length === 0) return;
    const prev = kfUndoStack[kfUndoStack.length - 1];
    setKfUndoStack((s) => s.slice(0, -1));
    setKfRedoStack((r) => [...r.slice(-29), cloneCameraMotion(draft)]);
    setDraft(cloneCameraMotion(prev));
  };

  const handleModalRedo = () => {
    if (kfRedoStack.length === 0) return;
    const next = kfRedoStack[kfRedoStack.length - 1];
    setKfRedoStack((r) => r.slice(0, -1));
    setKfUndoStack((s) => [...s.slice(-29), cloneCameraMotion(draft)]);
    setDraft(cloneCameraMotion(next));
  };

  const flashAppliedAndPlay = (label: string) => {
    setAppliedPill(label);
    if (appliedTimerRef.current) window.clearTimeout(appliedTimerRef.current);
    appliedTimerRef.current = window.setTimeout(() => setAppliedPill(null), 3000);
    startPlayback(true);
  };

  const updateSelectedKf = (
    patch: Partial<{ zoom: number; panX: number; panY: number; easing: MotionEasing }>,
    recordHistory = false
  ) => {
    if (recordHistory) pushModalHistory();
    setDraft((prev) => {
      const sorted = [...prev.keyframes].sort((a, b) => a.t - b.t);
      const idx = Math.max(0, Math.min(sorted.length - 1, safeSelectedIdx));
      const cur = sorted[idx];
      const nextZoom = patch.zoom !== undefined ? patch.zoom : cur.zoom;
      sorted[idx] = {
        ...cur,
        ...patch,
        zoom: nextZoom,
        panX: nextZoom <= 100 ? 0 : patch.panX !== undefined ? patch.panX : cur.panX,
        panY: nextZoom <= 100 ? 0 : patch.panY !== undefined ? patch.panY : cur.panY,
      };
      return { ...prev, mode: 'custom', presetId: 'custom_kf', keyframes: sorted };
    });
  };

  const handleStageClickToFocus = (e: React.MouseEvent<HTMLDivElement>) => {
    pausePlayback();
    pushModalHistory();
    const rect = e.currentTarget.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const relY = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    const panX = Math.max(-100, Math.min(100, Math.round(relX * 100)));
    const panY = Math.max(-100, Math.min(100, Math.round(relY * 100)));
    updateSelectedKf({ panX, panY }, false);
    progressRef.current = activeKf.t;
    setProgressPct(activeKf.t);
    syncVideoElementTime(activeKf.t);
  };

  const handleAddKeyframe = () => {
    pausePlayback();
    const targetT = Math.max(5, Math.min(95, Math.round(progressPct || 50)));
    const existing = sortedKeyframes.findIndex((k) => Math.abs(k.t - targetT) <= 3);
    if (existing >= 0) {
      setSelectedKfIdx(existing);
      return;
    }
    pushModalHistory();
    const cur = evaluateCameraMotionAt(draft, targetT / 100);
    const nextKfs = [
      ...sortedKeyframes,
      {
        t: targetT,
        zoom: Math.max(100, Math.round(cur.zoom)),
        panX: Math.round(cur.panX),
        panY: Math.round(cur.panY),
        easing: 'ease_in_out' as MotionEasing,
      },
    ].sort((a, b) => a.t - b.t);
    setDraft((prev) => ({ ...prev, mode: 'custom', presetId: 'custom_kf', keyframes: nextKfs }));
    const nextIdx = nextKfs.findIndex((k) => k.t === targetT);
    setSelectedKfIdx(Math.max(0, nextIdx));
    progressRef.current = targetT;
    setProgressPct(targetT);
  };

  const handleDeleteKeyframe = () => {
    if (sortedKeyframes.length <= 2) return;
    if (activeKf.t === 0 || activeKf.t === 100) return;
    pushModalHistory();
    const nextKfs = sortedKeyframes.filter((_, i) => i !== safeSelectedIdx);
    setDraft((prev) => ({ ...prev, mode: 'custom', presetId: 'custom_kf', keyframes: nextKfs }));
    const nextIdx = Math.max(0, safeSelectedIdx - 1);
    setSelectedKfIdx(nextIdx);
    progressRef.current = nextKfs[nextIdx].t;
    setProgressPct(nextKfs[nextIdx].t);
  };

  const maxDraftZoom = getMotionMaxZoom(draft);
  const currentSpeed = draft.speed || 1;
  const lockPan = activeKf.zoom <= 100;
  const blurPx = Math.round((videoSettings.blurAmount / 100) * 28);

  const handlePresetPick = (presetId: string) => {
    const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    pushModalHistory();
    const targetZ = preset.id === 'static' ? 100 : maxDraftZoom;
    setDraft(preset.build(targetZ, currentSpeed));
    setSelectedKfIdx(0);
    progressRef.current = 0;
    setProgressPct(0);
  };

  const handlePresetZoomChange = (val: number, recordHistory = false) => {
    if (recordHistory) pushModalHistory();
    const preset = CAMERA_MOTION_PRESETS.find(
      (p) => p.id === draft.presetId && p.id !== 'static' && p.id !== 'global'
    );
    if (preset) {
      setDraft(preset.build(val, currentSpeed));
    } else {
      setDraft((prev) => {
        const sorted = [...prev.keyframes].sort((a, b) => a.t - b.t);
        const lastIdx = sorted.length - 1;
        sorted[lastIdx] = { ...sorted[lastIdx], zoom: val };
        return { ...prev, mode: 'custom', keyframes: sorted };
      });
    }
  };

  const handleOpenAddFavorite = () => {
    setEditingFavId(null);
    setAddFavName(describeCameraMotion(draft));
    setAddFavOpen(true);
  };

  const handleConfirmAddFavorite = () => {
    const name = addFavName.trim();
    if (!name) return;
    const nextList: FavoriteMotionPreset[] = [
      { id: `fav_${Date.now()}`, name, motion: cloneCameraMotion(draft) },
      ...favorites,
    ];
    setFavorites(nextList);
    saveFavoriteMotionPresets(nextList);
    setAddFavOpen(false);
    setActiveTab('fav');
  };

  const handleStartEditFavorite = (fav: FavoriteMotionPreset) => {
    setAddFavOpen(false);
    setEditingFavId(fav.id);
    setEditFavName(fav.name);
    setDraft(cloneCameraMotion(fav.motion));
    setSelectedKfIdx(0);
    setActiveTab('keyframe');
  };

  const handleCommitEditFavorite = () => {
    if (!editingFavId) return;
    const cleanName = editFavName.trim();
    const nextList = favorites.map((f) =>
      f.id === editingFavId
        ? { ...f, name: cleanName || f.name, motion: cloneCameraMotion(draft) }
        : f
    );
    setFavorites(nextList);
    saveFavoriteMotionPresets(nextList);
    setEditingFavId(null);
    setActiveTab('fav');
  };

  const handleDeleteFavorite = (id: string) => {
    const nextList = favorites.filter((f) => f.id !== id);
    setFavorites(nextList);
    saveFavoriteMotionPresets(nextList);
    if (editingFavId === id) setEditingFavId(null);
  };

  const handleNavigate = (delta: number) => {
    const target = allSlotRefs[currentFlatIdx + delta];
    if (!target) return;
    stopPlayback();
    onApplyToSlot(slotRef.sceneId, slotRef.slot.slotId, cloneCameraMotion(draft));
    onNavigateSlot(target);
  };

  const mediaTransform = computeSafeCssTransform(evalFrame, 1);
  const bgScale = draft.counterDolly ? (1.16 * evalFrame.bgCounterScale).toFixed(4) : '1.16';
  const curMs = (progressPct / 100) * slotRef.slot.durationMs;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-2 sm:p-4"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) handleCloseModal();
      }}
    >
      <div className="flex max-h-[94vh] w-full max-w-5xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white shadow-2xl">
        {/* TOP HEADER ROW: Strictly non-wrapping — Small Red X ALWAYS pinned top-right */}
        <div className="flex items-center justify-between gap-3 border-b border-[#DADDE1] bg-[#F7F8FA] px-3.5 py-2">
          <div className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 rounded bg-[#1877F2] px-2 py-0.5 text-xs font-bold text-white">
              KEYFRAME
            </span>
            <span className="truncate text-xs font-bold text-[#050505] sm:text-sm">
              Adegan #{slotRef.sceneIndex + 1} · Slot #{slotRef.slotIndex + 1} —{' '}
              {slotRef.slot.filename}
            </span>
            <span className="hidden shrink-0 rounded border border-[#DADDE1] bg-white px-2 py-0.5 font-mono text-xs text-[#65676B] sm:inline-block tabular-nums">
              {slotRef.slot.kind === 'video' ? 'MP4' : 'GBR'} ·{' '}
              {formatSecondsComma(slotRef.slot.durationMs)} dtk
            </span>
          </div>
          <button
            type="button"
            onClick={handleCloseModal}
            aria-label="Tutup"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* COMPACT SUB-TOOLBAR: Modal Undo / Redo + Prev / Next Media */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#DADDE1] bg-white px-3.5 py-1.5">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={kfUndoStack.length === 0}
              onClick={handleModalUndo}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-35"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>Undo</span>
            </button>
            <button
              type="button"
              disabled={kfRedoStack.length === 0}
              onClick={handleModalRedo}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-35"
            >
              <Redo2 className="h-3.5 w-3.5" />
              <span>Redo</span>
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={currentFlatIdx <= 0}
              onClick={() => handleNavigate(-1)}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-35"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              <span>Sebelumnya</span>
            </button>
            <button
              type="button"
              disabled={currentFlatIdx < 0 || currentFlatIdx >= allSlotRefs.length - 1}
              onClick={() => handleNavigate(1)}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-35"
            >
              <span>Berikutnya</span>
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* BODY: Clean 2-Column Workspace */}
        <div className="grid flex-1 grid-cols-1 gap-3.5 overflow-y-auto bg-[#F0F2F5] p-3.5 lg:grid-cols-12">
          {/* LEFT COLUMN (7 cols): Live Stage + Play/Pause/Stop + Keyframe Timeline */}
          <div className="space-y-3 lg:col-span-7">
            <div className="space-y-2 rounded-lg border border-[#DADDE1] bg-white p-2.5">
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-[#65676B]">
                  Klik gambar untuk menentukan titik fokus keyframe
                </span>
                {appliedPill && (
                  <span className="rounded bg-[#DCFCE7] px-2 py-0.5 text-xs font-bold text-[#166534]">
                    {appliedPill}
                  </span>
                )}
              </div>

              {/* Interactive Preview Stage */}
              <div className="flex items-center justify-center rounded-md bg-[#E4E6EB] p-1.5">
                <div
                  onClick={handleStageClickToFocus}
                  style={{
                    ...stageAspectStyle,
                    maxHeight: '300px',
                    backgroundColor:
                      videoSettings.scaleMode === 'fit'
                        ? videoSettings.backgroundType === 'solid'
                          ? videoSettings.backgroundColor
                          : '#000000'
                        : '#000000',
                    backgroundImage:
                      videoSettings.scaleMode === 'fit' && videoSettings.backgroundType === 'gradient'
                        ? getGradientCss(videoSettings)
                        : undefined,
                  }}
                  className="relative w-full cursor-crosshair select-none overflow-hidden rounded border border-black/30"
                >
                  {slotRef.slot.objectUrl ? (
                    <>
                      {/* Optional Fit Blur Background Layer (with Counter-Dolly inverse zoom!) */}
                      {videoSettings.scaleMode === 'fit' &&
                        videoSettings.backgroundType === 'blur' && (
                          <div className="pointer-events-none absolute inset-0 overflow-hidden bg-black">
                            {slotRef.slot.kind === 'image' ? (
                              <img
                                src={slotRef.slot.objectUrl}
                                alt=""
                                style={{
                                  filter: `blur(${blurPx}px)`,
                                  opacity: videoSettings.blurOpacity / 100,
                                  transform: `scale(${bgScale})`,
                                }}
                                className="h-full w-full object-cover"
                              />
                            ) : (
                              <video
                                ref={bgVideoPreviewRef}
                                src={slotRef.slot.objectUrl}
                                muted
                                loop={videoSettings.shortClipRule === 'loop'}
                                playsInline
                                preload="auto"
                                style={{
                                  filter: `blur(${blurPx}px)`,
                                  opacity: videoSettings.blurOpacity / 100,
                                  transform: `scale(${bgScale})`,
                                }}
                                className="h-full w-full object-cover"
                              />
                            )}
                          </div>
                        )}

                      {/* Foreground Media Layer */}
                      {videoSettings.scaleMode === 'fit' ? (
                        <div className="relative z-10 flex h-full w-full items-center justify-center overflow-hidden">
                          <div
                            style={{ transform: `scale(${videoSettings.fitScalePercent / 100})` }}
                            className={`flex max-h-full max-w-full items-center justify-center overflow-hidden ${
                              videoSettings.frameRounded ? 'rounded-xl' : ''
                            } ${videoSettings.frameBorder ? 'ring-2 ring-white/90' : ''}`}
                          >
                            {slotRef.slot.kind === 'image' ? (
                              <img
                                src={slotRef.slot.objectUrl}
                                alt={slotRef.slot.filename}
                                style={{ transform: mediaTransform, transformOrigin: 'center center' }}
                                className="block max-h-full max-w-full object-contain will-change-transform"
                              />
                            ) : (
                              <video
                                ref={videoPreviewRef}
                                src={slotRef.slot.objectUrl}
                                muted={hasAudio ? videoSettings.muteClipAudioWhenVoActive : false}
                                loop={videoSettings.shortClipRule === 'loop'}
                                playsInline
                                preload="auto"
                                style={{ transform: mediaTransform, transformOrigin: 'center center' }}
                                className="block max-h-full max-w-full object-contain will-change-transform"
                              />
                            )}
                          </div>
                        </div>
                      ) : (
                        <div className="relative z-10 h-full w-full overflow-hidden">
                          {slotRef.slot.kind === 'image' ? (
                            <img
                              src={slotRef.slot.objectUrl}
                              alt={slotRef.slot.filename}
                              style={{ transform: mediaTransform, transformOrigin: 'center center' }}
                              className="h-full w-full object-cover will-change-transform"
                            />
                          ) : (
                            <video
                              ref={videoPreviewRef}
                              src={slotRef.slot.objectUrl}
                              muted={hasAudio ? videoSettings.muteClipAudioWhenVoActive : false}
                              loop={videoSettings.shortClipRule === 'loop'}
                              playsInline
                              preload="auto"
                              style={{ transform: mediaTransform, transformOrigin: 'center center' }}
                              className="h-full w-full object-cover will-change-transform"
                            />
                          )}
                        </div>
                      )}
                    </>
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-xs text-white/70">
                      Preview media tidak tersedia
                    </div>
                  )}

                  {/* Click-to-Focus Reticle */}
                  <div
                    style={{
                      left: `${50 + (evalFrame.panX / 100) * 38}%`,
                      top: `${50 + (evalFrame.panY / 100) * 38}%`,
                    }}
                    className="pointer-events-none absolute z-20 -ml-2.5 -mt-2.5 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[#1877F2] bg-[#1877F2]/25 shadow"
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-[#1877F2]" />
                  </div>

                  {/* Crisp Non-Overlapping HUD */}
                  <div className="pointer-events-none absolute left-2 top-2 z-20 flex items-center gap-1">
                    <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs font-bold text-white tabular-nums">
                      {Math.round(evalFrame.zoom)}%
                    </span>
                    <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs font-bold text-amber-300 tabular-nums">
                      {formatSpeedShort(currentSpeed)}
                    </span>
                    <span className="rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs text-white/90 tabular-nums">
                      X:{Math.round(evalFrame.panX)} Y:{Math.round(evalFrame.panY)}
                    </span>
                  </div>
                  <div className="pointer-events-none absolute right-2 top-2 z-20 rounded bg-black/75 px-1.5 py-0.5 font-mono text-xs font-bold text-white">
                    {slotRef.slot.kind === 'video' ? 'MP4' : 'GBR'}
                  </div>
                </div>
              </div>

              {/* Standard Play / Pause / Stop Controls */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={isPlaying}
                    onClick={() => startPlayback(false)}
                    className="inline-flex h-7 items-center gap-1 rounded bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    <span>Play</span>
                  </button>
                  <button
                    type="button"
                    disabled={!isPlaying}
                    onClick={pausePlayback}
                    className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40"
                  >
                    <Pause className="h-3.5 w-3.5" />
                    <span>Pause</span>
                  </button>
                  <button
                    type="button"
                    onClick={stopPlayback}
                    className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF]"
                  >
                    <Square className="h-3 w-3 fill-current" />
                    <span>Stop</span>
                  </button>
                </div>

                <span className="font-mono text-xs font-semibold text-[#050505] tabular-nums">
                  {formatSecondsComma(curMs)} / {formatSecondsComma(slotRef.slot.durationMs)} dtk (
                  {Math.round(progressPct)}%)
                </span>
              </div>
            </div>

            {/* Keyframe Timeline */}
            <div className="space-y-2 rounded-lg border border-[#DADDE1] bg-white p-2.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#050505]">Timeline Keyframe</span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleAddKeyframe}
                    className="inline-flex h-7 items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Keyframe</span>
                  </button>
                  <button
                    type="button"
                    disabled={
                      sortedKeyframes.length <= 2 || activeKf.t === 0 || activeKf.t === 100
                    }
                    onClick={handleDeleteKeyframe}
                    className="inline-flex h-7 items-center gap-1 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] disabled:opacity-35"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                    <span>Hapus</span>
                  </button>
                </div>
              </div>

              <div className="space-y-1">
                <input
                  type="range"
                  min={0}
                  max={100}
                  step={0.5}
                  value={progressPct}
                  onChange={(e) => {
                    pausePlayback();
                    const v = Number(e.target.value);
                    progressRef.current = v;
                    setProgressPct(v);
                    syncVideoElementTime(v);
                  }}
                  className="w-full accent-[#1877F2]"
                />
                <div className="relative h-7 rounded border border-[#DADDE1] bg-[#F7F8FA] px-2">
                  {sortedKeyframes.map((k, idx) => (
                    <button
                      key={`${k.t}_${idx}`}
                      type="button"
                      style={{ left: `calc(${k.t}% - 10px)` }}
                      onClick={() => {
                        pausePlayback();
                        setSelectedKfIdx(idx);
                        const mappedPct = Math.min(100, k.t / Math.max(0.25, currentSpeed));
                        progressRef.current = mappedPct;
                        setProgressPct(mappedPct);
                        syncVideoElementTime(mappedPct);
                      }}
                      title={`Keyframe #${idx + 1} (${k.t}%) — Zoom ${k.zoom}%`}
                      className={`absolute top-1 flex h-5 w-5 items-center justify-center rounded text-xs font-bold ${
                        idx === safeSelectedIdx
                          ? 'bg-[#1877F2] text-white shadow'
                          : 'border border-[#DADDE1] bg-white text-[#050505] hover:border-[#1877F2]'
                      }`}
                    >
                      ◆
                    </button>
                  ))}
                </div>
                <div className="flex justify-between font-mono text-xs text-[#65676B]">
                  <span>0%</span>
                  <span>50%</span>
                  <span>100%</span>
                </div>
              </div>
            </div>
          </div>

          {/* RIGHT COLUMN (5 cols): Keyframe | Preset | ★ Favorit */}
          <div className="flex flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white lg:col-span-5">
            <div className="grid grid-cols-3 gap-1 border-b border-[#DADDE1] bg-[#F7F8FA] p-1">
              <button
                type="button"
                onClick={() => setActiveTab('keyframe')}
                className={`h-7 rounded text-xs font-bold transition-colors ${
                  activeTab === 'keyframe'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                Keyframe
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('preset')}
                className={`h-7 rounded text-xs font-bold transition-colors ${
                  activeTab === 'preset'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                Preset
              </button>
              <button
                type="button"
                onClick={() => setActiveTab('fav')}
                className={`inline-flex h-7 items-center justify-center gap-1 rounded text-xs font-bold transition-colors ${
                  activeTab === 'fav'
                    ? 'bg-[#1877F2] text-white'
                    : 'text-[#65676B] hover:text-[#050505]'
                }`}
              >
                <Star className="h-3 w-3 fill-current" />
                <span>Favorit</span>
              </button>
            </div>

            {/* Editing Favorite Banner */}
            {editingFavId && (
              <div className="space-y-1.5 border-b border-[#F59E0B] bg-[#FFFBEB] px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#92400E]">
                  <span>Edit Favorit</span>
                  <button
                    type="button"
                    onClick={() => setEditingFavId(null)}
                    aria-label="Batal Edit"
                    className="inline-flex h-5 w-5 items-center justify-center rounded bg-[#DC2626] text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={editFavName}
                    onChange={(e) => setEditFavName(e.target.value)}
                    className="h-7 flex-1 rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleCommitEditFavorite}
                    className="h-7 rounded bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5]"
                  >
                    Simpan
                  </button>
                </div>
              </div>
            )}

            {/* Inline Add Favorite Bar */}
            {addFavOpen && (
              <div className="space-y-1.5 border-b border-[#BFD7F5] bg-[#E7F3FF] px-3 py-2">
                <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#050505]">
                  <span className="inline-flex items-center gap-1">
                    <Star className="h-3.5 w-3.5 fill-[#F59E0B] text-[#F59E0B]" />
                    <span>Simpan ke Favorit</span>
                  </span>
                  <button
                    type="button"
                    onClick={() => setAddFavOpen(false)}
                    aria-label="Tutup"
                    className="inline-flex h-5 w-5 items-center justify-center rounded bg-[#DC2626] text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
                <div className="flex gap-1.5">
                  <input
                    type="text"
                    value={addFavName}
                    onChange={(e) => setAddFavName(e.target.value)}
                    placeholder="Nama favorit"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') handleConfirmAddFavorite();
                    }}
                    className="h-7 flex-1 rounded border border-[#DADDE1] bg-white px-2 text-xs text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={handleConfirmAddFavorite}
                    className="h-7 rounded bg-[#1877F2] px-2.5 text-xs font-bold text-white hover:bg-[#166FE5]"
                  >
                    Simpan
                  </button>
                </div>
              </div>
            )}

            {/* TAB 1: KEYFRAME */}
            {activeTab === 'keyframe' && (
              <div className="flex-1 space-y-2.5 p-3">
                <div className="flex items-center justify-between rounded border border-[#DADDE1] bg-[#F7F8FA] px-2.5 py-1.5 text-xs">
                  <span className="font-bold text-[#050505]">
                    ◆ Keyframe #{safeSelectedIdx + 1} · {Math.round(activeKf.t)}%
                  </span>
                  <span className="font-mono font-bold text-[#1877F2]">
                    {sortedKeyframes.length} titik
                  </span>
                </div>

                {/* Zoom 100%-200% */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#050505]">Zoom (100%–200%)</span>
                    <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                      {activeKf.zoom}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={200}
                    step={1}
                    value={activeKf.zoom}
                    onPointerDown={() => pushModalHistory()}
                    onChange={(e) => {
                      updateSelectedKf({ zoom: Number(e.target.value) });
                      progressRef.current = activeKf.t;
                      setProgressPct(activeKf.t);
                    }}
                    className="w-full accent-[#1877F2]"
                  />
                </div>

                {/* 8 Speed Pills (0,25x - 2,00x Ekstra) */}
                <div className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-[#050505]">Speed (0,25×–2,00× Ekstra)</span>
                    <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                      {formatSpeedFull(currentSpeed)}
                    </span>
                  </div>
                  <div className="grid grid-cols-4 gap-1">
                    {CAMERA_SPEED_STEPS.map((st) => {
                      const isSel = Math.abs(st.value - currentSpeed) < 0.01;
                      return (
                        <button
                          key={st.value}
                          type="button"
                          title={st.full}
                          onClick={() => {
                            pushModalHistory();
                            setDraft((prev) => ({ ...prev, speed: st.value }));
                          }}
                          className={`h-7 rounded border px-1 font-mono text-xs font-bold whitespace-nowrap transition-colors ${
                            isSel
                              ? 'border-[#1877F2] bg-[#1877F2] text-white'
                              : 'border-[#DADDE1] bg-[#F7F8FA] text-[#050505] hover:border-[#1877F2]'
                          }`}
                        >
                          {st.label}
                        </button>
                      );
                    })}
                  </div>
                </div>

                {/* Pan X / Y */}
                <div className="grid grid-cols-2 gap-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#050505]">Posisi X</span>
                      <span className="font-mono font-bold text-[#050505] tabular-nums">
                        {activeKf.panX > 0 ? '+' : ''}
                        {activeKf.panX}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      step={1}
                      disabled={lockPan}
                      value={activeKf.panX}
                      onPointerDown={() => pushModalHistory()}
                      onChange={(e) => {
                        updateSelectedKf({ panX: Number(e.target.value) });
                        progressRef.current = activeKf.t;
                        setProgressPct(activeKf.t);
                      }}
                      className="w-full accent-[#1877F2] disabled:opacity-40"
                    />
                  </div>
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#050505]">Posisi Y</span>
                      <span className="font-mono font-bold text-[#050505] tabular-nums">
                        {activeKf.panY > 0 ? '+' : ''}
                        {activeKf.panY}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={-100}
                      max={100}
                      step={1}
                      disabled={lockPan}
                      value={activeKf.panY}
                      onPointerDown={() => pushModalHistory()}
                      onChange={(e) => {
                        updateSelectedKf({ panY: Number(e.target.value) });
                        progressRef.current = activeKf.t;
                        setProgressPct(activeKf.t);
                      }}
                      className="w-full accent-[#1877F2] disabled:opacity-40"
                    />
                  </div>
                </div>

                {lockPan && (
                  <div className="rounded border border-[#FCD34D] bg-[#FFFBEB] px-2 py-1 text-xs text-[#92400E]">
                    Naikkan Zoom &gt; 100% untuk menggeser Posisi X/Y.
                  </div>
                )}

                {/* Easing */}
                <div className="space-y-1">
                  <label className="block text-xs font-semibold text-[#050505]">Easing</label>
                  <select
                    value={activeKf.easing}
                    onChange={(e) =>
                      updateSelectedKf({ easing: e.target.value as MotionEasing }, true)
                    }
                    className="h-7 w-full rounded border border-[#DADDE1] bg-[#F7F8FA] px-2 text-xs font-semibold text-[#050505] focus:border-[#1877F2] focus:outline-none"
                  >
                    <option value="ease_in_out">Smooth (Ease In-Out)</option>
                    <option value="linear">Linear</option>
                    <option value="ease_out">Ease Out</option>
                    <option value="ease_in">Ease In</option>
                    <option value="hold">Hold</option>
                  </select>
                </div>

                {/* Handheld & Counter-Dolly */}
                <div className="space-y-1.5 border-t border-[#DADDE1] pt-2 text-xs">
                  <label className="flex cursor-pointer items-center justify-between gap-2">
                    <span className="font-semibold text-[#050505]">Micro Handheld (±1,5%)</span>
                    <input
                      type="checkbox"
                      checked={draft.handheld}
                      onChange={(e) => {
                        pushModalHistory();
                        setDraft((prev) => ({ ...prev, handheld: e.target.checked }));
                      }}
                      className="h-3.5 w-3.5 accent-[#1877F2]"
                    />
                  </label>
                  <label className="flex cursor-pointer items-center justify-between gap-2">
                    <span className="font-semibold text-[#050505]">Counter-Dolly Latar Blur</span>
                    <input
                      type="checkbox"
                      checked={draft.counterDolly}
                      onChange={(e) => {
                        pushModalHistory();
                        setDraft((prev) => ({ ...prev, counterDolly: e.target.checked }));
                      }}
                      className="h-3.5 w-3.5 accent-[#1877F2]"
                    />
                  </label>
                </div>

                {/* Star Button: Tambahkan ke Favorit */}
                <button
                  type="button"
                  onClick={handleOpenAddFavorite}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-[#F59E0B] bg-[#FFFBEB] px-3 text-xs font-bold text-[#92400E] hover:bg-[#FEF3C7]"
                >
                  <Star className="h-3.5 w-3.5 fill-[#F59E0B] text-[#F59E0B]" />
                  <span>Tambahkan ke Favorit</span>
                </button>
              </div>
            )}

            {/* TAB 2: PRESET (WITH LEVEL ZOOM 100%-200% + LEVEL SPEED 0,25x-2,00x + ★ FAVORIT) */}
            {activeTab === 'preset' && (
              <div className="flex-1 space-y-2.5 p-3">
                <div className="grid grid-cols-2 gap-1.5">
                  {CAMERA_MOTION_PRESETS.filter((p) => p.id !== 'global').map((p) => {
                    const isSel = draft.presetId === p.id;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        onClick={() => handlePresetPick(p.id)}
                        className={`h-8 truncate rounded border px-2.5 text-left text-xs font-bold transition-colors ${
                          isSel
                            ? 'border-[#1877F2] bg-[#1877F2] text-white'
                            : 'border-[#DADDE1] bg-[#F7F8FA] text-[#050505] hover:border-[#1877F2]'
                        }`}
                      >
                        {p.label}
                      </button>
                    );
                  })}
                </div>

                <div className="space-y-2 rounded border border-[#DADDE1] bg-[#F7F8FA] p-2.5">
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#050505]">Level Zoom (100%–200%)</span>
                      <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                        {maxDraftZoom}%
                      </span>
                    </div>
                    <input
                      type="range"
                      min={100}
                      max={200}
                      step={1}
                      value={maxDraftZoom}
                      onPointerDown={() => pushModalHistory()}
                      onChange={(e) => handlePresetZoomChange(Number(e.target.value), false)}
                      className="w-full accent-[#1877F2]"
                    />
                    <div className="grid grid-cols-5 gap-1">
                      {ZOOM_QUICK_LEVELS.map((z) => (
                        <button
                          key={z}
                          type="button"
                          onClick={() => handlePresetZoomChange(z, true)}
                          className={`h-6 rounded border font-mono text-xs font-bold whitespace-nowrap transition-colors ${
                            maxDraftZoom === z
                              ? 'border-[#1877F2] bg-[#1877F2] text-white'
                              : 'border-[#DADDE1] bg-white text-[#050505] hover:border-[#1877F2]'
                          }`}
                        >
                          {z}%
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="space-y-1 border-t border-[#DADDE1] pt-2">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-[#050505]">
                        Level Speed (0,25×–2,00× Ekstra)
                      </span>
                      <span className="font-mono font-bold text-[#1877F2] tabular-nums">
                        {formatSpeedFull(currentSpeed)}
                      </span>
                    </div>
                    <div className="grid grid-cols-4 gap-1">
                      {CAMERA_SPEED_STEPS.map((st) => {
                        const isSel = Math.abs(st.value - currentSpeed) < 0.01;
                        return (
                          <button
                            key={st.value}
                            type="button"
                            title={st.full}
                            onClick={() => {
                              pushModalHistory();
                              setDraft((prev) => ({ ...prev, speed: st.value }));
                            }}
                            className={`h-7 rounded border px-1 font-mono text-xs font-bold whitespace-nowrap transition-colors ${
                              isSel
                                ? 'border-[#1877F2] bg-[#1877F2] text-white'
                                : 'border-[#DADDE1] bg-white text-[#050505] hover:border-[#1877F2]'
                            }`}
                          >
                            {st.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* Star Button: Tambahkan ke Favorit */}
                <button
                  type="button"
                  onClick={handleOpenAddFavorite}
                  className="inline-flex h-8 w-full items-center justify-center gap-1.5 rounded border border-[#F59E0B] bg-[#FFFBEB] px-3 text-xs font-bold text-[#92400E] hover:bg-[#FEF3C7]"
                >
                  <Star className="h-3.5 w-3.5 fill-[#F59E0B] text-[#F59E0B]" />
                  <span>Tambahkan ke Favorit</span>
                </button>
              </div>
            )}

            {/* TAB 3: ★ FAVORIT (PAKAI + EDIT + HAPUS) */}
            {activeTab === 'fav' && (
              <div className="flex-1 space-y-1.5 overflow-y-auto p-3">
                {favorites.length === 0 ? (
                  <p className="py-4 text-center text-xs text-[#65676B]">
                    Belum ada favorit tersimpan.
                  </p>
                ) : (
                  favorites.map((fav) => (
                    <div
                      key={fav.id}
                      className={`flex items-center justify-between gap-2 rounded border px-2.5 py-2 ${
                        editingFavId === fav.id
                          ? 'border-[#F59E0B] bg-[#FFFBEB]'
                          : 'border-[#DADDE1] bg-[#F7F8FA]'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1 truncate text-xs font-bold text-[#050505]">
                          <Star className="h-3 w-3 shrink-0 fill-[#F59E0B] text-[#F59E0B]" />
                          <span className="truncate">{fav.name}</span>
                        </div>
                        <div className="font-mono text-[11px] text-[#65676B]">
                          {describeCameraMotion(fav.motion)}
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            pushModalHistory();
                            setEditingFavId(null);
                            setDraft(cloneCameraMotion(fav.motion));
                            setSelectedKfIdx(0);
                            startPlayback(true);
                          }}
                          className="h-6 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 text-xs font-bold text-[#1877F2] hover:bg-[#1877F2] hover:text-white"
                        >
                          Pakai
                        </button>
                        <button
                          type="button"
                          onClick={() => handleStartEditFavorite(fav)}
                          className="inline-flex h-6 items-center gap-0.5 rounded border border-[#DADDE1] bg-white px-2 text-xs font-semibold text-[#050505] hover:border-[#1877F2]"
                        >
                          <Pencil className="h-2.5 w-2.5" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteFavorite(fav.id)}
                          className="h-6 rounded bg-[#FEE2E2] px-2 text-xs font-bold text-[#DC2626] hover:bg-[#DC2626] hover:text-white"
                        >
                          Hapus
                        </button>
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        {/* COMPACT FOOTER: ✓ Terapkan & Putar STAYS OPEN & PLAYS PREVIEW */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-3.5 py-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => {
                onApplyToSlot(slotRef.sceneId, slotRef.slot.slotId, createGlobalFollowMotion());
                const gm = resolveGlobalCameraMotion(videoSettings);
                setDraft({ ...gm, mode: 'custom' });
                setSelectedKfIdx(0);
                stopPlayback();
              }}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#DC2626] hover:text-white"
            >
              <RotateCcw className="h-3 w-3" />
              <span>Reset Slot</span>
            </button>
            <button
              type="button"
              onClick={() => onCopyMotion(cloneCameraMotion(draft))}
              className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-white px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB]"
            >
              <Copy className="h-3 w-3" />
              <span>Salin</span>
            </button>
            <button
              type="button"
              onClick={() => {
                onApplyToGlobal(cloneCameraMotion(draft));
                flashAppliedAndPlay('✓ Dijadikan Global');
              }}
              className="h-7 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#1877F2] hover:text-white"
            >
              Jadikan Global
            </button>
            <button
              type="button"
              onClick={() => {
                onApplyToScene(slotRef.sceneId, cloneCameraMotion(draft));
                flashAppliedAndPlay(`✓ Diterapkan ke Adegan #${slotRef.sceneIndex + 1}`);
              }}
              className="h-7 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#1877F2] hover:text-white"
            >
              Ke Adegan Ini
            </button>
          </div>

          <button
            type="button"
            onClick={() => {
              onApplyToSlot(slotRef.sceneId, slotRef.slot.slotId, cloneCameraMotion(draft));
              flashAppliedAndPlay('✓ Diterapkan');
            }}
            className="inline-flex h-8 items-center gap-1.5 rounded bg-[#1877F2] px-4 text-xs font-bold text-white hover:bg-[#166FE5]"
          >
            <Check className="h-3.5 w-3.5" />
            <span>Terapkan &amp; Putar</span>
          </button>
        </div>
      </div>
    </div>
  );
}
