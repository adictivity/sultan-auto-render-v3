export interface WordTiming {
  word: string;
  startMs: number;
  endMs: number;
}

export interface TimestampRow {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  words?: WordTiming[];
}

export interface SilenceInterval {
  startMs: number;
  endMs: number;
  durationMs: number;
  safeStartMs: number;
  safeEndMs: number;
  safeInteriorMs: number;
  bestCutMs: number;
  verified: boolean;
  minEnergyDb: number;
}

export interface ExploratoryMarker {
  ms: number;
  startMs: number;
  endMs: number;
  durationMs: number;
  energyDb: number;
  label: string;
}

export type BoundaryStatus = 'unchecked' | 'safe' | 'needs_review';

export interface BoundaryCheckResult {
  boundaryIndex: number; // boundary between segments[boundaryIndex] and segments[boundaryIndex + 1]
  currentMs: number;
  status: BoundaryStatus;
  suggestedMs: number | null;
  distanceMs: number | null;
  silenceDurationMs: number | null;
  safeSilenceStartMs: number | null;
  safeSilenceEndMs: number | null;
  algoVersion: number;
  reason: string;
  exploratoryMarkers: ExploratoryMarker[];
}

export interface AppliedBoundaryRecord {
  boundaryKey: string; // `${leftRowId}__${rightRowId}`
  boundaryIndex: number;
  oldMs: number;
  newMs: number;
  appliedAt: number;
  wasProblematic: boolean;
}

export interface BoundaryConfirmItem {
  boundaryIndex: number;
  oldMs: number;
  newMs: number;
  reason: string;
  isProblematic: boolean;
}

export interface AcousticCalibration {
  sampleRate: number;
  durationMs: number;
  noiseFloorDb: number;
  speechRefDb: number;
  silenceRmsThreshDb: number;
  silenceHfThreshDb: number;
  silencePeakThreshDb: number;
  verifiedSilences: SilenceInterval[];
  exploratorySilences: SilenceInterval[];
}

export interface VoMetadata {
  hash: string;
  filename: string;
  mimeType: string;
  size: number;
  durationMs: number;
  uploadedAt: number;
  streamUrl: string;
}

export interface AnalysisCacheEntry {
  hash: string;
  model: string;
  analyzedAt: number;
  durationMs: number;
  chunkCount: number;
  timestamps: TimestampRow[];
}

export interface MediaAsset {
  sceneId: string;
  filename: string;
  mimeType: string;
  kind: 'image' | 'video';
  fit: 'cover' | 'contain';
  blob?: Blob;
  objectUrl?: string;
  size: number;
}

export type MotionEasing = 'linear' | 'ease_in_out' | 'ease_out' | 'ease_in' | 'hold';

export type CameraMotionPresetId =
  | 'global'
  | 'static'
  | 'zoom_in'
  | 'zoom_out'
  | 'pan_lr'
  | 'pan_rl'
  | 'pan_tb'
  | 'pan_bt'
  | 'ken_burns'
  | 'pseudo_dolly'
  | 'punch_in'
  | 'custom_kf';

export interface CameraKeyframe {
  t: number; // 0..100 (% of slot timeline)
  zoom: number; // 100..200 (%)
  panX: number; // -100..100 (%)
  panY: number; // -100..100 (%)
  easing: MotionEasing;
}

export interface CameraMotionConfig {
  mode: 'global' | 'custom';
  presetId: CameraMotionPresetId;
  speed: number; // 0.25..2.00 (step 0.25)
  handheld: boolean;
  counterDolly: boolean;
  keyframes: CameraKeyframe[];
}

export interface FavoriteMotionPreset {
  id: string;
  name: string;
  motion: CameraMotionConfig;
}

export interface SceneMediaSlot {
  slotId: string;
  sceneId: string;
  filename: string;
  mimeType: string;
  kind: 'image' | 'video';
  fit: 'cover' | 'contain';
  durationMs: number;
  locked: boolean;
  motion?: CameraMotionConfig;
  sourceDurationMs?: number;
  serverFileId?: string;
  uploadStatus?: 'uploading' | 'synced' | 'error';
  uploadError?: string;
  blob?: Blob;
  objectUrl?: string;
  size: number;
}

