import type {
  AcousticCalibration,
  BoundaryCheckResult,
  ExploratoryMarker,
  SilenceInterval,
  TimestampRow,
} from '../types';

/**
 * Algorithm Version 4: 16 kHz Full-Band + High-Frequency + Peak Tail Completion Guard
 * & True Acoustic Valley Right-Biased Snap.
 *
 * Key upgrades over v3:
 * - Operates on 16 kHz Mono PCM (Nyquist 8 kHz) so 4–8 kHz consonant tails & fricatives
 *   ('s', 'sh', 'f', 't', 'k', 'ch', final release ticks) are fully captured by rmsDb, hfDb, and peakDb.
 * - Tail Completion Guard: EVERY verified cutMs MUST have continuous noise-floor clearance across
 *   full-band RMS, high-frequency pre-emphasized RMS (hfRms), and frame peak for >= TAIL_MARGIN_MS (70 ms)
 *   immediately to the LEFT of cutMs, AND >= ONSET_MARGIN_MS (50 ms) immediately to the RIGHT.
 * - True Acoustic Valley Recovery: Never trusts shifted LLM words[] when actual audio is still decaying;
 *   safely expands search to the nearest true acoustic silence valley without jumping detached spoken words.
 * - Right-Biased Snap (~50–58 ms before Sentence B onset, preferring rightmost clean sub-pause after breaths).
 * - Strict fallback: if no candidate satisfies all acoustic guards, flags `needs_review` (`suggestedMs: null`).
 */
export const BOUNDARY_ALGO_VERSION = 4;
export const ANALYSIS_PCM_SAMPLE_RATE = 16000;
export const TAIL_MARGIN_MS = 70; // 65–75 ms continuous noise-floor clearance after Sentence A tail
export const ONSET_MARGIN_MS = 50; // 45–60 ms clean onset clearance before Sentence B starts
export const MIN_SAFE_INTERIOR_MS = 45;
export const MIN_RAW_SILENCE_MS = TAIL_MARGIN_MS + ONSET_MARGIN_MS + MIN_SAFE_INTERIOR_MS; // 165 ms exact invariant
export const RIGHT_OK_TOLERANCE_MS = 110;

const FRAME_MS = 10;
const HOP_MS = 5;
const EXPLORATORY_MIN_MS = 75;
const BASE_BOUNDARY_SEARCH_MS = 1800;
const EXPANDED_BOUNDARY_SEARCH_MS = 2500;

interface FrameEnvelope {
  hopMs: number;
  rmsDb: Float32Array;
  hfDb: Float32Array;
  peakDb: Float32Array;
}

function percentile(sorted: Float32Array, p: number): number {
  if (sorted.length === 0) return -90;
  const clamped = Math.max(0, Math.min(1, p));
  const idx = clamped * (sorted.length - 1);
  const lo = Math.floor(idx);
  const hi = Math.min(sorted.length - 1, Math.ceil(idx));
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
}

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

function computeFrameEnvelopes(pcm: Int16Array, sampleRate: number): FrameEnvelope {
  const frameSamples = Math.max(16, Math.round((sampleRate * FRAME_MS) / 1000));
  const hopSamples = Math.max(8, Math.round((sampleRate * HOP_MS) / 1000));
  const numFrames = Math.max(1, Math.floor((pcm.length - frameSamples) / hopSamples) + 1);

  const rmsDb = new Float32Array(numFrames);
  const hfDb = new Float32Array(numFrames);
  const peakDb = new Float32Array(numFrames);
  const inv32768 = 1 / 32768;

  for (let f = 0; f < numFrames; f++) {
    const start = f * hopSamples;
    const end = Math.min(pcm.length, start + frameSamples);
    const count = Math.max(1, end - start);

    let sumSq = 0;
    let sumDiffSq = 0;
    let prev = pcm[start] * inv32768;
    let maxAbs = Math.abs(prev);
    sumSq += prev * prev;

    for (let i = start + 1; i < end; i++) {
      const cur = pcm[i] * inv32768;
      const absCur = Math.abs(cur);
      if (absCur > maxAbs) maxAbs = absCur;
      sumSq += cur * cur;
      // First-order pre-emphasis (0.95) highlights 4–8 kHz sibilant/fricative consonant tails at 16 kHz
      const diff = cur - 0.95 * prev;
      sumDiffSq += diff * diff;
      prev = cur;
    }

    const rms = Math.sqrt(sumSq / count);
    const hfRms = Math.sqrt(sumDiffSq / Math.max(1, count - 1));

    rmsDb[f] = rms > 1e-6 ? 20 * Math.log10(rms) : -90;
    hfDb[f] = hfRms > 1e-6 ? 20 * Math.log10(hfRms) : -90;
    peakDb[f] = maxAbs > 1e-6 ? 20 * Math.log10(maxAbs) : -90;
  }

  return { hopMs: HOP_MS, rmsDb, hfDb, peakDb };
}

