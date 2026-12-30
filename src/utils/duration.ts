import type { SceneMediaSlot, TimestampRow, VideoSettings } from '../types';
import { videoSettingsFingerprint } from './videoConfig';

export const MIN_SLOT_DURATION_MS = 500; // 0,500 detik minimal per media

const SUPPORTED_IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp']);
const SUPPORTED_VIDEO_EXTS = new Set(['.mp4']);

const naturalCollator = new Intl.Collator('id', {
  numeric: true,
  sensitivity: 'base',
});

export function naturalCompareStrings(a: string, b: string): number {
  return naturalCollator.compare(a, b);
}

/**
 * Sorts uploaded files naturally (e.g. 1.jpg, 2.jpg, 10.jpg — never 1, 10, 2).
 * Uses webkitRelativePath when uploading folders so subfolder ordering stays predictable.
 */
export function sortFilesNaturally(files: File[]): File[] {
  return [...files].sort((a, b) => {
    const keyA = (a as File & { webkitRelativePath?: string }).webkitRelativePath || a.name;
    const keyB = (b as File & { webkitRelativePath?: string }).webkitRelativePath || b.name;
    return naturalCompareStrings(keyA, keyB);
  });
}

export function getMediaKindFromFile(file: File): 'image' | 'video' | null {
  const lower = file.name.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  const ext = dotIdx >= 0 ? lower.slice(dotIdx) : '';

  if (SUPPORTED_VIDEO_EXTS.has(ext) || file.type === 'video/mp4') {
    return 'video';
  }
  if (
    SUPPORTED_IMAGE_EXTS.has(ext) ||
    file.type === 'image/jpeg' ||
    file.type === 'image/png' ||
    file.type === 'image/webp'
  ) {
    return 'image';
  }
  return null;
}

export function filterSupportedMediaFiles(files: FileList | File[]): {
  valid: File[];
  rejected: string[];
} {
  const valid: File[] = [];
  const rejected: string[] = [];
  const arr = Array.from(files);

  for (const file of arr) {
    // Ignore hidden OS metadata files (e.g. .DS_Store, Thumbs.db) when uploading folders
    if (file.name.startsWith('.') || file.name.toLowerCase() === 'thumbs.db') continue;
    if (getMediaKindFromFile(file)) {
      valid.push(file);
    } else {
      rejected.push(file.name);
    }
  }

  return { valid: sortFilesNaturally(valid), rejected };
}

/**
 * Formats integer milliseconds as seconds with 3 decimals using Indonesian comma (e.g. "1,500").
 */
export function formatSecondsComma(ms: number): string {
  const safe = Math.max(0, Math.round(ms));
  return (safe / 1000).toFixed(3).replace('.', ',');
}

/**
 * Parses a seconds string supporting BOTH comma ("1,500" / "2,5") and dot ("1.500" / "2.5").
 * Returns null if invalid or <= 0.
 */
export function parseSecondsInput(raw: string): number | null {
  const cleaned = raw.trim().replace(/\s+/g, '').replace(',', '.');
  if (!cleaned || !/^\d+(\.\d+)?$/.test(cleaned)) return null;
  const val = Number(cleaned);
  if (!Number.isFinite(val) || val <= 0) return null;
  return Math.round(val * 1000);
}

/**
 * Distributes `targetMs` evenly across all slots with exact integer ms conservation
 * (sum of slot.durationMs === targetMs). Optionally unlocks all manual duration locks.
 */
export function distributeEvenDurations(
  slots: SceneMediaSlot[],
  targetMs: number,
  unlockAll = true
): SceneMediaSlot[] {
  if (slots.length === 0) return [];
  const safeTarget = Math.max(slots.length, Math.round(targetMs));
  const base = Math.floor(safeTarget / slots.length);
  const rem = safeTarget - base * slots.length;

  return slots.map((slot, idx) => ({
    ...slot,
    durationMs: base + (idx < rem ? 1 : 0),
    locked: unlockAll ? false : slot.locked,
  }));
}

/**
 * Proportionally allocates `budgetMs` across `items` so every item receives >= minMs
 * (when budgetMs >= items.length * minMs) and exact integer sum === budgetMs.
 */
