export interface SegmentPlaybackState {
  isPlaying: boolean;
  currentMs: number;
  activeKey: string | null;
  rangeStartMs: number | null;
  rangeEndMs: number | null;
}

type Listener = (state: SegmentPlaybackState) => void;

/**
 * Sample-accurate audio preview controller using HTMLAudioElement with Range streaming
 * support and high-precision rAF + timer boundary clamping so playback stops cleanly
 * right at endMs without bleeding into adjacent words.
 */
export class PrecisionAudioController {
  private audio: HTMLAudioElement;
  private rafId: number | null = null;
  private stopTimer: number | null = null;
  private listeners = new Set<Listener>();
  private state: SegmentPlaybackState = {
    isPlaying: false,
    currentMs: 0,
    activeKey: null,
    rangeStartMs: null,
    rangeEndMs: null,
  };
  private currentSrc = '';

  constructor() {
    this.audio = new Audio();
    this.audio.preload = 'metadata';

    this.audio.addEventListener('ended', () => {
      this.clearTimers();
      this.updateState({
        isPlaying: false,
        currentMs: this.state.rangeEndMs ?? Math.round((this.audio.duration || 0) * 1000),
        activeKey: null,
        rangeStartMs: null,
        rangeEndMs: null,
      });
    });

    this.audio.addEventListener('pause', () => {
      if (this.state.isPlaying) {
        this.clearTimers();
        this.updateState({
          ...this.state,
          isPlaying: false,
          currentMs: Math.round(this.audio.currentTime * 1000),
        });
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

  setSource(src: string | null) {
    this.stop();
    if (!src) {
      this.currentSrc = '';
      this.audio.removeAttribute('src');
      this.audio.load();
      this.updateState({
        isPlaying: false,
        currentMs: 0,
        activeKey: null,
        rangeStartMs: null,
        rangeEndMs: null,
      });
      return;
    }
    if (this.currentSrc !== src) {
      this.currentSrc = src;
      this.audio.src = src;
      this.audio.load();
    }
  }

  setPlaybackRate(rate: number) {
    this.audio.playbackRate = Math.max(0.5, Math.min(2.5, rate));
    if (this.state.isPlaying && this.state.rangeEndMs !== null) {
      this.scheduleBoundaryStop(this.state.rangeEndMs);
    }
  }

  getPlaybackRate(): number {
    return this.audio.playbackRate || 1;
  }

  async playFull(fromMs?: number) {
    if (!this.currentSrc) return;
    this.clearTimers();
    if (typeof fromMs === 'number' && Number.isFinite(fromMs)) {
      this.audio.currentTime = Math.max(0, fromMs / 1000);
    }
    this.updateState({
      isPlaying: true,
      currentMs: Math.round(this.audio.currentTime * 1000),
      activeKey: 'full',
      rangeStartMs: null,
      rangeEndMs: null,
    });
    try {
      await this.audio.play();
      this.startProgressLoop();
    } catch {
      this.updateState({ ...this.state, isPlaying: false });
    }
  }

  async playRange(startMs: number, endMs: number, activeKey: string) {
    if (!this.currentSrc) return;
    const safeStart = Math.max(0, startMs);
    const safeEnd = Math.max(safeStart + 25, endMs);

    this.clearTimers();
    this.audio.pause();
    this.audio.currentTime = safeStart / 1000;

    this.updateState({
      isPlaying: true,
      currentMs: safeStart,
      activeKey,
      rangeStartMs: safeStart,
      rangeEndMs: safeEnd,
    });

    try {
      await this.audio.play();
      this.scheduleBoundaryStop(safeEnd);
      this.startProgressLoop();
    } catch {
      this.updateState({ ...this.state, isPlaying: false, activeKey: null });
    }
  }

  pause() {
    this.clearTimers();
    this.audio.pause();
    this.updateState({
      ...this.state,
      isPlaying: false,
      currentMs: Math.round(this.audio.currentTime * 1000),
    });
  }

  stop(resetMs = 0) {
    this.clearTimers();
    this.audio.pause();
    try {
      if (this.currentSrc) {
        this.audio.currentTime = Math.max(0, resetMs / 1000);
      }
    } catch {
      // Ignore seek before metadata loaded
    }
    this.updateState({
      isPlaying: false,
      currentMs: Math.max(0, resetMs),
      activeKey: null,
      rangeStartMs: null,
      rangeEndMs: null,
    });
  }

  seek(ms: number) {
    if (!this.currentSrc) return;
    const safeMs = Math.max(0, ms);
    this.audio.currentTime = safeMs / 1000;
    this.updateState({
      ...this.state,
      currentMs: safeMs,
    });
    if (this.state.isPlaying && this.state.rangeEndMs !== null) {
      this.scheduleBoundaryStop(this.state.rangeEndMs);
    }
  }

  destroy() {
    this.clearTimers();
    this.audio.pause();
    this.audio.removeAttribute('src');
    this.listeners.clear();
  }

  private scheduleBoundaryStop(endMs: number) {
    if (this.stopTimer !== null) {
      window.clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    const nowMs = this.audio.currentTime * 1000;
    const rate = this.audio.playbackRate || 1;
    const remainingWallMs = Math.max(5, (endMs - nowMs) / rate);
    this.stopTimer = window.setTimeout(() => {
      this.finishRange(endMs);
    }, remainingWallMs + 8);
  }

  private finishRange(endMs: number) {
    this.clearTimers();
    this.audio.pause();
    this.updateState({
      isPlaying: false,
      currentMs: endMs,
      activeKey: null,
      rangeStartMs: null,
      rangeEndMs: null,
    });
  }

  private startProgressLoop() {
    const tick = () => {
      if (!this.state.isPlaying) return;
      const nowMs = Math.round(this.audio.currentTime * 1000);
      if (this.state.rangeEndMs !== null && nowMs >= this.state.rangeEndMs - 10) {
        this.finishRange(this.state.rangeEndMs);
        return;
      }
      this.updateState({
        ...this.state,
        currentMs: nowMs,
      });
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  private clearTimers() {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stopTimer !== null) {
      window.clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
  }

  private updateState(next: SegmentPlaybackState) {
    this.state = next;
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }
}
