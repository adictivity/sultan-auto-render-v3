import type {
  CameraKeyframe,
  CameraMotionConfig,
  CameraMotionPresetId,
  FavoriteMotionPreset,
  MotionEasing,
  VideoSettings,
} from '../types';

export interface SpeedStepOption {
  value: number;
  label: string;
  full: string;
}

/**
 * Exact 8 speed presets from 0,25x to 2,00x Ekstra (step 0.25).
 */
export const CAMERA_SPEED_STEPS: SpeedStepOption[] = [
  { value: 0.25, label: '0,25×', full: '0,25× Sangat Pelan' },
  { value: 0.5, label: '0,50×', full: '0,50× Pelan' },
  { value: 0.75, label: '0,75×', full: '0,75× Halus' },
  { value: 1.0, label: '1,00×', full: '1,00× Normal' },
  { value: 1.25, label: '1,25×', full: '1,25× Sedang' },
  { value: 1.5, label: '1,50×', full: '1,50× Cepat' },
  { value: 1.75, label: '1,75×', full: '1,75× Lebih Cepat' },
  { value: 2.0, label: '2,00×', full: '2,00× Ekstra' },
];

export const ZOOM_QUICK_LEVELS: number[] = [100, 115, 130, 150, 200];

export const MIN_CAMERA_ZOOM = 100;
export const MAX_CAMERA_ZOOM = 200;

export interface CameraMotionPresetDef {
  id: CameraMotionPresetId;
  label: string;
  short: string;
  build: (zoomPercent?: number, speed?: number) => CameraMotionConfig;
}

export function clampCameraSpeed(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 1.0;
  const clamped = Math.max(0.25, Math.min(2.0, num));
  // Snap cleanly to nearest 0.25 step
  return Math.round(clamped * 4) / 4;
}

export function clampCameraZoom(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return MIN_CAMERA_ZOOM;
  return Math.max(MIN_CAMERA_ZOOM, Math.min(MAX_CAMERA_ZOOM, Math.round(num)));
}

export function clampPan(raw: unknown): number {
  const num = Number(raw);
  if (!Number.isFinite(num)) return 0;
  return Math.max(-100, Math.min(100, Math.round(num)));
}

export function formatSpeedShort(speed: number): string {
  const s = clampCameraSpeed(speed);
  return `${s.toFixed(2).replace('.', ',')}×`;
}

export function formatSpeedFull(speed: number): string {
  const s = clampCameraSpeed(speed);
  const found = CAMERA_SPEED_STEPS.find((st) => Math.abs(st.value - s) < 0.01);
  return found ? found.full : `${s.toFixed(2).replace('.', ',')}×`;
}

/**
 * Default slot motion: follow Global (which defaults to Diam / Statis 100%).
 */