function distributeProportionalWithFloor(
  currentDurations: number[],
  budgetMs: number,
  minMs: number
): number[] {
  const n = currentDurations.length;
  if (n === 0) return [];
  const safeBudget = Math.max(0, Math.round(budgetMs));

  if (safeBudget <= n * minMs) {
    const base = Math.floor(safeBudget / n);
    const rem = safeBudget - base * n;
    return currentDurations.map((_, i) => base + (i < rem ? 1 : 0));
  }

  // Reserve minMs for each slot, then distribute surplus proportionally to existing weights
  const surplus = safeBudget - n * minMs;
  const weights = currentDurations.map((d) => Math.max(1, d - minMs));
  const weightSum = weights.reduce((acc, w) => acc + w, 0);

  const exactExtras = weights.map((w) =>
    weightSum > 0 ? (surplus * w) / weightSum : surplus / n
  );
  const flooredExtras = exactExtras.map((v) => Math.floor(v));
  let leftover = surplus - flooredExtras.reduce((acc, v) => acc + v, 0);

  // Distribute leftover 1ms units to largest fractional remainders
  const order = exactExtras
    .map((v, idx) => ({ idx, frac: v - flooredExtras[idx] }))
    .sort((a, b) => b.frac - a.frac);

  for (let i = 0; i < leftover; i++) {
    flooredExtras[order[i % n].idx] += 1;
  }

  return flooredExtras.map((extra) => minMs + extra);
}

/**
 * Rebalances slot durations whenever media is added/removed or timestamp duration changes.
 * Keeps locked slots intact whenever possible; otherwise proportionally adjusts unlocked slots
 * (or falls back to even distribution if locked slots cannot fit inside targetMs).
 */
export function rebalanceSlotsToTarget(
  slots: SceneMediaSlot[],
  targetMs: number
): SceneMediaSlot[] {
  if (slots.length === 0) return [];
  const safeTarget = Math.max(100, Math.round(targetMs));

  const lockedSlots = slots.filter((s) => s.locked);
  const unlockedSlots = slots.filter((s) => !s.locked);

  if (unlockedSlots.length === 0) {
    // All locked: if total matches target, keep as-is; otherwise scale proportionally
    const total = slots.reduce((sum, s) => sum + s.durationMs, 0);
    if (total === safeTarget) return slots;
    const redistributed = distributeProportionalWithFloor(
      slots.map((s) => s.durationMs),
      safeTarget,
      Math.min(MIN_SLOT_DURATION_MS, Math.floor(safeTarget / slots.length))
    );
    return slots.map((s, idx) => ({ ...s, durationMs: redistributed[idx] }));
  }

  const lockedSum = lockedSlots.reduce((sum, s) => sum + s.durationMs, 0);
  const minUnlockedTotal = unlockedSlots.length * MIN_SLOT_DURATION_MS;
  const remaining = safeTarget - lockedSum;

  if (remaining < minUnlockedTotal) {
    // Locked slots leave too little room; distribute evenly across all slots (unlocking cleanly)
    return distributeEvenDurations(slots, safeTarget, true);
  }

  const nextUnlockedDurations = distributeProportionalWithFloor(
    unlockedSlots.map((s) => Math.max(MIN_SLOT_DURATION_MS, s.durationMs)),
    remaining,
    MIN_SLOT_DURATION_MS
  );

  let uIdx = 0;
  return slots.map((s) => {
    if (s.locked) return s;
    const dur = nextUnlockedDurations[uIdx++];
    return { ...s, durationMs: dur };
  });
}

export interface ManualDurationResult {
  ok: boolean;
  slots: SceneMediaSlot[];
  error?: string;
}

/**
 * Applies a manual duration (in ms) to ANY slot (first, middle, or last!) and locks that slot,
 * automatically balancing the remaining VO timestamp duration across ALL OTHER UNLOCKED slots
 * (both BEFORE and AFTER the edited slot — never restricted to only trailing slots!).
 */
