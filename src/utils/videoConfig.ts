import type {
  ShortClipRule,
  VideoAspectRatio,
  VideoBackgroundType,
  VideoFocusPosition,
  VideoGradientDirection,
  VideoResolutionPreset,
  VideoScaleMode,
  VideoSettings,
} from '../types';
import {
  createDefaultGlobalMotion,
  normalizeCameraMotion,
  resolveGlobalCameraMotion,
} from './cameraMotion';

export const DEFAULT_VIDEO_SETTINGS: VideoSettings = {
  aspectRatio: '16:9',
  customWidth: 1920,
  customHeight: 1080,
  resolution: '1080p',
  fps: 30,
  scaleMode: 'fit',
  focusPosition: 'center',
  fitScalePercent: 100,
  backgroundType: 'blur',
  blurAmount: 45,
  blurOpacity: 50,
  backgroundColor: '#111827',
  gradientStart: '#0F172A',
  gradientEnd: '#1877F2',
  gradientDirection: 'to-br',
  frameRounded: false,
  frameBorder: false,
  subtleZoom: false,
  globalCameraMotion: createDefaultGlobalMotion(),
  shortClipRule: 'hold_last',
  muteClipAudioWhenVoActive: true,
  showSubtitles: false,
  subtitleFontSize: 42,
  subtitlePosition: 'bottom',
  transitionMs: 0,
};

export const ASPECT_RATIO_OPTIONS: Array<{
  value: VideoAspectRatio;
  label: string;
  hint: string;
}> = [
  { value: '16:9', label: '16:9', hint: 'YouTube / Lanskap' },
  { value: '9:16', label: '9:16', hint: 'Reels / Shorts / TikTok' },
  { value: '1:1', label: '1:1', hint: 'Persegi / Feed' },
  { value: '4:5', label: '4:5', hint: 'Instagram Portrait' },
  { value: '4:3', label: '4:3', hint: 'Klasik / Presentasi' },
  { value: '3:4', label: '3:4', hint: 'Portrait 3:4' },
  { value: '21:9', label: '21:9', hint: 'Sinematik Ultrawide' },
  { value: 'custom', label: 'Custom', hint: 'Ukuran Bebas' },
];

export const RESOLUTION_OPTIONS: Array<{
  value: VideoResolutionPreset;
  label: string;
  shortSide: number;
}> = [
  { value: '720p', label: '720p HD', shortSide: 720 },
  { value: '1080p', label: '1080p Full HD', shortSide: 1080 },
  { value: '1440p', label: '1440p QHD', shortSide: 1440 },
  { value: '4K', label: '4K Ultra HD', shortSide: 2160 },
];

export const FPS_PRESETS: number[] = [24, 25, 30, 50, 60];

export const SOLID_COLOR_PRESETS: Array<{ label: string; hex: string }> = [
  { label: 'Gelap', hex: '#111827' },
  { label: 'Navy', hex: '#0F172A' },
  { label: 'Abu Gelap', hex: '#1F2937' },
  { label: 'Biru FB', hex: '#1877F2' },
  { label: 'Putih', hex: '#FFFFFF' },
  { label: 'Terang', hex: '#F0F2F5' },
];

export const GRADIENT_PRESETS: Array<{
  label: string;
  start: string;
  end: string;
  direction: VideoGradientDirection;
}> = [
  { label: 'Biru Facebook', start: '#0F172A', end: '#1877F2', direction: 'to-br' },
  { label: 'Malam Elegan', start: '#0B1120', end: '#1E293B', direction: 'to-bottom' },
  { label: 'Samudra', start: '#0C4A6E', end: '#2563EB', direction: 'to-tr' },
  { label: 'Senja Hangat', start: '#7C2D12', end: '#EA580C', direction: 'to-br' },
  { label: 'Zamrud Gelap', start: '#064E3B', end: '#0D9488', direction: 'to-br' },
  { label: 'Studio Ungu', start: '#1E1B4B', end: '#6D28D9', direction: 'to-tr' },
];

export const GRADIENT_DIRECTION_OPTIONS: Array<{
  value: VideoGradientDirection;
  label: string;
  css: string;
}> = [
  { value: 'to-bottom', label: 'Atas → Bawah', css: 'to bottom' },
  { value: 'to-right', label: 'Kiri → Kanan', css: 'to right' },
  { value: 'to-br', label: 'Diagonal ↘', css: 'to bottom right' },
  { value: 'to-tr', label: 'Diagonal ↗', css: 'to top right' },
];