/**
 * Tail Completion Guard & Onset Clearance Guard:
 * Verifies directly against 16 kHz frame envelopes that:
 * 1. Left window [cutMs - TAIL_MARGIN_MS .. cutMs] has continuous noise-floor silence
 *    across full-band RMS, high-frequency RMS (4–8 kHz consonant energy), AND peak amplitude.
 * 2. Right window [cutMs .. cutMs + ONSET_MARGIN_MS] has continuous noise-floor clearance
 *    before the acoustic onset of the next sentence.
 */
function passesTailAndOnsetGuard(
  cutMs: number,
  env: FrameEnvelope,
  rmsThreshDb: number,
  hfThreshDb: number,
  peakThreshDb: number,
  toleranceDb = 1.0
): boolean {
  const { rmsDb, hfDb, peakDb, hopMs } = env;
  if (rmsDb.length === 0) return false;

  const leftStartMs = Math.max(0, cutMs - TAIL_MARGIN_MS);
  const rightEndMs = cutMs + ONSET_MARGIN_MS;

  const startIdx = clamp(Math.floor(leftStartMs / hopMs), 0, rmsDb.length - 1);
  const endIdx = clamp(Math.ceil((rightEndMs - FRAME_MS) / hopMs), startIdx, rmsDb.length - 1);

  const rmsLim = rmsThreshDb + toleranceDb;
  const hfLim = hfThreshDb + toleranceDb;
  const peakLim = peakThreshDb + toleranceDb + 0.5;

  for (let k = startIdx; k <= endIdx; k++) {
    if (rmsDb[k] > rmsLim || hfDb[k] > hfLim || peakDb[k] > peakLim) {
      return false;
    }
  }
  return true;
}

/**
 * Calibrates spike-resistant speech & noise reference levels from 16 kHz mono Int16 PCM
 * (RMS + High-Frequency Pre-Emphasis + Peak) and extracts verified silences (>= 165 ms)
 * with Tail Completion Guard + RIGHT-BIASED bestCutMs near safeEndMs.
 */