export function applyManualSlotDuration(
  slots: SceneMediaSlot[],
  slotId: string,
  requestedMs: number,
  targetMs: number
): ManualDurationResult {
  const safeTarget = Math.max(100, Math.round(targetMs));
  const safeReq = Math.round(requestedMs);

  const targetIndex = slots.findIndex((s) => s.slotId === slotId);
  if (targetIndex === -1) {
    return { ok: false, slots, error: 'Slot media tidak ditemukan.' };
  }

  if (!Number.isFinite(safeReq) || safeReq < MIN_SLOT_DURATION_MS) {
    return {
      ok: false,
      slots,
      error: `Durasi minimal per media adalah ${formatSecondsComma(MIN_SLOT_DURATION_MS)} dtk.`,
    };
  }

  if (slots.length === 1) {
    if (Math.abs(safeReq - safeTarget) > 5) {
      return {
        ok: false,
        slots,
        error: `Adegan hanya memiliki 1 media sehingga durasinya wajib mengikuti target VO (${formatSecondsComma(safeTarget)} dtk). Tambahkan media lain untuk mengatur durasi individual.`,
      };
    }
    return {
      ok: true,
      slots: [{ ...slots[0], durationMs: safeTarget, locked: true }],
    };
  }

  // Collect ALL other unlocked slots (BOTH before and after targetIndex!)
  const otherUnlockedIndices: number[] = [];
  let otherLockedSum = 0;

  for (let i = 0; i < slots.length; i++) {
    if (i === targetIndex) continue;
    if (slots[i].locked) {
      otherLockedSum += slots[i].durationMs;
    } else {
      otherUnlockedIndices.push(i);
    }
  }

  const remainingForUnlocked = safeTarget - safeReq - otherLockedSum;

  if (otherUnlockedIndices.length === 0) {
    if (remainingForUnlocked !== 0) {
      return {
        ok: false,
        slots,
        error: `Semua media lain sedang terkunci (🔒). Buka kunci minimal 1 media lain agar sisa durasi dapat diseimbangkan ke target VO ${formatSecondsComma(safeTarget)} dtk.`,
      };
    }
    const updated = slots.map((s, idx) =>
      idx === targetIndex ? { ...s, durationMs: safeReq, locked: true } : s
    );
    return { ok: true, slots: updated };
  }

  const minNeededForUnlocked = otherUnlockedIndices.length * MIN_SLOT_DURATION_MS;
  if (remainingForUnlocked < minNeededForUnlocked) {
    const maxAllowedMs = Math.max(
      MIN_SLOT_DURATION_MS,
      safeTarget - otherLockedSum - minNeededForUnlocked
    );
    return {
      ok: false,
      slots,
      error: `Durasi melebihi target VO (${formatSecondsComma(safeTarget)} dtk) atau membuat media lain di bawah ${formatSecondsComma(MIN_SLOT_DURATION_MS)} dtk. Maksimal untuk media ini: ${formatSecondsComma(maxAllowedMs)} dtk.`,
    };
  }

  // Distribute remainingForUnlocked across ALL unlocked siblings (before AND after)
  const siblingDurations = otherUnlockedIndices.map((idx) =>
    Math.max(MIN_SLOT_DURATION_MS, slots[idx].durationMs)
  );
  const balancedSiblings = distributeProportionalWithFloor(
    siblingDurations,
    remainingForUnlocked,
    MIN_SLOT_DURATION_MS
  );

  const nextSlots = slots.map((s) => ({ ...s }));
  nextSlots[targetIndex] = {
    ...nextSlots[targetIndex],
    durationMs: safeReq,
    locked: true,
  };

  otherUnlockedIndices.forEach((slotIdx, k) => {
    nextSlots[slotIdx] = {
      ...nextSlots[slotIdx],
      durationMs: balancedSiblings[k],
    };
  });

  return { ok: true, slots: nextSlots };
}

export function toggleSlotLock(slots: SceneMediaSlot[], slotId: string): SceneMediaSlot[] {
  return slots.map((s) => (s.slotId === slotId ? { ...s, locked: !s.locked } : s));
}

export function reorderSlots(
  slots: SceneMediaSlot[],
  fromIndex: number,
  toIndex: number
): SceneMediaSlot[] {
  if (
    fromIndex < 0 ||
    fromIndex >= slots.length ||
    toIndex < 0 ||
    toIndex >= slots.length ||
    fromIndex === toIndex
  ) {
    return slots;
  }
  const copy = [...slots];
  const [moved] = copy.splice(fromIndex, 1);
  copy.splice(toIndex, 0, moved);
  return copy;
}

export function getSceneDurationSummary(slots: SceneMediaSlot[], targetMs: number) {
  const safeTarget = Math.round(targetMs);
  const usedMs = slots.reduce((sum, s) => sum + s.durationMs, 0);
  const diffMs = usedMs - safeTarget;
  const remainingMs = Math.max(0, safeTarget - usedMs);
  const lockedCount = slots.filter((s) => s.locked).length;
  const hasTooShort = slots.some((s) => s.durationMs < MIN_SLOT_DURATION_MS);
  const isExact = slots.length > 0 && Math.abs(diffMs) <= 2 && !hasTooShort;
  return {
    usedMs,
    targetMs: safeTarget,
    diffMs,
    remainingMs,
    lockedCount,
    hasTooShort,
    isExact,
  };
}