const HEX_COLOR_RE = /^#[0-9A-Fa-f]{6}$/;

/**
 * Clamps any pixel dimension to [128, 4096] and rounds to an even integer for H.264 yuv420p.
 */
export function clampEvenDimension(value: unknown, fallback: number): number {
  const num = Number(value);
  const safe = Number.isFinite(num) ? num : fallback;
  const clamped = Math.max(128, Math.min(4096, Math.round(safe)));
  return Math.max(128, Math.min(4096, Math.round(clamped / 2) * 2));
}

export function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.round(num)));
}

export function sanitizeHexColor(raw: unknown, fallback: string): string {
  const s = String(raw || '').trim();
  if (HEX_COLOR_RE.test(s)) return s.toUpperCase();
  if (/^[0-9A-Fa-f]{6}$/.test(s)) return `#${s.toUpperCase()}`;
  return fallback;
}

const ASPECT_RATIO_FACTORS: Record<Exclude<VideoAspectRatio, 'custom'>, [number, number]> = {
  '16:9': [16, 9],
  '9:16': [9, 16],
  '1:1': [1, 1],
  '4:3': [4, 3],
  '3:4': [3, 4],
  '4:5': [4, 5],
  '21:9': [21, 9],
};

const RESOLUTION_BASE_SHORT: Record<VideoResolutionPreset, number> = {
  '720p': 720,
  '1080p': 1080,
  '1440p': 1440,
  '4K': 2160,
};

/**
 * Resolves exact even H.264-compatible pixel dimensions (width × height) for any VideoSettings.
 * Ensures max side stays <= 4096 px (e.g. 21:9 4K => 3840 × 1646).
 */
export function resolveVideoDimensions(settings: VideoSettings): { width: number; height: number } {
  if (settings.aspectRatio === 'custom') {
    return {
      width: clampEvenDimension(settings.customWidth, 1920),
      height: clampEvenDimension(settings.customHeight, 1080),
    };
  }

  const [arW, arH] = ASPECT_RATIO_FACTORS[settings.aspectRatio] ?? [16, 9];
  const shortSide = RESOLUTION_BASE_SHORT[settings.resolution] ?? 1080;

  let rawW: number;
  let rawH: number;
  if (arW >= arH) {
    // Landscape or square: height is short side
    rawH = shortSide;
    rawW = (shortSide * arW) / arH;
  } else {
    // Portrait: width is short side
    rawW = shortSide;
    rawH = (shortSide * arH) / arW;
  }

  // Keep maximum dimension <= 3840 for ultrawide 4K (and strictly <= 4096) while preserving ratio
  const maxAllowed = 3840;
  if (rawW > maxAllowed || rawH > maxAllowed) {
    const scale = maxAllowed / Math.max(rawW, rawH);
    rawW *= scale;
    rawH *= scale;
  }

  return {
    width: clampEvenDimension(rawW, 1920),
    height: clampEvenDimension(rawH, 1080),
  };
}

export function formatVideoResolutionLabel(settings: VideoSettings): string {
  const { width, height } = resolveVideoDimensions(settings);
  if (settings.aspectRatio === 'custom') {
    return `${width}×${height} (Custom)`;
  }
  return `${settings.aspectRatio} · ${settings.resolution} (${width}×${height})`;
}

export function getGradientCss(settings: VideoSettings): string {
  const dirEntry = GRADIENT_DIRECTION_OPTIONS.find((d) => d.value === settings.gradientDirection);
  const cssDir = dirEntry?.css ?? 'to bottom right';
  const start = sanitizeHexColor(settings.gradientStart, '#0F172A');
  const end = sanitizeHexColor(settings.gradientEnd, '#1877F2');
  return `linear-gradient(${cssDir}, ${start}, ${end})`;
}

const VALID_ASPECT_RATIOS = new Set<VideoAspectRatio>([
  '16:9',
  '9:16',
  '1:1',
  '4:3',
  '3:4',
  '4:5',
  '21:9',
  'custom',
]);
const VALID_RESOLUTIONS = new Set<VideoResolutionPreset>(['720p', '1080p', '1440p', '4K']);
const VALID_SCALE_MODES = new Set<VideoScaleMode>(['fit', 'fill']);
const VALID_FOCUS = new Set<VideoFocusPosition>(['left', 'center', 'right']);
const VALID_BG_TYPES = new Set<VideoBackgroundType>(['blur', 'black', 'solid', 'gradient']);
const VALID_GRAD_DIRS = new Set<VideoGradientDirection>(['to-bottom', 'to-right', 'to-br', 'to-tr']);
const VALID_SHORT_RULES = new Set<ShortClipRule>(['hold_last', 'loop']);