export function analyzeAcousticSilence(
  pcm: Int16Array,
  sampleRate = ANALYSIS_PCM_SAMPLE_RATE
): AcousticCalibration {
  const durationMs = Math.round((pcm.length / sampleRate) * 1000);
  if (pcm.length === 0) {
    return {
      sampleRate,
      durationMs: 0,
      noiseFloorDb: -65,
      speechRefDb: -22,
      silenceRmsThreshDb: -46,
      silenceHfThreshDb: -47,
      silencePeakThreshDb: -36,
      verifiedSilences: [],
      exploratorySilences: [],
    };
  }

  const env = computeFrameEnvelopes(pcm, sampleRate);
  const { rmsDb, hfDb, peakDb, hopMs } = env;

  const nonZeroRms: number[] = [];
  const nonZeroHf: number[] = [];
  const nonZeroPeak: number[] = [];
  for (let i = 0; i < rmsDb.length; i++) {
    if (rmsDb[i] > -88) {
      nonZeroRms.push(rmsDb[i]);
      nonZeroHf.push(hfDb[i]);
      nonZeroPeak.push(peakDb[i]);
    }
  }

  const sortedRms = Float32Array.from(nonZeroRms).sort();
  const sortedHf = Float32Array.from(nonZeroHf).sort();
  const sortedPeak = Float32Array.from(nonZeroPeak).sort();

  const rawNoiseFloorDb = sortedRms.length > 0 ? percentile(sortedRms, 0.12) : -65;
  const noiseFloorDb = clamp(rawNoiseFloorDb, -76, -36);

  const rawHfNoiseDb = sortedHf.length > 0 ? percentile(sortedHf, 0.12) : -68;
  const hfNoiseFloorDb = clamp(rawHfNoiseDb, -78, -38);

  const rawPeakNoiseDb = sortedPeak.length > 0 ? percentile(sortedPeak, 0.12) : -56;
  const peakNoiseFloorDb = clamp(rawPeakNoiseDb, -68, -28);

  // Spike-resistant active speech reference (trimmed median, never p88)
  const activeRms: number[] = [];
  const activeHf: number[] = [];
  const activePeak: number[] = [];
  for (let i = 0; i < rmsDb.length; i++) {
    if (rmsDb[i] > noiseFloorDb + 10) {
      activeRms.push(rmsDb[i]);
      activeHf.push(hfDb[i]);
      activePeak.push(peakDb[i]);
    }
  }

  const sortedActiveRms = Float32Array.from(activeRms).sort();
  const sortedActiveHf = Float32Array.from(activeHf).sort();
  const sortedActivePeak = Float32Array.from(activePeak).sort();

  const trimmedActiveRms =
    sortedActiveRms.length > 20
      ? sortedActiveRms.subarray(0, Math.floor(sortedActiveRms.length * 0.95))
      : sortedActiveRms;
  const trimmedActiveHf =
    sortedActiveHf.length > 20
      ? sortedActiveHf.subarray(0, Math.floor(sortedActiveHf.length * 0.95))
      : sortedActiveHf;
  const trimmedActivePeak =
    sortedActivePeak.length > 20
      ? sortedActivePeak.subarray(0, Math.floor(sortedActivePeak.length * 0.95))
      : sortedActivePeak;

  const speechRefDb =
    trimmedActiveRms.length > 0
      ? clamp(percentile(trimmedActiveRms, 0.5), noiseFloorDb + 14, -10)
      : noiseFloorDb + 24;

  const hfSpeechRefDb =
    trimmedActiveHf.length > 0
      ? clamp(percentile(trimmedActiveHf, 0.5), hfNoiseFloorDb + 12, -12)
      : hfNoiseFloorDb + 20;

  const peakSpeechRefDb =
    trimmedActivePeak.length > 0
      ? clamp(percentile(trimmedActivePeak, 0.5), peakNoiseFloorDb + 14, -4)
      : peakNoiseFloorDb + 24;

  // Tight consonant-aware silence thresholds across all 3 acoustic dimensions
  const silenceRmsThreshDb = clamp(
    Math.min(noiseFloorDb + 6.5, speechRefDb - 24),
    noiseFloorDb + 4.0,
    Math.min(-32, speechRefDb - 17)
  );

  const silenceHfThreshDb = clamp(
    Math.min(hfNoiseFloorDb + 7.0, hfSpeechRefDb - 22),
    hfNoiseFloorDb + 4.5,
    Math.min(-33, hfSpeechRefDb - 16)
  );

  const silencePeakThreshDb = clamp(
    Math.min(peakNoiseFloorDb + 9.0, peakSpeechRefDb - 20),
    peakNoiseFloorDb + 6.0,
    Math.min(-24, peakSpeechRefDb - 14)
  );

  const isSilent = new Uint8Array(rmsDb.length);
  for (let i = 0; i < rmsDb.length; i++) {
    if (
      rmsDb[i] <= silenceRmsThreshDb &&
      hfDb[i] <= silenceHfThreshDb &&
      peakDb[i] <= silencePeakThreshDb
    ) {
      isSilent[i] = 1;
    }
  }

  // Only bridge a single 5ms dust glitch barely above noise floor; never bridge consonant bursts
  for (let i = 1; i < isSilent.length - 1; i++) {
    if (
      isSilent[i] === 0 &&
      isSilent[i - 1] === 1 &&
      isSilent[i + 1] === 1 &&
      rmsDb[i] <= silenceRmsThreshDb + 1.2 &&
      hfDb[i] <= silenceHfThreshDb + 1.2 &&
      peakDb[i] <= silencePeakThreshDb + 1.5
    ) {
      isSilent[i] = 1;
    }
  }

  const verifiedSilences: SilenceInterval[] = [];
  const exploratorySilences: SilenceInterval[] = [];

  let runStart = -1;
  for (let i = 0; i <= isSilent.length; i++) {
    const silent = i < isSilent.length && isSilent[i] === 1;
    if (silent && runStart === -1) {
      runStart = i;
    } else if (!silent && runStart !== -1) {
      const runEnd = i;
      const startMs = runStart * hopMs;
      // Strict end boundary: last silent frame's center/end before active speech onset
      const endMs = Math.min(durationMs, (runEnd - 1) * hopMs + FRAME_MS);
      const runDurMs = endMs - startMs;

      if (runDurMs >= EXPLORATORY_MIN_MS) {
        const isLongEnough = runDurMs >= MIN_RAW_SILENCE_MS;
        const safeStartMs = isLongEnough
          ? startMs + TAIL_MARGIN_MS
          : startMs + Math.round(runDurMs * 0.45);
        const safeEndMs = isLongEnough
          ? endMs - ONSET_MARGIN_MS
          : endMs - Math.min(40, Math.round(runDurMs * 0.3));
        const safeInteriorMs = Math.max(0, safeEndMs - safeStartMs);

        // RIGHT-BIASED CUT CALCULATION (Algo v4):
        // Search strictly in the final 45 ms of [safeStartMs .. safeEndMs], targeting
        // targetRightMs = Math.max(safeStartMs, safeEndMs - 8) (~50–58 ms before Sentence B onset).
        const rightWindowStartMs = Math.max(safeStartMs, safeEndMs - 45);
        const targetRightMs = Math.max(safeStartMs, safeEndMs - 8);

        const searchStartIdx = clamp(Math.floor(rightWindowStartMs / hopMs), runStart, runEnd - 1);
        const searchEndIdx = clamp(Math.ceil(safeEndMs / hopMs), searchStartIdx, runEnd - 1);

        let bestIdx = searchEndIdx;
        let bestScore = Infinity;
        let minEnergyDb = Infinity;
        const targetRightIdx = targetRightMs / hopMs;

        for (let k = searchStartIdx; k <= searchEndIdx; k++) {
          const energy = rmsDb[k] + 0.45 * hfDb[k] + 0.25 * peakDb[k];
          if (rmsDb[k] < minEnergyDb) minEnergyDb = rmsDb[k];
          const distPenalty = Math.abs(k - targetRightIdx) * 0.05;
          const score = energy + distPenalty;
          if (score < bestScore) {
            bestScore = score;
            bestIdx = k;
          }
        }

        let bestCutMs = clamp(
          Math.round(bestIdx * hopMs + FRAME_MS / 2),
          Math.min(safeStartMs, safeEndMs),
          Math.max(safeStartMs, safeEndMs)
        );

        let passedGuard = false;
        if (isLongEnough && safeInteriorMs >= MIN_SAFE_INTERIOR_MS) {
          passedGuard = passesTailAndOnsetGuard(
            bestCutMs,
            env,
            silenceRmsThreshDb,
            silenceHfThreshDb,
            silencePeakThreshDb
          );
          // If the chosen right-edge frame had a micro edge rise, walk left in 5ms steps inside [safeStartMs .. safeEndMs]
          if (!passedGuard) {
            for (let probeMs = Math.floor(safeEndMs); probeMs >= Math.ceil(safeStartMs); probeMs -= HOP_MS) {
              if (
                passesTailAndOnsetGuard(
                  probeMs,
                  env,
                  silenceRmsThreshDb,
                  silenceHfThreshDb,
                  silencePeakThreshDb
                )
              ) {
                bestCutMs = probeMs;
                passedGuard = true;
                break;
              }
            }
          }
        }

        const interval: SilenceInterval = {
          startMs,
          endMs,
          durationMs: runDurMs,
          safeStartMs,
          safeEndMs,
          safeInteriorMs,
          bestCutMs,
          verified: isLongEnough && safeInteriorMs >= MIN_SAFE_INTERIOR_MS && passedGuard,
          minEnergyDb: Number.isFinite(minEnergyDb) ? minEnergyDb : silenceRmsThreshDb,
        };

        if (interval.verified) {
          verifiedSilences.push(interval);
        } else {
          exploratorySilences.push(interval);
        }
      }
      runStart = -1;
    }
  }

  return {
    sampleRate,
    durationMs,
    noiseFloorDb,
    speechRefDb,
    silenceRmsThreshDb,
    silenceHfThreshDb,
    silencePeakThreshDb,
    verifiedSilences,
    exploratorySilences,
  };
}