export interface SceneRenderResult {
  sceneId: string;
  fingerprint: string;
  renderId: string;
  streamUrl: string;
  downloadUrl: string;
  renderedAt: number;
  durationMs: number;
  size: number;
}

export type VideoAspectRatio =
  | '16:9'
  | '9:16'
  | '1:1'
  | '4:3'
  | '3:4'
  | '4:5'
  | '21:9'
  | 'custom';

export type VideoResolutionPreset = '720p' | '1080p' | '1440p' | '4K';
export type VideoScaleMode = 'fit' | 'fill';
export type VideoFocusPosition = 'left' | 'center' | 'right';
export type VideoBackgroundType = 'blur' | 'black' | 'solid' | 'gradient';
export type VideoGradientDirection = 'to-bottom' | 'to-right' | 'to-br' | 'to-tr';
export type ShortClipRule = 'hold_last' | 'loop';

export interface VideoSettings {
  aspectRatio: VideoAspectRatio;
  customWidth: number;
  customHeight: number;
  resolution: VideoResolutionPreset;
  fps: number;
  scaleMode: VideoScaleMode;
  focusPosition: VideoFocusPosition;
  fitScalePercent: number;
  backgroundType: VideoBackgroundType;
  blurAmount: number;
  blurOpacity: number;
  backgroundColor: string;
  gradientStart: string;
  gradientEnd: string;
  gradientDirection: VideoGradientDirection;
  frameRounded: boolean;
  frameBorder: boolean;
  subtleZoom: boolean;
  globalCameraMotion?: CameraMotionConfig;
  shortClipRule: ShortClipRule;
  muteClipAudioWhenVoActive: boolean;
  // Retained Stage 4 subtitle & transition options
  showSubtitles: boolean;
  subtitleFontSize: number;
  subtitlePosition: 'bottom' | 'center' | 'top';
  transitionMs: 0 | 300 | 500;
}

export type WorkflowStep = 1 | 2 | 3 | 4;

export type SplitActionMode =
  | 'split_two'
  | 'split_merge_prev'
  | 'split_merge_next'
  | 'merge_whole_prev'
  | 'merge_whole_next';

export interface AlignedWordToken {
  index: number;
  displayWord: string;
  normalized: string;
  startMs: number;
  endMs: number;
  matched: boolean;
}

export interface AnalysisProgressEvent {
  type: 'progress' | 'cached' | 'result' | 'error';
  message?: string;
  chunkIndex?: number;
  chunkTotal?: number;
  percent?: number;
  data?: AnalysisCacheEntry;
  error?: string;
}

export type ExportMode = 'single' | 'batch' | 'full';

export interface ExportedMp4Record {
  id: string;
  renderId: string;
  mode: ExportMode;
  filename: string;
  streamUrl: string;
  downloadUrl: string;
  sceneId?: string;
  sceneIndex?: number;
  sceneIds?: string[];
  fingerprint: string;
  settingsFingerprint: string;
  width: number;
  height: number;
  resolutionLabel: string;
  fps: number;
  durationMs: number;
  size: number;
  createdAt: number;
  cached?: boolean;
}

export interface ExportFullJobStatus {
  jobId: string;
  status:
    | 'queued'
    | 'rendering'
    | 'merging'
    | 'verifying'
    | 'completed'
    | 'cancelled'
    | 'error';
  percent: number;
  message: string;
  currentScene?: number;
  totalScenes?: number;
  error?: string;
  result?: {
    renderId: string;
    fingerprint: string;
    streamUrl: string;
    downloadUrl: string;
    durationMs: number;
    size: number;
    renderedAt: number;
  };
}

export interface StorageSummary {
  server: {
    voBytes: number;
    cacheBytes: number;
    pcmBytes: number;
    mediaBytes: number;
    renderBytes: number;
    totalBytes: number;
    voCount: number;
    cacheCount: number;
    mediaCount: number;
    renderCount: number;
  };
  browserEstimateBytes?: number;
  browserQuotaBytes?: number;
}