export function createGlobalFollowMotion(): CameraMotionConfig {
  return {
    mode: 'global',
    presetId: 'global',
    speed: 1.0,
    handheld: false,
    counterDolly: false,
    keyframes: [
      { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
      { t: 100, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
    ],
  };
}

/**
 * Default Global Camera Motion: DIAM / STATIS 100% (Speed 1.00x).
 */
export function createDefaultGlobalMotion(): CameraMotionConfig {
  return {
    mode: 'custom',
    presetId: 'static',
    speed: 1.0,
    handheld: false,
    counterDolly: false,
    keyframes: [
      { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
      { t: 100, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
    ],
  };
}

/**
 * All camera motion presets default to zoom = 100% (minimum) unless explicitly specified.
 */
export const CAMERA_MOTION_PRESETS: CameraMotionPresetDef[] = [
  {
    id: 'global',
    label: 'Ikuti Global',
    short: 'Global',
    build: () => createGlobalFollowMotion(),
  },
  {
    id: 'static',
    label: 'Diam (100%)',
    short: 'Diam',
    build: () => createDefaultGlobalMotion(),
  },
  {
    id: 'zoom_in',
    label: 'Zoom In',
    short: 'Zoom In',
    build: (z = 100, spd = 1.0) => ({
      mode: 'custom',
      presetId: 'zoom_in',
      speed: clampCameraSpeed(spd),
      handheld: false,
      counterDolly: false,
      keyframes: [
        { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
        { t: 100, zoom: clampCameraZoom(z), panX: 0, panY: 0, easing: 'linear' },
      ],
    }),
  },
  {
    id: 'zoom_out',
    label: 'Zoom Out',
    short: 'Zoom Out',
    build: (z = 100, spd = 1.0) => ({
      mode: 'custom',
      presetId: 'zoom_out',
      speed: clampCameraSpeed(spd),
      handheld: false,
      counterDolly: false,
      keyframes: [
        { t: 0, zoom: clampCameraZoom(z), panX: 0, panY: 0, easing: 'linear' },
        { t: 100, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
      ],
    }),
  },
  {
    id: 'pan_lr',
    label: 'Pan Kiri → Kanan',
    short: 'Pan K→Kn',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      return {
        mode: 'custom',
        presetId: 'pan_lr',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: safeZ, panX: -90, panY: 0, easing: 'linear' },
          { t: 100, zoom: safeZ, panX: 90, panY: 0, easing: 'linear' },
        ],
      };
    },
  },
  {
    id: 'pan_rl',
    label: 'Pan Kanan → Kiri',
    short: 'Pan Kn→K',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      return {
        mode: 'custom',
        presetId: 'pan_rl',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: safeZ, panX: 90, panY: 0, easing: 'linear' },
          { t: 100, zoom: safeZ, panX: -90, panY: 0, easing: 'linear' },
        ],
      };
    },
  },
  {
    id: 'pan_tb',
    label: 'Pan Atas → Bawah',
    short: 'Pan A→B',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      return {
        mode: 'custom',
        presetId: 'pan_tb',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: safeZ, panX: 0, panY: -90, easing: 'linear' },
          { t: 100, zoom: safeZ, panX: 0, panY: 90, easing: 'linear' },
        ],
      };
    },
  },
  {
    id: 'pan_bt',
    label: 'Pan Bawah → Atas',
    short: 'Pan B→A',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      return {
        mode: 'custom',
        presetId: 'pan_bt',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: safeZ, panX: 0, panY: 90, easing: 'linear' },
          { t: 100, zoom: safeZ, panX: 0, panY: -90, easing: 'linear' },
        ],
      };
    },
  },
  {
    id: 'ken_burns',
    label: 'Ken Burns Diagonal',
    short: 'Ken Burns',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      const startZ = clampCameraZoom(100 + Math.round((safeZ - 100) * 0.35));
      return {
        mode: 'custom',
        presetId: 'ken_burns',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: startZ, panX: -65, panY: 45, easing: 'linear' },
          { t: 100, zoom: safeZ, panX: 55, panY: -35, easing: 'linear' },
        ],
      };
    },
  },
  {
    id: 'pseudo_dolly',
    label: 'Pseudo-Dolly Push',
    short: 'Pseudo-Dolly',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      const midZ = clampCameraZoom(100 + Math.round((safeZ - 100) * 0.78));
      return {
        mode: 'custom',
        presetId: 'pseudo_dolly',
        speed: clampCameraSpeed(spd),
        handheld: false,
        counterDolly: true,
        keyframes: [
          { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'ease_out' },
          { t: 45, zoom: midZ, panX: 15, panY: -10, easing: 'ease_out' },
          { t: 100, zoom: safeZ, panX: 20, panY: -12, easing: 'ease_in_out' },
        ],
      };
    },
  },
  {
    id: 'punch_in',
    label: 'Punch-In Cepat',
    short: 'Punch-In',
    build: (z = 100, spd = 1.0) => {
      const safeZ = clampCameraZoom(z);
      return {
        mode: 'custom',
        presetId: 'punch_in',
        speed: clampCameraSpeed(spd),
        handheld: true,
        counterDolly: false,
        keyframes: [
          { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'ease_out' },
          { t: 25, zoom: safeZ, panX: 0, panY: -15, easing: 'ease_out' },
          { t: 100, zoom: safeZ, panX: 0, panY: -15, easing: 'linear' },
        ],
      };
    },
  },
];