interface SpeechBridgeStats {
  activeSpeechMs: number;
  strongSpeechMs: number;
  detachedStrongBursts: number;
}

/**
 * Measures acoustic activity between msA and msB directly on 16 kHz envelopes.
 * Distinguishes:
 * - Finishing a boundary syllable/consonant tail when LLM timestamp landed mid-word (0 detached bursts)
 * - Skipping a brief breath intake / lip click inside a long pause (low strongSpeechMs <= 140 ms)
 * - Illegally jumping over a complete detached spoken word of a neighboring sentence (detachedStrongBursts >= 1)
 */
function measureSpeechBridgeFromEnvelopes(
  msA: number,
  msB: number,
  env: FrameEnvelope,
  calibration: AcousticCalibration
): SpeechBridgeStats {
  const startMs = Math.min(msA, msB);
  const endMs = Math.max(msA, msB);
  if (endMs - startMs < 25) {
    return { activeSpeechMs: 0, strongSpeechMs: 0, detachedStrongBursts: 0 };
  }

  const { rmsDb, hfDb, peakDb, hopMs } = env;
  const startIdx = clamp(Math.floor(startMs / hopMs), 0, rmsDb.length - 1);
  const endIdx = clamp(Math.floor(endMs / hopMs), startIdx, rmsDb.length - 1);

  const mildRms = calibration.silenceRmsThreshDb + 4.5;
  const mildHf = calibration.silenceHfThreshDb + 4.5;
  const mildPeak = calibration.silencePeakThreshDb + 5.0;

  const strongRms = Math.max(calibration.silenceRmsThreshDb + 10, calibration.speechRefDb - 11);

  let activeSpeechMs = 0;
  let strongSpeechMs = 0;

  // Track detached strong speech bursts (flanked by silence inside the bridge)
  let inStrongBurst = false;
  let burstStartIdx = -1;
  let detachedStrongBursts = 0;

  for (let k = startIdx; k <= endIdx; k++) {
    const isMild = rmsDb[k] > mildRms || hfDb[k] > mildHf || peakDb[k] > mildPeak;
    const isStrong = rmsDb[k] > strongRms;
    if (isMild) activeSpeechMs += hopMs;
    if (isStrong) strongSpeechMs += hopMs;

    if (isStrong && !inStrongBurst) {
      inStrongBurst = true;
      burstStartIdx = k;
    } else if (!isStrong && inStrongBurst) {
      const burstDurMs = (k - burstStartIdx) * hopMs;
      // A burst is "detached" (an entire word in between, not just an edge syllable at msA or msB)
      // when it starts strictly after startIdx + 3 frames and ends before endIdx - 3 frames
      const startsInside = burstStartIdx > startIdx + 3;
      const endsInside = k < endIdx - 3;
      if (burstDurMs >= 160 && startsInside && endsInside) {
        detachedStrongBursts++;
      }
      inStrongBurst = false;
    }
  }

  return { activeSpeechMs, strongSpeechMs, detachedStrongBursts };
}