/**
 * Interactive timeline drag-to-resize rules (inside Pratinjau Adegan modal):
 * - When slots.length === 2 and dragging the right handle of Media #1 (handleIndex === 0):
 *   adjusts Media #1 AND automatically balances Media #2 so total stays equal to targetMs
 *   (minimum 500 ms per slot, or targetMs/2 if targetMs < 1000 ms).
 * - When slots.length > 2 (3 or more media):
 *   ONLY slots[handleIndex] changes duration; ALL other slots remain completely unchanged!
 *   Clamped to [minSlot, targetMs - sum(otherSlots)] so total never exceeds targetMs,
 *   while allowing leftover free time at the right end of the timeline.
 * - When slots.length === 1:
 *   adjusts Media #1 within [minSlot, targetMs].
 */
export function applyTimelineHandleDrag(
  baseSlots: SceneMediaSlot[],
  handleIndex: number,
  deltaMs: number,
  targetMs: number
): SceneMediaSlot[] {
  const n = baseSlots.length;
  if (n === 0 || handleIndex < 0 || handleIndex >= n) return baseSlots;

  const safeTarget = Math.max(100, Math.round(targetMs));
  const minSlot = Math.min(MIN_SLOT_DURATION_MS, Math.max(100, Math.floor(safeTarget / n)));
  const roundedDelta = Math.round(deltaMs);

  // Rule A: Exactly 2 media -> dragging Media #1 right handle auto-balances Media #2
  if (n === 2 && handleIndex === 0) {
    const maxFirst = Math.max(minSlot, safeTarget - minSlot);
    const nextFirst = Math.max(minSlot, Math.min(maxFirst, baseSlots[0].durationMs + roundedDelta));
    const nextSecond = Math.max(minSlot, safeTarget - nextFirst);
    return [
      { ...baseSlots[0], durationMs: nextFirst },
      { ...baseSlots[1], durationMs: nextSecond },
    ];
  }

  // Rule B (n > 2) & single/last handle: ONLY slots[handleIndex] changes, all others stay frozen!
  let otherSum = 0;
  for (let i = 0; i < n; i++) {
    if (i !== handleIndex) otherSum += baseSlots[i].durationMs;
  }
  const maxAllowed = Math.max(minSlot, safeTarget - otherSum);
  const nextDur = Math.max(
    minSlot,
    Math.min(maxAllowed, baseSlots[handleIndex].durationMs + roundedDelta)
  );

  return baseSlots.map((slot, idx) =>
    idx === handleIndex ? { ...slot, durationMs: nextDur } : slot
  );
}

/**
 * Sanitizes a user-supplied filename prefix or custom scene output base name
 * (strips illegal filesystem chars, strips trailing .mp4 if typed, limits length).
 */
export function sanitizeFilenameBase(raw: string, maxLen = 80): string {
  const withoutExt = String(raw || '').trim().replace(/\.mp4$/i, '');
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '');
  return cleaned.slice(0, maxLen);
}

/**
 * Formats default output base name (without .mp4) from bulk prefix & 0-based scene index:
 * e.g. "{PREFIX}_Adegan_01" or "Adegan_01" if prefix is empty.
 */
export function formatDefaultSceneOutputName(prefix: string, sceneIndex: number): string {
  const num = String(sceneIndex + 1).padStart(2, '0');
  const cleanPrefix = sanitizeFilenameBase(prefix, 40);
  return cleanPrefix ? `${cleanPrefix}_Adegan_${num}` : `Adegan_${num}`;
}

/**
 * Resolves the final sanitized .mp4 filename for a scene (custom override takes priority over bulk prefix).
 */
export function resolveSceneOutputFilename(
  prefix: string,
  customBaseName: string | undefined,
  sceneIndex: number
): string {
  const cleanCustom = customBaseName ? sanitizeFilenameBase(customBaseName, 80) : '';
  const base = cleanCustom || formatDefaultSceneOutputName(prefix, sceneIndex);
  return `${base}.mp4`;
}

/**
 * Deterministic fingerprint of scene content + media slot sequence/durations + video settings + VO hash
 * so rendered per-scene MP4 clips are reused automatically without unnecessary re-renders.
 */
export function computeSceneRenderFingerprint(
  row: TimestampRow,
  slots: SceneMediaSlot[],
  settings: VideoSettings,
  voHash: string
): string {
  const payload = JSON.stringify({
    v: 5,
    settingsFp: videoSettingsFingerprint(settings),
    voHash,
    startMs: row.startMs,
    endMs: row.endMs,
    text: settings.showSubtitles ? row.text : '',
    slots: slots.map((s) => ({
      id: s.serverFileId || `${s.filename}:${s.size}`,
      kind: s.kind,
      fit: s.fit,
      dur: s.durationMs,
      motion: s.motion ?? null,
    })),
  });

  // Fast deterministic 64-bit FNV-1a dual hash hex (browser-sync, zero async overhead)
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
