import { PrecisionAudioController, type SegmentPlaybackState } from './audioPlayer';

type Listener = (state: SegmentPlaybackState) => void;

export interface VoAudioSourceInfo {
  hash: string;
  streamUrl: string;
  durationMs: number;
  size: number;
}

// Standard VO threshold: <= 20 minutes and <= 60 MB -> decode full original AudioBuffer in browser.
// Above this threshold ("tidak ada maksimal durasi"), fetch original-sample-rate WAV slices from
// GET /api/vo/:hash/slice so browser RAM stays light while keeping 100% original studio quality.
const MAX_FULL_DECODE_DURATION_MS = 20 * 60 * 1000;
const MAX_FULL_DECODE_BYTES = 60 * 1024 * 1024;
const MAX_SLICE_CACHE_ENTRIES = 16;

/**
 * Sample-accurate, ORIGINAL-QUALITY Web Audio bounded playback engine.
 *
 * Strictly NEVER plays analysis PCM (8 kHz / 16 kHz)!
 * - For standard VO files (<= 20 min & <= 60 MB): decodes original VO file once into a
 *   full-resolution AudioBuffer (44.1 / 48 kHz original sample rate) for instant sample-accurate
 *   playback via AudioBufferSourceNode.start(0, offsetSec, durationSec).
 * - For ultra-long VO files (> 20 min or > 60 MB): fetches lossless original-sample-rate WAV
 *   slices from `/api/vo/:hash/slice?startMs=...&endMs=...` with LRU caching and decodes them
 *   directly into Web Audio AudioBuffer — crystal clear AND zero browser OOM!
 * - Applies smooth 3.5 ms GainNode micro fade-in & fade-out at segment edges and manual stop/pause
 *   so there are zero transient clicks or pops at boundaries.
 * - Full-file streaming in VoPlayer uses HTTP Range streaming (`<audio>` via PrecisionAudioController).
 */
const MICRO_FADE_SEC = 0.0035; // 3.5 ms smooth micro fade-in / fade-out

export class BoundedAudioPlayer {
  private fallback: PrecisionAudioController;
  private audioCtx: AudioContext | null = null;
  private sourceNode: AudioBufferSourceNode | null = null;
  private gainNode: GainNode | null = null;
  private sourceInfo: VoAudioSourceInfo | null = null;

  // Full original-quality decoded buffer (only for standard duration <= 20 min)
  private fullPlaybackBuffer: AudioBuffer | null = null;
  private fullDecodePromise: Promise<AudioBuffer | null> | null = null;
  private fullDecodeHash: string | null = null;

  // LRU cache of decoded original-quality WAV slices for ultra-long VO files
  private sliceCache = new Map<string, AudioBuffer>();
  private playSeq = 0;

  private playbackRate = 1;
  private activeMode: 'none' | 'webaudio' | 'fallback' = 'none';
  private startCtxTime = 0;
  private playOriginMs = 0;
  private rangeStartMs = 0;
  private rangeEndMs = 0;
  private pausedAtMs = 0;
  private rafId: number | null = null;

  private listeners = new Set<Listener>();
  private state: SegmentPlaybackState = {
    isPlaying: false,
    currentMs: 0,
    activeKey: null,
    rangeStartMs: null,
    rangeEndMs: null,
  };
  private unsubFallback: () => void;

  constructor() {
    this.fallback = new PrecisionAudioController();
    this.unsubFallback = this.fallback.subscribe((fbState) => {
      if (this.activeMode === 'fallback' || this.activeMode === 'none') {
        this.emitState(fbState);
      }
    });
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.state);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getState(): SegmentPlaybackState {
    return this.state;
  }