/**
 * Normalizes transcript segments into a contiguous timeline (Scene 1 starts at 00:00.000,
 * end[A] === start[B], last ends at totalDurationMs) using RIGHT-BIASED initial boundary
 * placement from words[] instead of midpoint when a gap exists.
 */
export function normalizeTranscriptSegments(
  segments: TimestampRow[],
  totalDurationMs: number
): TimestampRow[] {
  if (segments.length === 0) return [];
  const sorted = [...segments].sort((a, b) => a.startMs - b.startMs);
  const normalized: TimestampRow[] = [];

  for (let i = 0; i < sorted.length; i++) {
    const cur = sorted[i];
    const prev = i > 0 ? normalized[i - 1] : null;
    const nextRaw = i + 1 < sorted.length ? sorted[i + 1] : null;

    const startMs = i === 0 ? 0 : prev ? prev.endMs : Math.max(0, cur.startMs);
    let endMs: number;

    if (nextRaw) {
      const leftLastWord =
        cur.words && cur.words.length > 0 ? cur.words[cur.words.length - 1] : null;
      const rightFirstWord =
        nextRaw.words && nextRaw.words.length > 0 ? nextRaw.words[0] : null;

      const leftEnd = leftLastWord ? leftLastWord.endMs : cur.endMs;
      const rightStart = rightFirstWord ? rightFirstWord.startMs : nextRaw.startMs;

      // Right-biased boundary placement: keep >= 70ms tail after left word and place
      // boundary ~55ms before right sentence's first word when the pause is wide enough.
      const targetBoundary =
        rightStart - leftEnd >= 125
          ? Math.max(leftEnd + TAIL_MARGIN_MS, rightStart - 55)
          : Math.round((leftEnd + rightStart) / 2);

      endMs = clamp(targetBoundary, startMs + 80, Math.max(startMs + 80, totalDurationMs - 80));
    } else {
      endMs = Math.max(startMs + 80, totalDurationMs);
    }

    normalized.push({
      ...cur,
      startMs,
      endMs,
    });
  }

  return normalized;
}

/**
 * Evaluates all interior boundaries using 16 kHz Tail Completion Guard & True Acoustic Valley
 * Right-Biased Snap (Algo v4):
 * - NEVER marks currentMs as 'safe' if Tail Completion Guard detects active consonant energy
 *   (RMS, 4–8 kHz HF RMS, or peak) within 70 ms left or 50 ms right of currentMs!
 * - When LLM words[] drift early/late onto a syllable or consonant tail, expands search safely
 *   to the nearest true acoustic silence valley without jumping detached words of neighboring scenes.
 * - Prefers the RIGHTMOST verified safe silence sub-interval before Sentence B starts
 *   (~50–58 ms before onset, skipping mid-pause breaths/clicks).
 * - If no clean valley passes all guards, marks `needs_review` with `suggestedMs: null`.
 */
