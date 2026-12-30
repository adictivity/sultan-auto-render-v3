import type { TimestampRow } from '../types';
import { getMediaKindFromFile, MIN_SLOT_DURATION_MS } from './duration';
import type { ParsedScheduleSheet, ScheduleVisualShot } from './scheduleImport';

export type MediaPriorityMode =
  | 'video_fallback_image'
  | 'image_only'
  | 'video_only'
  | 'image_fallback_video';

export type ExistingSceneMode = 'replace' | 'fill_empty';

export type SceneMatchMethod =
  | 'exact_time'
  | 'text_match'
  | 'overlap_time'
  | 'sequential'
  | 'unmatched';

export interface MatchedShotItem {
  shot: ScheduleVisualShot;
  status: 'matched' | 'missing' | 'no_filename';
  file: File | null;
  matchedKind: 'video' | 'image' | null;
  isFallback: boolean;
  extensionAdjusted: boolean;
  expectedPrimary: string;
  expectedFallback: string;
  rawDurationMs: number | null;
  assignedDurationMs: number;
}

export interface SceneAutoMatchPlan {
  sceneId: string;
  sceneIndex: number; // 0-based index in active timestamps
  row: TimestampRow;
  targetMs: number;
  hasExistingMedia: boolean;
  willSkipExisting: boolean;
  matchMethod: SceneMatchMethod;
  matchLabel: string;
  sheetName: string | null;
  scheduleTimestampRaw: string | null;
  shots: MatchedShotItem[];
  matchedSlots: MatchedShotItem[];
  missingShots: MatchedShotItem[];
  durationAdjusted: boolean;
  durationDeltaMs: number;
}

export interface UnmatchedScheduleGroup {
  sheetName: string;
  narrationTimestampRaw: string;
  narrationText: string;
  shotCount: number;
}

export interface AutoMatchSummary {
  totalScenes: number;
  matchedSceneCount: number;
  applicableSceneCount: number; // scenes that actually have >=1 matched file & won't be skipped
  skippedExistingSceneCount: number;
  unmatchedSceneCount: number;
  totalScheduleShots: number;
  totalMatchedFiles: number;
  matchedVideoCount: number;
  matchedImageCount: number;
  fallbackToImageCount: number;
  fallbackToVideoCount: number;
  missingShotCount: number;
  unusedLocalFileCount: number;
  scenePlans: SceneAutoMatchPlan[];
  unmatchedScheduleGroups: UnmatchedScheduleGroup[];
  unusedLocalFiles: File[];
}

export interface AutoAssignScenePayload {
  sceneId: string;
  slots: Array<{
    file: File;
    durationMs: number;
  }>;
}

// ============================================================================
// Helpers
// ============================================================================