export function cloneCameraMotion(motion: CameraMotionConfig): CameraMotionConfig {
  return {
    mode: motion.mode,
    presetId: motion.presetId,
    speed: clampCameraSpeed(motion.speed),
    handheld: Boolean(motion.handheld),
    counterDolly: Boolean(motion.counterDolly),
    keyframes: motion.keyframes.map((k) => ({ ...k })),
  };
}

const VALID_EASINGS = new Set<MotionEasing>(['linear', 'ease_in_out', 'ease_out', 'ease_in', 'hold']);
const VALID_PRESETS = new Set<CameraMotionPresetId>([
  'global',
  'static',
  'zoom_in',
  'zoom_out',
  'pan_lr',
  'pan_rl',
  'pan_tb',
  'pan_bt',
  'ken_burns',
  'pseudo_dolly',
  'punch_in',
  'custom_kf',
]);

export function normalizeCameraMotion(
  raw: unknown,
  fallback: CameraMotionConfig = createGlobalFollowMotion()
): CameraMotionConfig {
  if (!raw || typeof raw !== 'object') return cloneCameraMotion(fallback);
  const obj = raw as Record<string, unknown>;
  const mode: 'global' | 'custom' = obj.mode === 'custom' ? 'custom' : 'global';
  const presetId: CameraMotionPresetId = VALID_PRESETS.has(obj.presetId as CameraMotionPresetId)
    ? (obj.presetId as CameraMotionPresetId)
    : mode === 'global'
      ? 'global'
      : 'static';
  const speed = clampCameraSpeed(obj.speed);
  const handheld = Boolean(obj.handheld);
  const counterDolly = Boolean(obj.counterDolly);

  const rawKfs = Array.isArray(obj.keyframes) ? obj.keyframes : [];
  const keyframes: CameraKeyframe[] = rawKfs
    .filter((k) => k && typeof k === 'object')
    .map((k) => {
      const kf = k as Record<string, unknown>;
      const tNum = Number(kf.t);
      const t = Number.isFinite(tNum) ? Math.max(0, Math.min(100, Math.round(tNum * 10) / 10)) : 0;
      const easing: MotionEasing = VALID_EASINGS.has(kf.easing as MotionEasing)
        ? (kf.easing as MotionEasing)
        : 'ease_in_out';
      return {
        t,
        zoom: clampCameraZoom(kf.zoom),
        panX: clampPan(kf.panX),
        panY: clampPan(kf.panY),
        easing,
      };
    })
    .sort((a, b) => a.t - b.t);

  if (keyframes.length < 2) {
    return cloneCameraMotion(mode === 'global' ? createGlobalFollowMotion() : createDefaultGlobalMotion());
  }

  return { mode, presetId, speed, handheld, counterDolly, keyframes };
}

/**
 * Resolves the effective camera motion for a slot given current global VideoSettings.
 * Default global is Diam (100%). Backwards-compatible with legacy `subtleZoom: true` if
 * `globalCameraMotion` was never explicitly set.
 */
export function resolveGlobalCameraMotion(settings: VideoSettings): CameraMotionConfig {
  if (settings.globalCameraMotion) {
    return normalizeCameraMotion(
      { ...settings.globalCameraMotion, mode: 'custom' },
      createDefaultGlobalMotion()
    );
  }
  if (settings.subtleZoom) {
    return {
      mode: 'custom',
      presetId: 'zoom_in',
      speed: 1.0,
      handheld: false,
      counterDolly: false,
      keyframes: [
        { t: 0, zoom: 100, panX: 0, panY: 0, easing: 'linear' },
        { t: 100, zoom: 105, panX: 0, panY: 0, easing: 'linear' },
      ],
    };
  }
  return createDefaultGlobalMotion();
}