export function checkAllBoundaries(
  segments: TimestampRow[],
  pcm: Int16Array,
  calibration: AcousticCalibration
): Map<number, BoundaryCheckResult> {
  const results = new Map<number, BoundaryCheckResult>();
  const {
    verifiedSilences,
    exploratorySilences,
    sampleRate,
    silenceRmsThreshDb,
    silenceHfThreshDb,
    silencePeakThreshDb,
  } = calibration;

  const env = computeFrameEnvelopes(pcm, sampleRate);

  for (let i = 0; i < segments.length - 1; i++) {
    const left = segments[i];
    const right = segments[i + 1];
    const currentMs = left.endMs;

    // Check directly whether currentMs itself already satisfies Tail Completion + Onset Guard
    const currentPassesGuard = passesTailAndOnsetGuard(
      currentMs,
      env,
      silenceRmsThreshDb,
      silenceHfThreshDb,
      silencePeakThreshDb
    );

    // If currentMs sits inside active speech/consonant tail (drifted LLM estimate),
    // safely expand search window to recover the nearest True Acoustic Valley.
    const searchRadius = currentPassesGuard
      ? BASE_BOUNDARY_SEARCH_MS
      : EXPANDED_BOUNDARY_SEARCH_MS;

    const leftLimit = Math.max(left.startMs + 220, currentMs - searchRadius);
    const rightLimit = Math.min(right.endMs - 220, currentMs + searchRadius);

    // Narrative hints from words[] (advisory only — NEVER force a cut onto active tail energy!)
    const leftLastWord =
      left.words && left.words.length > 0 ? left.words[left.words.length - 1] : null;
    const rightFirstWord =
      right.words && right.words.length > 0 ? right.words[0] : null;

    // 1. Gather all verified safe silence candidates (>= 165 ms & passed Tail Completion Guard)
    const rawCandidates = verifiedSilences.filter(
      (s) => s.verified && s.safeEndMs >= leftLimit && s.safeStartMs <= rightLimit
    );

    interface ScoredCandidate {
      sil: SilenceInterval;
      score: number;
      crossedStrongMs: number;
      crossedActiveMs: number;
    }

    const validCandidates: ScoredCandidate[] = [];

    for (const sil of rawCandidates) {
      // Double-check candidate cutMs passes Tail Completion + Onset Guard
      if (
        !passesTailAndOnsetGuard(
          sil.bestCutMs,
          env,
          silenceRmsThreshDb,
          silenceHfThreshDb,
          silencePeakThreshDb
        )
      ) {
        continue;
      }

      const bridge = measureSpeechBridgeFromEnvelopes(currentMs, sil.bestCutMs, env, calibration);

      // Never jump over a complete detached spoken word of a neighboring sentence
      if (bridge.detachedStrongBursts > 0) continue;

      // Allow finishing a single boundary word/tail when LLM timestamp landed mid-word,
      // or skipping a short breath intake in a pause, while rejecting long multi-word jumps.
      const maxAllowedStrongMs = currentPassesGuard ? 260 : 320;
      const maxAllowedActiveMs = currentPassesGuard ? 480 : 580;
      if (bridge.strongSpeechMs > maxAllowedStrongMs || bridge.activeSpeechMs > maxAllowedActiveMs) {
        continue;
      }

      // Guardrail against jumping deep into neighboring sentences when strong speech is crossed
      if (
        rightFirstWord &&
        sil.safeStartMs > rightFirstWord.startMs + 800 &&
        bridge.strongSpeechMs > 140
      ) {
        continue;
      }
      if (
        leftLastWord &&
        sil.safeEndMs < leftLastWord.endMs - 800 &&
        bridge.strongSpeechMs > 140
      ) {
        continue;
      }

      const dist = Math.abs(sil.bestCutMs - currentMs);
      const rightwardOffsetMs = sil.bestCutMs - currentMs;
      const isBreathOnlyBridge = bridge.strongSpeechMs <= 140;

      // Right-biased priority:
      // Among valid true acoustic valleys in this inter-sentence gap, prioritize the RIGHTMOST
      // clean sub-interval before Sentence B's onset so breaths/consonant tails stay on Sentence A!
      const rightBiasBonus =
        rightwardOffsetMs >= 0
          ? Math.min(1200, rightwardOffsetMs) * (isBreathOnlyBridge ? 1.35 : 0.72)
          : -Math.min(400, Math.abs(rightwardOffsetMs)) * 0.25;

      const speechPenalty = bridge.strongSpeechMs * 2.3 + bridge.activeSpeechMs * 0.35;
      const durationBonus = Math.min(180, sil.durationMs - MIN_RAW_SILENCE_MS) * 0.12;

      const score = dist + speechPenalty - rightBiasBonus - durationBonus;

      validCandidates.push({
        sil,
        score,
        crossedStrongMs: bridge.strongSpeechMs,
        crossedActiveMs: bridge.activeSpeechMs,
      });
    }

    validCandidates.sort((a, b) => a.score - b.score);
    const best = validCandidates.length > 0 ? validCandidates[0].sil : null;

    // 2. Strict Tail Completion + Right-Biased Idempotency Check:
    // Current boundary is 'safe' ONLY if:
    //   (a) currentMs strictly passes Tail Completion Guard (70ms left) & Onset Guard (50ms right), AND
    //   (b) currentMs lies inside the rightmost RIGHT_OK_TOLERANCE_MS of the best verified silence!
    const containing = currentPassesGuard
      ? verifiedSilences.find(
          (s) => s.verified && currentMs >= s.safeStartMs && currentMs <= s.safeEndMs
        ) ?? null
      : null;

    const activeBest = best ?? containing ?? null;

    if (activeBest) {
      const rightOkStartMs = Math.max(
        activeBest.safeStartMs,
        activeBest.safeEndMs - RIGHT_OK_TOLERANCE_MS
      );

      const isAlreadyRightBiasedSafe =
        currentPassesGuard && currentMs >= rightOkStartMs && currentMs <= activeBest.safeEndMs;

      if (isAlreadyRightBiasedSafe) {
        results.set(i, {
          boundaryIndex: i,
          currentMs,
          status: 'safe',
          suggestedMs: null,
          distanceMs: 0,
          silenceDurationMs: activeBest.durationMs,
          safeSilenceStartMs: activeBest.safeStartMs,
          safeSilenceEndMs: activeBest.safeEndMs,
          algoVersion: BOUNDARY_ALGO_VERSION,
          reason: `Aman — ekor kata selesai bersih (${TAIL_MARGIN_MS} ms) & rapat di ujung kanan jeda ${activeBest.durationMs} ms (~50 ms sebelum kalimat berikutnya).`,
          exploratoryMarkers: [],
        });
        continue;
      }

      // Needs adjustment to the verified right-biased valley cut point
      const delta = Math.round(activeBest.bestCutMs - currentMs);
      const sign = delta >= 0 ? '+' : '';
      const wasEarlyInPause = Boolean(
        currentPassesGuard &&
          containing &&
          containing.startMs === activeBest.startMs &&
          currentMs < rightOkStartMs
      );

      results.set(i, {
        boundaryIndex: i,
        currentMs,
        status: 'needs_review',
        suggestedMs: activeBest.bestCutMs,
        distanceMs: delta,
        silenceDurationMs: activeBest.durationMs,
        safeSilenceStartMs: activeBest.safeStartMs,
        safeSilenceEndMs: activeBest.safeEndMs,
        algoVersion: BOUNDARY_ALGO_VERSION,
        reason: !currentPassesGuard
          ? `Terdeteksi ekor konsonan/suara aktif di batas — geser ke lembah hening bersih ${activeBest.durationMs} ms (${sign}${delta} ms) agar ekor kata tidak bocor ke kalimat berikutnya.`
          : wasEarlyInPause
            ? `Jeda awal kalimat terlalu panjang (${Math.round(activeBest.safeEndMs - currentMs)} ms). Saran rapatkan ke kanan (${sign}${delta} ms) mendekati awal kalimat berikutnya.`
            : `Perlu cek — ditemukan lembah hening aman ${activeBest.durationMs} ms paling kanan (${sign}${delta} ms, ~50 ms sebelum ucapan berikutnya).`,
        exploratoryMarkers: [],
      });
      continue;
    }

    // 3. No verified silence >= 165 ms passing Tail Completion Guard -> flag needs_review with suggestedMs: null
    const exploratoryMarkers: ExploratoryMarker[] = exploratorySilences
      .filter((s) => s.bestCutMs >= leftLimit && s.bestCutMs <= rightLimit)
      .sort((a, b) => Math.abs(a.bestCutMs - currentMs) - Math.abs(b.bestCutMs - currentMs))
      .slice(0, 4)
      .map((s) => ({
        ms: s.bestCutMs,
        startMs: s.startMs,
        endMs: s.endMs,
        durationMs: s.durationMs,
        energyDb: s.minEnergyDb,
        label: `Lembah ${s.durationMs} ms (< ${MIN_RAW_SILENCE_MS} ms)`,
      }));

    results.set(i, {
      boundaryIndex: i,
      currentMs,
      status: 'needs_review',
      suggestedMs: null,
      distanceMs: null,
      silenceDurationMs: null,
      safeSilenceStartMs: null,
      safeSilenceEndMs: null,
      algoVersion: BOUNDARY_ALGO_VERSION,
      reason:
        exploratoryMarkers.length > 0
          ? `Perlu cek manual — tidak ada lembah hening bersih >= ${MIN_RAW_SILENCE_MS} ms (ekor konsonan/napas rapat). Ditandai ${exploratoryMarkers.length} lembah eksploratif di waveform.`
          : `Perlu cek manual — audio padat tanpa lembah hening bersih >= ${MIN_RAW_SILENCE_MS} ms di sekitar batas.`,
      exploratoryMarkers,
    });
  }

  return results;
}

