import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Equal,
  Film,
  GripVertical,
  Image as ImageIcon,
  Pause,
  Play,
  RotateCcw,
  Square,
  Undo2,
  Volume2,
} from 'lucide-react';
import type { SceneMediaSlot, TimestampRow, VideoSettings } from '../types';
import {
  applyTimelineHandleDrag,
  distributeEvenDurations,
  formatSecondsComma,
  getSceneDurationSummary,
} from '../utils/duration';
import { getGradientCss, resolveVideoDimensions } from '../utils/videoConfig';
import {
  computeSafeCssTransform,
  describeCameraMotion,
  evaluateCameraMotionAt,
  isMotionStatic,
  resolveEffectiveSlotMotion,
} from '../utils/cameraMotion';
import { formatMs } from '../utils/time';

interface CompactPreviewPlayerProps {
  row: TimestampRow;
  sceneIndex: number;
  slots: SceneMediaSlot[];
  hasAudio: boolean;
  videoSettings: VideoSettings;
  activePlaybackKey: string | null;
  isPlaying: boolean;
  playbackMs: number;
  autoPlay?: boolean;
  undoCount?: number;
  onApplySlots?: (nextSlots: SceneMediaSlot[], toastMsg?: string) => void;
  onUndo?: () => void;
  onPlayRange: (startMs: number, endMs: number, key: string) => void;
  onPauseAudio: () => void;
  onStopAudio: () => void;
}

const SLOT_BLOCK_STYLES = [
  { idle: 'bg-[#DBEAFE] text-[#1E3A8A] border-[#93C5FD]', active: 'bg-[#1877F2] text-white border-[#1464CC]' },
  { idle: 'bg-[#E0E7FF] text-[#312E81] border-[#A5B4FC]', active: 'bg-[#1877F2] text-white border-[#1464CC]' },
  { idle: 'bg-[#DCFCE7] text-[#14532D] border-[#86EFAC]', active: 'bg-[#1877F2] text-white border-[#1464CC]' },
  { idle: 'bg-[#FEF3C7] text-[#78350F] border-[#FCD34D]', active: 'bg-[#1877F2] text-white border-[#1464CC]' },
];