export function resolveEffectiveSlotMotion(
  slotMotion: CameraMotionConfig | undefined,
  settings: VideoSettings
): CameraMotionConfig {
  if (!slotMotion || slotMotion.mode === 'global') {
    return resolveGlobalCameraMotion(settings);
  }
  return normalizeCameraMotion(slotMotion, createDefaultGlobalMotion());
}

export function isMotionStatic(motion: CameraMotionConfig): boolean {
  if (motion.handheld || motion.counterDolly) return false;
  return motion.keyframes.every((k) => k.zoom <= 100);
}

export function getMotionMaxZoom(motion: CameraMotionConfig): number {
  if (!motion.keyframes || motion.keyframes.length === 0) return 100;
  return Math.max(100, ...motion.keyframes.map((k) => clampCameraZoom(k.zoom)));
}

export function describeCameraMotion(motion: CameraMotionConfig): string {
  const maxZ = getMotionMaxZoom(motion);
  const spdTag = ` · ${formatSpeedShort(motion.speed)}`;
  if (isMotionStatic(motion) || motion.presetId === 'static') {
    return 'Diam 100%';
  }
  const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === motion.presetId);
  if (motion.keyframes.length > 2 && motion.presetId === 'custom_kf') {
    return `${motion.keyframes.length} KF ${maxZ}%${spdTag}`;
  }
  if (preset && preset.id !== 'global') {
    return `${preset.short} ${maxZ}%${spdTag}`;
  }
  return `Custom ${maxZ}%${spdTag}`;
}

export function summarizeSlotMotionBadge(
  slotMotion: CameraMotionConfig | undefined,
  settings: VideoSettings
): { text: string; isCustom: boolean } {
  if (!slotMotion || slotMotion.mode === 'global') {
    const gm = resolveGlobalCameraMotion(settings);
    return { text: `Global (${describeCameraMotion(gm)})`, isCustom: false };
  }
  return { text: describeCameraMotion(slotMotion), isCustom: true };
}

// ============================================================================
// Easing & Frame Evaluation (100% Matched Between Browser Preview & FFmpeg)
// ============================================================================

export function applyMotionEasing(u: number, easing: MotionEasing): number {
  const c = Math.max(0, Math.min(1, u));
  if (easing === 'linear') return c;
  if (easing === 'ease_in') return c * c;
  if (easing === 'ease_out') return 1 - (1 - c) * (1 - c);
  if (easing === 'ease_in_out') {
    return c < 0.5 ? 2 * c * c : 1 - Math.pow(-2 * c + 2, 2) / 2;
  }
  if (easing === 'hold') return c >= 1 ? 1 : 0;
  return c;
}

export interface EvaluatedCameraFrame {
  zoom: number; // 100..200
  scale: number; // 1.0..2.0
  panX: number; // -100..100
  panY: number; // -100..100
  bgCounterScale: number; // >1 when counterDolly is enabled
}

/**
 * Evaluates exact camera transform at `rawProgress01` in [0, 1].
 * Speed scales effective timeline progress cleanly: p = clamp(rawProgress01 * speed, 0, 1).
 */