/**
 * Safely normalizes & migrates any stored/partial/legacy VideoSettings into a valid complete config.
 */
export function normalizeVideoSettings(raw: unknown): VideoSettings {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;

  // Backward-compatible migration from legacy Stage 1/2 resolution strings ('1920x1080', '1080x1920', etc.)
  let migratedAspect: VideoAspectRatio | undefined;
  let migratedRes: VideoResolutionPreset | undefined;
  if (typeof obj.resolution === 'string') {
    if (obj.resolution === '1920x1080') {
      migratedAspect = '16:9';
      migratedRes = '1080p';
    } else if (obj.resolution === '1080x1920') {
      migratedAspect = '9:16';
      migratedRes = '1080p';
    } else if (obj.resolution === '1080x1080') {
      migratedAspect = '1:1';
      migratedRes = '1080p';
    } else if (obj.resolution === '1280x720') {
      migratedAspect = '16:9';
      migratedRes = '720p';
    }
  }

  const aspectRatio: VideoAspectRatio = VALID_ASPECT_RATIOS.has(obj.aspectRatio as VideoAspectRatio)
    ? (obj.aspectRatio as VideoAspectRatio)
    : migratedAspect ?? DEFAULT_VIDEO_SETTINGS.aspectRatio;

  const resolution: VideoResolutionPreset = VALID_RESOLUTIONS.has(
    obj.resolution as VideoResolutionPreset
  )
    ? (obj.resolution as VideoResolutionPreset)
    : migratedRes ?? DEFAULT_VIDEO_SETTINGS.resolution;

  const scaleMode: VideoScaleMode = VALID_SCALE_MODES.has(obj.scaleMode as VideoScaleMode)
    ? (obj.scaleMode as VideoScaleMode)
    : DEFAULT_VIDEO_SETTINGS.scaleMode;

  const focusPosition: VideoFocusPosition = VALID_FOCUS.has(obj.focusPosition as VideoFocusPosition)
    ? (obj.focusPosition as VideoFocusPosition)
    : DEFAULT_VIDEO_SETTINGS.focusPosition;

  const backgroundType: VideoBackgroundType = VALID_BG_TYPES.has(
    obj.backgroundType as VideoBackgroundType
  )
    ? (obj.backgroundType as VideoBackgroundType)
    : DEFAULT_VIDEO_SETTINGS.backgroundType;

  const gradientDirection: VideoGradientDirection = VALID_GRAD_DIRS.has(
    obj.gradientDirection as VideoGradientDirection
  )
    ? (obj.gradientDirection as VideoGradientDirection)
    : DEFAULT_VIDEO_SETTINGS.gradientDirection;

  const shortClipRule: ShortClipRule = VALID_SHORT_RULES.has(obj.shortClipRule as ShortClipRule)
    ? (obj.shortClipRule as ShortClipRule)
    : DEFAULT_VIDEO_SETTINGS.shortClipRule;

  const subtitlePosition =
    obj.subtitlePosition === 'top' ||
    obj.subtitlePosition === 'center' ||
    obj.subtitlePosition === 'bottom'
      ? obj.subtitlePosition
      : DEFAULT_VIDEO_SETTINGS.subtitlePosition;

  const transitionMs =
    obj.transitionMs === 0 || obj.transitionMs === 300 || obj.transitionMs === 500
      ? obj.transitionMs
      : DEFAULT_VIDEO_SETTINGS.transitionMs;

  return {
    aspectRatio,
    customWidth: clampEvenDimension(obj.customWidth, DEFAULT_VIDEO_SETTINGS.customWidth),
    customHeight: clampEvenDimension(obj.customHeight, DEFAULT_VIDEO_SETTINGS.customHeight),
    resolution,
    fps: clampInt(obj.fps, 24, 60, DEFAULT_VIDEO_SETTINGS.fps),
    scaleMode,
    focusPosition,
    fitScalePercent: clampInt(obj.fitScalePercent, 85, 140, DEFAULT_VIDEO_SETTINGS.fitScalePercent),
    backgroundType,
    blurAmount: clampInt(obj.blurAmount, 0, 100, DEFAULT_VIDEO_SETTINGS.blurAmount),
    blurOpacity: clampInt(obj.blurOpacity, 0, 100, DEFAULT_VIDEO_SETTINGS.blurOpacity),
    backgroundColor: sanitizeHexColor(obj.backgroundColor, DEFAULT_VIDEO_SETTINGS.backgroundColor),
    gradientStart: sanitizeHexColor(obj.gradientStart, DEFAULT_VIDEO_SETTINGS.gradientStart),
    gradientEnd: sanitizeHexColor(obj.gradientEnd, DEFAULT_VIDEO_SETTINGS.gradientEnd),
    gradientDirection,
    frameRounded:
      typeof obj.frameRounded === 'boolean'
        ? obj.frameRounded
        : DEFAULT_VIDEO_SETTINGS.frameRounded,
    frameBorder:
      typeof obj.frameBorder === 'boolean' ? obj.frameBorder : DEFAULT_VIDEO_SETTINGS.frameBorder,
    subtleZoom:
      typeof obj.subtleZoom === 'boolean' ? obj.subtleZoom : DEFAULT_VIDEO_SETTINGS.subtleZoom,
    globalCameraMotion: obj.globalCameraMotion
      ? normalizeCameraMotion(
          { ...(obj.globalCameraMotion as Record<string, unknown>), mode: 'custom' },
          createDefaultGlobalMotion()
        )
      : obj.subtleZoom === true
        ? {
            mode: 'custom',
            presetId: 'zoom_in',
            speed: 1.0,
            handheld: false,
            counterDolly: false,
            keyframes: [
              { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
              { t: 100, zoom: 105, panX: 0, panY: 0, easing: 'linear' },
            ],
          }
        : createDefaultGlobalMotion(),
    shortClipRule,
    muteClipAudioWhenVoActive:
      typeof obj.muteClipAudioWhenVoActive === 'boolean'
        ? obj.muteClipAudioWhenVoActive
        : DEFAULT_VIDEO_SETTINGS.muteClipAudioWhenVoActive,
    showSubtitles:
      typeof obj.showSubtitles === 'boolean'
        ? obj.showSubtitles
        : DEFAULT_VIDEO_SETTINGS.showSubtitles,
    subtitleFontSize: clampInt(
      obj.subtitleFontSize,
      24,
      72,
      DEFAULT_VIDEO_SETTINGS.subtitleFontSize
    ),
    subtitlePosition,
    transitionMs,
  };
}

/**
 * Deterministic fingerprint covering EVERY Stage 3 VideoSettings field so changes
 * immediately invalidate outdated Stage 2 rendered MP4 clips and trigger clean re-renders.
 */
export function videoSettingsFingerprint(settings: VideoSettings): string {
  const norm = normalizeVideoSettings(settings);
  const dims = resolveVideoDimensions(norm);
  const payload = JSON.stringify({
    v: 5,
    audioMode: 'unity_gain_aac256',
    aspectRatio: norm.aspectRatio,
    width: dims.width,
    height: dims.height,
    resolution: norm.resolution,
    fps: norm.fps,
    scaleMode: norm.scaleMode,
    focusPosition: norm.focusPosition,
    fitScalePercent: norm.fitScalePercent,
    backgroundType: norm.backgroundType,
    blurAmount: norm.blurAmount,
    blurOpacity: norm.blurOpacity,
    backgroundColor: norm.backgroundColor,
    gradientStart: norm.gradientStart,
    gradientEnd: norm.gradientEnd,
    gradientDirection: norm.gradientDirection,
    frameRounded: norm.frameRounded,
    frameBorder: norm.frameBorder,
    subtleZoom: norm.subtleZoom,
    globalCameraMotion: resolveGlobalCameraMotion(norm),
    shortClipRule: norm.shortClipRule,
    muteClipAudioWhenVoActive: norm.muteClipAudioWhenVoActive,
    showSubtitles: norm.showSubtitles,
    subtitleFontSize: norm.subtitleFontSize,
    subtitlePosition: norm.subtitlePosition,
    transitionMs: norm.transitionMs,
  });

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

/**
 * Sanitizes a user-typed export prefix or custom base filename cleanly (without extension).
 */
export function sanitizeExportFileBase(raw: string, maxLen = 80): string {
  const withoutExt = String(raw || '')
    .trim()
    .replace(/\.(mp4|zip)$/i, '');
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned.slice(0, maxLen);
}

/**
 * Resolves the filename for Mode 1 (Satu Adegan):
 * Priority: explicit Stage 4 custom input > Stage 2 per-scene custom name > "{PREFIX}_Adegan_XX" > "Adegan_XX".
 */
export function buildSingleSceneExportFilename(
  prefix: string,
  customInput: string,
  stage2CustomName: string | undefined,
  sceneIndex: number
): string {
  const explicit = sanitizeExportFileBase(customInput, 80);
  if (explicit) return `${explicit}.mp4`;

  const stage2 = stage2CustomName ? sanitizeExportFileBase(stage2CustomName, 80) : '';
  if (stage2) return `${stage2}.mp4`;

  const num = String(sceneIndex + 1).padStart(2, '0');
  const cleanPrefix = sanitizeExportFileBase(prefix, 40);
  return cleanPrefix ? `${cleanPrefix}_Adegan_${num}.mp4` : `Adegan_${num}.mp4`;
}

/**
 * Resolves the filename for Mode 2 (Beberapa Adegan / Batch):
 * Respects Stage 2 per-scene custom name unless empty; otherwise applies Prefix + scene number.
 */
export function buildBatchSceneExportFilename(
  prefix: string,
  stage2CustomName: string | undefined,
  sceneIndex: number
): string {
  const stage2 = stage2CustomName ? sanitizeExportFileBase(stage2CustomName, 80) : '';
  if (stage2) return `${stage2}.mp4`;

  const num = String(sceneIndex + 1).padStart(2, '0');
  const cleanPrefix = sanitizeExportFileBase(prefix, 40);
  return cleanPrefix ? `${cleanPrefix}_Adegan_${num}.mp4` : `Adegan_${num}.mp4`;
}

/**
 * Resolves the filename for Mode 3 (Semua Adegan Secara Utuh):
 * Priority: explicit custom filename > "{PREFIX}_FULL.mp4" > "{voBase}_FULL.mp4" > "SULTAN_FULL.mp4".
 */
export function buildFullVideoExportFilename(
  prefix: string,
  customInput: string,
  voFilename?: string
): string {
  const explicit = sanitizeExportFileBase(customInput, 80);
  if (explicit) return `${explicit}.mp4`;

  const cleanPrefix = sanitizeExportFileBase(prefix, 48);
  if (cleanPrefix) return `${cleanPrefix}_FULL.mp4`;

  const voBase = voFilename
    ? sanitizeExportFileBase(voFilename.replace(/\.[^.]+$/, ''), 48)
    : '';
  return voBase ? `${voBase}_FULL.mp4` : 'SULTAN_FULL.mp4';
}

/**
 * Resolves the ZIP archive filename for Batch downloads.
 */
export function buildBatchZipFilename(prefix: string, count: number): string {
  const cleanPrefix = sanitizeExportFileBase(prefix, 48);
  const safeCount = Math.max(1, Math.round(count));
  return cleanPrefix
    ? `${cleanPrefix}_Batch_${safeCount}_Adegan.zip`
    : `SULTAN_Batch_${safeCount}_Adegan.zip`;
}

/**
 * Deterministic 16-hex fingerprint for a full-project merged video render across all scenes,
 * media slots, VO hash, and Stage 3 VideoSettings.
 */
export function computeFullProjectRenderFingerprint(
  rows: Array<{ id: string; startMs: number; endMs: number; text: string }>,
  sceneMediaMap: Record<
    string,
    Array<{
      serverFileId?: string;
      filename: string;
      size: number;
      kind: 'image' | 'video';
      fit: 'cover' | 'contain';
      durationMs: number;
    }>
  >,
  settings: VideoSettings,
  voHash: string
): string {
  const payload = JSON.stringify({
    v: 5,
    mode: 'full',
    settingsFp: videoSettingsFingerprint(settings),
    voHash,
    scenes: rows.map((r) => ({
      id: r.id,
      s: r.startMs,
      e: r.endMs,
      t: settings.showSubtitles ? r.text : '',
      slots: (sceneMediaMap[r.id] ?? []).map((sl) => ({
        id: sl.serverFileId || `${sl.filename}:${sl.size}`,
        k: sl.kind,
        f: sl.fit,
        d: sl.durationMs,
      })),
    })),
  });

  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < payload.length; i++) {
    const c = payload.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function formatFileSizeBytes(bytes: number): string {
  const safe = Math.max(0, Number(bytes) || 0);
  if (safe < 1024) return `${Math.round(safe)} B`;
  if (safe < 1024 * 1024) return `${(safe / 1024).toFixed(1).replace('.', ',')} KB`;
  if (safe < 1024 * 1024 * 1024) return `${(safe / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
  return `${(safe / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}

