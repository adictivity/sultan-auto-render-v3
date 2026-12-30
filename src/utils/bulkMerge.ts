import type { BoundaryCheckResult, TimestampRow, WordTiming } from '../types';

export type BulkMergeMode = 'by_count' | 'by_duration';
export type TrailingRemainderMode = 'keep_separate' | 'merge_into_last';

export interface BulkMergeGroup {
  groupIndex: number; // 0-based index of resulting merged row
  sourceIndices: number[]; // 0-based indices into original rows
  sourceNumbersLabel: string; // e.g. "#1 + #2", "#3–#5", "#9"
  startMs: number;
  endMs: number;
  durationMs: number;
  mergedText: string;
  mergedWords: WordTiming[];
  sourceRows: TimestampRow[];
  isMerged: boolean;
  endBoundaryIndex: number | null; // index in original boundaryChecks after last row of this group
  endBoundaryStatus: 'safe' | 'needs_review' | 'unchecked' | 'end_of_audio';
  attachedMediaSceneCount: number;
}

export interface BulkMergeStats {
  originalCount: number;
  resultingCount: number;
  mergedGroupCount: number;
  avgBeforeMs: number;
  avgAfterMs: number;
  minAfterMs: number;
  maxAfterMs: number;
  eliminatedRiskyBoundaries: number;
}

/**
 * Mode 1: Merge every `groupSize` consecutive rows (e.g. 1+2, 3+4, 5+6...).
 * Returns `mergeAfter` array of length `Math.max(0, rowCount - 1)` where
 * `mergeAfter[i] === true` dissolves the boundary between row `i` and row `i + 1`.
 */
export function computeMergeAfterByCount(
  rowCount: number,
  groupSize: number,
  remainderMode: TrailingRemainderMode
): boolean[] {
  if (rowCount <= 1) return [];
  const safeN = Math.max(2, Math.min(20, Math.round(groupSize)));
  const chunks: number[][] = [];

  for (let i = 0; i < rowCount; i += safeN) {
    const chunk: number[] = [];
    for (let j = i; j < Math.min(rowCount, i + safeN); j++) {
      chunk.push(j);
    }
    chunks.push(chunk);
  }

  if (
    remainderMode === 'merge_into_last' &&
    chunks.length >= 2 &&
    chunks[chunks.length - 1].length < safeN
  ) {
    const tail = chunks.pop()!;
    chunks[chunks.length - 1].push(...tail);
  }

  return chunksToMergeAfter(rowCount, chunks);
}

/**
 * Mode 2: Globally optimal Dynamic Programming duration grouping.
 * Groups short consecutive sentences toward `targetSec` while respecting `maxSec`
 * and optionally preferring verified safe silence boundaries (and merging across risky ones!).
 */
export function computeMergeAfterByDuration(
  rows: TimestampRow[],
  options: {
    targetSec: number;
    maxSec: number;
    preferSafeBoundaries: boolean;
    boundaryChecks?: Map<number, BoundaryCheckResult>;
  }
): boolean[] {
  const n = rows.length;
  if (n <= 1) return [];

  const targetSec = Math.max(2, Math.min(60, Number.isFinite(options.targetSec) ? options.targetSec : 10));
  const maxSec = Math.max(targetSec, Math.min(120, Number.isFinite(options.maxSec) ? options.maxSec : targetSec + 3));
  const minComfortSec = Math.max(2.5, targetSec * 0.55);
  const { preferSafeBoundaries, boundaryChecks } = options;

  // dp[k] = minimum cost to partition rows[0..k-1]
  const dp = new Array<number>(n + 1).fill(Infinity);
  const prevCut = new Array<number>(n + 1).fill(0);
  dp[0] = 0;

  for (let end = 1; end <= n; end++) {
    // Try grouping rows[start..end-1] as one merged scene
    for (let start = end - 1; start >= 0; start--) {
      const durSec = Math.max(0.1, (rows[end - 1].endMs - rows[start].startMs) / 1000);

      // Stop expanding backwards once a multi-row group clearly exceeds maxSec + buffer
      if (start < end - 1 && durSec > maxSec * 1.45) {
        break;
      }

      // Base cost: quadratic deviation from targetSec
      const diff = durSec - targetSec;
      let cost = diff * diff;

      // Strong penalty if a multi-row group exceeds maxSec
      if (start < end - 1 && durSec > maxSec) {
        const over = durSec - maxSec;
        cost += 40 + over * over * 12;
      }

      // Penalty for very short orphan groups (unless single segment already short & forced)
      if (durSec < minComfortSec) {
        const under = minComfortSec - durSec;
        cost += under * under * 2.2;
      }

      // Boundary acoustic preference when placing a cut right after row `end - 1`
      if (preferSafeBoundaries && boundaryChecks && end < n) {
        const bCheck = boundaryChecks.get(end - 1);
        if (bCheck) {
          if (bCheck.status === 'safe') {
            cost -= 3.5; // Reward placing cuts on verified safe silences
          } else if (bCheck.status === 'needs_review') {
            cost += 5.5; // Penalize cutting on risky boundaries (encourages merging across them)
          }
        }
      }

      const candidate = dp[start] + cost;
      if (candidate < dp[end]) {
        dp[end] = candidate;
        prevCut[end] = start;
      }
    }
  }

  // Reconstruct optimal chunks
  const chunks: number[][] = [];
  let cursor = n;
  while (cursor > 0) {
    const start = prevCut[cursor];
    const chunk: number[] = [];
    for (let idx = start; idx < cursor; idx++) {
      chunk.push(idx);
    }
    chunks.push(chunk);
    cursor = start;
  }
  chunks.reverse();

  return chunksToMergeAfter(n, chunks);
}