/**
 * Right-Biased word split snapper for SplitModal (16 kHz consonant-aware):
 * Snaps to the rightmost quiet edge (~50 ms before the onset of Part 2's first word)
 * while respecting Tail Completion so Part 2 starts crisply without trailing consonants.
 */
export function findWordSplitPoint(
  targetMs: number,
  minMs: number,
  maxMs: number,
  pcm: Int16Array | null,
  calibration: AcousticCalibration | null
): { snappedMs: number; snappedToSilence: boolean; valleyDurationMs: number | null } {
  const safeMin = Math.min(minMs, maxMs);
  const safeMax = Math.max(minMs, maxMs);
  const clampedTarget = clamp(Math.round(targetMs), safeMin, safeMax);

  if (!pcm || pcm.length === 0 || !calibration) {
    return { snappedMs: clampedTarget, snappedToSilence: false, valleyDurationMs: null };
  }

  const searchRadiusMs = 450;
  const winStart = Math.max(safeMin, clampedTarget - searchRadiusMs);
  const winEnd = Math.min(safeMax, clampedTarget + searchRadiusMs);

  // 1. Prefer verified silence (>= 165 ms & passed Tail Completion Guard) overlapping window
  const verifiedHit = calibration.verifiedSilences
    .filter((s) => s.verified && s.safeEndMs >= winStart && s.safeStartMs <= winEnd)
    .sort((a, b) => {
      const scoreA =
        Math.abs(a.bestCutMs - clampedTarget) - Math.max(0, a.bestCutMs - clampedTarget) * 0.2;
      const scoreB =
        Math.abs(b.bestCutMs - clampedTarget) - Math.max(0, b.bestCutMs - clampedTarget) * 0.2;
      return scoreA - scoreB;
    })[0];

  if (verifiedHit) {
    return {
      snappedMs: clamp(verifiedHit.bestCutMs, safeMin, safeMax),
      snappedToSilence: true,
      valleyDurationMs: verifiedHit.durationMs,
    };
  }

  // 2. Prefer exploratory inter-word pause (75..164 ms)
  const exploratoryHit = calibration.exploratorySilences
    .filter((s) => s.endMs >= winStart && s.startMs <= winEnd)
    .sort((a, b) => Math.abs(a.bestCutMs - clampedTarget) - Math.abs(b.bestCutMs - clampedTarget))[0];

  if (exploratoryHit) {
    return {
      snappedMs: clamp(exploratoryHit.bestCutMs, safeMin, safeMax),
      snappedToSilence: true,
      valleyDurationMs: exploratoryHit.durationMs,
    };
  }

  // 3. Fallback: deepest local energy valley (RMS + HF + Peak) at 16 kHz
  const fineStart = Math.max(safeMin, clampedTarget - 240);
  const fineEnd = Math.min(safeMax, clampedTarget + 180);
  const sr = calibration.sampleRate;
  const winSamples = Math.max(16, Math.round(sr * 0.015));
  const stepSamples = Math.max(8, Math.round(sr * 0.005));

  const startIdx = clamp(
    Math.floor((fineStart / 1000) * sr),
    0,
    Math.max(0, pcm.length - winSamples)
  );
  const endIdx = clamp(
    Math.floor((fineEnd / 1000) * sr),
    startIdx,
    Math.max(0, pcm.length - winSamples)
  );

  let bestMs = clampedTarget;
  let minScore = Infinity;
  const inv32768 = 1 / 32768;

  for (let s = startIdx; s <= endIdx; s += stepSamples) {
    let sumSq = 0;
    let sumDiffSq = 0;
    let prev = pcm[s] * inv32768;
    let maxAbs = Math.abs(prev);
    sumSq += prev * prev;

    const lim = Math.min(pcm.length, s + winSamples);
    for (let k = s + 1; k < lim; k++) {
      const v = pcm[k] * inv32768;
      const absV = Math.abs(v);
      if (absV > maxAbs) maxAbs = absV;
      sumSq += v * v;
      const d = v - 0.95 * prev;
      sumDiffSq += d * d;
      prev = v;
    }
    const count = Math.max(1, lim - s);
    const rms = Math.sqrt(sumSq / count);
    const hfRms = Math.sqrt(sumDiffSq / Math.max(1, count - 1));
    const rmsDbVal = rms > 1e-6 ? 20 * Math.log10(rms) : -90;
    const hfDbVal = hfRms > 1e-6 ? 20 * Math.log10(hfRms) : -90;
    const peakDbVal = maxAbs > 1e-6 ? 20 * Math.log10(maxAbs) : -90;

    const ms = Math.round(((s + winSamples / 2) / sr) * 1000);
    const energy = rmsDbVal + 0.45 * hfDbVal + 0.25 * peakDbVal;
    const score = energy + Math.abs(ms - clampedTarget) * 0.022;
    if (score < minScore) {
      minScore = score;
      bestMs = ms;
    }
  }

  return {
    snappedMs: clamp(bestMs, safeMin, safeMax),
    snappedToSilence: false,
    valleyDurationMs: null,
  };
}