  setVoSource(info: VoAudioSourceInfo | null) {
    this.playSeq++;
    this.stop(0);
    this.sliceCache.clear();

    if (!info) {
      this.sourceInfo = null;
      this.fullPlaybackBuffer = null;
      this.fullDecodePromise = null;
      this.fullDecodeHash = null;
      this.fallback.setSource(null);
      return;
    }

    const hashChanged = this.sourceInfo?.hash !== info.hash;
    this.sourceInfo = info;
    this.fallback.setSource(info.streamUrl);

    if (hashChanged) {
      this.fullPlaybackBuffer = null;
      this.fullDecodePromise = null;
      this.fullDecodeHash = null;
      // Pre-decode full original-quality AudioBuffer in background for standard VO <= 20 min
      if (this.shouldDecodeFullBuffer(info)) {
        void this.ensureFullOriginalBuffer(info);
      }
    }
  }

  setPlaybackRate(rate: number) {
    const clamped = Math.max(0.5, Math.min(2.5, rate));
    this.playbackRate = clamped;
    this.fallback.setPlaybackRate(clamped);

    if (this.activeMode === 'webaudio' && this.sourceNode && this.state.isPlaying) {
      const nowMs = this.computeCurrentWebAudioMs();
      this.playOriginMs = nowMs;
      if (this.audioCtx) {
        this.startCtxTime = this.audioCtx.currentTime;
      }
      this.sourceNode.playbackRate.value = clamped;
    }
  }

  async playFull(fromMs?: number) {
    this.playSeq++;
    this.stopWebAudio();
    this.activeMode = 'fallback';
    await this.fallback.playFull(fromMs);
  }