export function evaluateCameraMotionAt(
  motion: CameraMotionConfig,
  rawProgress01: number
): EvaluatedCameraFrame {
  const rawClamped = Math.max(0, Math.min(1, Number.isFinite(rawProgress01) ? rawProgress01 : 0));
  const speed = clampCameraSpeed(motion.speed);
  const pct = Math.max(0, Math.min(100, rawClamped * 100 * speed));

  const kfs = [...motion.keyframes].sort((a, b) => a.t - b.t);
  let zoom = 100;
  let panX = 0;
  let panY = 0;

  if (kfs.length > 0) {
    if (pct <= kfs[0].t) {
      zoom = kfs[0].zoom;
      panX = kfs[0].panX;
      panY = kfs[0].panY;
    } else if (pct >= kfs[kfs.length - 1].t) {
      const last = kfs[kfs.length - 1];
      zoom = last.zoom;
      panX = last.panX;
      panY = last.panY;
    } else {
      for (let i = 0; i < kfs.length - 1; i++) {
        const a = kfs[i];
        const b = kfs[i + 1];
        if (pct >= a.t && pct <= b.t) {
          const span = Math.max(0.001, b.t - a.t);
          const u = applyMotionEasing((pct - a.t) / span, a.easing);
          zoom = a.zoom + (b.zoom - a.zoom) * u;
          panX = a.panX + (b.panX - a.panX) * u;
          panY = a.panY + (b.panY - a.panY) * u;
          break;
        }
      }
    }
  }

  if (motion.handheld) {
    const rad = rawClamped * Math.PI * 4 * speed;
    zoom = Math.max(102, Math.min(200, zoom + 1.5 + Math.sin(rad * 0.7) * 1.2));
    panX = Math.max(-100, Math.min(100, panX + Math.sin(rad) * 10));
    panY = Math.max(-100, Math.min(100, panY + Math.cos(rad * 1.3) * 10));
  }

  const scale = Math.max(1, zoom / 100);
  const bgCounterScale = motion.counterDolly
    ? Math.max(1.02, 1.38 - (scale - 1) * 0.85)
    : 1;

  return { zoom, scale, panX, panY, bgCounterScale };
}

/**
 * Computes anti-black-border CSS transform matching FFmpeg zoompan crop math 1:1.
 * When scale = s, max safe shift in % of element size is (s - 1) / (2 * s) * 100.
 */
export function computeSafeCssTransform(
  frame: EvaluatedCameraFrame,
  baseScaleMultiplier = 1
): string {
  const s = frame.scale;
  const maxShiftPct = s > 1 ? ((s - 1) / (2 * s)) * 100 : 0;
  const txPct = -(frame.panX / 100) * maxShiftPct;
  const tyPct = -(frame.panY / 100) * maxShiftPct;
  const combinedScale = baseScaleMultiplier * s;
  return `scale(${combinedScale.toFixed(4)}) translate(${txPct.toFixed(3)}%, ${tyPct.toFixed(3)}%)`;
}

// ============================================================================
// Auto-Variasi Pattern Builder (alternating directions, never same twice)
// ============================================================================

const AUTO_VARIASI_SEQUENCE: CameraMotionPresetId[] = [
  'zoom_in',
  'pan_lr',
  'zoom_out',
  'pan_rl',
  'ken_burns',
  'pan_tb',
];

export function buildAutoVariasiMotionForIndex(
  index: number,
  zoomPercent: number,
  speed: number
): CameraMotionConfig {
  const presetId = AUTO_VARIASI_SEQUENCE[index % AUTO_VARIASI_SEQUENCE.length];
  const preset = CAMERA_MOTION_PRESETS.find((p) => p.id === presetId) ?? CAMERA_MOTION_PRESETS[2];
  return preset.build(clampCameraZoom(zoomPercent), clampCameraSpeed(speed));
}

// ============================================================================
// Favorite Presets Persistence (localStorage)
// ============================================================================

const FAVORITES_STORAGE_KEY = 'sultan_auto_render_v3_motion_favorites';

export function loadFavoriteMotionPresets(): FavoriteMotionPreset[] {
  try {
    const raw = window.localStorage.getItem(FAVORITES_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object' && typeof item.name === 'string')
      .map((item) => ({
        id: String(item.id || `fav_${Math.random().toString(36).slice(2, 8)}`),
        name: String(item.name).trim().slice(0, 60),
        motion: normalizeCameraMotion(item.motion, createDefaultGlobalMotion()),
      }));
  } catch {
    return [];
  }
}

export function saveFavoriteMotionPresets(list: FavoriteMotionPreset[]): void {
  try {
    window.localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(list.slice(0, 40)));
  } catch {
    // Ignore storage quota errors cleanly
  }
}
