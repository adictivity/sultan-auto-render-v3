import { useEffect, useState } from 'react';
import { Check, Clipboard, Copy, Pencil, RotateCcw, X } from 'lucide-react';
import type { CameraMotionConfig } from '../types';
import {
  CAMERA_MOTION_PRESETS,
  CAMERA_SPEED_STEPS,
  ZOOM_QUICK_LEVELS,
  cloneCameraMotion,
  createGlobalFollowMotion,
  describeCameraMotion,
  formatSpeedFull,
  getMotionMaxZoom,
} from '../utils/cameraMotion';

export type QuickMotionTargetContext =
  | { type: 'single'; sceneId: string; sceneIndex: number; slotId: string; filename: string }
  | { type: 'scene_group'; sceneId: string; sceneIndex: number; slotCount: number }
  | { type: 'batch'; slotCount: number };

interface QuickMotionPopoverProps {
  open: boolean;
  context: QuickMotionTargetContext | null;
  initialMotion: CameraMotionConfig;
  copiedMotion: CameraMotionConfig | null;
  onApply: (motion: CameraMotionConfig) => void;
  onCopyMotion: (motion: CameraMotionConfig) => void;
  onOpenKeyframeEditor?: (carryDraft: CameraMotionConfig) => void;
  onClose: () => void;
}

export function QuickMotionPopover({
  open,
  context,
  initialMotion,
  copiedMotion,
  onApply,
  onCopyMotion,
  onOpenKeyframeEditor,
  onClose,
}: QuickMotionPopoverProps) {
  const [draft, setDraft] = useState<CameraMotionConfig>(() => cloneCameraMotion(initialMotion));
  const [appliedNotice, setAppliedNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setDraft(cloneCameraMotion(initialMotion));
    setAppliedNotice(null);
  }, [open, initialMotion, context]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open || !context) return null;

  const title =
    context.type === 'single'
      ? `${context.filename} · Adegan #${context.sceneIndex + 1}`
      : context.type === 'scene_group'
        ? `Adegan #${context.sceneIndex + 1} (${context.slotCount} media)`
        : `${context.slotCount} Media Terpilih`;

  const maxZoom = getMotionMaxZoom(draft);
  const currentSpeed = draft.speed || 1;
  const hideSliders = draft.mode === 'global' || draft.presetId === 'static';

  const handleSelectPreset = (presetId: string) => {
    const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    // Always preserve current zoom (starts at default 100%, never jumps automatically)
    const targetZ = preset.id === 'static' || preset.id === 'global' ? 100 : maxZoom;
    setDraft(preset.build(targetZ, currentSpeed));
    setAppliedNotice(null);
  };

  const handleZoomChange = (val: number) => {
    const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === draft.presetId);
    if (preset && preset.id !== 'static' && preset.id !== 'global') {
      setDraft(preset.build(val, currentSpeed));
    } else {
      setDraft((prev) => ({
        ...prev,
        mode: 'custom',
        keyframes: prev.keyframes.map((k, idx) =>
          idx === prev.keyframes.length - 1 ? { ...k, zoom: val } : k
        ),
      }));
    }
    setAppliedNotice(null);
  };

  const handleSpeedChange = (val: number) => {
    setDraft((prev) => ({ ...prev, speed: val }));
    setAppliedNotice(null);
  };

  const handleApplyClick = () => {
    const next = cloneCameraMotion(draft);
    onApply(next);
    setAppliedNotice(
      next.mode === 'global'
        ? '✓ Diterapkan: Ikuti Global'
        : `✓ Diterapkan: ${describeCameraMotion(next)}`
    );
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/35 p-3"
      role="dialog"
      aria-modal="true"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="w-full max-w-md overflow-hidden rounded-lg border border-[#DADDE1] bg-white shadow-xl">
        {/* Strictly non-wrapping header — small red X always pinned top-right */}
        <div className="flex items-center justify-between gap-2 border-b border-[#DADDE1] bg-[#F7F8FA] px-3.5 py-2">
          <div className="min-w-0 truncate text-xs font-bold text-[#050505]">{title}</div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Tutup"
            className="inline-flex h-6 w-6 shrink-0 items-center justify-center rounded bg-[#DC2626] text-white hover:bg-[#B91C1C]"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="space-y-2.5 p-3">
          {appliedNotice && (
            <div className="rounded border border-[#86EFAC] bg-[#F0FDF4] px-2.5 py-1 text-xs font-semibold text-[#166534]">
              {appliedNotice}
            </div>
          )}

          {/* Preset Grid */}
          <div className="grid grid-cols-2 gap-1.5">
            {CAMERA_MOTION_PRESETS.map((p) => {
              const isSel = draft.presetId === p.id;
              return (
                <button
                  key={p.id}
                  type="button"
                  onClick={() => handleSelectPreset(p.id)}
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

          {/* Zoom (100%-200%) & 8 Speed Steps (0,25x-2,00x Ekstra) */}
          {!hideSliders && (
            <div className="space-y-2 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-2.5 py-2">
              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-semibold text-[#050505]">Zoom (100%–200%)</span>
                  <span className="font-mono font-bold text-[#1877F2] tabular-nums">{maxZoom}%</span>
                </div>
                <input
                  type="range"
                  min={100}
                  max={200}
                  step={1}
                  value={maxZoom}
                  onChange={(e) => handleZoomChange(Number(e.target.value))}
                  className="w-full accent-[#1877F2]"
                />
                <div className="grid grid-cols-5 gap-1">
                  {ZOOM_QUICK_LEVELS.map((z) => (
                    <button
                      key={z}
                      type="button"
                      onClick={() => handleZoomChange(z)}
                      className={`h-6 rounded border font-mono text-xs font-bold whitespace-nowrap transition-colors ${
                        maxZoom === z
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
                        onClick={() => handleSpeedChange(st.value)}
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
          )}

          {/* Compact Footer: Salin / Tempel / Reset | Keyframe / Terapkan (stays open on Terapkan!) */}
          <div className="flex items-center justify-between gap-2 border-t border-[#DADDE1] pt-2">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => onCopyMotion(cloneCameraMotion(draft))}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F0F2F5] px-2 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB]"
              >
                <Copy className="h-3 w-3" />
                <span>Salin</span>
              </button>
              <button
                type="button"
                disabled={!copiedMotion}
                onClick={() => {
                  if (copiedMotion) {
                    setDraft(cloneCameraMotion(copiedMotion));
                    setAppliedNotice(null);
                  }
                }}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#DADDE1] bg-[#F0F2F5] px-2 text-xs font-semibold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-40"
              >
                <Clipboard className="h-3 w-3" />
                <span>Tempel</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft(createGlobalFollowMotion());
                  setAppliedNotice(null);
                }}
                className="inline-flex h-7 items-center gap-1 rounded border border-[#FCA5A5] bg-[#FEF2F2] px-2 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2]"
              >
                <RotateCcw className="h-3 w-3" />
                <span>Reset</span>
              </button>
            </div>

            <div className="flex items-center gap-1.5">
              {context.type === 'single' && onOpenKeyframeEditor && (
                <button
                  type="button"
                  onClick={() => onOpenKeyframeEditor(cloneCameraMotion(draft))}
                  className="inline-flex h-7 items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2]"
                >
                  <Pencil className="h-3 w-3" />
                  <span>Keyframe</span>
                </button>
              )}
              <button
                type="button"
                onClick={handleApplyClick}
                className="inline-flex h-7 items-center gap-1 rounded bg-[#1877F2] px-3 text-xs font-bold text-white hover:bg-[#166FE5]"
              >
                <Check className="h-3.5 w-3.5" />
                <span>Terapkan</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