function chunksToMergeAfter(rowCount: number, chunks: number[][]): boolean[] {
  const mergeAfter = new Array<boolean>(Math.max(0, rowCount - 1)).fill(false);
  for (const chunk of chunks) {
    for (let k = 0; k < chunk.length - 1; k++) {
      const idx = chunk[k];
      if (idx >= 0 && idx < mergeAfter.length) {
        mergeAfter[idx] = true;
      }
    }
  }
  return mergeAfter;
}

function formatSourceNumbersLabel(indices: number[]): string {
  if (indices.length === 0) return '';
  if (indices.length === 1) return `#${indices[0] + 1}`;
  if (indices.length === 2) return `#${indices[0] + 1} + #${indices[1] + 1}`;
  return `#${indices[0] + 1}–#${indices[indices.length - 1] + 1} (${indices.length} baris)`;
}

/**
 * Builds rich preview groups from `rows` + `mergeAfter` boolean edge array.
 */
export function buildBulkMergeGroups(
  rows: TimestampRow[],
  mergeAfter: boolean[],
  boundaryChecks?: Map<number, BoundaryCheckResult>,
  sceneMediaMap?: Record<string, { length: number } | undefined>
): BulkMergeGroup[] {
  if (rows.length === 0) return [];
  const groups: BulkMergeGroup[] = [];

  let currentIndices: number[] = [0];

  const flushGroup = () => {
    const sourceRows = currentIndices.map((idx) => rows[idx]);
    const firstRow = sourceRows[0];
    const lastRow = sourceRows[sourceRows.length - 1];
    const lastIdx = currentIndices[currentIndices.length - 1];
    const isLastOverall = lastIdx >= rows.length - 1;

    const mergedText = sourceRows
      .map((r) => r.text.trim())
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim();

    const mergedWords: WordTiming[] = [];
    for (const r of sourceRows) {
      if (r.words && r.words.length > 0) {
        for (const w of r.words) {
          mergedWords.push({ ...w });
        }
      }
    }

    let endBoundaryStatus: BulkMergeGroup['endBoundaryStatus'] = 'end_of_audio';
    if (!isLastOverall) {
      const check = boundaryChecks?.get(lastIdx);
      if (check?.status === 'safe') endBoundaryStatus = 'safe';
      else if (check?.status === 'needs_review') endBoundaryStatus = 'needs_review';
      else endBoundaryStatus = 'unchecked';
    }

    let attachedMediaSceneCount = 0;
    if (sceneMediaMap) {
      for (const r of sourceRows) {
        if ((sceneMediaMap[r.id]?.length ?? 0) > 0) attachedMediaSceneCount++;
      }
    }

    groups.push({
      groupIndex: groups.length,
      sourceIndices: [...currentIndices],
      sourceNumbersLabel: formatSourceNumbersLabel(currentIndices),
      startMs: firstRow.startMs,
      endMs: lastRow.endMs,
      durationMs: Math.max(0, lastRow.endMs - firstRow.startMs),
      mergedText,
      mergedWords,
      sourceRows,
      isMerged: currentIndices.length > 1,
      endBoundaryIndex: isLastOverall ? null : lastIdx,
      endBoundaryStatus,
      attachedMediaSceneCount,
    });
  };

  for (let i = 0; i < rows.length - 1; i++) {
    if (mergeAfter[i]) {
      currentIndices.push(i + 1);
    } else {
      flushGroup();
      currentIndices = [i + 1];
    }
  }
  flushGroup();

  return groups;
}

export function computeBulkMergeStats(
  rows: TimestampRow[],
  groups: BulkMergeGroup[],
  mergeAfter: boolean[],
  boundaryChecks?: Map<number, BoundaryCheckResult>
): BulkMergeStats {
  const originalCount = rows.length;
  const resultingCount = groups.length;
  const mergedGroupCount = groups.filter((g) => g.isMerged).length;

  const totalBeforeMs = rows.reduce((sum, r) => sum + Math.max(0, r.endMs - r.startMs), 0);
  const totalAfterMs = groups.reduce((sum, g) => sum + g.durationMs, 0);

  let minAfterMs = Infinity;
  let maxAfterMs = 0;
  for (const g of groups) {
    if (g.durationMs < minAfterMs) minAfterMs = g.durationMs;
    if (g.durationMs > maxAfterMs) maxAfterMs = g.durationMs;
  }

  let eliminatedRiskyBoundaries = 0;
  if (boundaryChecks) {
    for (let i = 0; i < mergeAfter.length; i++) {
      if (mergeAfter[i] && boundaryChecks.get(i)?.status === 'needs_review') {
        eliminatedRiskyBoundaries++;
      }
    }
  }

  return {
    originalCount,
    resultingCount,
    mergedGroupCount,
    avgBeforeMs: originalCount > 0 ? Math.round(totalBeforeMs / originalCount) : 0,
    avgAfterMs: resultingCount > 0 ? Math.round(totalAfterMs / resultingCount) : 0,
    minAfterMs: Number.isFinite(minAfterMs) ? minAfterMs : 0,
    maxAfterMs,
    eliminatedRiskyBoundaries,
  };
}
