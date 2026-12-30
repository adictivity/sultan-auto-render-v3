import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Check,
  Film,
  Image as ImageIcon,
  Maximize2,
  Minimize2,
  RotateCcw,
  SlidersHorizontal,
  Sparkles,
  Undo2,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type {
  CameraMotionConfig,
  VideoAspectRatio,
  VideoBackgroundType,
  VideoFocusPosition,
  VideoGradientDirection,
  VideoResolutionPreset,
  VideoScaleMode,
  VideoSettings,
} from '../types';
import {
  CAMERA_MOTION_PRESETS,
  CAMERA_SPEED_STEPS,
  ZOOM_QUICK_LEVELS,
  computeSafeCssTransform,
  createDefaultGlobalMotion,
  describeCameraMotion,
  evaluateCameraMotionAt,
  formatSpeedFull,
  getMotionMaxZoom,
  isMotionStatic,
  resolveGlobalCameraMotion,
} from '../utils/cameraMotion';
import {
  ASPECT_RATIO_OPTIONS,
  DEFAULT_VIDEO_SETTINGS,
  FPS_PRESETS,
  GRADIENT_DIRECTION_OPTIONS,
  GRADIENT_PRESETS,
  RESOLUTION_OPTIONS,
  SOLID_COLOR_PRESETS,
  clampEvenDimension,
  clampInt,
  getGradientCss,
  normalizeVideoSettings,
  resolveVideoDimensions,
  sanitizeHexColor,
  videoSettingsFingerprint,
} from '../utils/videoConfig';

interface SampleMediaPreview {
  url: string;
  kind: 'image' | 'video';
  filename: string;
}

interface VideoSettingsTabProps {
  settings: VideoSettings;
  sampleMedia: SampleMediaPreview | null;
  staleRenderCountIfChanged: number;
  totalRenderedSceneCount: number;
  onApply: (next: VideoSettings) => void;
  onRequestResetDefault: (onConfirmReset: () => void) => void;
  onBack: () => void;
  onNext: () => void;
}