export function CompactPreviewPlayer({
  row,
  sceneIndex,
  slots,
  hasAudio,
  videoSettings,
  activePlaybackKey,
  isPlaying,
  playbackMs,
  autoPlay = false,
  undoCount = 0,
  onApplySlots,
  onUndo,
  onPlayRange,
  onPauseAudio,
  onStopAudio,
}: CompactPreviewPlayerProps) {
  const previewKey = `scene_preview_${row.id}`;
  const sceneDurMs = Math.max(100, row.endMs - row.startMs);
  const isThisPlayingAudio = isPlaying && activePlaybackKey === previewKey;

  // Interactive draft slots for real-time drag-to-resize inside Pratinjau Adegan
  const [draftSlots, setDraftSlots] = useState<SceneMediaSlot[]>(() =>
    slots.map((s) => ({ ...s }))
  );
  const [localHistory, setLocalHistory] = useState<SceneMediaSlot[][]>([]);
  const [draggingHandleIdx, setDraggingHandleIdx] = useState<number | null>(null);

  const trackRef = useRef<HTMLDivElement | null>(null);
  const dragSessionRef = useRef<{
    handleIndex: number;
    startX: number;
    trackWidth: number;
    baseSlots: SceneMediaSlot[];
    changed: boolean;
  } | null>(null);

  // Sync draftSlots whenever committed slots change externally (e.g., App Undo / EditMediaModal / Motion)
  const committedSig = useMemo(
    () =>
      slots
        .map((s) => `${s.slotId}:${s.durationMs}:${s.locked ? 1 : 0}:${JSON.stringify(s.motion ?? null)}`)
        .join('|'),
    [slots]
  );

  useEffect(() => {
    setDraftSlots(slots.map((s) => ({ ...s })));
    setLocalHistory([]);
  }, [committedSig, row.id]);

  const hasUnsavedChanges = useMemo(() => {
    if (draftSlots.length !== slots.length) return true;
    return draftSlots.some(
      (s, i) => s.durationMs !== slots[i]?.durationMs || s.locked !== slots[i]?.locked
    );
  }, [draftSlots, slots]);

  // Local fallback timer when VO audio is absent, OR tracks paused offset smoothly
  const [localElapsedMs, setLocalElapsedMs] = useState(0);
  const [localTimerRunning, setLocalTimerRunning] = useState(false);
  const lastTickRef = useRef<number>(0);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const bgVideoRef = useRef<HTMLVideoElement | null>(null);
  const autoPlayedRef = useRef<string | null>(null);

  // Build cumulative slot timeline windows from live draftSlots
  const timeline = useMemo(() => {
    let cursor = 0;
    return draftSlots.map((slot, idx) => {
      const start = cursor;
      const end = cursor + Math.max(100, slot.durationMs);
      cursor = end;
      return { slot, idx, start, end };
    });
  }, [draftSlots]);

  const durSummary = useMemo(
    () => getSceneDurationSummary(draftSlots, sceneDurMs),
    [draftSlots, sceneDurMs]
  );

  // Global pointer listeners while dragging a timeline resize handle
  useEffect(() => {
    if (draggingHandleIdx === null) return;

    const handlePointerMove = (e: PointerEvent) => {
      const session = dragSessionRef.current;
      if (!session || session.trackWidth <= 0) return;
      const dx = e.clientX - session.startX;
      const deltaMs = (dx / session.trackWidth) * sceneDurMs;
      const next = applyTimelineHandleDrag(
        session.baseSlots,
        session.handleIndex,
        deltaMs,
        sceneDurMs
      );
      session.changed = next.some(
        (s, idx) => s.durationMs !== session.baseSlots[idx]?.durationMs
      );
      setDraftSlots(next);
    };

    const handlePointerUp = () => {
      const session = dragSessionRef.current;
      if (session?.changed) {
        setLocalHistory((prev) => [...prev.slice(-19), session.baseSlots]);
      }
      dragSessionRef.current = null;
      setDraggingHandleIdx(null);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
    window.addEventListener('pointercancel', handlePointerUp);
    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
      window.removeEventListener('pointercancel', handlePointerUp);
    };
  }, [draggingHandleIdx, sceneDurMs]);

  const startHandleDrag = (e: React.PointerEvent, handleIndex: number) => {
    e.preventDefault();
    e.stopPropagation();
    const width = trackRef.current?.getBoundingClientRect().width ?? 0;
    if (width <= 0) return;
    dragSessionRef.current = {
      handleIndex,
      startX: e.clientX,
      trackWidth: width,
      baseSlots: draftSlots.map((s) => ({ ...s })),
      changed: false,
    };
    setDraggingHandleIdx(handleIndex);
  };

  const handleEvenDistributeDraft = () => {
    if (draftSlots.length === 0) return;
    setLocalHistory((prev) => [...prev.slice(-19), draftSlots.map((s) => ({ ...s }))]);
    const even = distributeEvenDurations(draftSlots, sceneDurMs, true);
    setDraftSlots(even);
  };

  const handleApplyDraft = () => {
    if (!onApplySlots || !hasUnsavedChanges) return;
    onApplySlots(
      draftSlots.map((s) => ({ ...s })),
      `✓ Durasi timeline Adegan #${sceneIndex + 1} berhasil diterapkan`
    );
    setLocalHistory([]);
  };

  const handleCancelDraft = () => {
    setDraftSlots(slots.map((s) => ({ ...s })));
    setLocalHistory([]);
  };

  const handleUndoTimeline = () => {
    if (localHistory.length > 0) {
      const prev = localHistory[localHistory.length - 1];
      setLocalHistory((h) => h.slice(0, -1));
      setDraftSlots(prev);
      return;
    }
    if (undoCount > 0 && onUndo) {
      onUndo();
    }
  };

  // Derive live elapsed ms inside the scene
  const effectiveElapsedMs = useMemo(() => {
    if (hasAudio && activePlaybackKey === previewKey) {
      return Math.max(0, Math.min(sceneDurMs, playbackMs - row.startMs));
    }
    return Math.max(0, Math.min(sceneDurMs, localElapsedMs));
  }, [hasAudio, activePlaybackKey, previewKey, playbackMs, row.startMs, sceneDurMs, localElapsedMs]);

  const isActivePlaying = hasAudio ? isThisPlayingAudio : localTimerRunning;

  // Keep localElapsedMs synced with audio progress so Pause holds exact visual frame
  useEffect(() => {
    if (hasAudio && activePlaybackKey === previewKey) {
      setLocalElapsedMs(Math.max(0, Math.min(sceneDurMs, playbackMs - row.startMs)));
    }
  }, [hasAudio, activePlaybackKey, previewKey, playbackMs, row.startMs, sceneDurMs]);

  // Trigger AUTOPLAY immediately when requested
  useEffect(() => {
    if (!autoPlay) return;
    const autoKey = `${row.id}_${row.startMs}_${row.endMs}`;
    if (autoPlayedRef.current === autoKey) return;
    autoPlayedRef.current = autoKey;
    setLocalElapsedMs(0);

    if (hasAudio) {
      onPlayRange(row.startMs, row.endMs, previewKey);
    } else {
      lastTickRef.current = performance.now();
      setLocalTimerRunning(true);
    }
  }, [autoPlay, row.id, row.startMs, row.endMs, hasAudio, onPlayRange, previewKey]);

  // Fallback RAF loop only when no VO audio is attached
  useEffect(() => {
    if (hasAudio || !localTimerRunning) return;
    let rafId = 0;
    const step = (now: number) => {
      const dt = Math.max(0, now - lastTickRef.current);
      lastTickRef.current = now;
      setLocalElapsedMs((prev) => {
        const next = prev + dt;
        if (next >= sceneDurMs) {
          setLocalTimerRunning(false);
          return sceneDurMs;
        }
        return next;
      });
      rafId = window.requestAnimationFrame(step);
    };
    lastTickRef.current = performance.now();
    rafId = window.requestAnimationFrame(step);
    return () => window.cancelAnimationFrame(rafId);
  }, [hasAudio, localTimerRunning, sceneDurMs]);

  // Find active media slot for current elapsed time (holds last slot automatically in tail free time)
  const activeEntry = useMemo(() => {
    if (timeline.length === 0) return null;
    for (const entry of timeline) {
      if (effectiveElapsedMs < entry.end) return entry;
    }
    return timeline[timeline.length - 1];
  }, [timeline, effectiveElapsedMs]);

  // Sync MP4 <video> element(s) with muteClipAudioWhenVoActive & shortClipRule (hold_last vs loop)
  useEffect(() => {
    const vid = videoRef.current;
    const bgVid = bgVideoRef.current;
    if (!activeEntry || activeEntry.slot.kind !== 'video') return;

    const slotOffsetSec = Math.max(0, (effectiveElapsedMs - activeEntry.start) / 1000);
    const shouldMuteFg = hasAudio ? videoSettings.muteClipAudioWhenVoActive : false;

    const syncOne = (el: HTMLVideoElement | null, alwaysMute: boolean) => {
      if (!el) return;
      el.muted = alwaysMute || shouldMuteFg;
      if (!el.muted) {
        el.volume = 0.35;
      }

      const nativeDur =
        Number.isFinite(el.duration) && el.duration > 0.1
          ? el.duration
          : (activeEntry.slot.sourceDurationMs ?? 0) / 1000;

      const isHoldingTail =
        videoSettings.shortClipRule === 'hold_last' &&
        nativeDur > 0.1 &&
        slotOffsetSec >= nativeDur - 0.05;

      const targetVideoSec =
        nativeDur > 0.1
          ? videoSettings.shortClipRule === 'loop'
            ? slotOffsetSec % nativeDur
            : Math.min(slotOffsetSec, Math.max(0, nativeDur - 0.04))
          : slotOffsetSec;

      if (Math.abs(el.currentTime - targetVideoSec) > 0.28) {
        try {
          el.currentTime = targetVideoSec;
        } catch {
          // Ignore seek before metadata loaded
        }
      }

      if (isActivePlaying && !isHoldingTail) {
        if (el.paused) {
          el.play().catch(() => {});
        }
      } else if (!el.paused) {
        el.pause();
      }
    };

    syncOne(vid, false);
    syncOne(bgVid, true);
  }, [
    activeEntry,
    effectiveElapsedMs,
    isActivePlaying,
    hasAudio,
    videoSettings.muteClipAudioWhenVoActive,
    videoSettings.shortClipRule,
  ]);

  const handlePlayPause = () => {
    if (hasAudio) {
      if (isThisPlayingAudio) {
        onPauseAudio();
      } else {
        const resumeFrom =
          effectiveElapsedMs >= sceneDurMs - 60 ? row.startMs : row.startMs + effectiveElapsedMs;
        onPlayRange(resumeFrom, row.endMs, previewKey);
      }
    } else {
      if (localTimerRunning) {
        setLocalTimerRunning(false);
      } else {
        if (localElapsedMs >= sceneDurMs - 50) setLocalElapsedMs(0);
        lastTickRef.current = performance.now();
        setLocalTimerRunning(true);
      }
    }
  };

  const handleStop = () => {
    if (hasAudio) {
      onStopAudio();
    }
    setLocalTimerRunning(false);
    setLocalElapsedMs(0);
    if (videoRef.current) {
      videoRef.current.pause();
      try {
        videoRef.current.currentTime = 0;
      } catch {
        // Ignore
      }
    }
  };

  const handleScrub = (nextElapsedMs: number) => {
    const clamped = Math.max(0, Math.min(sceneDurMs, Math.round(nextElapsedMs)));
    setLocalElapsedMs(clamped);
    if (hasAudio && isThisPlayingAudio) {
      onPlayRange(row.startMs + clamped, row.endMs, previewKey);
    }
  };

  const stageDims = useMemo(() => resolveVideoDimensions(videoSettings), [videoSettings]);
  const stageBoxStyle = useMemo(() => {
    const maxW = 620;
    const maxH = 340;
    const ratio = stageDims.width / stageDims.height;
    let w = maxW;
    let h = w / ratio;
    if (h > maxH) {
      h = maxH;
      w = h * ratio;
    }
    return {
      width: `${Math.max(150, Math.round(w))}px`,
      height: `${Math.max(120, Math.round(h))}px`,
    };
  }, [stageDims.width, stageDims.height]);

  const blurPx = Math.round((videoSettings.blurAmount / 100) * 28);
  const focusObjectClass =
    videoSettings.focusPosition === 'left'
      ? 'object-left'
      : videoSettings.focusPosition === 'right'
        ? 'object-right'
        : 'object-center';

  const activeSlotProgress = useMemo(() => {
    if (!activeEntry) return 0;
    const dur = Math.max(100, activeEntry.end - activeEntry.start);
    return Math.max(0, Math.min(1, (effectiveElapsedMs - activeEntry.start) / dur));
  }, [activeEntry, effectiveElapsedMs]);

  const activeEffectiveMotion = useMemo(
    () =>
      activeEntry
        ? resolveEffectiveSlotMotion(activeEntry.slot.motion, videoSettings)
        : null,
    [activeEntry, videoSettings]
  );

  const activeMotionFrame = useMemo(
    () =>
      activeEffectiveMotion
        ? evaluateCameraMotionAt(activeEffectiveMotion, activeSlotProgress)
        : null,
    [activeEffectiveMotion, activeSlotProgress]
  );

  const activeMediaTransform = activeMotionFrame
    ? computeSafeCssTransform(activeMotionFrame, 1)
    : undefined;
  const activeBgBlurScale =
    activeEffectiveMotion?.counterDolly && activeMotionFrame
      ? (1.16 * activeMotionFrame.bgCounterScale).toFixed(4)
      : '1.16';
  const fitBaseScale = videoSettings.fitScalePercent / 100;

  const playheadPct = Math.max(0, Math.min(100, (effectiveElapsedMs / sceneDurMs) * 100));
  const canUndoAny = localHistory.length > 0 || (undoCount > 0 && Boolean(onUndo));

  return (
    <div className="space-y-3">
      {/* Visual Stage synced 100% with active VideoSettings */}
      <div className="flex items-center justify-center rounded-lg border border-[#DADDE1] bg-[#E4E6EB] p-2">
        <div
          style={{
            ...stageBoxStyle,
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
          className="relative overflow-hidden rounded-md border border-black/30"
        >
          {activeEntry && activeEntry.slot.objectUrl ? (
            <>
              {/* Background Blur Layer (Fit + Blur) */}
              {videoSettings.scaleMode === 'fit' && videoSettings.backgroundType === 'blur' && (
                <div
                  className="pointer-events-none absolute inset-0 overflow-hidden bg-black"
                  aria-hidden="true"
                >
                  {activeEntry.slot.kind === 'image' ? (
                    <img
                      key={`bg_${activeEntry.slot.slotId}`}
                      src={activeEntry.slot.objectUrl}
                      alt=""
                      style={{
                        filter: `blur(${blurPx}px)`,
                        opacity: videoSettings.blurOpacity / 100,
                        transform: `scale(${activeBgBlurScale})`,
                      }}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <video
                      key={`bg_${activeEntry.slot.slotId}`}
                      ref={bgVideoRef}
                      src={activeEntry.slot.objectUrl}
                      muted
                      loop={videoSettings.shortClipRule === 'loop'}
                      playsInline
                      preload="auto"
                      style={{
                        filter: `blur(${blurPx}px)`,
                        opacity: videoSettings.blurOpacity / 100,
                        transform: `scale(${activeBgBlurScale})`,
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
                    style={{ transform: `scale(${fitBaseScale})` }}
                    className={`flex max-h-full max-w-full items-center justify-center overflow-hidden ${
                      videoSettings.frameRounded ? 'rounded-xl' : ''
                    } ${videoSettings.frameBorder ? 'ring-2 ring-white/90' : ''}`}
                  >
                    {activeEntry.slot.kind === 'image' ? (
                      <img
                        key={activeEntry.slot.slotId}
                        src={activeEntry.slot.objectUrl}
                        alt={activeEntry.slot.filename}
                        style={{ transform: activeMediaTransform, transformOrigin: 'center center' }}
                        className="block max-h-full max-w-full object-contain will-change-transform"
                      />
                    ) : (
                      <video
                        key={activeEntry.slot.slotId}
                        ref={videoRef}
                        src={activeEntry.slot.objectUrl}
                        muted={hasAudio ? videoSettings.muteClipAudioWhenVoActive : false}
                        loop={videoSettings.shortClipRule === 'loop'}
                        playsInline
                        preload="auto"
                        style={{ transform: activeMediaTransform, transformOrigin: 'center center' }}
                        className="block max-h-full max-w-full object-contain will-change-transform"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="relative z-10 h-full w-full overflow-hidden">
                  {activeEntry.slot.kind === 'image' ? (
                    <img
                      key={activeEntry.slot.slotId}
                      src={activeEntry.slot.objectUrl}
                      alt={activeEntry.slot.filename}
                      style={{ transform: activeMediaTransform, transformOrigin: 'center center' }}
                      className={`h-full w-full object-cover will-change-transform ${focusObjectClass}`}
                    />
                  ) : (
                    <video
                      key={activeEntry.slot.slotId}
                      ref={videoRef}
                      src={activeEntry.slot.objectUrl}
                      muted={hasAudio ? videoSettings.muteClipAudioWhenVoActive : false}
                      loop={videoSettings.shortClipRule === 'loop'}
                      playsInline
                      preload="auto"
                      style={{ transform: activeMediaTransform, transformOrigin: 'center center' }}
                      className={`h-full w-full object-cover will-change-transform ${focusObjectClass}`}
                    />
                  )}
                </div>
              )}
            </>
          ) : (
            <div className="flex h-full w-full flex-col items-center justify-center gap-2 text-[#94A3B8]">
              <ImageIcon className="h-8 w-8" />
              <span className="text-xs font-medium">Belum ada media terpasang pada adegan ini</span>
            </div>
          )}

          {/* Top-left slot indicator */}
          {activeEntry && (
            <div className="absolute left-2 top-2 z-20 flex items-center gap-1.5 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold text-white">
              {activeEntry.slot.kind === 'video' ? (
                <Film className="h-3 w-3 text-[#60A5FA]" />
              ) : (
                <ImageIcon className="h-3 w-3 text-[#4ADE80]" />
              )}
              <span className="tabular-nums">
                Media {activeEntry.idx + 1}/{draftSlots.length}
              </span>
              <span className="max-w-[140px] truncate text-white/80">
                · {activeEntry.slot.filename}
              </span>
            </div>
          )}

          {/* Top-right VO Audio quality tag */}
          <div className="absolute right-2 top-2 z-20 flex items-center gap-1 rounded bg-black/75 px-2 py-1 text-[11px] font-semibold text-white">
            <Volume2 className="h-3 w-3 text-[#4ADE80]" />
            <span>
              {hasAudio
                ? videoSettings.muteClipAudioWhenVoActive
                  ? 'VO Asli (MP4 Mute)'
                  : 'VO + Audio Klip'
                : 'Simulasi Visual'}
            </span>
          </div>

          {/* Bottom-left live Camera Motion HUD (visible when motion is active) */}
          {activeEffectiveMotion && activeMotionFrame && !isMotionStatic(activeEffectiveMotion) && (
            <div className="pointer-events-none absolute bottom-2 left-2 z-20 flex items-center gap-1.5 rounded bg-black/75 px-2 py-0.5 font-mono text-[10px] font-bold text-white tabular-nums">
              <span className="text-[#60A5FA]">{describeCameraMotion(activeEffectiveMotion)}</span>
              <span className="text-amber-300">{activeMotionFrame.zoom.toFixed(1)}%</span>
            </div>
          )}

          {/* Subtitle preview overlay */}
          {videoSettings.showSubtitles && row.text && (
            <div
              className={`pointer-events-none absolute inset-x-4 z-20 flex justify-center ${
                videoSettings.subtitlePosition === 'top'
                  ? 'top-10'
                  : videoSettings.subtitlePosition === 'center'
                    ? 'top-1/2 -translate-y-1/2'
                    : 'bottom-4'
              }`}
            >
              <div className="max-w-[90%] rounded bg-black/75 px-3 py-1.5 text-center text-xs font-semibold leading-snug text-white">
                {row.text}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Playhead Scrubber + Interactive Drag-to-Resize Timeline */}
      <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 space-y-2.5">
        {/* Transport Row */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={handlePlayPause}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
            >
              {isActivePlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
              <span>{isActivePlaying ? 'Pause' : 'Play'}</span>
            </button>

            <button
              type="button"
              onClick={handleStop}
              className="inline-flex h-8 items-center gap-1.5 rounded-md bg-[#FA383E] px-3 text-xs font-bold text-white hover:bg-[#DC2626] whitespace-nowrap"
            >
              <Square className="h-3 w-3" />
              <span>Stop</span>
            </button>
          </div>

          <div className="font-mono text-xs text-[#65676B] tabular-nums">
            <span className="font-bold text-[#050505]">
              {formatSecondsComma(effectiveElapsedMs)} dtk
            </span>
            <span> / {formatSecondsComma(sceneDurMs)} dtk</span>
            <span className="ml-2 text-[#8A8D91]">
              ({formatMs(row.startMs)} – {formatMs(row.endMs)})
            </span>
          </div>
        </div>

        {/* Playhead Range Slider */}
        <div>
          <input
            type="range"
            min={0}
            max={sceneDurMs}
            step={20}
            value={effectiveElapsedMs}
            onChange={(e) => handleScrub(Number(e.target.value))}
            aria-label={`Posisi waktu pratinjau adegan ${sceneIndex + 1}`}
            className="w-full cursor-pointer accent-[#1877F2]"
          />
        </div>

        {/* Interactive Drag-to-Resize Media Timeline Bar */}
        {timeline.length > 0 && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  className={`rounded border px-2 py-0.5 font-mono font-bold tabular-nums ${
                    durSummary.isExact
                      ? 'border-[#86EFAC] bg-[#DCFCE7] text-[#166534]'
                      : durSummary.remainingMs > 2
                        ? 'border-[#F59E0B] bg-[#FEF3C7] text-[#B45309]'
                        : 'border-[#FCA5A5] bg-[#FEE2E2] text-[#DC2626]'
                  }`}
                >
                  Terpakai {formatSecondsComma(durSummary.usedMs)} dtk / Target{' '}
                  {formatSecondsComma(durSummary.targetMs)} dtk
                </span>

                {durSummary.remainingMs > 5 && (
                  <span className="rounded border border-[#F59E0B] bg-[#FFFBEB] px-2 py-0.5 font-mono font-bold text-[#B45309] tabular-nums">
                    Sisa waktu tersedia: +{formatSecondsComma(durSummary.remainingMs)} dtk
                  </span>
                )}
              </div>

              <span className="text-[#65676B]">
                {draftSlots.length === 2
                  ? 'Mode 2 media: tarik garis batas #1 untuk menyeimbangkan #1 ↔ #2'
                  : draftSlots.length > 2
                    ? 'Mode 3+ media: tarik batas kanan hanya mengubah media tsb (media lain tetap diam)'
                    : 'Tarik batas kanan media untuk menyesuaikan durasi'}
              </span>
            </div>

            {/* Proportional Draggable Track */}
            <div
              ref={trackRef}
              className="relative flex h-12 w-full select-none items-stretch overflow-hidden rounded-md border border-[#BCC0C4] bg-[#E4E6EB]"
            >
              {timeline.map((entry) => {
                const widthPct = Math.max(
                  0,
                  Math.min(100, (entry.slot.durationMs / sceneDurMs) * 100)
                );
                const isCur = activeEntry?.slot.slotId === entry.slot.slotId;
                const palette = SLOT_BLOCK_STYLES[entry.idx % SLOT_BLOCK_STYLES.length];
                // Show right drag handle on slot #0 for 2-slot mode, or on EVERY slot for 3+ (or 1-slot) mode
                const showRightHandle =
                  Boolean(onApplySlots) &&
                  (draftSlots.length === 2 ? entry.idx === 0 : true);
                const isDraggingThis = draggingHandleIdx === entry.idx;

                return (
                  <div
                    key={entry.slot.slotId}
                    style={{ width: `${widthPct}%` }}
                    className={`relative flex h-full min-w-[28px] shrink-0 items-center justify-between border-r transition-none ${
                      isCur ? palette.active : palette.idle
                    }`}
                  >
                    <button
                      type="button"
                      onClick={() => handleScrub(entry.start)}
                      title={`Klik untuk lompat ke Media #${entry.idx + 1}: ${entry.slot.filename} (${formatSecondsComma(entry.slot.durationMs)} dtk)`}
                      className="flex h-full min-w-0 flex-1 flex-col items-start justify-center overflow-hidden px-2 text-left"
                    >
                      <span className="truncate font-mono text-[11px] font-bold leading-tight tabular-nums">
                        #{entry.idx + 1} ({(entry.slot.durationMs / 1000).toFixed(2).replace('.', ',')} dtk)
                      </span>
                      <span className="w-full truncate text-[10px] opacity-80 leading-tight">
                        {entry.slot.filename}
                      </span>
                    </button>

                    {/* Tactile Drag-to-Resize Handle */}
                    {showRightHandle && (
                      <div
                        role="slider"
                        tabIndex={0}
                        aria-label={`Ubah durasi Media #${entry.idx + 1}`}
                        aria-valuemin={500}
                        aria-valuemax={sceneDurMs}
                        aria-valuenow={entry.slot.durationMs}
                        onPointerDown={(e) => startHandleDrag(e, entry.idx)}
                        onKeyDown={(e) => {
                          if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
                            e.preventDefault();
                            const stepMs = e.shiftKey ? 250 : 100;
                            const delta = e.key === 'ArrowRight' ? stepMs : -stepMs;
                            setLocalHistory((prev) => [
                              ...prev.slice(-19),
                              draftSlots.map((s) => ({ ...s })),
                            ]);
                            setDraftSlots((cur) =>
                              applyTimelineHandleDrag(cur, entry.idx, delta, sceneDurMs)
                            );
                          }
                        }}
                        title={`Tarik kiri/kanan untuk ubah durasi Media #${entry.idx + 1}`}
                        className={`z-10 flex h-full w-3.5 shrink-0 cursor-ew-resize items-center justify-center border-l touch-none ${
                          isDraggingThis
                            ? 'border-[#0F172A] bg-[#0F172A] text-white'
                            : 'border-[#0F172A]/25 bg-black/15 text-[#050505] hover:bg-[#1877F2] hover:text-white'
                        }`}
                      >
                        <GripVertical className="h-3.5 w-3.5" />
                      </div>
                    )}
                  </div>
                );
              })}

              {/* Visual Free / Remaining Time Block at Right End */}
              {durSummary.remainingMs > 5 && (
                <div
                  style={{
                    width: `${Math.max(0, (durSummary.remainingMs / sceneDurMs) * 100)}%`,
                  }}
                  title={`Sisa waktu tersedia: +${formatSecondsComma(durSummary.remainingMs)} dtk (frame terakhir ditahan otomatis saat render)`}
                  className="flex h-full min-w-[24px] flex-1 items-center justify-center overflow-hidden bg-[#FEF3C7] px-1.5 text-center font-mono text-[10px] font-bold text-[#B45309] border-l border-dashed border-[#D97706]"
                >
                  <span className="truncate">
                    +{formatSecondsComma(durSummary.remainingMs)} dtk
                  </span>
                </div>
              )}

              {/* Live Playhead Vertical Indicator */}
              <div
                style={{ left: `${playheadPct}%` }}
                className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-[#FA383E]"
              />
            </div>

            {/* Per-Slot Live Duration Chips */}
            <div className="flex flex-wrap items-center gap-1.5">
              {draftSlots.map((s, idx) => (
                <span
                  key={s.slotId}
                  className="rounded border border-[#DADDE1] bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#050505] tabular-nums"
                >
                  #{idx + 1}: {formatSecondsComma(s.durationMs)} dtk
                </span>
              ))}
            </div>

            {/* Interactive Timeline Actions: 1-Click Bagi Rata + Terapkan + Batalkan + Undo */}
            {onApplySlots && (
              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] pt-2.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={handleEvenDistributeDraft}
                    className="inline-flex h-8 items-center gap-1 rounded-md border border-[#F59E0B] bg-[#FEF3C7] px-2.5 text-xs font-bold text-[#B45309] hover:bg-[#FDE68A] whitespace-nowrap"
                  >
                    <Equal className="h-3.5 w-3.5" />
                    <span>= Bagi Rata Durasi</span>
                  </button>

                  <button
                    type="button"
                    disabled={!canUndoAny}
                    onClick={handleUndoTimeline}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
                  >
                    <Undo2 className="h-3.5 w-3.5" />
                    <span>Undo</span>
                  </button>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={!hasUnsavedChanges}
                    onClick={handleCancelDraft}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-3 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Batalkan</span>
                  </button>

                  <button
                    type="button"
                    disabled={!hasUnsavedChanges}
                    onClick={handleApplyDraft}
                    className="inline-flex h-8 items-center gap-1 rounded-md bg-[#1877F2] px-3.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap"
                  >
                    <Check className="h-3.5 w-3.5" />
                    <span>Terapkan</span>
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