  /**
   * Plays [startMs .. endMs] with 100% original studio audio quality & sample-accurate boundaries.
   */
  async playRange(startMs: number, endMs: number, activeKey: string) {
    const info = this.sourceInfo;
    if (!info) return;

    const safeStart = Math.max(0, Math.round(startMs));
    const safeEnd = Math.max(safeStart + 25, Math.min(info.durationMs || endMs, Math.round(endMs)));
    const mySeq = ++this.playSeq;

    this.fallback.stop();
    this.stopWebAudio();

    const ctx = this.ensureAudioContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        if (mySeq !== this.playSeq) return;
        this.activeMode = 'fallback';
        await this.fallback.playRange(safeStart, safeEnd, activeKey);
        return;
      }
    }

    // Strategy A: Standard VO (<= 20 min & <= 60 MB) -> full original-quality AudioBuffer
    if (this.shouldDecodeFullBuffer(info)) {
      const fullBuf = await this.ensureFullOriginalBuffer(info);
      if (mySeq !== this.playSeq) return;
      if (fullBuf) {
        this.startBufferPlayback(
          ctx,
          fullBuf,
          safeStart / 1000,
          (safeEnd - safeStart) / 1000,
          safeStart,
          safeEnd,
          activeKey
        );
        return;
      }
    }

    // Strategy B: Long VO (> 20 min or > 60 MB) -> lossless original-sample-rate WAV slice from FFmpeg
    const sliceBuf = await this.fetchOriginalWavSlice(ctx, info.hash, safeStart, safeEnd);
    if (mySeq !== this.playSeq) return;

    if (sliceBuf) {
      this.startBufferPlayback(
        ctx,
        sliceBuf,
        0,
        Math.min(sliceBuf.duration, (safeEnd - safeStart) / 1000),
        safeStart,
        safeEnd,
        activeKey
      );
      return;
    }

    // Final safety fallback: original HTTP Range HTMLAudioElement
    if (mySeq !== this.playSeq) return;
    this.activeMode = 'fallback';
    await this.fallback.playRange(safeStart, safeEnd, activeKey);
  }

  pause() {
    this.playSeq++;
    if (this.activeMode === 'webaudio') {
      const nowMs = this.computeCurrentWebAudioMs();
      this.pausedAtMs = nowMs;
      const key = this.state.activeKey;
      const rStart = this.state.rangeStartMs;
      const rEnd = this.state.rangeEndMs;
      this.stopWebAudio();
      this.emitState({
        isPlaying: false,
        currentMs: nowMs,
        activeKey: key,
        rangeStartMs: rStart,
        rangeEndMs: rEnd,
      });
      return;
    }
    this.fallback.pause();
  }

  stop(resetMs = 0) {
    this.playSeq++;
    this.stopWebAudio();
    this.activeMode = 'none';
    this.fallback.stop(resetMs);
    this.emitState({
      isPlaying: false,
      currentMs: Math.max(0, resetMs),
      activeKey: null,
      rangeStartMs: null,
      rangeEndMs: null,
    });
  }

  seek(ms: number) {
    if (this.activeMode === 'webaudio') {
      this.stopWebAudio();
      this.activeMode = 'fallback';
    }
    this.fallback.seek(ms);
  }

  destroy() {
    this.playSeq++;
    this.stopWebAudio();
    this.unsubFallback();
    this.fallback.destroy();
    this.sliceCache.clear();
    this.fullPlaybackBuffer = null;
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    this.listeners.clear();
  }

  private shouldDecodeFullBuffer(info: VoAudioSourceInfo): boolean {
    return info.durationMs <= MAX_FULL_DECODE_DURATION_MS && info.size <= MAX_FULL_DECODE_BYTES;
  }

  private ensureAudioContext(): AudioContext {
    if (!this.audioCtx) {
      const AudioCtxCtor =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.audioCtx = new AudioCtxCtor();
    }
    return this.audioCtx;
  }

  private async ensureFullOriginalBuffer(info: VoAudioSourceInfo): Promise<AudioBuffer | null> {
    if (this.fullPlaybackBuffer && this.fullDecodeHash === info.hash) {
      return this.fullPlaybackBuffer;
    }
    if (this.fullDecodePromise && this.fullDecodeHash === info.hash) {
      return this.fullDecodePromise;
    }

    const targetHash = info.hash;
    this.fullDecodeHash = targetHash;

    const promise = (async () => {
      try {
        const resp = await fetch(info.streamUrl);
        if (!resp.ok) return null;
        const arrBuf = await resp.arrayBuffer();
        if (this.sourceInfo?.hash !== targetHash) return null;

        const ctx = this.ensureAudioContext();
        const decoded = await ctx.decodeAudioData(arrBuf.slice(0));
        if (this.sourceInfo?.hash !== targetHash) return null;

        this.fullPlaybackBuffer = decoded;
        return decoded;
      } catch {
        return null;
      }
    })();

    this.fullDecodePromise = promise;
    return promise;
  }

  private async fetchOriginalWavSlice(
    ctx: AudioContext,
    hash: string,
    startMs: number,
    endMs: number
  ): Promise<AudioBuffer | null> {
    const cacheKey = `${hash}_${startMs}_${endMs}`;
    const cached = this.sliceCache.get(cacheKey);
    if (cached) {
      // Refresh LRU position
      this.sliceCache.delete(cacheKey);
      this.sliceCache.set(cacheKey, cached);
      return cached;
    }

    try {
      const url = `/api/vo/${hash}/slice?startMs=${startMs}&endMs=${endMs}`;
      const resp = await fetch(url);
      if (!resp.ok) return null;
      const arrBuf = await resp.arrayBuffer();
      const decoded = await ctx.decodeAudioData(arrBuf.slice(0));

      // Enforce bounded LRU cache size
      if (this.sliceCache.size >= MAX_SLICE_CACHE_ENTRIES) {
        const oldestKey = this.sliceCache.keys().next().value;
        if (oldestKey) this.sliceCache.delete(oldestKey);
      }
      this.sliceCache.set(cacheKey, decoded);
      return decoded;
    } catch {
      return null;
    }
  }

  private startBufferPlayback(
    ctx: AudioContext,
    buffer: AudioBuffer,
    offsetSec: number,
    durationSec: number,
    rangeStartMs: number,
    rangeEndMs: number,
    activeKey: string
  ) {
    const safeOffset = Math.max(0, Math.min(buffer.duration, offsetSec));
    const safeDur = Math.max(0.02, Math.min(buffer.duration - safeOffset, durationSec));
    if (safeDur <= 0.01) {
      this.emitState({
        isPlaying: false,
        currentMs: rangeEndMs,
        activeKey: null,
        rangeStartMs: null,
        rangeEndMs: null,
      });
      return;
    }

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = this.playbackRate;

    // Smooth 3.5 ms micro fade-in & fade-out via GainNode prevents boundary clicks/pops without coloring audio
    const gain = ctx.createGain();
    const now = ctx.currentTime;
    const playWallDur = safeDur / this.playbackRate;
    const fadeSec = Math.min(MICRO_FADE_SEC, playWallDur / 4);

    gain.gain.setValueAtTime(0, now);
    gain.gain.linearRampToValueAtTime(1, now + fadeSec);
    if (playWallDur > fadeSec * 2.2) {
      gain.gain.setValueAtTime(1, now + playWallDur - fadeSec);
      gain.gain.linearRampToValueAtTime(0, now + playWallDur);
    } else {
      gain.gain.linearRampToValueAtTime(0, now + playWallDur);
    }

    source.connect(gain);
    gain.connect(ctx.destination);

    this.sourceNode = source;
    this.gainNode = gain;
    this.activeMode = 'webaudio';
    this.playOriginMs = rangeStartMs;
    this.rangeStartMs = rangeStartMs;
    this.rangeEndMs = rangeEndMs;
    this.pausedAtMs = rangeStartMs;
    this.startCtxTime = now;

    source.onended = () => {
      if (this.sourceNode !== source) return;
      this.clearRaf();
      this.sourceNode = null;
      this.gainNode = null;
      this.activeMode = 'none';
      try {
        source.disconnect();
        gain.disconnect();
      } catch {
        // Ignore already disconnected nodes
      }
      this.emitState({
        isPlaying: false,
        currentMs: rangeEndMs,
        activeKey: null,
        rangeStartMs: null,
        rangeEndMs: null,
      });
    };

    this.emitState({
      isPlaying: true,
      currentMs: rangeStartMs,
      activeKey,
      rangeStartMs,
      rangeEndMs,
    });

    source.start(now, safeOffset, safeDur);
    this.startWebAudioProgressLoop();
  }

  private computeCurrentWebAudioMs(): number {
    if (!this.audioCtx) return this.pausedAtMs;
    const elapsedMs = (this.audioCtx.currentTime - this.startCtxTime) * 1000 * this.playbackRate;
    return Math.round(
      Math.min(this.rangeEndMs, Math.max(this.rangeStartMs, this.playOriginMs + elapsedMs))
    );
  }

  private startWebAudioProgressLoop() {
    this.clearRaf();
    const tick = () => {
      if (this.activeMode !== 'webaudio' || !this.sourceNode) return;
      const nowMs = this.computeCurrentWebAudioMs();
      this.emitState({
        ...this.state,
        currentMs: nowMs,
      });
      if (nowMs < this.rangeEndMs) {
        this.rafId = window.requestAnimationFrame(tick);
      }
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private stopWebAudio() {
    this.clearRaf();
    const node = this.sourceNode;
    const gain = this.gainNode;
    this.sourceNode = null;
    this.gainNode = null;

    if (node) {
      node.onended = null;
      try {
        if (gain && this.audioCtx && this.audioCtx.state === 'running') {
          // Smooth 3.5 ms micro fade-out on manual stop/pause to prevent transient pop/click
          const now = this.audioCtx.currentTime;
          gain.gain.cancelScheduledValues(now);
          gain.gain.setValueAtTime(gain.gain.value, now);
          gain.gain.linearRampToValueAtTime(0, now + MICRO_FADE_SEC);
          node.stop(now + MICRO_FADE_SEC + 0.001);
          window.setTimeout(() => {
            try {
              node.disconnect();
              gain.disconnect();
            } catch {
              // Ignore already disconnected nodes
            }
          }, 20);
        } else {
          node.stop();
          node.disconnect();
          gain?.disconnect();
        }
      } catch {
        // Ignore already stopped node
      }
    }
  }

  private clearRaf() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  private emitState(next: SegmentPlaybackState) {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