// Built-in crisp 16:9 simulated landscape scene (works cleanly for both foreground & blur layer)
const BUILTIN_SAMPLE_16_9_DATA_URI =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
      <defs>
        <linearGradient id="sky" x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stop-color="#0F172A"/>
          <stop offset="52%" stop-color="#1D4ED8"/>
          <stop offset="100%" stop-color="#38BDF8"/>
        </linearGradient>
        <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="#FDE047"/>
          <stop offset="100%" stop-color="#F97316"/>
        </linearGradient>
      </defs>
      <rect width="1280" height="720" fill="url(#sky)"/>
      <circle cx="960" cy="210" r="95" fill="url(#sun)"/>
      <path d="M0 540 L260 310 L510 490 L790 260 L1080 460 L1280 350 L1280 720 L0 720 Z" fill="#1E293B"/>
      <path d="M0 595 L320 430 L610 560 L920 390 L1280 545 L1280 720 L0 720 Z" fill="#0F172A"/>
      <rect x="70" y="64" width="350" height="58" rx="10" fill="rgba(15,23,42,0.72)" stroke="rgba(255,255,255,0.28)" stroke-width="2"/>
      <text x="96" y="102" fill="#FFFFFF" font-family="system-ui,sans-serif" font-size="26" font-weight="700">SAMPEL MEDIA 16:9</text>
      <rect x="70" y="142" width="210" height="36" rx="6" fill="#1877F2"/>
      <text x="90" y="166" fill="#FFFFFF" font-family="system-ui,sans-serif" font-size="18" font-weight="700">Subjek Kiri</text>
      <rect x="520" y="325" width="240" height="68" rx="10" fill="rgba(255,255,255,0.92)"/>
      <text x="640" y="368" text-anchor="middle" fill="#0F172A" font-family="system-ui,sans-serif" font-size="24" font-weight="800">AREA TENGAH</text>
      <rect x="980" y="142" width="225" height="36" rx="6" fill="#16A34A"/>
      <text x="1002" y="166" fill="#FFFFFF" font-family="system-ui,sans-serif" font-size="18" font-weight="700">Subjek Kanan</text>
    </svg>`
  );

export function VideoSettingsTab({
  settings,
  sampleMedia,
  staleRenderCountIfChanged,
  totalRenderedSceneCount,
  onApply,
  onRequestResetDefault,
  onBack,
  onNext,
}: VideoSettingsTabProps) {
  const [draft, setDraft] = useState<VideoSettings>(() => normalizeVideoSettings(settings));
  const [undoStack, setUndoStack] = useState<VideoSettings[]>([]);
  const [useProjectSample, setUseProjectSample] = useState<boolean>(Boolean(sampleMedia));
  const [motionPreviewProgress, setMotionPreviewProgress] = useState(0);

  const committedFp = useMemo(() => videoSettingsFingerprint(settings), [settings]);
  const draftFp = useMemo(() => videoSettingsFingerprint(draft), [draft]);
  const isDirty = draftFp !== committedFp;

  const draftGlobalMotion = useMemo(() => resolveGlobalCameraMotion(draft), [draft]);
  const draftGlobalAnimated = useMemo(
    () => !isMotionStatic(draftGlobalMotion),
    [draftGlobalMotion]
  );

  // Keep draft synchronized when external settings reset/load
  useEffect(() => {
    setDraft(normalizeVideoSettings(settings));
    setUndoStack([]);
  }, [committedFp]);

  useEffect(() => {
    if (!sampleMedia) setUseProjectSample(false);
  }, [sampleMedia]);

  // Smooth continuous preview loop for Global Camera Motion (Images & Video)
  useEffect(() => {
    if (!draftGlobalAnimated) {
      setMotionPreviewProgress(0);
      return;
    }
    let raf = 0;
    const start = performance.now();
    const cycleMs = 3600;
    const tick = (now: number) => {
      const elapsed = (now - start) % cycleMs;
      setMotionPreviewProgress(elapsed / cycleMs);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [draftGlobalAnimated]);

  const updateDraft = (patch: Partial<VideoSettings>) => {
    setDraft((prev) => {
      const next = normalizeVideoSettings({ ...prev, ...patch });
      if (videoSettingsFingerprint(next) === videoSettingsFingerprint(prev)) return prev;
      setUndoStack((hist) => [...hist.slice(-24), prev]);
      return next;
    });
  };

  const handleUndo = () => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((hist) => hist.slice(0, -1));
    setDraft(prev);
  };

  const handleCancel = () => {
    setDraft(normalizeVideoSettings(settings));
    setUndoStack([]);
  };

  const handleApply = () => {
    const clean = normalizeVideoSettings(draft);
    onApply(clean);
    setUndoStack([]);
  };

  const handleResetDefault = () => {
    onRequestResetDefault(() => {
      const resetVal = { ...DEFAULT_VIDEO_SETTINGS };
      setDraft(resetVal);
      setUndoStack([]);
      onApply(resetVal);
    });
  };

  const handleNextStep = () => {
    if (isDirty) {
      onApply(normalizeVideoSettings(draft));
      setUndoStack([]);
    }
    onNext();
  };

  const dims = useMemo(() => resolveVideoDimensions(draft), [draft]);

  // Determine preview media source
  const activePreviewKind: 'image' | 'video' =
    useProjectSample && sampleMedia ? sampleMedia.kind : 'image';
  const activePreviewUrl: string =
    useProjectSample && sampleMedia ? sampleMedia.url : BUILTIN_SAMPLE_16_9_DATA_URI;

  // Compute CSS preview stage dimensions cleanly bounded inside a 320×340 viewport box
  const previewFrameStyle = useMemo(() => {
    const maxW = 310;
    const maxH = 340;
    const ratio = dims.width / dims.height;
    let boxW = maxW;
    let boxH = boxW / ratio;
    if (boxH > maxH) {
      boxH = maxH;
      boxW = boxH * ratio;
    }
    return {
      width: `${Math.max(120, Math.round(boxW))}px`,
      height: `${Math.max(96, Math.round(boxH))}px`,
    };
  }, [dims.width, dims.height]);

  const blurPx = Math.round((draft.blurAmount / 100) * 26);
  const focusObjectClass =
    draft.focusPosition === 'left'
      ? 'object-left'
      : draft.focusPosition === 'right'
        ? 'object-right'
        : 'object-center';

  const evaluatedGlobalMotion = useMemo(
    () => evaluateCameraMotionAt(draftGlobalMotion, motionPreviewProgress),
    [draftGlobalMotion, motionPreviewProgress]
  );
  const globalCssTransform = useMemo(
    () => computeSafeCssTransform(evaluatedGlobalMotion),
    [evaluatedGlobalMotion]
  );
  const fitScaleFactor = draft.fitScalePercent / 100;

  const updateGlobalMotion = (nextMotion: CameraMotionConfig) => {
    updateDraft({
      subtleZoom: false,
      globalCameraMotion: nextMotion,
    });
  };

  const showStaleRenderNotice =
    totalRenderedSceneCount > 0 && (isDirty || staleRenderCountIfChanged > 0);

  return (
    <div className="space-y-4">
      {/* Top Action Header Card */}
      <section className="rounded-lg border border-[#DADDE1] bg-white px-4 py-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-sm font-bold text-[#050505]">Langkah 3: Pengaturan Video</h2>
            <span className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 py-0.5 font-mono text-xs font-bold text-[#1877F2] tabular-nums">
              {dims.width} × {dims.height} px · {draft.fps} fps
            </span>
            {isDirty && (
              <span className="rounded border border-[#F59E0B] bg-[#FEF3C7] px-2 py-0.5 text-xs font-bold text-[#B45309]">
                Perubahan belum diterapkan
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={undoStack.length === 0}
              onClick={handleUndo}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              <Undo2 className="h-3.5 w-3.5" />
              <span>Undo</span>
            </button>

            <button
              type="button"
              disabled={!isDirty}
              onClick={handleCancel}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#E4E6EB] px-2.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Batalkan</span>
            </button>

            <button
              type="button"
              onClick={handleResetDefault}
              className="inline-flex h-8 items-center gap-1 rounded-md border border-[#FCA5A5] bg-[#FEE2E2] px-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] whitespace-nowrap"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset Pengaturan Default</span>
            </button>

            <button
              type="button"
              disabled={!isDirty}
              onClick={handleApply}
              className="inline-flex h-8 items-center gap-1 rounded-md bg-[#1877F2] px-3.5 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
            >
              <Check className="h-3.5 w-3.5" />
              <span>Terapkan</span>
            </button>
          </div>
        </div>

        {/* Notice when Stage 2 rendered clips exist and settings changed */}
        {showStaleRenderNotice && (
          <div className="mt-2.5 flex items-start gap-2 rounded-md border border-[#F59E0B] bg-[#FFFBEB] px-3 py-2 text-xs text-[#92400E]">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
            <span>
              <strong>Info Render Satuan Tahap 2:</strong> Sudah ada {totalRenderedSceneCount}{' '}
              adegan yang pernah dirender dengan pengaturan sebelumnya. Setelah menerapkan perubahan
              ini, silakan klik <strong>Render Video</strong> ulang pada adegan di Langkah 2 agar
              hasil MP4 mengikuti pengaturan video terbaru.
            </span>
          </div>
        )}
      </section>

      {/* Main 2-Column Layout: Left Controls + Right Sticky Real-Time Mini Visual Preview */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_360px] lg:items-start">
        {/* LEFT COLUMN: Structured Settings Cards */}
        <div className="space-y-3">
          {/* CARD 1: Rasio Aspek, Resolusi & FPS */}
          <section className="rounded-lg border border-[#DADDE1] bg-white p-4 space-y-4">
            <div className="flex items-center justify-between border-b border-[#DADDE1] pb-2">
              <div className="flex items-center gap-1.5 text-xs font-bold uppercase tracking-wide text-[#050505]">
                <SlidersHorizontal className="h-3.5 w-3.5 text-[#1877F2]" />
                <span>1. Rasio Aspek, Resolusi & Frame Rate</span>
              </div>
              <span className="font-mono text-xs font-bold text-[#1877F2] tabular-nums">
                Output Aktual: {dims.width} × {dims.height} px
              </span>
            </div>

            {/* Aspect Ratio Selector */}
            <div>
              <label className="block text-xs font-bold text-[#050505]">Rasio Aspek</label>
              <div className="mt-1.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {ASPECT_RATIO_OPTIONS.map((opt) => {
                  const active = draft.aspectRatio === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => updateDraft({ aspectRatio: opt.value as VideoAspectRatio })}
                      className={`flex flex-col items-start rounded-md border px-2.5 py-1.5 text-left ${
                        active
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                      }`}
                    >
                      <span className="font-mono text-xs font-bold">{opt.label}</span>
                      <span
                        className={`text-[10px] leading-tight ${
                          active ? 'text-white/90' : 'text-[#65676B]'
                        }`}
                      >
                        {opt.hint}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Custom Width & Height Inputs (even-rounded 128-4096) */}
              {draft.aspectRatio === 'custom' && (
                <div className="mt-2.5 grid grid-cols-1 gap-2 rounded-md border border-[#BFD7F5] bg-[#F0F7FF] p-3 sm:grid-cols-2">
                  <div>
                    <label className="block text-[11px] font-bold text-[#050505]">
                      Lebar Custom (px, genap 128–4096)
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={4096}
                      step={2}
                      value={draft.customWidth}
                      onChange={(e) =>
                        updateDraft({ customWidth: Number(e.target.value) || 1920 })
                      }
                      onBlur={(e) =>
                        updateDraft({
                          customWidth: clampEvenDimension(e.target.value, 1920),
                        })
                      }
                      className="mt-1 h-8 w-full rounded-md border border-[#DADDE1] bg-white px-2.5 font-mono text-xs font-semibold text-[#050505] tabular-nums focus:border-[#1877F2] focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-[#050505]">
                      Tinggi Custom (px, genap 128–4096)
                    </label>
                    <input
                      type="number"
                      min={128}
                      max={4096}
                      step={2}
                      value={draft.customHeight}
                      onChange={(e) =>
                        updateDraft({ customHeight: Number(e.target.value) || 1080 })
                      }
                      onBlur={(e) =>
                        updateDraft({
                          customHeight: clampEvenDimension(e.target.value, 1080),
                        })
                      }
                      className="mt-1 h-8 w-full rounded-md border border-[#DADDE1] bg-white px-2.5 font-mono text-xs font-semibold text-[#050505] tabular-nums focus:border-[#1877F2] focus:outline-none"
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Resolution + FPS */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#050505]">Resolusi Output</span>
                  <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                    {dims.width}×{dims.height}
                  </span>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-1.5">
                  {RESOLUTION_OPTIONS.map((resOpt) => {
                    const active = draft.resolution === resOpt.value;
                    const disabled = draft.aspectRatio === 'custom';
                    return (
                      <button
                        key={resOpt.value}
                        type="button"
                        disabled={disabled}
                        onClick={() =>
                          updateDraft({ resolution: resOpt.value as VideoResolutionPreset })
                        }
                        className={`h-8 rounded-md border px-2.5 text-xs font-bold disabled:opacity-40 ${
                          active && !disabled
                            ? 'border-[#1877F2] bg-[#1877F2] text-white'
                            : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                        }`}
                      >
                        {resOpt.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#050505]">Frame Rate (FPS)</span>
                  <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                    24 – 60 fps (CFR)
                  </span>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                  {FPS_PRESETS.map((fpsVal) => {
                    const active = draft.fps === fpsVal;
                    return (
                      <button
                        key={fpsVal}
                        type="button"
                        onClick={() => updateDraft({ fps: fpsVal })}
                        className={`h-8 rounded-md border px-2.5 font-mono text-xs font-bold tabular-nums ${
                          active
                            ? 'border-[#1877F2] bg-[#1877F2] text-white'
                            : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                        }`}
                      >
                        {fpsVal}
                      </button>
                    );
                  })}
                  <div className="flex items-center gap-1">
                    <input
                      type="number"
                      min={24}
                      max={60}
                      step={1}
                      aria-label="FPS manual (24-60)"
                      value={draft.fps}
                      onChange={(e) =>
                        updateDraft({ fps: clampInt(e.target.value, 24, 60, 30) })
                      }
                      className="h-8 w-16 rounded-md border border-[#DADDE1] bg-white px-2 font-mono text-xs font-bold text-[#050505] tabular-nums focus:border-[#1877F2] focus:outline-none"
                    />
                    <span className="text-[11px] font-semibold text-[#65676B]">fps</span>
                  </div>
                </div>
              </div>
            </div>
          </section>

          {/* CARD 2: Mode Skala & Gaya Latar Belakang */}
          <section className="rounded-lg border border-[#DADDE1] bg-white p-4 space-y-4">
            <div className="border-b border-[#DADDE1] pb-2 text-xs font-bold uppercase tracking-wide text-[#050505]">
              2. Mode Skala Media & Gaya Latar Belakang
            </div>

            {/* Scale Mode: Fit vs Fill */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              {(
                [
                  {
                    value: 'fit',
                    title: 'Muat Utuh (Fit)',
                    desc: 'Seluruh gambar/video tampil penuh tanpa terpotong — ideal untuk 16:9 di bingkai 9:16.',
                    icon: Minimize2,
                  },
                  {
                    value: 'fill',
                    title: 'Isi Layar (Fill / Crop)',
                    desc: 'Memenuhi seluruh bingkai tanpa sisa latar dengan kontrol fokus posisi crop.',
                    icon: Maximize2,
                  },
                ] as const
              ).map((item) => {
                const Icon = item.icon;
                const active = draft.scaleMode === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => updateDraft({ scaleMode: item.value as VideoScaleMode })}
                    className={`flex items-start gap-2.5 rounded-md border p-3 text-left ${
                      active
                        ? 'border-[#1877F2] bg-[#E7F3FF]'
                        : 'border-[#DADDE1] bg-white hover:bg-[#F7F8FA]'
                    }`}
                  >
                    <span
                      className={`mt-0.5 inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${
                        active ? 'bg-[#1877F2] text-white' : 'bg-[#E4E6EB] text-[#050505]'
                      }`}
                    >
                      <Icon className="h-4 w-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="text-xs font-bold text-[#050505]">{item.title}</div>
                      <p className="mt-0.5 text-[11px] leading-snug text-[#65676B]">{item.desc}</p>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Conditional control: fitScalePercent (Fit) OR focusPosition (Fill) */}
            {draft.scaleMode === 'fit' ? (
              <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
                <div className="flex items-center justify-between text-xs font-bold text-[#050505]">
                  <label htmlFor="fit-scale-slider">Skala Media Utama (Mode Muat Utuh)</label>
                  <span className="font-mono text-[#1877F2] tabular-nums">
                    {draft.fitScalePercent}%
                  </span>
                </div>
                <input
                  id="fit-scale-slider"
                  type="range"
                  min={85}
                  max={140}
                  step={1}
                  value={draft.fitScalePercent}
                  onChange={(e) => updateDraft({ fitScalePercent: Number(e.target.value) })}
                  className="mt-2 w-full cursor-pointer accent-[#1877F2]"
                />
                <div className="mt-1 flex items-center justify-between text-[10px] text-[#65676B]">
                  <span>85% (Beri Margin Kartu)</span>
                  <button
                    type="button"
                    onClick={() => updateDraft({ fitScalePercent: 100 })}
                    className="font-bold text-[#1877F2] hover:underline"
                  >
                    100% (Pas Default)
                  </button>
                  <span>140% (Perbesar)</span>
                </div>
              </div>
            ) : (
              <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
                <div className="text-xs font-bold text-[#050505]">
                  Posisi Fokus Crop (Mode Isi Layar)
                </div>
                <div className="mt-2 grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { value: 'left', label: 'Fokus Kiri' },
                      { value: 'center', label: 'Fokus Tengah' },
                      { value: 'right', label: 'Fokus Kanan' },
                    ] as const
                  ).map((pos) => (
                    <button
                      key={pos.value}
                      type="button"
                      onClick={() =>
                        updateDraft({ focusPosition: pos.value as VideoFocusPosition })
                      }
                      className={`h-8 rounded-md border text-xs font-bold ${
                        draft.focusPosition === pos.value
                          ? 'border-[#1877F2] bg-[#1877F2] text-white'
                          : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                      }`}
                    >
                      {pos.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Background Style Selector */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#050505]">Gaya Latar Belakang</span>
                {draft.scaleMode === 'fill' && (
                  <span className="text-[11px] text-[#65676B]">
                    Latar belakang tampil saat menggunakan mode Muat Utuh (Fit)
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                {(
                  [
                    { value: 'blur', label: 'Latar Blur' },
                    { value: 'black', label: 'Hitam Pekat' },
                    { value: 'solid', label: 'Warna Solid' },
                    { value: 'gradient', label: 'Gradien' },
                  ] as const
                ).map((bg) => (
                  <button
                    key={bg.value}
                    type="button"
                    onClick={() => updateDraft({ backgroundType: bg.value as VideoBackgroundType })}
                    className={`h-8 rounded-md border text-xs font-bold ${
                      draft.backgroundType === bg.value
                        ? 'border-[#1877F2] bg-[#1877F2] text-white'
                        : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                    }`}
                  >
                    {bg.label}
                  </button>
                ))}
              </div>

              {/* Blur Controls */}
              {draft.backgroundType === 'blur' && (
                <div className="grid grid-cols-1 gap-3 rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 sm:grid-cols-2">
                  <div>
                    <div className="flex items-center justify-between text-xs font-bold text-[#050505]">
                      <label htmlFor="blur-amount-slider">Ketebalan Blur</label>
                      <span className="font-mono text-[#1877F2] tabular-nums">
                        {draft.blurAmount}%
                      </span>
                    </div>
                    <input
                      id="blur-amount-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={draft.blurAmount}
                      onChange={(e) => updateDraft({ blurAmount: Number(e.target.value) })}
                      className="mt-1.5 w-full cursor-pointer accent-[#1877F2]"
                    />
                  </div>

                  <div>
                    <div className="flex items-center justify-between text-xs font-bold text-[#050505]">
                      <label htmlFor="blur-opacity-slider">Opacity Latar Blur</label>
                      <span className="font-mono text-[#1877F2] tabular-nums">
                        {draft.blurOpacity}%
                      </span>
                    </div>
                    <input
                      id="blur-opacity-slider"
                      type="range"
                      min={0}
                      max={100}
                      step={1}
                      value={draft.blurOpacity}
                      onChange={(e) => updateDraft({ blurOpacity: Number(e.target.value) })}
                      className="mt-1.5 w-full cursor-pointer accent-[#1877F2]"
                    />
                    <div className="mt-0.5 text-[10px] text-[#65676B]">
                      Tip: 40–55% membuat latar redup agar media utama tetap menonjol.
                    </div>
                  </div>
                </div>
              )}

              {/* Solid Color Controls */}
              {draft.backgroundType === 'solid' && (
                <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="inline-flex items-center gap-2 text-xs font-bold text-[#050505]">
                      <span>Pilih Warna:</span>
                      <input
                        type="color"
                        value={draft.backgroundColor}
                        onChange={(e) =>
                          updateDraft({
                            backgroundColor: sanitizeHexColor(e.target.value, '#111827'),
                          })
                        }
                        className="h-8 w-10 cursor-pointer rounded border border-[#DADDE1] bg-white p-0.5"
                      />
                    </label>
                    <input
                      type="text"
                      value={draft.backgroundColor}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        if (/^#?[0-9A-Fa-f]{6}$/.test(val)) {
                          updateDraft({ backgroundColor: sanitizeHexColor(val, '#111827') });
                        }
                      }}
                      maxLength={7}
                      aria-label="Kode hex warna solid"
                      className="h-8 w-24 rounded-md border border-[#DADDE1] bg-white px-2 font-mono text-xs font-bold uppercase text-[#050505] focus:border-[#1877F2] focus:outline-none"
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {SOLID_COLOR_PRESETS.map((preset) => (
                      <button
                        key={preset.hex}
                        type="button"
                        onClick={() => updateDraft({ backgroundColor: preset.hex })}
                        className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-semibold ${
                          draft.backgroundColor === preset.hex
                            ? 'border-[#1877F2] bg-[#E7F3FF] text-[#1877F2]'
                            : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                        }`}
                      >
                        <span
                          className="h-3.5 w-3.5 rounded-sm border border-black/20"
                          style={{ backgroundColor: preset.hex }}
                        />
                        <span>{preset.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {/* Gradient Controls */}
              {draft.backgroundType === 'gradient' && (
                <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[#050505]">
                      <span>Warna 1:</span>
                      <input
                        type="color"
                        value={draft.gradientStart}
                        onChange={(e) =>
                          updateDraft({
                            gradientStart: sanitizeHexColor(e.target.value, '#0F172A'),
                          })
                        }
                        className="h-8 w-10 cursor-pointer rounded border border-[#DADDE1] bg-white p-0.5"
                      />
                      <span className="font-mono text-[11px] text-[#65676B]">
                        {draft.gradientStart}
                      </span>
                    </label>

                    <label className="inline-flex items-center gap-1.5 text-xs font-bold text-[#050505]">
                      <span>Warna 2:</span>
                      <input
                        type="color"
                        value={draft.gradientEnd}
                        onChange={(e) =>
                          updateDraft({
                            gradientEnd: sanitizeHexColor(e.target.value, '#1877F2'),
                          })
                        }
                        className="h-8 w-10 cursor-pointer rounded border border-[#DADDE1] bg-white p-0.5"
                      />
                      <span className="font-mono text-[11px] text-[#65676B]">
                        {draft.gradientEnd}
                      </span>
                    </label>
                  </div>

                  {/* Gradient Direction */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {GRADIENT_DIRECTION_OPTIONS.map((dir) => (
                      <button
                        key={dir.value}
                        type="button"
                        onClick={() =>
                          updateDraft({ gradientDirection: dir.value as VideoGradientDirection })
                        }
                        className={`h-7 rounded-md border px-2.5 text-[11px] font-bold ${
                          draft.gradientDirection === dir.value
                            ? 'border-[#1877F2] bg-[#1877F2] text-white'
                            : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                        }`}
                      >
                        {dir.label}
                      </button>
                    ))}
                  </div>

                  {/* Gradient Presets */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {GRADIENT_PRESETS.map((gp) => {
                      const active =
                        draft.gradientStart === gp.start && draft.gradientEnd === gp.end;
                      return (
                        <button
                          key={gp.label}
                          type="button"
                          onClick={() =>
                            updateDraft({
                              gradientStart: gp.start,
                              gradientEnd: gp.end,
                              gradientDirection: gp.direction,
                            })
                          }
                          className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2 text-[11px] font-semibold ${
                            active
                              ? 'border-[#1877F2] bg-[#E7F3FF] text-[#1877F2]'
                              : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                          }`}
                        >
                          <span
                            className="h-3.5 w-5 rounded-sm border border-black/15"
                            style={{
                              background: `linear-gradient(to right, ${gp.start}, ${gp.end})`,
                            }}
                          />
                          <span>{gp.label}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
          </section>

          {/* CARD 3: Efek Tambahan, Aturan Klip MP4 Pendek & Audio */}
          <section className="rounded-lg border border-[#DADDE1] bg-white p-4 space-y-4">
            <div className="flex items-center gap-1.5 border-b border-[#DADDE1] pb-2 text-xs font-bold uppercase tracking-wide text-[#050505]">
              <Sparkles className="h-3.5 w-3.5 text-[#1877F2]" />
              <span>3. Efek Bingkai, Klip MP4 Pendek & Audio</span>
            </div>

            {/* Frame & Zoom Checkboxes */}
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs cursor-pointer ${
                  draft.scaleMode !== 'fit'
                    ? 'border-[#DADDE1] bg-[#F7F8FA] opacity-55'
                    : draft.frameRounded
                      ? 'border-[#1877F2] bg-[#E7F3FF]'
                      : 'border-[#DADDE1] bg-white hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={draft.scaleMode !== 'fit'}
                  checked={draft.frameRounded}
                  onChange={(e) => updateDraft({ frameRounded: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-[#1877F2]"
                />
                <div>
                  <div className="font-bold text-[#050505]">Sudut Membulat</div>
                  <div className="text-[11px] text-[#65676B]">Rounded rapi (Mode Fit)</div>
                </div>
              </label>

              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs cursor-pointer ${
                  draft.scaleMode !== 'fit'
                    ? 'border-[#DADDE1] bg-[#F7F8FA] opacity-55'
                    : draft.frameBorder
                      ? 'border-[#1877F2] bg-[#E7F3FF]'
                      : 'border-[#DADDE1] bg-white hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="checkbox"
                  disabled={draft.scaleMode !== 'fit'}
                  checked={draft.frameBorder}
                  onChange={(e) => updateDraft({ frameBorder: e.target.checked })}
                  className="mt-0.5 h-4 w-4 accent-[#1877F2]"
                />
                <div>
                  <div className="font-bold text-[#050505]">Garis Tepi Halus</div>
                  <div className="text-[11px] text-[#65676B]">Bingkai tipis putih (Fit)</div>
                </div>
              </label>

              <label
                className={`flex items-start gap-2 rounded-md border p-2.5 text-xs cursor-pointer ${
                  draftGlobalAnimated
                    ? 'border-[#1877F2] bg-[#E7F3FF]'
                    : 'border-[#DADDE1] bg-white hover:bg-[#F7F8FA]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={draftGlobalAnimated}
                  onChange={(e) => {
                    if (e.target.checked) {
                      const zoomPreset = CAMERA_MOTION_PRESETS.find((p) => p.id === 'zoom_in');
                      updateGlobalMotion(
                        zoomPreset ? zoomPreset.build(105, 1.0) : createDefaultGlobalMotion()
                      );
                    } else {
                      updateGlobalMotion(createDefaultGlobalMotion());
                    }
                  }}
                  className="mt-0.5 h-4 w-4 accent-[#1877F2]"
                />
                <div>
                  <div className="font-bold text-[#050505]">Gerak Kamera Global</div>
                  <div className="text-[11px] text-[#65676B]">
                    {draftGlobalAnimated
                      ? describeCameraMotion(draftGlobalMotion)
                      : 'Default: Diam / Statis (100%)'}
                  </div>
                </div>
              </label>
            </div>

            {/* v3 Global Camera Motion Compact Controls (Synced with Step 2) */}
            <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-bold text-[#050505]">
                  Pola Gerak Kamera Global (Gambar & Video)
                </span>
                <span className="rounded border border-[#BFD7F5] bg-white px-2 py-0.5 font-mono text-[11px] font-bold text-[#1877F2]">
                  {describeCameraMotion(draftGlobalMotion)}
                </span>
              </div>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                <div>
                  <label className="block text-[11px] font-bold text-[#050505]">Pola Default</label>
                  <select
                    value={draftGlobalMotion.presetId}
                    onChange={(e) => {
                      const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === e.target.value);
                      if (!preset || preset.id === 'global') return;
                      const currentMaxZ = getMotionMaxZoom(draftGlobalMotion);
                      const z = preset.id === 'static' ? 100 : currentMaxZ;
                      updateGlobalMotion(preset.build(z, draftGlobalMotion.speed || 1));
                    }}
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
                      {draftGlobalMotion.presetId === 'static'
                        ? '100%'
                        : `${getMotionMaxZoom(draftGlobalMotion)}%`}
                    </span>
                  </div>
                  <input
                    type="range"
                    min={100}
                    max={200}
                    step={1}
                    disabled={draftGlobalMotion.presetId === 'static'}
                    value={
                      draftGlobalMotion.presetId === 'static'
                        ? 100
                        : getMotionMaxZoom(draftGlobalMotion)
                    }
                    onChange={(e) => {
                      const val = Number(e.target.value);
                      const preset = CAMERA_MOTION_PRESETS.find(
                        (p) => p.id === draftGlobalMotion.presetId
                      );
                      if (preset && preset.id !== 'static' && preset.id !== 'global') {
                        updateGlobalMotion(preset.build(val, draftGlobalMotion.speed || 1));
                      }
                    }}
                    className="mt-1.5 w-full accent-[#1877F2] disabled:opacity-40"
                  />
                  <div className="mt-1 flex flex-wrap gap-1">
                    {ZOOM_QUICK_LEVELS.map((z) => (
                      <button
                        key={z}
                        type="button"
                        disabled={draftGlobalMotion.presetId === 'static'}
                        onClick={() => {
                          const preset = CAMERA_MOTION_PRESETS.find(
                            (p) => p.id === draftGlobalMotion.presetId
                          );
                          if (preset && preset.id !== 'static' && preset.id !== 'global') {
                            updateGlobalMotion(preset.build(z, draftGlobalMotion.speed || 1));
                          }
                        }}
                        className={`h-5 rounded border px-1.5 font-mono text-[10px] font-bold tabular-nums disabled:opacity-40 ${
                          getMotionMaxZoom(draftGlobalMotion) === z &&
                          draftGlobalMotion.presetId !== 'static'
                            ? 'border-[#1877F2] bg-[#1877F2] text-white'
                            : 'border-[#DADDE1] bg-white text-[#65676B] hover:text-[#050505]'
                        }`}
                      >
                        {z}%
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-1 pt-0.5">
                <span className="mr-1 text-[11px] font-bold text-[#050505] whitespace-nowrap">
                  Speed ({formatSpeedFull(draftGlobalMotion.speed || 1)}):
                </span>
                {CAMERA_SPEED_STEPS.map((step) => {
                  const active = Math.abs((draftGlobalMotion.speed || 1) - step.value) < 0.01;
                  return (
                    <button
                      key={step.value}
                      type="button"
                      disabled={draftGlobalMotion.presetId === 'static'}
                      onClick={() =>
                        updateGlobalMotion({
                          ...draftGlobalMotion,
                          speed: step.value,
                        })
                      }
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
            </div>

            {/* Short MP4 Clip Rule + Mute Clip Audio Checklist */}
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
              <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3">
                <div className="text-xs font-bold text-[#050505]">
                  Aturan Klip MP4 Pendek (&lt; Durasi Slot)
                </div>
                <div className="mt-2 grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    onClick={() => updateDraft({ shortClipRule: 'hold_last' })}
                    className={`h-8 rounded-md border text-xs font-bold ${
                      draft.shortClipRule === 'hold_last'
                        ? 'border-[#1877F2] bg-[#1877F2] text-white'
                        : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                    }`}
                  >
                    Tahan Frame Terakhir
                  </button>
                  <button
                    type="button"
                    onClick={() => updateDraft({ shortClipRule: 'loop' })}
                    className={`h-8 rounded-md border text-xs font-bold ${
                      draft.shortClipRule === 'loop'
                        ? 'border-[#1877F2] bg-[#1877F2] text-white'
                        : 'border-[#DADDE1] bg-white text-[#050505] hover:bg-[#F0F2F5]'
                    }`}
                  >
                    Ulangi Klip (Loop)
                  </button>
                </div>
              </div>

              <label
                className={`flex items-start gap-2.5 rounded-md border p-3 text-xs cursor-pointer ${
                  draft.muteClipAudioWhenVoActive
                    ? 'border-[#86EFAC] bg-[#F0FDF4]'
                    : 'border-[#F59E0B] bg-[#FFFBEB]'
                }`}
              >
                <input
                  type="checkbox"
                  checked={draft.muteClipAudioWhenVoActive}
                  onChange={(e) =>
                    updateDraft({ muteClipAudioWhenVoActive: e.target.checked })
                  }
                  className="mt-0.5 h-4 w-4 accent-[#16A34A]"
                />
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 font-bold text-[#050505]">
                    {draft.muteClipAudioWhenVoActive ? (
                      <VolumeX className="h-3.5 w-3.5 text-[#16A34A]" />
                    ) : (
                      <Volume2 className="h-3.5 w-3.5 text-[#D97706]" />
                    )}
                    <span>Bisukan Audio MP4 Saat VO Aktif</span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-[#65676B]">
                    {draft.muteClipAudioWhenVoActive
                      ? 'Audio VO dipetakan langsung 100% unity gain (0 dB, AAC 256k, tanpa amix).'
                      : 'Audio klip video ikut di-mix bersama VO memakai amix normalize=0 (volume VO tetap penuh).'}
                  </p>
                </div>
              </label>
            </div>
          </section>
        </div>

        {/* RIGHT COLUMN: Sticky Real-Time Mini Visual Preview Box */}
        <aside className="rounded-lg border border-[#DADDE1] bg-white p-4 lg:sticky lg:top-[64px]">
          <div className="flex items-center justify-between gap-2 border-b border-[#DADDE1] pb-2">
            <span className="text-xs font-bold uppercase tracking-wide text-[#050505]">
              Pratinjau Visual Real-Time
            </span>
            {sampleMedia && (
              <button
                type="button"
                onClick={() => setUseProjectSample((v) => !v)}
                className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2 py-0.5 text-[11px] font-bold text-[#1877F2] hover:bg-[#DBE7F2]"
              >
                {useProjectSample ? 'Pakai Simulasi 16:9' : 'Pakai Media Proyek'}
              </button>
            )}
          </div>

          {/* Centered Preview Frame */}
          <div className="mt-3 flex min-h-[240px] items-center justify-center rounded-md border border-[#DADDE1] bg-[#E4E6EB] p-3">
            <div
              style={{
                ...previewFrameStyle,
                backgroundColor:
                  draft.scaleMode === 'fit'
                    ? draft.backgroundType === 'solid'
                      ? draft.backgroundColor
                      : '#000000'
                    : '#000000',
                backgroundImage:
                  draft.scaleMode === 'fit' && draft.backgroundType === 'gradient'
                    ? getGradientCss(draft)
                    : undefined,
              }}
              className="relative overflow-hidden border border-black/30"
            >
              {/* Layer 1: Blurred Background (Fit + Blur mode) */}
              {draft.scaleMode === 'fit' && draft.backgroundType === 'blur' && (
                <div
                  className="pointer-events-none absolute inset-0 overflow-hidden bg-black"
                  aria-hidden="true"
                >
                  {activePreviewKind === 'video' ? (
                    <video
                      src={activePreviewUrl}
                      muted
                      loop
                      autoPlay
                      playsInline
                      style={{
                        filter: `blur(${blurPx}px)`,
                        opacity: draft.blurOpacity / 100,
                        transform: 'scale(1.16)',
                      }}
                      className="h-full w-full object-cover"
                    />
                  ) : (
                    <img
                      src={activePreviewUrl}
                      alt=""
                      style={{
                        filter: `blur(${blurPx}px)`,
                        opacity: draft.blurOpacity / 100,
                        transform: 'scale(1.16)',
                      }}
                      className="h-full w-full object-cover"
                    />
                  )}
                </div>
              )}

              {/* Layer 2: Foreground Media */}
              {draft.scaleMode === 'fit' ? (
                <div className="relative z-10 flex h-full w-full items-center justify-center overflow-hidden">
                  <div
                    style={{
                      transform: `scale(${fitScaleFactor})`,
                    }}
                    className={`flex max-h-full max-w-full items-center justify-center overflow-hidden ${
                      draft.frameRounded ? 'rounded-lg' : ''
                    } ${draft.frameBorder ? 'ring-2 ring-white/90' : ''}`}
                  >
                    {activePreviewKind === 'video' ? (
                      <video
                        src={activePreviewUrl}
                        muted
                        loop
                        autoPlay
                        playsInline
                        style={
                          draftGlobalAnimated
                            ? { transform: globalCssTransform, transformOrigin: 'center center' }
                            : undefined
                        }
                        className="block max-h-full max-w-full object-contain"
                      />
                    ) : (
                      <img
                        src={activePreviewUrl}
                        alt="Pratinjau komposisi video"
                        style={
                          draftGlobalAnimated
                            ? { transform: globalCssTransform, transformOrigin: 'center center' }
                            : undefined
                        }
                        className="block max-h-full max-w-full object-contain"
                      />
                    )}
                  </div>
                </div>
              ) : (
                <div className="relative z-10 h-full w-full overflow-hidden">
                  {activePreviewKind === 'video' ? (
                    <video
                      src={activePreviewUrl}
                      muted
                      loop
                      autoPlay
                      playsInline
                      style={
                        draftGlobalAnimated
                          ? { transform: globalCssTransform, transformOrigin: 'center center' }
                          : undefined
                      }
                      className={`h-full w-full object-cover ${focusObjectClass}`}
                    />
                  ) : (
                    <img
                      src={activePreviewUrl}
                      alt="Pratinjau komposisi video"
                      style={
                        draftGlobalAnimated
                          ? { transform: globalCssTransform, transformOrigin: 'center center' }
                          : undefined
                      }
                      className={`h-full w-full object-cover ${focusObjectClass}`}
                    />
                  )}
                </div>
              )}

              {/* Corner Dimension Tag */}
              <div className="pointer-events-none absolute left-1.5 top-1.5 z-20 rounded bg-black/75 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white tabular-nums">
                {draft.aspectRatio === 'custom' ? 'CUSTOM' : draft.aspectRatio} · {dims.width}×
                {dims.height}
              </div>
            </div>
          </div>

          {/* Live Composition Specs Summary */}
          <div className="mt-3 space-y-1.5 rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-2.5 text-[11px] text-[#050505]">
            <div className="flex items-center justify-between">
              <span className="text-[#65676B]">Sumber Sampel:</span>
              <span className="flex max-w-[190px] items-center gap-1 truncate font-semibold">
                {activePreviewKind === 'video' ? (
                  <Film className="h-3 w-3 shrink-0 text-[#1877F2]" />
                ) : (
                  <ImageIcon className="h-3 w-3 shrink-0 text-[#16A34A]" />
                )}
                <span className="truncate">
                  {useProjectSample && sampleMedia ? sampleMedia.filename : 'Simulasi 16:9 Bawaan'}
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#65676B]">Skala:</span>
              <span className="font-semibold">
                {draft.scaleMode === 'fit'
                  ? `Muat Utuh (${draft.fitScalePercent}%)`
                  : `Isi Layar (Fokus ${
                      draft.focusPosition === 'left'
                        ? 'Kiri'
                        : draft.focusPosition === 'right'
                          ? 'Kanan'
                          : 'Tengah'
                    })`}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#65676B]">Latar:</span>
              <span className="font-semibold">
                {draft.scaleMode === 'fill'
                  ? 'Penuh (Crop)'
                  : draft.backgroundType === 'blur'
                    ? `Blur ${draft.blurAmount}% · Opacity ${draft.blurOpacity}%`
                    : draft.backgroundType === 'solid'
                      ? `Solid ${draft.backgroundColor}`
                      : draft.backgroundType === 'gradient'
                        ? `Gradien ${draft.gradientStart}→${draft.gradientEnd}`
                        : 'Hitam Pekat'}
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#65676B]">Klip Pendek / Audio:</span>
              <span className="font-semibold">
                {draft.shortClipRule === 'hold_last' ? 'Tahan Frame' : 'Loop'} ·{' '}
                {draft.muteClipAudioWhenVoActive ? 'MP4 Mute' : 'Mix normalize=0'}
              </span>
            </div>
            <div className="flex items-center justify-between border-t border-[#DADDE1] pt-1.5 text-[10px] text-[#65676B]">
              <span>Standar Output:</span>
              <span className="font-mono font-semibold text-[#16A34A]">
                H.264 Main · yuv420p · AAC 256k
              </span>
            </div>
          </div>
        </aside>
      </div>

      {/* Bottom Sequential Workflow Navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>← Kembali ke Susun Media</span>
        </button>

        <button
          type="button"
          onClick={handleNextStep}
          className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
        >
          <span>Lanjut ke Ekspor Video →</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
