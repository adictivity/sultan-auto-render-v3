import type { AlignedWordToken, WordTiming } from '../types';

export function normalizeWordToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^[^a-z0-9\u00c0-\u024f]+|[^a-z0-9\u00c0-\u024f]+$/gi, '')
    .trim();
}

function editDistance(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function wordSimilarityScore(tokenNorm: string, wordNorm: string): number {
  if (!tokenNorm || !wordNorm) return -1;
  if (tokenNorm === wordNorm) return 4;
  if (tokenNorm.length >= 3 && wordNorm.length >= 3) {
    if (tokenNorm.startsWith(wordNorm) || wordNorm.startsWith(tokenNorm)) return 2.5;
    const dist = editDistance(tokenNorm, wordNorm);
    if (dist <= 1) return 2;
    if (dist <= 2 && Math.max(tokenNorm.length, wordNorm.length) >= 6) return 1;
  }
  return -2;
}

/**
 * 1:1 text-based word alignment between displayed sentence tokens and LLM word timings.
 * Never uses raw array indexing (scene.words[wordIdx]); instead computes a monotonic
 * dynamic-programming alignment by normalized word text, then interpolates any unmatched
 * words strictly inside neighboring matched anchors and [segmentStartMs, segmentEndMs].
 */
export function alignWordsToTokens(
  text: string,
  llmWords: WordTiming[] | undefined,
  segmentStartMs: number,
  segmentEndMs: number
): AlignedWordToken[] {
  const displayTokens = text
    .trim()
    .split(/\s+/)
    .filter((t) => t.length > 0);

  if (displayTokens.length === 0) return [];

  const duration = Math.max(100, segmentEndMs - segmentStartMs);
  const cleanWords = (llmWords ?? [])
    .filter((w) => w && typeof w.word === 'string' && w.word.trim().length > 0)
    .map((w) => ({
      word: w.word.trim(),
      norm: normalizeWordToken(w.word),
      startMs: Math.max(segmentStartMs, Math.min(segmentEndMs, Math.round(w.startMs))),
      endMs: Math.max(segmentStartMs, Math.min(segmentEndMs, Math.round(w.endMs))),
    }))
    .filter((w) => w.endMs >= w.startMs);

  const matchedMap = new Map<number, { startMs: number; endMs: number }>();

  if (cleanWords.length > 0) {
    const n = displayTokens.length;
    const m = cleanWords.length;
    const tokenNorms = displayTokens.map(normalizeWordToken);

    // DP alignment matrix (n+1) x (m+1)
    const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
    const trace: Uint8Array[] = Array.from({ length: n + 1 }, () => new Uint8Array(m + 1));

    const GAP_PENALTY = -0.6;
    for (let i = 1; i <= n; i++) {
      dp[i][0] = i * GAP_PENALTY;
      trace[i][0] = 1; // up (skip display token)
    }
    for (let j = 1; j <= m; j++) {
      dp[0][j] = j * GAP_PENALTY;
      trace[0][j] = 2; // left (skip llm word)
    }

    for (let i = 1; i <= n; i++) {
      for (let j = 1; j <= m; j++) {
        const matchScore = dp[i - 1][j - 1] + wordSimilarityScore(tokenNorms[i - 1], cleanWords[j - 1].norm);
        const skipToken = dp[i - 1][j] + GAP_PENALTY;
        const skipWord = dp[i][j - 1] + GAP_PENALTY;

        if (matchScore >= skipToken && matchScore >= skipWord) {
          dp[i][j] = matchScore;
          trace[i][j] = 3; // diag
        } else if (skipToken >= skipWord) {
          dp[i][j] = skipToken;
          trace[i][j] = 1; // up
        } else {
          dp[i][j] = skipWord;
          trace[i][j] = 2; // left
        }
      }
    }

    // Backtrack
    let i = n;
    let j = m;
    while (i > 0 && j > 0) {
      const dir = trace[i][j];
      if (dir === 3) {
        const sim = wordSimilarityScore(tokenNorms[i - 1], cleanWords[j - 1].norm);
        if (sim > 0) {
          matchedMap.set(i - 1, {
            startMs: cleanWords[j - 1].startMs,
            endMs: cleanWords[j - 1].endMs,
          });
        }
        i--;
        j--;
      } else if (dir === 1) {
        i--;
      } else {
        j--;
      }
    }
  }

  // Build aligned array and smoothly interpolate any unmatched spans between anchors
  const result: AlignedWordToken[] = displayTokens.map((displayWord, idx) => {
    const m = matchedMap.get(idx);
    return {
      index: idx,
      displayWord,
      normalized: normalizeWordToken(displayWord),
      startMs: m ? m.startMs : segmentStartMs,
      endMs: m ? m.endMs : segmentEndMs,
      matched: Boolean(m),
    };
  });

  // Fill unmatched ranges proportionally by character weight between nearest anchors
  let idx = 0;
  while (idx < result.length) {
    if (result[idx].matched) {
      idx++;
      continue;
    }
    const runStart = idx;
    while (idx < result.length && !result[idx].matched) {
      idx++;
    }
    const runEnd = idx - 1;

    const anchorStartMs = runStart > 0 ? result[runStart - 1].endMs : segmentStartMs;
    const anchorEndMs = idx < result.length ? result[idx].startMs : segmentEndMs;
    const spanMs = Math.max(0, anchorEndMs - anchorStartMs);

    let totalWeight = 0;
    for (let k = runStart; k <= runEnd; k++) {
      totalWeight += Math.max(2, result[k].normalized.length || result[k].displayWord.length);
    }

    let cursorMs = anchorStartMs;
    for (let k = runStart; k <= runEnd; k++) {
      const w = Math.max(2, result[k].normalized.length || result[k].displayWord.length);
      const tokenDur = totalWeight > 0 ? (spanMs * w) / totalWeight : duration / result.length;
      result[k].startMs = Math.round(cursorMs);
      cursorMs += tokenDur;
      result[k].endMs = Math.round(cursorMs);
    }
  }

  // Enforce monotonic ordering within [segmentStartMs, segmentEndMs]
  for (let k = 0; k < result.length; k++) {
    result[k].startMs = Math.max(segmentStartMs, Math.min(segmentEndMs, result[k].startMs));
    result[k].endMs = Math.max(result[k].startMs, Math.min(segmentEndMs, result[k].endMs));
    if (k > 0 && result[k].startMs < result[k - 1].startMs) {
      result[k].startMs = result[k - 1].startMs;
      if (result[k].endMs < result[k].startMs) {
        result[k].endMs = result[k].startMs;
      }
    }
  }

  return result;
}