function normalizeTextForMatch(raw: string): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function computeTextSimilarity(a: string, b: string): number {
  const na = normalizeTextForMatch(a);
  const nb = normalizeTextForMatch(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  if (na.includes(nb) || nb.includes(na)) {
    const ratio = Math.min(na.length, nb.length) / Math.max(na.length, nb.length);
    return Math.max(0.75, ratio);
  }
  const wordsA = new Set(na.split(' ').filter((w) => w.length > 1));
  const wordsB = new Set(nb.split(' ').filter((w) => w.length > 1));
  if (wordsA.size === 0 || wordsB.size === 0) return 0;

  let intersection = 0;
  for (const w of wordsA) {
    if (wordsB.has(w)) intersection++;
  }
  const union = wordsA.size + wordsB.size - intersection;
  return union > 0 ? intersection / union : 0;
}

function stripPathAndNormalize(raw: string): string {
  const cleaned = String(raw ?? '')
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/');
  const slashIdx = cleaned.lastIndexOf('/');
  return (slashIdx >= 0 ? cleaned.slice(slashIdx + 1) : cleaned).trim();
}

function getBasenameLower(filename: string): string {
  const lower = filename.toLowerCase();
  const dotIdx = lower.lastIndexOf('.');
  return dotIdx > 0 ? lower.slice(0, dotIdx) : lower;
}

interface MediaFileIndex {
  byExactLower: Map<string, File>;
  byKindAndBasename: Map<string, File>;
}

function buildMediaFileIndex(files: File[]): MediaFileIndex {
  const byExactLower = new Map<string, File>();
  const byKindAndBasename = new Map<string, File>();

  for (const file of files) {
    const kind = getMediaKindFromFile(file);
    if (!kind) continue;
    const exactKey = file.name.trim().toLowerCase();
    if (!byExactLower.has(exactKey)) {
      byExactLower.set(exactKey, file);
    }
    const baseKey = `${kind}:${getBasenameLower(file.name.trim())}`;
    if (!byKindAndBasename.has(baseKey)) {
      byKindAndBasename.set(baseKey, file);
    }
  }

  return { byExactLower, byKindAndBasename };
}

function lookupLocalMediaFile(
  index: MediaFileIndex,
  rawExpectedName: string,
  expectedKind: 'video' | 'image'
): { file: File; extensionAdjusted: boolean } | null {
  const cleanName = stripPathAndNormalize(rawExpectedName);
  if (!cleanName) return null;

  const exact = index.byExactLower.get(cleanName.toLowerCase());
  if (exact && getMediaKindFromFile(exact) === expectedKind) {
    return { file: exact, extensionAdjusted: false };
  }

  const byBase = index.byKindAndBasename.get(
    `${expectedKind}:${getBasenameLower(cleanName)}`
  );
  if (byBase) {
    return { file: byBase, extensionAdjusted: true };
  }

  return null;
}

/**
 * Proportionally allocates `targetMs` across `rawDurations` while conserving
 * exact integer sum === targetMs and respecting MIN_SLOT_DURATION_MS when feasible.
 */
function allocateDurationsToTarget(
  rawDurations: number[],
  targetMs: number
): { assigned: number[]; adjusted: boolean; deltaMs: number } {
  const n = rawDurations.length;
  if (n === 0) return { assigned: [], adjusted: false, deltaMs: 0 };

  const safeTarget = Math.max(100, Math.round(targetMs));
  if (n === 1) {
    const raw0 = Math.round(rawDurations[0] || safeTarget);
    const delta = safeTarget - raw0;
    return {
      assigned: [safeTarget],
      adjusted: Math.abs(delta) > 5,
      deltaMs: delta,
    };
  }

  const sanitized = rawDurations.map((d) =>
    Number.isFinite(d) && d > 0 ? Math.round(d) : Math.round(safeTarget / n)
  );
  const rawSum = sanitized.reduce((a, b) => a + b, 0);
  const deltaMs = safeTarget - rawSum;

  const minFloor = Math.min(MIN_SLOT_DURATION_MS, Math.floor(safeTarget / n));

  // If raw durations already match target exactly and obey minimum slot floor
  if (rawSum === safeTarget && sanitized.every((d) => d >= minFloor)) {
    return { assigned: sanitized, adjusted: false, deltaMs: 0 };
  }

  // If difference is tiny (<= 5ms) and all slots >= minFloor, absorb into the last slot cleanly
  if (Math.abs(deltaMs) <= 5 && sanitized.every((d) => d >= minFloor)) {
    const copy = [...sanitized];
    if (copy[n - 1] + deltaMs >= minFloor) {
      copy[n - 1] += deltaMs;
      return { assigned: copy, adjusted: false, deltaMs };
    }
  }

  // Smooth proportional scaling with floor protection and largest-remainder integer conservation
  const surplus = safeTarget - n * minFloor;
  if (surplus <= 0) {
    const base = Math.floor(safeTarget / n);
    const rem = safeTarget - base * n;
    const even = sanitized.map((_, idx) => base + (idx < rem ? 1 : 0));
    return { assigned: even, adjusted: true, deltaMs };
  }

  const weights = sanitized.map((d) => Math.max(1, d));
  const weightSum = weights.reduce((a, b) => a + b, 0);

  // First try direct proportional scaling of full durations, then clamp to minFloor if needed
  const scaledExact = weights.map((w) => (safeTarget * w) / weightSum);
  const needsFloorClamp = scaledExact.some((v) => v < minFloor);

  let assigned: number[];
  if (!needsFloorClamp) {
    const floored = scaledExact.map((v) => Math.floor(v));
    const leftover = safeTarget - floored.reduce((a, b) => a + b, 0);
    const order = scaledExact
      .map((v, idx) => ({ idx, frac: v - floored[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < leftover; i++) {
      floored[order[i % n].idx] += 1;
    }
    assigned = floored;
  } else {
    const surplusWeights = sanitized.map((d) => Math.max(1, d - minFloor));
    const swSum = surplusWeights.reduce((a, b) => a + b, 0);
    const exactExtras = surplusWeights.map((w) =>
      swSum > 0 ? (surplus * w) / swSum : surplus / n
    );
    const flooredExtras = exactExtras.map((v) => Math.floor(v));
    const leftover = surplus - flooredExtras.reduce((a, b) => a + b, 0);
    const order = exactExtras
      .map((v, idx) => ({ idx, frac: v - flooredExtras[idx] }))
      .sort((a, b) => b.frac - a.frac);
    for (let i = 0; i < leftover; i++) {
      flooredExtras[order[i % n].idx] += 1;
    }
    assigned = flooredExtras.map((e) => minFloor + e);
  }

  return {
    assigned,
    adjusted: Math.abs(deltaMs) > 5 || needsFloorClamp,
    deltaMs,
  };
}

// ============================================================================
// Grouping Shots Across 1 or More Selected Sheets
// ============================================================================

interface ScheduleVoGroup {
  groupIndex: number;
  sheetName: string;
  startMs: number | null;
  endMs: number | null;
  narrationTimestampRaw: string;
  narrationText: string;
  shots: ScheduleVisualShot[];
}

function buildScheduleVoGroups(selectedSheets: ParsedScheduleSheet[]): ScheduleVoGroup[] {
  const groups: ScheduleVoGroup[] = [];
  let cumulativeOffsetMs = 0;

  for (const sheet of selectedSheets) {
    if (!sheet.isValidSchedule || sheet.shots.length === 0) continue;

    let sheetMaxEndMs = 0;
    let currentGroup: ScheduleVoGroup | null = null;
    let currentKey = '';

    for (const shot of sheet.shots) {
      const shiftedStart =
        shot.narrationStartMs !== null ? shot.narrationStartMs + cumulativeOffsetMs : null;
      const shiftedEnd =
        shot.narrationEndMs !== null ? shot.narrationEndMs + cumulativeOffsetMs : null;

      if (shot.narrationEndMs !== null && shot.narrationEndMs > sheetMaxEndMs) {
        sheetMaxEndMs = shot.narrationEndMs;
      }

      const key =
        shiftedStart !== null && shiftedEnd !== null
          ? `${sheet.name}::${shiftedStart}-${shiftedEnd}`
          : `${sheet.name}::text::${normalizeTextForMatch(shot.narrationText).slice(0, 80)}`;

      if (!currentGroup || key !== currentKey) {
        currentGroup = {
          groupIndex: groups.length,
          sheetName: sheet.name,
          startMs: shiftedStart,
          endMs: shiftedEnd,
          narrationTimestampRaw: shot.narrationTimestampRaw,
          narrationText: shot.narrationText,
          shots: [shot],
        };
        groups.push(currentGroup);
        currentKey = key;
      } else {
        currentGroup.shots.push(shot);
        if (!currentGroup.narrationText && shot.narrationText) {
          currentGroup.narrationText = shot.narrationText;
        }
      }
    }

    // Advance cumulative offset for multi-sheet combined VO workflows
    cumulativeOffsetMs += sheetMaxEndMs > 0 ? sheetMaxEndMs : sheet.totalDurationMs;
  }

  return groups;
}

// ============================================================================
// Main Auto-Match Planner
// ============================================================================

export function computeAutoMediaMatchPlan(params: {
  timestamps: TimestampRow[];
  existingSceneMediaMap: Record<string, { length: number } | undefined>;
  selectedSheets: ParsedScheduleSheet[];
  localFiles: File[];
  priorityMode: MediaPriorityMode;
  existingSceneMode: ExistingSceneMode;
  allowSequentialFallback?: boolean;
}): AutoMatchSummary {
  const {
    timestamps,
    existingSceneMediaMap,
    selectedSheets,
    localFiles,
    priorityMode,
    existingSceneMode,
    allowSequentialFallback = true,
  } = params;

  const groups = buildScheduleVoGroups(selectedSheets);
  const fileIndex = buildMediaFileIndex(localFiles);

  // One-to-one mapping: rowIndex -> { group, method, label }
  const rowAssignments = new Map<
    number,
    { group: ScheduleVoGroup; method: SceneMatchMethod; label: string }
  >();
  const usedGroupIndices = new Set<number>();

  // Pass 1: Exact / near-exact timestamp match (<= 250ms tolerance on both edges)
  for (let rIdx = 0; rIdx < timestamps.length; rIdx++) {
    const row = timestamps[rIdx];
    let bestGroup: ScheduleVoGroup | null = null;
    let bestErr = Infinity;

    for (const g of groups) {
      if (usedGroupIndices.has(g.groupIndex)) continue;
      if (g.startMs === null || g.endMs === null) continue;
      const startDiff = Math.abs(row.startMs - g.startMs);
      const endDiff = Math.abs(row.endMs - g.endMs);
      if (startDiff <= 250 && endDiff <= 250) {
        const totalErr = startDiff + endDiff;
        if (totalErr < bestErr) {
          bestErr = totalErr;
          bestGroup = g;
        }
      }
    }

    if (bestGroup) {
      usedGroupIndices.add(bestGroup.groupIndex);
      rowAssignments.set(rIdx, {
        group: bestGroup,
        method: 'exact_time',
        label: bestErr === 0 ? 'Cocok Timestamp Persis' : `Cocok Timestamp (±${Math.round(bestErr / 2)} ms)`,
      });
    }
  }

  // Pass 2: Narration text similarity match (resilient to Step 1 boundary shifts!)
  for (let rIdx = 0; rIdx < timestamps.length; rIdx++) {
    if (rowAssignments.has(rIdx)) continue;
    const row = timestamps[rIdx];
    if (!row.text.trim()) continue;

    let bestGroup: ScheduleVoGroup | null = null;
    let bestScore = 0;

    for (const g of groups) {
      if (usedGroupIndices.has(g.groupIndex)) continue;
      if (!g.narrationText.trim()) continue;
      const score = computeTextSimilarity(row.text, g.narrationText);
      if (score >= 0.65 && score > bestScore) {
        bestScore = score;
        bestGroup = g;
      }
    }

    if (bestGroup) {
      usedGroupIndices.add(bestGroup.groupIndex);
      rowAssignments.set(rIdx, {
        group: bestGroup,
        method: 'text_match',
        label:
          bestScore >= 0.98
            ? 'Cocok Teks Narasi'
            : `Cocok Teks Narasi (${Math.round(bestScore * 100)}%)`,
      });
    }
  }

  // Pass 3: Strong time interval overlap (>= 60% of shorter interval)
  for (let rIdx = 0; rIdx < timestamps.length; rIdx++) {
    if (rowAssignments.has(rIdx)) continue;
    const row = timestamps[rIdx];

    let bestGroup: ScheduleVoGroup | null = null;
    let bestOverlapRatio = 0;

    for (const g of groups) {
      if (usedGroupIndices.has(g.groupIndex)) continue;
      if (g.startMs === null || g.endMs === null) continue;
      const overlapStart = Math.max(row.startMs, g.startMs);
      const overlapEnd = Math.min(row.endMs, g.endMs);
      const overlap = Math.max(0, overlapEnd - overlapStart);
      if (overlap <= 0) continue;

      const minDur = Math.max(1, Math.min(row.endMs - row.startMs, g.endMs - g.startMs));
      const ratio = overlap / minDur;
      if (ratio >= 0.6 && ratio > bestOverlapRatio) {
        bestOverlapRatio = ratio;
        bestGroup = g;
      }
    }

    if (bestGroup) {
      usedGroupIndices.add(bestGroup.groupIndex);
      rowAssignments.set(rIdx, {
        group: bestGroup,
        method: 'overlap_time',
        label: `Cocok Rentang Waktu (${Math.round(bestOverlapRatio * 100)}%)`,
      });
    }
  }

  // Pass 4: Optional sequential index fallback for remaining unmatched rows & groups
  if (allowSequentialFallback) {
    const remainingGroups = groups.filter((g) => !usedGroupIndices.has(g.groupIndex));
    const remainingRowIndices = timestamps
      .map((_, idx) => idx)
      .filter((idx) => !rowAssignments.has(idx));

    const pairCount = Math.min(remainingGroups.length, remainingRowIndices.length);
    for (let i = 0; i < pairCount; i++) {
      const rIdx = remainingRowIndices[i];
      const g = remainingGroups[i];
      usedGroupIndices.add(g.groupIndex);
      rowAssignments.set(rIdx, {
        group: g,
        method: 'sequential',
        label: `Fallback Urutan Grup #${g.groupIndex + 1}`,
      });
    }
  }

  // Resolve local media files and compute per-scene duration allocations
  const usedLocalFileSet = new Set<File>();
  const scenePlans: SceneAutoMatchPlan[] = [];

  let matchedSceneCount = 0;
  let applicableSceneCount = 0;
  let skippedExistingSceneCount = 0;
  let totalScheduleShots = 0;
  let totalMatchedFiles = 0;
  let matchedVideoCount = 0;
  let matchedImageCount = 0;
  let fallbackToImageCount = 0;
  let fallbackToVideoCount = 0;
  let missingShotCount = 0;

  for (let rIdx = 0; rIdx < timestamps.length; rIdx++) {
    const row = timestamps[rIdx];
    const targetMs = Math.max(100, row.endMs - row.startMs);
    const hasExistingMedia = (existingSceneMediaMap[row.id]?.length ?? 0) > 0;
    const assignment = rowAssignments.get(rIdx);

    if (!assignment) {
      scenePlans.push({
        sceneId: row.id,
        sceneIndex: rIdx,
        row,
        targetMs,
        hasExistingMedia,
        willSkipExisting: false,
        matchMethod: 'unmatched',
        matchLabel: 'Tidak ada di jadwal terpilih',
        sheetName: null,
        scheduleTimestampRaw: null,
        shots: [],
        matchedSlots: [],
        missingShots: [],
        durationAdjusted: false,
        durationDeltaMs: 0,
      });
      continue;
    }

    matchedSceneCount++;
    const willSkipExisting = existingSceneMode === 'fill_empty' && hasExistingMedia;
    if (willSkipExisting) skippedExistingSceneCount++;

    const { group, method, label } = assignment;
    const shotItems: MatchedShotItem[] = [];

    for (const shot of group.shots) {
      totalScheduleShots++;
      const imgName = stripPathAndNormalize(shot.imageFilename);
      const vidName = stripPathAndNormalize(shot.videoFilename);

      let expectedPrimary = '';
      let expectedFallback = '';
      let matchedFile: File | null = null;
      let matchedKind: 'video' | 'image' | null = null;
      let isFallback = false;
      let extensionAdjusted = false;

      if (priorityMode === 'video_fallback_image') {
        expectedPrimary = vidName || imgName;
        expectedFallback = vidName && imgName ? imgName : '';
        const vidHit = vidName ? lookupLocalMediaFile(fileIndex, vidName, 'video') : null;
        if (vidHit) {
          matchedFile = vidHit.file;
          matchedKind = 'video';
          extensionAdjusted = vidHit.extensionAdjusted;
        } else if (imgName) {
          const imgHit = lookupLocalMediaFile(fileIndex, imgName, 'image');
          if (imgHit) {
            matchedFile = imgHit.file;
            matchedKind = 'image';
            isFallback = Boolean(vidName);
            extensionAdjusted = imgHit.extensionAdjusted;
          }
        }
      } else if (priorityMode === 'image_fallback_video') {
        expectedPrimary = imgName || vidName;
        expectedFallback = imgName && vidName ? vidName : '';
        const imgHit = imgName ? lookupLocalMediaFile(fileIndex, imgName, 'image') : null;
        if (imgHit) {
          matchedFile = imgHit.file;
          matchedKind = 'image';
          extensionAdjusted = imgHit.extensionAdjusted;
        } else if (vidName) {
          const vidHit = lookupLocalMediaFile(fileIndex, vidName, 'video');
          if (vidHit) {
            matchedFile = vidHit.file;
            matchedKind = 'video';
            isFallback = Boolean(imgName);
            extensionAdjusted = vidHit.extensionAdjusted;
          }
        }
      } else if (priorityMode === 'image_only') {
        expectedPrimary = imgName;
        const imgHit = imgName ? lookupLocalMediaFile(fileIndex, imgName, 'image') : null;
        if (imgHit) {
          matchedFile = imgHit.file;
          matchedKind = 'image';
          extensionAdjusted = imgHit.extensionAdjusted;
        }
      } else {
        // video_only
        expectedPrimary = vidName;
        const vidHit = vidName ? lookupLocalMediaFile(fileIndex, vidName, 'video') : null;
        if (vidHit) {
          matchedFile = vidHit.file;
          matchedKind = 'video';
          extensionAdjusted = vidHit.extensionAdjusted;
        }
      }

      const status: MatchedShotItem['status'] = matchedFile
        ? 'matched'
        : expectedPrimary
          ? 'missing'
          : 'no_filename';

      shotItems.push({
        shot,
        status,
        file: matchedFile,
        matchedKind,
        isFallback,
        extensionAdjusted,
        expectedPrimary,
        expectedFallback,
        rawDurationMs: shot.durationMs,
        assignedDurationMs: 0,
      });
    }

    const matchedSlots = shotItems.filter((s) => s.status === 'matched' && s.file !== null);
    const missingShots = shotItems.filter((s) => s.status === 'missing');

    // Allocate slot durations for matched media in this scene
    const fallbackPerSlot =
      matchedSlots.length > 0 ? Math.round(targetMs / matchedSlots.length) : targetMs;
    const rawDurations = matchedSlots.map((s) => s.rawDurationMs ?? fallbackPerSlot);
    const alloc = allocateDurationsToTarget(rawDurations, targetMs);

    matchedSlots.forEach((slotItem, idx) => {
      slotItem.assignedDurationMs = alloc.assigned[idx] ?? fallbackPerSlot;
    });

    if (!willSkipExisting && matchedSlots.length > 0) {
      applicableSceneCount++;
      for (const m of matchedSlots) {
        totalMatchedFiles++;
        if (m.file) usedLocalFileSet.add(m.file);
        if (m.matchedKind === 'video') {
          matchedVideoCount++;
          if (m.isFallback) fallbackToVideoCount++;
        } else if (m.matchedKind === 'image') {
          matchedImageCount++;
          if (m.isFallback) fallbackToImageCount++;
        }
      }
    }

    if (!willSkipExisting) {
      missingShotCount += missingShots.length;
    }

    scenePlans.push({
      sceneId: row.id,
      sceneIndex: rIdx,
      row,
      targetMs,
      hasExistingMedia,
      willSkipExisting,
      matchMethod: method,
      matchLabel: label,
      sheetName: group.sheetName,
      scheduleTimestampRaw: group.narrationTimestampRaw || null,
      shots: shotItems,
      matchedSlots,
      missingShots,
      durationAdjusted: alloc.adjusted,
      durationDeltaMs: alloc.deltaMs,
    });
  }

  const unmatchedScheduleGroups: UnmatchedScheduleGroup[] = groups
    .filter((g) => !usedGroupIndices.has(g.groupIndex))
    .map((g) => ({
      sheetName: g.sheetName,
      narrationTimestampRaw: g.narrationTimestampRaw,
      narrationText: g.narrationText,
      shotCount: g.shots.length,
    }));

  const unusedLocalFiles = localFiles.filter((f) => !usedLocalFileSet.has(f));

  return {
    totalScenes: timestamps.length,
    matchedSceneCount,
    applicableSceneCount,
    skippedExistingSceneCount,
    unmatchedSceneCount: timestamps.length - matchedSceneCount,
    totalScheduleShots,
    totalMatchedFiles,
    matchedVideoCount,
    matchedImageCount,
    fallbackToImageCount,
    fallbackToVideoCount,
    missingShotCount,
    unusedLocalFileCount: unusedLocalFiles.length,
    scenePlans,
    unmatchedScheduleGroups,
    unusedLocalFiles,
  };
}

export function buildApplyPayloads(summary: AutoMatchSummary): AutoAssignScenePayload[] {
  const payloads: AutoAssignScenePayload[] = [];
  for (const plan of summary.scenePlans) {
    if (plan.willSkipExisting || plan.matchedSlots.length === 0) continue;
    payloads.push({
      sceneId: plan.sceneId,
      slots: plan.matchedSlots
        .filter((s): s is MatchedShotItem & { file: File } => s.file !== null)
        .map((s) => ({
          file: s.file,
          durationMs: s.assignedDurationMs,
        })),
    });
  }
  return payloads;
}
