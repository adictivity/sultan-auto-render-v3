import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  Loader2,
  ScanSearch,
  SlidersHorizontal,
  Sparkles,
  Trash2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import type {
  AcousticCalibration,
  AnalysisCacheEntry,
  AnalysisProgressEvent,
  AppliedBoundaryRecord,
  BoundaryCheckResult,
  BoundaryConfirmItem,
  CameraMotionConfig,
  ExportedMp4Record,
  SceneMediaSlot,
  SceneRenderResult,
  SplitActionMode,
  TimestampRow,
  VideoSettings,
  VoMetadata,
  WorkflowStep,
} from './types';
import {
  buildAutoVariasiMotionForIndex,
  cloneCameraMotion,
  createDefaultGlobalMotion,
  createGlobalFollowMotion,
  describeCameraMotion,
  normalizeCameraMotion,
} from './utils/cameraMotion';
import {
  DEFAULT_VIDEO_SETTINGS,
  clearAllAppStorage,
  clearLocalVoCache,
  clearVoAndTimestampsStorage,
  deleteSceneMediaSlots,
  getAnalysisCacheByHash,
  loadActiveTimestamps,
  loadActiveVo,
  loadAllSceneMediaSlots,
  loadExportedMp4Records,
  loadSceneNamingConfig,
  loadSceneRenderResults,
  loadVideoSettings,
  saveActiveTimestamps,
  saveActiveVo,
  saveActiveVoBlob,
  saveAnalysisCache,
  saveExportedMp4Records,
  saveSceneMediaSlots,
  saveSceneNamingConfig,
  saveSceneRenderResults,
  saveVideoSettings,
} from './utils/storage';
import {
  exportTimestampsToCsv,
  formatMs,
  parseCsvToTimestamps,
  triggerFileDownload,
} from './utils/time';
import {
  ANALYSIS_PCM_SAMPLE_RATE,
  MIN_RAW_SILENCE_MS,
  analyzeAcousticSilence,
  checkAllBoundaries,
} from './utils/silence';
import {
  computeSceneRenderFingerprint,
  distributeEvenDurations,
  filterSupportedMediaFiles,
  formatDefaultSceneOutputName,
  getMediaKindFromFile,
  rebalanceSlotsToTarget,
  resolveSceneOutputFilename,
  sanitizeFilenameBase,
} from './utils/duration';
import {
  downloadVerifiedMp4,
  ensureSceneAssetsReadyOnServer,
  extractSafeErrorFromResponse,
  fetchJsonSafe,
  getWorkspaceToken,
  parseJsonApiResponse,
  probeBrowserAudioDurationMs,
  runControlledUploadQueue,
  uploadMediaFileToServer,
} from './utils/api';
import { type SegmentPlaybackState } from './utils/audioPlayer';
import { BoundedAudioPlayer } from './utils/audioPlayback';
import { Header } from './components/Header';
import { VoPlayer } from './components/VoPlayer';
import { TimestampEditor, makeBoundaryKey } from './components/TimestampEditor';
import { BoundaryModal } from './components/BoundaryModal';
import { BatchBoundaryModal, type BatchSuggestionItem } from './components/BatchBoundaryModal';
import { SplitModal } from './components/SplitModal';
import { ConfirmDialog } from './components/ConfirmDialog';
import { SceneCardList } from './components/SceneCardList';
import { EditMediaModal } from './components/EditMediaModal';
import { CompactPreviewModal } from './components/CompactPreviewModal';
import { VideoSettingsTab } from './components/VideoSettingsTab';
import { ExportVideoTab } from './components/ExportVideoTab';
import { ResetDataModal } from './components/ResetDataModal';
import { AutoAssignMediaModal } from './components/AutoAssignMediaModal';
import type { AutoAssignScenePayload } from './utils/autoMediaMatch';
import { BulkMergeModal } from './components/BulkMergeModal';
import type { BulkMergeGroup } from './utils/bulkMerge';

interface ConfirmState {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  tone: 'danger' | 'warning' | 'primary';
  onConfirm: () => void;
}

interface UndoSnapshot {
  rows: TimestampRow[];
  appliedBoundaries: Record<string, AppliedBoundaryRecord>;
  sceneMediaMap: Record<string, SceneMediaSlot[]>;
  videoSettings: VideoSettings;
}

interface ProblematicConfirmState {
  open: boolean;
  items: BoundaryConfirmItem[];
  allChangesToApply: Array<{ boundaryIndex: number; newMs: number; isProblematic: boolean }>;
  singleBoundaryIndexForWaveform: number | null;
}

interface AppliedToastState {
  id: number;
  message: string;
}

const CLOSED_CONFIRM: ConfirmState = {
  open: false,
  title: '',
  message: '',
  confirmLabel: 'Konfirmasi',
  tone: 'danger',
  onConfirm: () => {},
};

const CLOSED_PROBLEMATIC_CONFIRM: ProblematicConfirmState = {
  open: false,
  items: [],
  allChangesToApply: [],
  singleBoundaryIndexForWaveform: null,
};

function cloneRows(rows: TimestampRow[]): TimestampRow[] {
  return rows.map((r) => ({
    ...r,
    words: r.words ? r.words.map((w) => ({ ...w })) : undefined,
  }));
}

function cloneAppliedMap(
  map: Record<string, AppliedBoundaryRecord>
): Record<string, AppliedBoundaryRecord> {
  const out: Record<string, AppliedBoundaryRecord> = {};
  for (const [k, v] of Object.entries(map)) {
    out[k] = { ...v };
  }
  return out;
}

export default function App() {
  const [step, setStep] = useState<WorkflowStep>(1);
  const [vo, setVo] = useState<VoMetadata | null>(null);

  // Committed vs working timestamps with unified Undo stack (rows + appliedBoundaries)
  const [committedRows, setCommittedRows] = useState<TimestampRow[]>([]);
  const [rows, setRows] = useState<TimestampRow[]>([]);
  const [appliedBoundaries, setAppliedBoundaries] = useState<Record<string, AppliedBoundaryRecord>>(
    {}
  );
  const [undoStack, setUndoStack] = useState<UndoSnapshot[]>([]);
  const [redoStack, setRedoStack] = useState<UndoSnapshot[]>([]);
  const [isDirty, setIsDirty] = useState(false);

  // Checklist selection state for batch boundary suggestions
  const [selectedBoundaryKeys, setSelectedBoundaryKeys] = useState<Set<string>>(new Set());
  const [batchModalOpen, setBatchModalOpen] = useState(false);

  // Prominent green confirmation toast after applying boundary suggestion(s)
  const [appliedToast, setAppliedToast] = useState<AppliedToastState | null>(null);

  // Explicit confirmation modal for problematic / exploratory boundary changes
  const [problematicConfirm, setProblematicConfirm] = useState<ProblematicConfirmState>(
    CLOSED_PROBLEMATIC_CONFIRM
  );

  const [showTimestamps, setShowTimestamps] = useState(true);
  const [uploadingVo, setUploadingVo] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [analysisPercent, setAnalysisPercent] = useState(0);
  const [analysisMessage, setAnalysisMessage] = useState('');
  const [checkingBoundaries, setCheckingBoundaries] = useState(false);
  const [notice, setNotice] = useState<{
    tone: 'info' | 'success' | 'warning' | 'error';
    text: string;
  } | null>(null);

  // 16 kHz mono PCM + acoustic calibration (strictly for silence analysis & waveform rendering)
  const [pcm, setPcm] = useState<Int16Array | null>(null);
  const [calibration, setCalibration] = useState<AcousticCalibration | null>(null);
  const [boundaryChecks, setBoundaryChecks] = useState<Map<number, BoundaryCheckResult>>(new Map());

  // Modals
  const [boundaryModalIndex, setBoundaryModalIndex] = useState<number | null>(null);
  const [splitModalIndex, setSplitModalIndex] = useState<number | null>(null);
  const [confirmState, setConfirmState] = useState<ConfirmState>(CLOSED_CONFIRM);

  // Step 2 & Step 3 state (multi-slot media per scene + per-scene MP4 render cache + output naming)
  const [sceneMediaMap, setSceneMediaMap] = useState<Record<string, SceneMediaSlot[]>>({});
  const [sceneRenders, setSceneRenders] = useState<Record<string, SceneRenderResult>>({});
  const [renderingScenes, setRenderingScenes] = useState<Record<string, boolean>>({});
  const [downloadingScenes, setDownloadingScenes] = useState<Record<string, boolean>>({});
  const [renderErrors, setRenderErrors] = useState<Record<string, string>>({});
  const [uploadingScenes, setUploadingScenes] = useState<Record<string, boolean>>({});
  const [bulkPrefix, setBulkPrefix] = useState<string>('');
  const [customSceneNames, setCustomSceneNames] = useState<Record<string, string>>({});
  const [editMediaSceneIndex, setEditMediaSceneIndex] = useState<number | null>(null);
  const [previewModalState, setPreviewModalState] = useState<{
    sceneIndex: number;
    tab: 'simulation' | 'rendered';
  } | null>(null);
  const [videoSettings, setVideoSettings] = useState<VideoSettings>(DEFAULT_VIDEO_SETTINGS);
  const [exportedRecords, setExportedRecords] = useState<ExportedMp4Record[]>([]);
  const [resetDataModalOpen, setResetDataModalOpen] = useState(false);
  const [autoAssignModalOpen, setAutoAssignModalOpen] = useState(false);
  const [bulkMergeModalOpen, setBulkMergeModalOpen] = useState(false);

  // Sample-accurate ORIGINAL-QUALITY BoundedAudioPlayer (NEVER plays 16 kHz analysis PCM)
  const audioControllerRef = useRef<BoundedAudioPlayer | null>(null);
  const [playback, setPlayback] = useState<SegmentPlaybackState>({
    isPlaying: false,
    currentMs: 0,
    activeKey: null,
    rangeStartMs: null,
    rangeEndMs: null,
  });
  const [playbackRate, setPlaybackRate] = useState(1);

  const voFileInputRef = useRef<HTMLInputElement>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);

  // Initialize sample-accurate ORIGINAL-QUALITY BoundedAudioPlayer once
  // (16 kHz PCM is STRICTLY kept for silence.ts & WaveformCanvas, NEVER fed to audio playback!)
  useEffect(() => {
    const ctrl = new BoundedAudioPlayer();
    audioControllerRef.current = ctrl;
    const unsub = ctrl.subscribe(setPlayback);
    return () => {
      unsub();
      ctrl.destroy();
    };
  }, []);

  // Load persisted state from IndexedDB on mount
  useEffect(() => {
    let cancelled = false;
    async function hydrate() {
      try {
        const [
          savedVo,
          savedTimestamps,
          savedSceneMedia,
          savedRenders,
          savedSettings,
          savedNaming,
          savedExports,
        ] = await Promise.all([
          loadActiveVo(),
          loadActiveTimestamps(),
          loadAllSceneMediaSlots(),
          loadSceneRenderResults(),
          loadVideoSettings(),
          loadSceneNamingConfig(),
          loadExportedMp4Records(),
        ]);
        if (cancelled) return;

        setVideoSettings(savedSettings);
        setSceneMediaMap(savedSceneMedia);
        setSceneRenders(savedRenders);
        setBulkPrefix(savedNaming.bulkPrefix);
        setCustomSceneNames(savedNaming.customSceneNames);
        setExportedRecords(savedExports);

        if (savedTimestamps.length > 0) {
          setRows(savedTimestamps);
          setCommittedRows(cloneRows(savedTimestamps));
        }

        if (savedVo) {
          let payload: { ok?: boolean; vo?: VoMetadata } | null = null;
          try {
            payload = await fetchJsonSafe<{ ok?: boolean; vo?: VoMetadata }>(
              `/api/vo/${savedVo.hash}/info`,
              { method: 'GET' },
              `GET /api/vo/${savedVo.hash}/info`
            );
          } catch {
            payload = null;
          }
          if (!cancelled && payload?.vo) {
            const liveVo: VoMetadata = payload.vo;
            setVo(liveVo);
            audioControllerRef.current?.setVoSource({
              hash: liveVo.hash,
              streamUrl: liveVo.streamUrl,
              durationMs: liveVo.durationMs,
              size: liveVo.size,
            });
            // Background prefetch 16 kHz PCM strictly for silence analysis & waveform canvas
            fetch(`/api/vo/${liveVo.hash}/pcm`, { credentials: 'same-origin' })
              .then(async (pcmRes) => {
                if (!pcmRes.ok || cancelled) return;
                const ct = (pcmRes.headers.get('content-type') || '').toLowerCase();
                if (ct.includes('text/html') || ct.includes('application/json')) return;
                const sr = Number(
                  pcmRes.headers.get('X-Sample-Rate') || String(ANALYSIS_PCM_SAMPLE_RATE)
                );
                const buf = await pcmRes.arrayBuffer();
                if (cancelled) return;
                const byteLen = buf.byteLength - (buf.byteLength % 2);
                const pcmArr = new Int16Array(buf, 0, byteLen / 2);
                const cal = analyzeAcousticSilence(pcmArr, sr);
                setPcm(pcmArr);
                setCalibration(cal);
              })
              .catch(() => {});
          } else if (!cancelled) {
            setVo(null);
            await saveActiveVo(null);
          }
        }
      } catch {
        // Ignore hydration errors on clean first load
      }
    }
    hydrate();
    return () => {
      cancelled = true;
    };
  }, []);

  // Derive interactive batch suggestion items (both verified and exploratory, plus applied history)
  const batchSuggestionItems = useMemo<BatchSuggestionItem[]>(() => {
    const list: BatchSuggestionItem[] = [];
    for (let i = 0; i < rows.length - 1; i++) {
      const leftRow = rows[i];
      const rightRow = rows[i + 1];
      const bKey = makeBoundaryKey(leftRow.id, rightRow.id);
      const appliedRec = appliedBoundaries[bKey] ?? null;
      const check = boundaryChecks.get(i);

      if (appliedRec && check) {
        list.push({
          boundaryIndex: i,
          boundaryKey: bKey,
          leftRow,
          rightRow,
          check,
          targetMs: appliedRec.newMs,
          deltaMs: appliedRec.newMs - appliedRec.oldMs,
          isProblematic: appliedRec.wasProblematic,
          appliedRecord: appliedRec,
        });
        continue;
      }

      if (!check || check.status !== 'needs_review') continue;

      if (check.suggestedMs !== null) {
        list.push({
          boundaryIndex: i,
          boundaryKey: bKey,
          leftRow,
          rightRow,
          check,
          targetMs: check.suggestedMs,
          deltaMs: Math.round(check.suggestedMs - check.currentMs),
          isProblematic: false,
          appliedRecord: null,
        });
      } else if (check.exploratoryMarkers.length > 0) {
        const expTarget = check.exploratoryMarkers[0].ms;
        list.push({
          boundaryIndex: i,
          boundaryKey: bKey,
          leftRow,
          rightRow,
          check,
          targetMs: expTarget,
          deltaMs: Math.round(expTarget - check.currentMs),
          isProblematic: true,
          appliedRecord: null,
        });
      }
    }
    return list;
  }, [rows, boundaryChecks, appliedBoundaries]);

  const selectableSuggestionItems = useMemo(
    () => batchSuggestionItems.filter((item) => !item.appliedRecord),
    [batchSuggestionItems]
  );

  const selectedSelectableItems = useMemo(
    () => selectableSuggestionItems.filter((item) => selectedBoundaryKeys.has(item.boundaryKey)),
    [selectableSuggestionItems, selectedBoundaryKeys]
  );

  // Mutually exclusive safe count matching TimestampEditor Single Source of Truth
  const safeBoundaryCount = useMemo(() => {
    let count = 0;
    for (let i = 0; i < rows.length - 1; i++) {
      const bKey = makeBoundaryKey(rows[i].id, rows[i + 1].id);
      if (appliedBoundaries[bKey]) continue;
      if (boundaryChecks.get(i)?.status === 'safe') count++;
    }
    return count;
  }, [rows, boundaryChecks, appliedBoundaries]);

  /**
   * Single-source synchronization helper called after ANY row or boundary mutation
   * (Terapkan, Edit Batas, Urungkan, Pecah Audio, Gabung Kalimat, Hapus Baris, Batalkan, Undo):
   * - Prunes appliedBoundaries to only valid adjacent pairs in nextRows & re-indexes boundaryIndex.
   * - Recomputes boundaryChecks from 16 kHz PCM when available, or prunes out-of-range/resolved audits
   *   so ghost `needs_review` counters can NEVER linger after edits.
   * - Prunes selectedBoundaryKeys to only unapplied adjacent boundaries with an active suggestion.
   */
  const syncAuditsForRows = useCallback(
    (
      nextRows: TimestampRow[],
      candidateApplied: Record<string, AppliedBoundaryRecord>,
      candidateSelected: Set<string>,
      overridePcm: Int16Array | null = pcm,
      overrideCal: AcousticCalibration | null = calibration
    ) => {
      const validBoundaryKeys = new Map<string, number>();
      for (let i = 0; i < nextRows.length - 1; i++) {
        validBoundaryKeys.set(makeBoundaryKey(nextRows[i].id, nextRows[i + 1].id), i);
      }

      // 1. Prune stale applied records & keep boundaryIndex aligned
      const syncedApplied: Record<string, AppliedBoundaryRecord> = {};
      for (const [key, rec] of Object.entries(candidateApplied)) {
        const currentIdx = validBoundaryKeys.get(key);
        if (currentIdx !== undefined) {
          syncedApplied[key] = { ...rec, boundaryIndex: currentIdx };
        }
      }

      // 2. Recompute or prune boundaryChecks strictly within 0 .. nextRows.length - 2
      let nextChecks: Map<number, BoundaryCheckResult>;
      if (overridePcm && overrideCal && nextRows.length > 1) {
        nextChecks = checkAllBoundaries(nextRows, overridePcm, overrideCal);
      } else {
        nextChecks = new Map<number, BoundaryCheckResult>();
        if (nextRows.length > 1) {
          boundaryChecks.forEach((check, idx) => {
            if (idx >= 0 && idx < nextRows.length - 1) {
              const bKey = makeBoundaryKey(nextRows[idx].id, nextRows[idx + 1].id);
              if (!syncedApplied[bKey]) {
                nextChecks.set(idx, check);
              }
            }
          });
        }
      }

      // 3. Prune selectedBoundaryKeys to only valid unapplied selectable suggestions
      const syncedSelected = new Set<string>();
      for (const key of candidateSelected) {
        const idx = validBoundaryKeys.get(key);
        if (idx === undefined || syncedApplied[key]) continue;
        const c = nextChecks.get(idx);
        const hasActionable = Boolean(
          c &&
            c.status === 'needs_review' &&
            (c.suggestedMs !== null || c.exploratoryMarkers.length > 0)
        );
        if (hasActionable) syncedSelected.add(key);
      }

      setAppliedBoundaries(syncedApplied);
      setBoundaryChecks(nextChecks);
      setSelectedBoundaryKeys(syncedSelected);
    },
    [pcm, calibration, boundaryChecks]
  );

  // Ensure 16 kHz mono analysis PCM is loaded when needed (strictly for silence analysis & waveform)
  const ensurePcmLoaded = useCallback(
    async (targetVo: VoMetadata): Promise<{ pcmData: Int16Array; cal: AcousticCalibration }> => {
      if (pcm && calibration && calibration.durationMs > 0) {
        return { pcmData: pcm, cal: calibration };
      }

      const pcmUrl = `/api/vo/${targetVo.hash}/pcm`;
      const resp = await fetch(pcmUrl, { credentials: 'same-origin' });
      const pcmCt = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || pcmCt.includes('text/html') || pcmCt.includes('application/json')) {
        const msg = await extractSafeErrorFromResponse(
          resp,
          `GET ${pcmUrl}`,
          'Gagal memuat PCM 16 kHz dari server'
        );
        throw new Error(msg);
      }
      const sampleRate = Number(
        resp.headers.get('X-Sample-Rate') || String(ANALYSIS_PCM_SAMPLE_RATE)
      );
      const arrayBuf = await resp.arrayBuffer();
      const byteLength = arrayBuf.byteLength - (arrayBuf.byteLength % 2);
      const pcmData = new Int16Array(arrayBuf, 0, byteLength / 2);
      const cal = analyzeAcousticSilence(pcmData, sampleRate);

      setPcm(pcmData);
      setCalibration(cal);
      return { pcmData, cal };
    },
    [pcm, calibration]
  );

  const cloneSceneMediaMap = useCallback(
    (source: Record<string, SceneMediaSlot[]>): Record<string, SceneMediaSlot[]> => {
      const copy: Record<string, SceneMediaSlot[]> = {};
      for (const [k, slots] of Object.entries(source)) {
        copy[k] = slots.map((s) => ({
          ...s,
          motion: s.motion ? cloneCameraMotion(s.motion) : undefined,
        }));
      }
      return copy;
    },
    []
  );

  const cloneVideoSettings = useCallback((settings: VideoSettings): VideoSettings => {
    return {
      ...settings,
      globalCameraMotion: settings.globalCameraMotion
        ? cloneCameraMotion(settings.globalCameraMotion)
        : undefined,
    };
  }, []);

  // Push unified snapshot to Undo stack before mutating working rows/applied/media/motion state
  const pushUndoSnapshot = useCallback(
    (
      snapshotRows: TimestampRow[],
      snapshotApplied: Record<string, AppliedBoundaryRecord>,
      snapshotMedia: Record<string, SceneMediaSlot[]> = sceneMediaMap,
      snapshotSettings: VideoSettings = videoSettings
    ) => {
      setUndoStack((stack) => [
        ...stack.slice(-29),
        {
          rows: cloneRows(snapshotRows),
          appliedBoundaries: cloneAppliedMap(snapshotApplied),
          sceneMediaMap: cloneSceneMediaMap(snapshotMedia),
          videoSettings: cloneVideoSettings(snapshotSettings),
        },
      ]);
      setRedoStack([]);
    },
    [sceneMediaMap, videoSettings, cloneSceneMediaMap, cloneVideoSettings]
  );

  const mutateRows = useCallback(
    (updater: (prev: TimestampRow[]) => TimestampRow[]) => {
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      const next = updater(rows);
      setRows(next);
      setIsDirty(true);
      return next;
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot]
  );

  const handleApplyChanges = useCallback(async () => {
    const snap = cloneRows(rows);
    setCommittedRows(snap);
    setIsDirty(false);
    await saveActiveTimestamps(snap);
    setNotice({ tone: 'success', text: 'Perubahan timestamp berhasil diterapkan dan disimpan.' });
  }, [rows]);

  const handleCancelChanges = useCallback(() => {
    audioControllerRef.current?.stop();
    const reverted = cloneRows(committedRows);
    setRows(reverted);
    setAppliedToast(null);
    setIsDirty(false);
    syncAuditsForRows(reverted, {}, new Set());
    setNotice({ tone: 'info', text: 'Perubahan yang belum diterapkan dibatalkan.' });
  }, [committedRows, syncAuditsForRows]);

  const handleUndo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prevSnapshot = undoStack[undoStack.length - 1];
    const currentSnapshot: UndoSnapshot = {
      rows: cloneRows(rows),
      appliedBoundaries: cloneAppliedMap(appliedBoundaries),
      sceneMediaMap: cloneSceneMediaMap(sceneMediaMap),
      videoSettings: cloneVideoSettings(videoSettings),
    };
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r.slice(-29), currentSnapshot]);
    setRows(prevSnapshot.rows);
    setSceneMediaMap(prevSnapshot.sceneMediaMap);
    if (prevSnapshot.videoSettings) {
      setVideoSettings(prevSnapshot.videoSettings);
      void saveVideoSettings(prevSnapshot.videoSettings).catch(() => {});
    }
    // Persist restored scene media slots to IndexedDB in background
    for (const r of prevSnapshot.rows) {
      const restoredSlots = prevSnapshot.sceneMediaMap[r.id] ?? [];
      void saveSceneMediaSlots(r.id, restoredSlots).catch(() => {});
    }
    setAppliedToast(null);
    setIsDirty(true);
    syncAuditsForRows(prevSnapshot.rows, prevSnapshot.appliedBoundaries, selectedBoundaryKeys);
    setNotice({ tone: 'info', text: 'Langkah terakhir berhasil diurungkan (Undo).' });
  }, [
    undoStack,
    rows,
    appliedBoundaries,
    sceneMediaMap,
    videoSettings,
    cloneSceneMediaMap,
    cloneVideoSettings,
    selectedBoundaryKeys,
    syncAuditsForRows,
  ]);

  const handleRedo = useCallback(() => {
    if (redoStack.length === 0) return;
    const nextSnapshot = redoStack[redoStack.length - 1];
    const currentSnapshot: UndoSnapshot = {
      rows: cloneRows(rows),
      appliedBoundaries: cloneAppliedMap(appliedBoundaries),
      sceneMediaMap: cloneSceneMediaMap(sceneMediaMap),
      videoSettings: cloneVideoSettings(videoSettings),
    };
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((s) => [...s.slice(-29), currentSnapshot]);
    setRows(nextSnapshot.rows);
    setSceneMediaMap(nextSnapshot.sceneMediaMap);
    if (nextSnapshot.videoSettings) {
      setVideoSettings(nextSnapshot.videoSettings);
      void saveVideoSettings(nextSnapshot.videoSettings).catch(() => {});
    }
    for (const r of nextSnapshot.rows) {
      const restoredSlots = nextSnapshot.sceneMediaMap[r.id] ?? [];
      void saveSceneMediaSlots(r.id, restoredSlots).catch(() => {});
    }
    setAppliedToast(null);
    setIsDirty(true);
    syncAuditsForRows(nextSnapshot.rows, nextSnapshot.appliedBoundaries, selectedBoundaryKeys);
    setNotice({ tone: 'info', text: 'Langkah berhasil diulang kembali (Redo).' });
  }, [
    redoStack,
    rows,
    appliedBoundaries,
    sceneMediaMap,
    videoSettings,
    cloneSceneMediaMap,
    cloneVideoSettings,
    selectedBoundaryKeys,
    syncAuditsForRows,
  ]);

  /**
   * Core atomic applier for 1 or N boundary adjustments.
   * Always records ALL changes in a single Undo step, locks applied rows visually
   * via appliedBoundaries, removes them from selection, re-evaluates acoustic checks,
   * and shows a prominent green confirmation toast with Undo!
   */
  const executeBoundaryChangesAtomically = useCallback(
    (changes: Array<{ boundaryIndex: number; newMs: number; isProblematic: boolean }>) => {
      if (changes.length === 0) return;

      pushUndoSnapshot(rows, appliedBoundaries);

      const nextRows = cloneRows(rows);
      const nextApplied = cloneAppliedMap(appliedBoundaries);
      const nextSelected = new Set(selectedBoundaryKeys);

      const appliedDetails: Array<{ boundaryIndex: number; oldMs: number; newMs: number }> = [];

      // Sort ascending by boundaryIndex so clamping respects updated neighbors
      const sortedChanges = [...changes].sort((a, b) => a.boundaryIndex - b.boundaryIndex);

      for (const ch of sortedChanges) {
        const idx = ch.boundaryIndex;
        if (idx < 0 || idx >= nextRows.length - 1) continue;
        const left = nextRows[idx];
        const right = nextRows[idx + 1];
        const oldMs = left.endMs;
        const clamped = Math.max(
          left.startMs + 100,
          Math.min(right.endMs - 100, Math.round(ch.newMs))
        );

        left.endMs = clamped;
        right.startMs = clamped;

        const bKey = makeBoundaryKey(left.id, right.id);
        nextApplied[bKey] = {
          boundaryKey: bKey,
          boundaryIndex: idx,
          oldMs,
          newMs: clamped,
          appliedAt: Date.now(),
          wasProblematic: ch.isProblematic,
        };
        nextSelected.delete(bKey);
        appliedDetails.push({ boundaryIndex: idx, oldMs, newMs: clamped });
      }

      if (appliedDetails.length === 0) return;

      setRows(nextRows);
      setIsDirty(true);
      syncAuditsForRows(nextRows, nextApplied, nextSelected);

      // Prominent green confirmation toast with exact details + quick Undo
      if (appliedDetails.length === 1) {
        const d = appliedDetails[0];
        setAppliedToast({
          id: Date.now(),
          message: `✓ Saran Batas Adegan ${d.boundaryIndex + 1}→${d.boundaryIndex + 2} berhasil diterapkan (${formatMs(d.oldMs)} → ${formatMs(d.newMs)})`,
        });
      } else {
        setAppliedToast({
          id: Date.now(),
          message: `✓ Berhasil menerapkan ${appliedDetails.length} saran batas terpilih`,
        });
      }
    },
    [rows, appliedBoundaries, selectedBoundaryKeys, pushUndoSnapshot, syncAuditsForRows]
  );

  // Revert a specific applied boundary back to its previous timestamp
  const handleRevertAppliedBoundary = useCallback(
    (boundaryIndex: number, boundaryKey: string) => {
      const record = appliedBoundaries[boundaryKey];
      if (!record) return;
      if (boundaryIndex < 0 || boundaryIndex >= rows.length - 1) return;

      pushUndoSnapshot(rows, appliedBoundaries);

      const nextRows = cloneRows(rows);
      const left = nextRows[boundaryIndex];
      const right = nextRows[boundaryIndex + 1];
      const restoredMs = Math.max(
        left.startMs + 100,
        Math.min(right.endMs - 100, record.oldMs)
      );
      left.endMs = restoredMs;
      right.startMs = restoredMs;

      const nextApplied = cloneAppliedMap(appliedBoundaries);
      delete nextApplied[boundaryKey];

      setRows(nextRows);
      setIsDirty(true);
      syncAuditsForRows(nextRows, nextApplied, selectedBoundaryKeys);

      setNotice({
        tone: 'info',
        text: `Batas Adegan ${boundaryIndex + 1}→${boundaryIndex + 2} dikembalikan ke ${formatMs(restoredMs)}.`,
      });
    },
    [appliedBoundaries, rows, selectedBoundaryKeys, pushUndoSnapshot, syncAuditsForRows]
  );

  // Batch checklist handlers
  const handleToggleSelectBoundary = useCallback((boundaryKey: string) => {
    setSelectedBoundaryKeys((prev) => {
      const next = new Set(prev);
      if (next.has(boundaryKey)) next.delete(boundaryKey);
      else next.add(boundaryKey);
      return next;
    });
  }, []);

  const handleSelectAllSuggestions = useCallback(() => {
    setSelectedBoundaryKeys(new Set(selectableSuggestionItems.map((i) => i.boundaryKey)));
  }, [selectableSuggestionItems]);

  const handleSelectOnlySafeSuggestions = useCallback(() => {
    setSelectedBoundaryKeys(
      new Set(selectableSuggestionItems.filter((i) => !i.isProblematic).map((i) => i.boundaryKey))
    );
  }, [selectableSuggestionItems]);

  const handleClearSelectedSuggestions = useCallback(() => {
    setSelectedBoundaryKeys(new Set());
  }, []);

  // Triggered by "Terapkan Saran Terpilih (X)" or BatchBoundaryModal "Terapkan (X) Batas Terpilih"
  const handleTriggerApplySelectedSuggestions = useCallback(() => {
    if (selectedSelectableItems.length === 0) return;

    const allChanges = selectedSelectableItems.map((item) => ({
      boundaryIndex: item.boundaryIndex,
      newMs: item.targetMs,
      isProblematic: item.isProblematic,
    }));

    const problematicOnes: BoundaryConfirmItem[] = selectedSelectableItems
      .filter((item) => item.isProblematic)
      .map((item) => ({
        boundaryIndex: item.boundaryIndex,
        oldMs: item.check.currentMs,
        newMs: item.targetMs,
        reason: item.check.reason,
        isProblematic: true,
      }));

    if (problematicOnes.length > 0) {
      // Show explicit confirmation dialog before applying problematic/exploratory boundaries
      setProblematicConfirm({
        open: true,
        items: problematicOnes,
        allChangesToApply: allChanges,
        singleBoundaryIndexForWaveform:
          selectedSelectableItems.length === 1 ? selectedSelectableItems[0].boundaryIndex : null,
      });
      return;
    }

    executeBoundaryChangesAtomically(allChanges);
    setBatchModalOpen(false);
  }, [selectedSelectableItems, executeBoundaryChangesAtomically]);

  // Triggered by clicking orange "Periksa & Terapkan" on a problematic row
  const handleRequestApplyProblematicRow = useCallback(
    (boundaryIndex: number, targetMs: number | null, reason: string) => {
      if (targetMs === null) {
        // No exploratory marker -> open interactive Waveform modal directly
        handleOpenBoundaryModal(boundaryIndex);
        return;
      }
      const left = rows[boundaryIndex];
      if (!left) return;

      setProblematicConfirm({
        open: true,
        items: [
          {
            boundaryIndex,
            oldMs: left.endMs,
            newMs: targetMs,
            reason,
            isProblematic: true,
          },
        ],
        allChangesToApply: [{ boundaryIndex, newMs: targetMs, isProblematic: true }],
        singleBoundaryIndexForWaveform: boundaryIndex,
      });
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows]
  );

  // Upload VO file -> compute SHA-256 on server -> deterministically restore cache if identical VO
  const handleUploadVo = async (file: File) => {
    audioControllerRef.current?.stop();
    setUploadingVo(true);
    setNotice(null);
    setAppliedToast(null);

    try {
      const browserDurationMs = await probeBrowserAudioDurationMs(file);
      const formData = new FormData();
      formData.append('audio', file);
      if (browserDurationMs > 0) {
        formData.append('durationMs', String(browserDurationMs));
      }

      const payload = await fetchJsonSafe<{
        ok?: boolean;
        vo?: VoMetadata;
        hasCachedAnalysis?: boolean;
        cachedResult?: AnalysisCacheEntry | null;
        error?: string;
      }>(
        '/api/vo/upload',
        {
          method: 'POST',
          body: formData,
        },
        'POST /api/vo/upload'
      );

      if (!payload.vo) {
        throw new Error(payload.error || 'Respons unggah audio VO tidak lengkap.');
      }

      const uploadedVo: VoMetadata = payload.vo;
      setVo(uploadedVo);
      setPcm(null);
      setCalibration(null);
      setBoundaryChecks(new Map());
      setAppliedBoundaries({});
      setSelectedBoundaryKeys(new Set());
      setUndoStack([]);
      setIsDirty(false);
      await saveActiveVo(uploadedVo);
      // Save VO blob locally (when <= 150 MB) for seamless auto re-upload if server session expires
      if (file.size <= 150 * 1024 * 1024) {
        await saveActiveVoBlob(file).catch(() => {});
      }

      audioControllerRef.current?.setVoSource({
        hash: uploadedVo.hash,
        streamUrl: uploadedVo.streamUrl,
        durationMs: uploadedVo.durationMs,
        size: uploadedVo.size,
      });

      // Silently prefetch 16 kHz PCM strictly for silence analysis & waveform canvas
      fetch(`/api/vo/${uploadedVo.hash}/pcm`, { credentials: 'same-origin' })
        .then(async (pcmRes) => {
          if (!pcmRes.ok) return;
          const ct = (pcmRes.headers.get('content-type') || '').toLowerCase();
          if (ct.includes('text/html') || ct.includes('application/json')) return;
          const sr = Number(
            pcmRes.headers.get('X-Sample-Rate') || String(ANALYSIS_PCM_SAMPLE_RATE)
          );
          const buf = await pcmRes.arrayBuffer();
          const byteLen = buf.byteLength - (buf.byteLength % 2);
          const pcmArr = new Int16Array(buf, 0, byteLen / 2);
          const cal = analyzeAcousticSilence(pcmArr, sr);
          setPcm(pcmArr);
          setCalibration(cal);
        })
        .catch(() => {});

      let cached: AnalysisCacheEntry | null = payload.cachedResult ?? null;
      if (!cached) {
        cached = await getAnalysisCacheByHash(uploadedVo.hash);
      }

      if (cached && cached.timestamps.length > 0) {
        await saveAnalysisCache(cached);
        const restored = cloneRows(cached.timestamps);
        setRows(restored);
        setCommittedRows(cloneRows(restored));
        await saveActiveTimestamps(restored);
        setNotice({
          tone: 'success',
          text: `VO diunggah. Ditemukan hasil analisis identik dari cache SHA-256 (${restored.length} segmen).`,
        });
      } else {
        setRows([]);
        setCommittedRows([]);
        await saveActiveTimestamps([]);
        setNotice({
          tone: 'info',
          text: 'Audio VO siap diputar. Klik ANALISIS VO atau UNGGAH CSV SENDIRI.',
        });
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Gagal mengunggah audio VO.',
      });
    } finally {
      setUploadingVo(false);
    }
  };

  // Run VO analysis (streams NDJSON progress, zero timeout, deterministic SHA-256 cache)
  const handleAnalyzeVo = async (forceReanalyze = false) => {
    if (!vo) {
      setNotice({ tone: 'warning', text: 'Unggah file audio VO terlebih dahulu.' });
      return;
    }

    if (!forceReanalyze) {
      const localCached = await getAnalysisCacheByHash(vo.hash);
      if (localCached && localCached.timestamps.length > 0) {
        const restored = cloneRows(localCached.timestamps);
        setRows(restored);
        setCommittedRows(cloneRows(restored));
        setUndoStack([]);
        setAppliedBoundaries({});
        setSelectedBoundaryKeys(new Set());
        setAppliedToast(null);
        setIsDirty(false);
        setBoundaryChecks(new Map());
        await saveActiveTimestamps(restored);
        setNotice({
          tone: 'success',
          text: `Hasil analisis identik dimuat dari cache SHA-256 (${restored.length} segmen).`,
        });
        return;
      }
    }

    audioControllerRef.current?.stop();
    setAnalyzing(true);
    setAnalysisPercent(3);
    setAnalysisMessage('Memulai analisis VO tanpa batas durasi...');
    setNotice(null);
    setAppliedToast(null);

    try {
      const resp = await fetch('/api/vo/analyze', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/x-ndjson, application/json',
          'X-Workspace-Token': getWorkspaceToken(),
        },
        body: JSON.stringify({ hash: vo.hash, forceReanalyze }),
      });

      const analyzeCt = (resp.headers.get('content-type') || '').toLowerCase();
      if (!resp.ok || !resp.body || analyzeCt.includes('text/html')) {
        const msg = await extractSafeErrorFromResponse(
          resp,
          'POST /api/vo/analyze',
          'Gagal menganalisis VO'
        );
        throw new Error(msg);
      }

      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      let finalData: AnalysisCacheEntry | null = null;
      let fromCache = false;

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          const evt = JSON.parse(line) as AnalysisProgressEvent;

          if (evt.type === 'progress') {
            if (typeof evt.percent === 'number') setAnalysisPercent(evt.percent);
            if (evt.message) setAnalysisMessage(evt.message);
          } else if (evt.type === 'cached' && evt.data) {
            finalData = evt.data;
            fromCache = true;
            setAnalysisPercent(100);
          } else if (evt.type === 'result' && evt.data) {
            finalData = evt.data;
            setAnalysisPercent(100);
          } else if (evt.type === 'error') {
            throw new Error(evt.error || 'Analisis VO gagal.');
          }
        }
      }

      if (!finalData) {
        throw new Error('Server tidak mengembalikan hasil analisis.');
      }

      const freshRows = cloneRows(finalData.timestamps);
      await saveAnalysisCache(finalData);
      await saveActiveTimestamps(freshRows);

      setRows(freshRows);
      setCommittedRows(cloneRows(freshRows));
      setUndoStack([]);
      setAppliedBoundaries({});
      setSelectedBoundaryKeys(new Set());
      setIsDirty(false);
      setBoundaryChecks(new Map());
      setShowTimestamps(true);

      setNotice({
        tone: 'success',
        text: fromCache
          ? `Hasil identik dimuat dari cache SHA-256 (${freshRows.length} kalimat).`
          : `Analisis VO selesai (${freshRows.length} kalimat dari ${finalData.chunkCount} chunk). Klik PERIKSA SEMUA BATAS untuk mengecek jeda hening.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Gagal menjalankan analisis VO.',
      });
    } finally {
      setAnalyzing(false);
      setAnalysisMessage('');
    }
  };

  // Check all boundaries using upgraded >= 160 ms silence detector (ZERO silent shifting)
  // Opens interactive BatchBoundaryModal when suggestions are found so user can pick all or partial!
  const handleCheckAllBoundaries = async () => {
    if (!vo || rows.length < 2) {
      setNotice({
        tone: 'warning',
        text: 'Diperlukan minimal 2 baris timestamp dan audio VO untuk memeriksa batas.',
      });
      return;
    }

    setCheckingBoundaries(true);
    setNotice(null);

    try {
      const { pcmData, cal } = await ensurePcmLoaded(vo);
      const resultMap = checkAllBoundaries(rows, pcmData, cal);
      setBoundaryChecks(resultMap);

      let safe = 0;
      let needsReview = 0;
      let appliedCount = 0;
      let withSafeSug = 0;
      const defaultSelected = new Set<string>();
      let anySelectable = false;

      for (let i = 0; i < rows.length - 1; i++) {
        const r = resultMap.get(i);
        if (!r) continue;
        const bKey = makeBoundaryKey(rows[i].id, rows[i + 1].id);
        const alreadyApplied = Boolean(appliedBoundaries[bKey]);

        if (alreadyApplied) {
          appliedCount++;
          continue;
        }

        if (r.status === 'safe') {
          safe++;
        } else {
          needsReview++;
          if (r.suggestedMs !== null) {
            withSafeSug++;
            defaultSelected.add(bKey);
            anySelectable = true;
          } else if (r.exploratoryMarkers.length > 0) {
            anySelectable = true;
          }
        }
      }

      setSelectedBoundaryKeys(defaultSelected);

      if (anySelectable) {
        setBatchModalOpen(true);
      }

      setNotice({
        tone: needsReview > 0 ? 'warning' : 'success',
        text: `Pemeriksaan 16 kHz selesai (${resultMap.size} batas): ${safe} Aman, ${needsReview} Perlu Cek (${withSafeSug} saran lembah bersih >= ${MIN_RAW_SILENCE_MS} ms)${appliedCount > 0 ? `, ${appliedCount} Diterapkan` : ''}.`,
      });
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Gagal memeriksa batas jeda hening.',
      });
    } finally {
      setCheckingBoundaries(false);
    }
  };

  // Open BoundaryModal (loads 16 kHz PCM if not loaded yet)
  const handleOpenBoundaryModal = async (boundaryIndex: number) => {
    if (!vo) return;
    audioControllerRef.current?.stop();
    setBatchModalOpen(false);
    setBoundaryModalIndex(boundaryIndex);
    try {
      const { pcmData, cal } = await ensurePcmLoaded(vo);
      if (!boundaryChecks.has(boundaryIndex)) {
        setBoundaryChecks(checkAllBoundaries(rows, pcmData, cal));
      }
    } catch (err) {
      setNotice({
        tone: 'error',
        text: err instanceof Error ? err.message : 'Gagal memuat waveform 16 kHz.',
      });
    }
  };

  // Open SplitModal
  const handleOpenSplitModal = async (segmentIndex: number) => {
    if (!vo) return;
    audioControllerRef.current?.stop();
    try {
      await ensurePcmLoaded(vo);
    } catch {
      // SplitModal still works gracefully if PCM fails
    }
    setSplitModalIndex(segmentIndex);
  };

  // Execute all 5 split & whole-sentence merge modes atomically (1 Undo step + safe media handling)
  const executeSplitOrMergeAtomically = useCallback(
    async (
      segmentIndex: number,
      payload: {
        splitMs: number;
        leftText: string;
        rightText: string;
        actionMode: SplitActionMode;
      }
    ) => {
      const seg = rows[segmentIndex];
      if (!seg) return;

      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);

      const nextRows = cloneRows(rows);
      const nextMedia: Record<string, SceneMediaSlot[]> = cloneSceneMediaMap(sceneMediaMap);
      let toastMessage = '';

      const leftWords = seg.words?.filter((w) => w.endMs <= payload.splitMs + 40);
      const rightWords = seg.words?.filter((w) => w.startMs >= payload.splitMs - 40);

      if (payload.actionMode === 'split_two') {
        const leftId = seg.id; // preserve existing media on left scene ID
        const rightId = `${seg.id}_b_${Date.now()}`;
        const leftRow: TimestampRow = {
          id: leftId,
          startMs: seg.startMs,
          endMs: payload.splitMs,
          text: payload.leftText,
          words: leftWords,
        };
        const rightRow: TimestampRow = {
          id: rightId,
          startMs: payload.splitMs,
          endMs: seg.endMs,
          text: payload.rightText,
          words: rightWords,
        };
        nextRows.splice(segmentIndex, 1, leftRow, rightRow);
        if (nextMedia[leftId]?.length) {
          nextMedia[leftId] = rebalanceSlotsToTarget(
            nextMedia[leftId],
            Math.max(100, leftRow.endMs - leftRow.startMs)
          );
          await saveSceneMediaSlots(leftId, nextMedia[leftId]).catch(() => {});
        }
        toastMessage = `✓ Adegan #${segmentIndex + 1} dipecah menjadi 2 timestamp pada ${formatMs(payload.splitMs)}`;
      } else if (payload.actionMode === 'split_merge_prev' && segmentIndex > 0) {
        const prevRow = nextRows[segmentIndex - 1];
        prevRow.endMs = payload.splitMs;
        prevRow.text = `${prevRow.text} ${payload.leftText}`.replace(/\s+/g, ' ').trim();
        prevRow.words = [...(prevRow.words ?? []), ...(leftWords ?? [])];

        nextRows[segmentIndex] = {
          ...seg,
          startMs: payload.splitMs,
          text: payload.rightText,
          words: rightWords,
        };
        toastMessage = `✓ Bagian awal Adegan #${segmentIndex + 1} digabung ke Adegan #${segmentIndex} (${formatMs(payload.splitMs)})`;
      } else if (payload.actionMode === 'split_merge_next' && segmentIndex < nextRows.length - 1) {
        const nextRow = nextRows[segmentIndex + 1];
        nextRow.startMs = payload.splitMs;
        nextRow.text = `${payload.rightText} ${nextRow.text}`.replace(/\s+/g, ' ').trim();
        nextRow.words = [...(rightWords ?? []), ...(nextRow.words ?? [])];

        nextRows[segmentIndex] = {
          ...seg,
          endMs: payload.splitMs,
          text: payload.leftText,
          words: leftWords,
        };
        toastMessage = `✓ Bagian akhir Adegan #${segmentIndex + 1} digabung ke Adegan #${segmentIndex + 2} (${formatMs(payload.splitMs)})`;
      } else if (payload.actionMode === 'merge_whole_prev' && segmentIndex > 0) {
        const prevRow = nextRows[segmentIndex - 1];
        prevRow.endMs = seg.endMs;
        prevRow.text = `${prevRow.text} ${seg.text}`.replace(/\s+/g, ' ').trim();
        prevRow.words = [...(prevRow.words ?? []), ...(seg.words ?? [])];
        nextRows.splice(segmentIndex, 1);

        const prevSlots = nextMedia[prevRow.id] ?? [];
        const curSlots = nextMedia[seg.id] ?? [];
        const mergedTarget = Math.max(100, prevRow.endMs - prevRow.startMs);

        if (prevSlots.length === 0 && curSlots.length > 0) {
          const moved = rebalanceSlotsToTarget(
            curSlots.map((s) => ({ ...s, sceneId: prevRow.id })),
            mergedTarget
          );
          nextMedia[prevRow.id] = moved;
          delete nextMedia[seg.id];
          await saveSceneMediaSlots(prevRow.id, moved).catch(() => {});
          await deleteSceneMediaSlots(seg.id).catch(() => {});
        } else {
          if (prevSlots.length > 0) {
            nextMedia[prevRow.id] = rebalanceSlotsToTarget(prevSlots, mergedTarget);
            await saveSceneMediaSlots(prevRow.id, nextMedia[prevRow.id]).catch(() => {});
          }
          if (curSlots.length > 0) {
            delete nextMedia[seg.id];
            await deleteSceneMediaSlots(seg.id).catch(() => {});
          }
        }
        toastMessage = `✓ Adegan #${segmentIndex + 1} digabung utuh ke Adegan #${segmentIndex} (${formatMs(prevRow.startMs)} – ${formatMs(prevRow.endMs)})`;
      } else if (payload.actionMode === 'merge_whole_next' && segmentIndex < nextRows.length - 1) {
        const nextRow = nextRows[segmentIndex + 1];
        nextRow.startMs = seg.startMs;
        nextRow.text = `${seg.text} ${nextRow.text}`.replace(/\s+/g, ' ').trim();
        nextRow.words = [...(seg.words ?? []), ...(nextRow.words ?? [])];
        nextRows.splice(segmentIndex, 1);

        const nextSlots = nextMedia[nextRow.id] ?? [];
        const curSlots = nextMedia[seg.id] ?? [];
        const mergedTarget = Math.max(100, nextRow.endMs - nextRow.startMs);

        if (nextSlots.length === 0 && curSlots.length > 0) {
          const moved = rebalanceSlotsToTarget(
            curSlots.map((s) => ({ ...s, sceneId: nextRow.id })),
            mergedTarget
          );
          nextMedia[nextRow.id] = moved;
          delete nextMedia[seg.id];
          await saveSceneMediaSlots(nextRow.id, moved).catch(() => {});
          await deleteSceneMediaSlots(seg.id).catch(() => {});
        } else {
          if (nextSlots.length > 0) {
            nextMedia[nextRow.id] = rebalanceSlotsToTarget(nextSlots, mergedTarget);
            await saveSceneMediaSlots(nextRow.id, nextMedia[nextRow.id]).catch(() => {});
          }
          if (curSlots.length > 0) {
            delete nextMedia[seg.id];
            await deleteSceneMediaSlots(seg.id).catch(() => {});
          }
        }
        toastMessage = `✓ Adegan #${segmentIndex + 1} digabung utuh ke Adegan #${segmentIndex + 2} (${formatMs(nextRow.startMs)} – ${formatMs(nextRow.endMs)})`;
      }

      // Enforce strict continuity invariant (Scene 1 starts at 00:00.000, end[i] === start[i+1])
      if (nextRows.length > 0) {
        nextRows[0].startMs = 0;
        for (let i = 0; i < nextRows.length - 1; i++) {
          nextRows[i + 1].startMs = nextRows[i].endMs;
        }
      }

      setRows(nextRows);
      setSceneMediaMap(nextMedia);
      setIsDirty(true);
      setSplitModalIndex(null);

      // Synchronize & prune all boundary audits, applied keys, and selections after split/merge
      syncAuditsForRows(nextRows, appliedBoundaries, selectedBoundaryKeys);

      if (toastMessage) {
        setAppliedToast({ id: Date.now(), message: toastMessage });
      }
    },
    [
      rows,
      appliedBoundaries,
      selectedBoundaryKeys,
      sceneMediaMap,
      cloneSceneMediaMap,
      pushUndoSnapshot,
      syncAuditsForRows,
    ]
  );

  // Guard split/merge with confirmation when media conflict or short media duration (< 500 ms) occurs
  const handleApplySplit = useCallback(
    (
      segmentIndex: number,
      payload: {
        splitMs: number;
        leftText: string;
        rightText: string;
        actionMode: SplitActionMode;
      }
    ) => {
      const seg = rows[segmentIndex];
      if (!seg) return;

      const curSlots = sceneMediaMap[seg.id] ?? [];
      const prevRow = segmentIndex > 0 ? rows[segmentIndex - 1] : null;
      const nextRow = segmentIndex < rows.length - 1 ? rows[segmentIndex + 1] : null;
      const prevSlots = prevRow ? sceneMediaMap[prevRow.id] ?? [] : [];
      const nextSlots = nextRow ? sceneMediaMap[nextRow.id] ?? [] : [];

      // Check 1: Both scenes have media attached during whole-sentence merge
      if (payload.actionMode === 'merge_whole_prev' && curSlots.length > 0 && prevSlots.length > 0) {
        setConfirmState({
          open: true,
          title: 'Konfirmasi Konflik Media Saat Penggabungan',
          message: `Adegan #${segmentIndex} (${prevSlots.length} media) dan Adegan #${segmentIndex + 1} (${curSlots.length} media) sama-sama memiliki media terpasang. Jika digabung utuh, media pada Adegan #${segmentIndex} akan dipertahankan untuk durasi gabungan baru. Lanjutkan penggabungan?`,
          confirmLabel: 'Ya, Gabung Utuh',
          tone: 'warning',
          onConfirm: () => {
            setConfirmState(CLOSED_CONFIRM);
            void executeSplitOrMergeAtomically(segmentIndex, payload);
          },
        });
        return;
      }

      if (payload.actionMode === 'merge_whole_next' && curSlots.length > 0 && nextSlots.length > 0) {
        setConfirmState({
          open: true,
          title: 'Konfirmasi Konflik Media Saat Penggabungan',
          message: `Adegan #${segmentIndex + 1} (${curSlots.length} media) dan Adegan #${segmentIndex + 2} (${nextSlots.length} media) sama-sama memiliki media terpasang. Jika digabung utuh, media pada Adegan #${segmentIndex + 2} akan dipertahankan untuk durasi gabungan baru. Lanjutkan penggabungan?`,
          confirmLabel: 'Ya, Gabung Utuh',
          tone: 'warning',
          onConfirm: () => {
            setConfirmState(CLOSED_CONFIRM);
            void executeSplitOrMergeAtomically(segmentIndex, payload);
          },
        });
        return;
      }

      // Check 2: Split creates a very short segment (< 500 ms) while media is attached
      const leftDur = payload.splitMs - seg.startMs;
      const rightDur = seg.endMs - payload.splitMs;
      if (
        (payload.actionMode === 'split_two' ||
          payload.actionMode === 'split_merge_prev' ||
          payload.actionMode === 'split_merge_next') &&
        curSlots.length > 0 &&
        (leftDur < 500 || rightDur < 500)
      ) {
        setConfirmState({
          open: true,
          title: 'Konfirmasi Durasi Pendek Pada Media',
          message: `Pemecahan ini menghasilkan segmen berdurasi pendek (${Math.min(leftDur, rightDur)} ms < 500 ms) pada adegan yang sudah memiliki ${curSlots.length} media. Lanjutkan pemecahan?`,
          confirmLabel: 'Ya, Tetap Terapkan',
          tone: 'warning',
          onConfirm: () => {
            setConfirmState(CLOSED_CONFIRM);
            void executeSplitOrMergeAtomically(segmentIndex, payload);
          },
        });
        return;
      }

      void executeSplitOrMergeAtomically(segmentIndex, payload);
    },
    [rows, sceneMediaMap, executeSplitOrMergeAtomically]
  );

  // Execute Step 1 Bulk Timestamp Merge atomically (1 Undo step + safe media preservation)
  const handleApplyBulkMerge = useCallback(
    async (groups: BulkMergeGroup[], summaryLabel: string) => {
      if (groups.length === 0 || groups.length >= rows.length) return;

      audioControllerRef.current?.stop();
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);

      const nextRows: TimestampRow[] = [];
      const nextMedia = cloneSceneMediaMap(sceneMediaMap);

      for (const group of groups) {
        const survivingId = group.sourceRows[0].id;
        const mergedTarget = Math.max(100, group.endMs - group.startMs);

        nextRows.push({
          id: survivingId,
          startMs: group.startMs,
          endMs: group.endMs,
          text: group.mergedText,
          words: group.mergedWords.length > 0 ? group.mergedWords : undefined,
        });

        // If merged rows already had Step 2 media, preserve all slots in order on survivingId
        if (group.isMerged) {
          const combinedSlots: SceneMediaSlot[] = [];
          const removedIds: string[] = [];

          for (let i = 0; i < group.sourceRows.length; i++) {
            const srcId = group.sourceRows[i].id;
            const slots = nextMedia[srcId] ?? [];
            if (slots.length > 0) {
              for (const s of slots) {
                combinedSlots.push({ ...s, sceneId: survivingId });
              }
            }
            if (i > 0) {
              removedIds.push(srcId);
            }
          }

          if (combinedSlots.length > 0) {
            const balanced = rebalanceSlotsToTarget(combinedSlots, mergedTarget);
            nextMedia[survivingId] = balanced;
            await saveSceneMediaSlots(survivingId, balanced).catch(() => {});
          }

          for (const remId of removedIds) {
            if (nextMedia[remId]) {
              delete nextMedia[remId];
              await deleteSceneMediaSlots(remId).catch(() => {});
            }
          }
        }
      }

      // Enforce strict continuity invariant (Scene 1 starts at 00:00.000, end[i] === start[i+1])
      if (nextRows.length > 0) {
        nextRows[0].startMs = 0;
        for (let i = 0; i < nextRows.length - 1; i++) {
          nextRows[i + 1].startMs = nextRows[i].endMs;
        }
      }

      setRows(nextRows);
      setSceneMediaMap(nextMedia);
      setIsDirty(true);

      // Synchronize & prune all boundary audits, applied keys, and selections after bulk merge
      syncAuditsForRows(nextRows, appliedBoundaries, selectedBoundaryKeys);

      setAppliedToast({
        id: Date.now(),
        message: `✓ ${summaryLabel}: ${rows.length} segmen digabung menjadi ${nextRows.length} segmen`,
      });
    },
    [
      rows,
      appliedBoundaries,
      selectedBoundaryKeys,
      sceneMediaMap,
      cloneSceneMediaMap,
      pushUndoSnapshot,
      syncAuditsForRows,
    ]
  );

  // Import custom CSV
  const handleImportCsv = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = parseCsvToTimestamps(text, vo?.durationMs);
      if (parsed.error || parsed.rows.length === 0) {
        setNotice({ tone: 'error', text: parsed.error || 'Gagal membaca file CSV.' });
        return;
      }
      if (rows.length > 0) {
        pushUndoSnapshot(rows, appliedBoundaries);
      }
      setRows(parsed.rows);
      setCommittedRows(cloneRows(parsed.rows));
      setAppliedBoundaries({});
      setSelectedBoundaryKeys(new Set());
      setAppliedToast(null);
      setIsDirty(false);
      setBoundaryChecks(new Map());
      setShowTimestamps(true);
      await saveActiveTimestamps(parsed.rows);
      setNotice({
        tone: 'success',
        text: `Berhasil memuat ${parsed.rows.length} baris timestamp dari CSV "${file.name}".`,
      });
    } catch {
      setNotice({ tone: 'error', text: 'Gagal membaca file CSV.' });
    }
  };

  // Export CSV (MM:SS.mmm)
  const handleDownloadCsv = () => {
    if (rows.length === 0) return;
    const baseName = (vo?.filename || 'sultan_vo').replace(/\.[^.]+$/, '');
    triggerFileDownload(
      exportTimestampsToCsv(rows),
      `${baseName}_timestamps.csv`,
      'text/csv;charset=utf-8'
    );
  };

  // Delete VO with confirmation
  const requestDeleteVo = () => {
    if (!vo) return;
    setConfirmState({
      open: true,
      title: 'Hapus Audio VO?',
      message: `File audio "${vo.filename}" akan dihapus dari sesi aktif. Pastikan Anda sudah menyimpan CSV jika masih diperlukan.`,
      confirmLabel: 'Ya, Hapus VO',
      tone: 'danger',
      onConfirm: async () => {
        setConfirmState(CLOSED_CONFIRM);
        audioControllerRef.current?.setVoSource(null);
        const targetHash = vo.hash;
        setVo(null);
        setPcm(null);
        setCalibration(null);
        setBoundaryChecks(new Map());
        setAppliedBoundaries({});
        setSelectedBoundaryKeys(new Set());
        setAppliedToast(null);
        await saveActiveVo(null);
        await fetch(`/api/vo/${targetHash}`, { method: 'DELETE' }).catch(() => {});
        setNotice({ tone: 'info', text: 'Audio VO berhasil dihapus.' });
      },
    });
  };

  // RESET & DATA actions (executed directly from ResetDataModal after explicit confirmation)
  const executeClearCacheVo = useCallback(async () => {
    await clearLocalVoCache();
    const resp = await fetch('/api/reset', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({ scope: 'cache' }),
    });
    await parseJsonApiResponse<{ ok?: boolean; error?: string }>(resp, 'POST /api/reset');
    setNotice({ tone: 'success', text: 'Cache analisis VO berhasil dibersihkan di browser & server.' });
  }, []);

  const executeDeleteVoAndTimestamps = useCallback(async () => {
    audioControllerRef.current?.setVoSource(null);
    Object.values(sceneMediaMap).forEach((slots) =>
      slots.forEach((m) => m.objectUrl && URL.revokeObjectURL(m.objectUrl))
    );
    setVo(null);
    setRows([]);
    setCommittedRows([]);
    setAppliedBoundaries({});
    setSelectedBoundaryKeys(new Set());
    setAppliedToast(null);
    setUndoStack([]);
    setIsDirty(false);
    setPcm(null);
    setCalibration(null);
    setBoundaryChecks(new Map());
    setSceneMediaMap({});
    setSceneRenders({});
    setExportedRecords([]);
    setRenderErrors({});
    setBulkPrefix('');
    setCustomSceneNames({});
    setStep(1);
    await clearVoAndTimestampsStorage();
    const resp = await fetch('/api/reset', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({ scope: 'vo_and_timestamps' }),
    });
    await parseJsonApiResponse<{ ok?: boolean; error?: string }>(resp, 'POST /api/reset');
    setNotice({
      tone: 'info',
      text: 'Semua data VO, cache analisis, timestamp, media, dan hasil render telah dihapus.',
    });
  }, [sceneMediaMap]);

  const executeDeleteAllData = useCallback(async () => {
    audioControllerRef.current?.setVoSource(null);
    Object.values(sceneMediaMap).forEach((slots) =>
      slots.forEach((m) => m.objectUrl && URL.revokeObjectURL(m.objectUrl))
    );
    setVo(null);
    setRows([]);
    setCommittedRows([]);
    setAppliedBoundaries({});
    setSelectedBoundaryKeys(new Set());
    setAppliedToast(null);
    setUndoStack([]);
    setIsDirty(false);
    setPcm(null);
    setCalibration(null);
    setBoundaryChecks(new Map());
    setSceneMediaMap({});
    setSceneRenders({});
    setExportedRecords([]);
    setRenderErrors({});
    setBulkPrefix('');
    setCustomSceneNames({});
    setVideoSettings(DEFAULT_VIDEO_SETTINGS);
    setStep(1);
    await clearAllAppStorage();
    const resp = await fetch('/api/reset', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({ scope: 'all' }),
    });
    await parseJsonApiResponse<{ ok?: boolean; error?: string }>(resp, 'POST /api/reset');
    setNotice({ tone: 'info', text: 'Seluruh data aplikasi di browser & server berhasil dihapus bersih.' });
  }, [sceneMediaMap]);

  const executeStartNewAnalysis = useCallback(async () => {
    audioControllerRef.current?.setVoSource(null);
    setVo(null);
    setRows([]);
    setCommittedRows([]);
    setAppliedBoundaries({});
    setSelectedBoundaryKeys(new Set());
    setAppliedToast(null);
    setUndoStack([]);
    setIsDirty(false);
    setPcm(null);
    setCalibration(null);
    setBoundaryChecks(new Map());
    setStep(1);
    await saveActiveVo(null);
    await saveActiveTimestamps([]);
    setNotice({ tone: 'info', text: 'Siap memulai analisis VO baru. Silakan unggah audio VO.' });
    setTimeout(() => voFileInputRef.current?.click(), 80);
  }, []);

  // Delete single timestamp row with confirmation
  const handleRequestDeleteRow = (row: TimestampRow, idx: number) => {
    setConfirmState({
      open: true,
      title: `Hapus Segmen #${idx + 1}?`,
      message: `Kalimat "${row.text.slice(0, 120)}${row.text.length > 120 ? '...' : ''}" akan dihapus dari daftar timestamp.`,
      confirmLabel: 'Hapus Baris',
      tone: 'danger',
      onConfirm: () => {
        setConfirmState(CLOSED_CONFIRM);
        const updated = mutateRows((prev) => prev.filter((r) => r.id !== row.id));
        syncAuditsForRows(updated, appliedBoundaries, selectedBoundaryKeys);
      },
    });
  };

  // ==================== STEP 2: MULTI-SLOT MEDIA & PER-SCENE RENDER HANDLERS ====================
  const patchSceneSlot = useCallback(
    (sceneId: string, slotId: string, patch: Partial<SceneMediaSlot>) => {
      setSceneMediaMap((prev) => {
        const list = prev[sceneId];
        if (!list) return prev;
        let changed = false;
        const updated = list.map((s) => {
          if (s.slotId !== slotId) return s;
          changed = true;
          return { ...s, ...patch };
        });
        if (!changed) return prev;
        void saveSceneMediaSlots(sceneId, updated).catch(() => {});
        return { ...prev, [sceneId]: updated };
      });
    },
    []
  );

  const handleAddFilesToScene = useCallback(
    async (sceneId: string, rawFiles: FileList | File[]) => {
      const targetRow = rows.find((r) => r.id === sceneId);
      if (!targetRow) return;

      const { valid, rejected } = filterSupportedMediaFiles(rawFiles);
      if (valid.length === 0) {
        setNotice({
          tone: 'warning',
          text:
            rejected.length > 0
              ? `Format tidak didukung (${rejected.slice(0, 3).join(', ')}). Gunakan JPG, JPEG, PNG, WEBP, atau MP4.`
              : 'Tidak ada file media valid yang dipilih.',
        });
        return;
      }

      const targetMs = Math.max(100, targetRow.endMs - targetRow.startMs);
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);

      // 1. Local-first: display & save selected files in browser/IndexedDB immediately
      const existing = sceneMediaMap[sceneId] ?? [];
      const stagedItems = valid.map((file, idx) => {
        const kind = getMediaKindFromFile(file) ?? 'image';
        const slot: SceneMediaSlot = {
          slotId: `slot_${Date.now()}_${idx}_${Math.random().toString(36).slice(2, 7)}`,
          sceneId,
          filename: file.name,
          mimeType: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
          kind,
          fit: 'cover',
          durationMs: Math.max(500, Math.round(targetMs / (existing.length + valid.length))),
          locked: false,
          uploadStatus: 'uploading',
          uploadError: undefined,
          blob: file,
          objectUrl: URL.createObjectURL(file),
          size: file.size,
        };
        return { slot, file };
      });

      const combined = rebalanceSlotsToTarget(
        [...existing, ...stagedItems.map((x) => x.slot)],
        targetMs
      );
      setSceneMediaMap((prev) => ({ ...prev, [sceneId]: combined }));
      await saveSceneMediaSlots(sceneId, combined).catch(() => {});

      // 2. Upload via controlled concurrency queue (2 parallel workers) with 1x fresh-session retry
      setUploadingScenes((prev) => ({ ...prev, [sceneId]: true }));
      try {
        const results = await runControlledUploadQueue(
          stagedItems,
          (item) => ({ blob: item.file, filename: item.file.name }),
          {
            concurrency: 2,
            onItemSettled: (res) => {
              if (res.ok && res.server) {
                patchSceneSlot(sceneId, res.item.slot.slotId, {
                  kind: res.server.kind,
                  serverFileId: res.server.serverFileId,
                  sourceDurationMs: res.server.sourceDurationMs,
                  uploadStatus: 'synced',
                  uploadError: undefined,
                });
              } else {
                patchSceneSlot(sceneId, res.item.slot.slotId, {
                  uploadStatus: 'error',
                  uploadError: res.error || `Gagal mengunggah "${res.item.file.name}".`,
                });
              }
            },
          }
        );

        const okCount = results.filter((r) => r.ok).length;
        const failedList = results.filter((r) => !r.ok);

        if (failedList.length > 0) {
          setNotice({
            tone: okCount > 0 ? 'warning' : 'error',
            text:
              okCount > 0
                ? `${okCount} media siap di server, namun ${failedList.length} file gagal diunggah (${failedList[0]?.error}). Media tetap tersimpan lokal — klik "Coba Lagi Unggah".`
                : `${failedList[0]?.error || 'Gagal mengunggah media ke server.'} Media tetap tersimpan lokal di browser — klik "Coba Lagi Unggah".`,
          });
        } else if (rejected.length > 0) {
          setNotice({
            tone: 'warning',
            text: `${okCount} media berhasil diunggah (${rejected.length} file dengan format tidak didukung diabaikan).`,
          });
        } else {
          setAppliedToast({
            id: Date.now(),
            message: `✓ ${okCount} media berhasil diunggah & siap di server (Natural Sort)`,
          });
        }
      } catch (err) {
        setNotice({
          tone: 'error',
          text: err instanceof Error ? err.message : 'Gagal mengunggah media ke server.',
        });
      } finally {
        setUploadingScenes((prev) => ({ ...prev, [sceneId]: false }));
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot, patchSceneSlot]
  );

  const handleBulkAssignOnePerScene = useCallback(
    async (rawFiles: FileList | File[]) => {
      const { valid, rejected } = filterSupportedMediaFiles(rawFiles);
      if (valid.length === 0) {
        setNotice({
          tone: 'warning',
          text: 'Tidak ada file gambar/video didukung (.jpg, .png, .webp, .mp4).',
        });
        return;
      }

      const filesToUse = valid.slice(0, rows.length);
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      const nextMap = cloneSceneMediaMap(sceneMediaMap);

      // 1. Local-first staging for all assigned scenes
      const staged: Array<{ sceneId: string; slotId: string; file: File }> = [];
      for (let i = 0; i < filesToUse.length && i < rows.length; i++) {
        const row = rows[i];
        const file = filesToUse[i];
        const kind = getMediaKindFromFile(file) ?? 'image';
        const targetMs = Math.max(100, row.endMs - row.startMs);
        const slotId = `slot_bulk_${Date.now()}_${i}_${Math.random().toString(36).slice(2, 6)}`;
        const slot: SceneMediaSlot = {
          slotId,
          sceneId: row.id,
          filename: file.name,
          mimeType: file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'),
          kind,
          fit: 'cover',
          durationMs: targetMs,
          locked: false,
          uploadStatus: 'uploading',
          uploadError: undefined,
          blob: file,
          objectUrl: URL.createObjectURL(file),
          size: file.size,
        };
        nextMap[row.id] = [slot];
        staged.push({ sceneId: row.id, slotId, file });
        await saveSceneMediaSlots(row.id, [slot]).catch(() => {});
      }

      setSceneMediaMap(nextMap);
      setNotice({
        tone: 'info',
        text: `Mengunggah ${staged.length} media secara berurutan ke server (Natural Sort)...`,
      });

      const uploadingFlags: Record<string, boolean> = {};
      for (const s of staged) uploadingFlags[s.sceneId] = true;
      setUploadingScenes((prev) => ({ ...prev, ...uploadingFlags }));

      try {
        const results = await runControlledUploadQueue(
          staged,
          (item) => ({ blob: item.file, filename: item.file.name }),
          {
            concurrency: 2,
            onItemSettled: (res) => {
              if (res.ok && res.server) {
                patchSceneSlot(res.item.sceneId, res.item.slotId, {
                  kind: res.server.kind,
                  serverFileId: res.server.serverFileId,
                  sourceDurationMs: res.server.sourceDurationMs,
                  uploadStatus: 'synced',
                  uploadError: undefined,
                });
              } else {
                patchSceneSlot(res.item.sceneId, res.item.slotId, {
                  uploadStatus: 'error',
                  uploadError: res.error || `Gagal mengunggah "${res.item.file.name}".`,
                });
              }
              setUploadingScenes((prev) => ({ ...prev, [res.item.sceneId]: false }));
            },
          }
        );

        const okCount = results.filter((r) => r.ok).length;
        const failedList = results.filter((r) => !r.ok);

        if (failedList.length > 0) {
          setNotice({
            tone: okCount > 0 ? 'warning' : 'error',
            text: `${okCount}/${staged.length} media siap di server, ${failedList.length} gagal (${failedList[0]?.error}). Klik "Coba Lagi Unggah" pada adegan terkait.`,
          });
        } else {
          setAppliedToast({
            id: Date.now(),
            message: `✓ ${okCount} media berhasil dipasangkan & diunggah ke Adegan #1–#${okCount}${rejected.length > 0 ? ` (${rejected.length} format diabaikan)` : ''}`,
          });
        }
      } finally {
        setUploadingScenes((prev) => {
          const copy = { ...prev };
          for (const s of staged) copy[s.sceneId] = false;
          return copy;
        });
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, cloneSceneMediaMap, pushUndoSnapshot, patchSceneSlot]
  );

  const handleAutoAssignMediaFromSchedule = useCallback(
    async (
      payloads: AutoAssignScenePayload[],
      meta: {
        workbookFilename: string;
        sheetNames: string[];
        missingCount: number;
        videoCount: number;
        imageCount: number;
      }
    ) => {
      if (payloads.length === 0) return;

      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      const nextMap = cloneSceneMediaMap(sceneMediaMap);

      const staged: Array<{ sceneId: string; slotId: string; file: File }> = [];
      const remainingPerScene = new Map<string, number>();
      const baseTs = Date.now();

      for (let pIdx = 0; pIdx < payloads.length; pIdx++) {
        const { sceneId, slots } = payloads[pIdx];
        if (slots.length === 0) continue;

        const builtSlots: SceneMediaSlot[] = slots.map((item, sIdx) => {
          const kind = getMediaKindFromFile(item.file) ?? 'image';
          const slotId = `slot_auto_${baseTs}_${pIdx}_${sIdx}_${Math.random().toString(36).slice(2, 6)}`;
          staged.push({ sceneId, slotId, file: item.file });
          return {
            slotId,
            sceneId,
            filename: item.file.name,
            mimeType: item.file.type || (kind === 'video' ? 'video/mp4' : 'image/png'),
            kind,
            fit: 'cover',
            durationMs: item.durationMs,
            locked: false,
            uploadStatus: 'uploading',
            uploadError: undefined,
            blob: item.file,
            objectUrl: URL.createObjectURL(item.file),
            size: item.file.size,
          };
        });

        nextMap[sceneId] = builtSlots;
        remainingPerScene.set(sceneId, builtSlots.length);
        await saveSceneMediaSlots(sceneId, builtSlots).catch(() => {});
      }

      if (staged.length === 0) return;

      setSceneMediaMap(nextMap);
      const sheetLabel = meta.sheetNames.join(' + ');
      setNotice({
        tone: 'info',
        text: `Auto-Pasang (${sheetLabel}): Mengunggah ${staged.length} media ke ${payloads.length} adegan secara berurutan ke server...`,
      });

      const uploadingFlags: Record<string, boolean> = {};
      for (const sceneId of remainingPerScene.keys()) uploadingFlags[sceneId] = true;
      setUploadingScenes((prev) => ({ ...prev, ...uploadingFlags }));

      try {
        const results = await runControlledUploadQueue(
          staged,
          (item) => ({ blob: item.file, filename: item.file.name }),
          {
            concurrency: 2,
            onItemSettled: (res) => {
              if (res.ok && res.server) {
                patchSceneSlot(res.item.sceneId, res.item.slotId, {
                  kind: res.server.kind,
                  serverFileId: res.server.serverFileId,
                  sourceDurationMs: res.server.sourceDurationMs,
                  uploadStatus: 'synced',
                  uploadError: undefined,
                });
              } else {
                patchSceneSlot(res.item.sceneId, res.item.slotId, {
                  uploadStatus: 'error',
                  uploadError: res.error || `Gagal mengunggah "${res.item.file.name}".`,
                });
              }

              const left = (remainingPerScene.get(res.item.sceneId) ?? 1) - 1;
              remainingPerScene.set(res.item.sceneId, left);
              if (left <= 0) {
                setUploadingScenes((prev) => ({ ...prev, [res.item.sceneId]: false }));
              }
            },
          }
        );

        const okCount = results.filter((r) => r.ok).length;
        const failedList = results.filter((r) => !r.ok);

        if (failedList.length > 0) {
          setNotice({
            tone: okCount > 0 ? 'warning' : 'error',
            text: `Auto-Pasang (${sheetLabel}): ${okCount}/${staged.length} media siap di server, ${failedList.length} gagal (${failedList[0]?.error}). Klik "Coba Lagi Unggah" pada adegan terkait.`,
          });
        } else {
          setNotice(null);
          const missingSuffix =
            meta.missingCount > 0 ? ` · ${meta.missingCount} file di jadwal tidak ditemukan` : '';
          setAppliedToast({
            id: Date.now(),
            message: `✓ Auto-Pasang (${sheetLabel}): ${okCount} media (${meta.videoCount} Video, ${meta.imageCount} Gambar) terpasang ke ${payloads.length} adegan${missingSuffix}`,
          });
        }
      } finally {
        setUploadingScenes((prev) => {
          const copy = { ...prev };
          for (const sceneId of remainingPerScene.keys()) copy[sceneId] = false;
          return copy;
        });
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, cloneSceneMediaMap, pushUndoSnapshot, patchSceneSlot]
  );

  const handleReplaceSlotFile = useCallback(
    async (sceneId: string, slotId: string, file: File) => {
      const detectedKind = getMediaKindFromFile(file);
      if (!detectedKind) {
        setNotice({
          tone: 'warning',
          text: `Format "${file.name}" tidak didukung. Gunakan JPG, JPEG, PNG, WEBP, atau MP4.`,
        });
        return;
      }

      // 1. Local-first replacement preserving order, durationMs, locked, and fit
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      const localUrl = URL.createObjectURL(file);
      patchSceneSlot(sceneId, slotId, {
        filename: file.name,
        mimeType: file.type || (detectedKind === 'video' ? 'video/mp4' : 'image/jpeg'),
        kind: detectedKind,
        serverFileId: undefined,
        uploadStatus: 'uploading',
        uploadError: undefined,
        blob: file,
        objectUrl: localUrl,
        size: file.size,
      });

      setUploadingScenes((prev) => ({ ...prev, [sceneId]: true }));
      try {
        const uploaded = await uploadMediaFileToServer(file, file.name);
        patchSceneSlot(sceneId, slotId, {
          kind: uploaded.kind,
          sourceDurationMs: uploaded.sourceDurationMs,
          serverFileId: uploaded.serverFileId,
          uploadStatus: 'synced',
          uploadError: undefined,
        });
        setAppliedToast({
          id: Date.now(),
          message: `✓ File berhasil diganti & diunggah ke "${file.name}" (urutan & durasi tetap terjaga)`,
        });
      } catch (err) {
        const errMsg =
          err instanceof Error ? err.message : `Gagal mengunggah file "${file.name}".`;
        patchSceneSlot(sceneId, slotId, {
          uploadStatus: 'error',
          uploadError: errMsg,
        });
        setNotice({
          tone: 'error',
          text: `${errMsg} File tetap tersimpan lokal — klik "Coba Lagi Unggah".`,
        });
      } finally {
        setUploadingScenes((prev) => ({ ...prev, [sceneId]: false }));
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot, patchSceneSlot]
  );

  // Retry uploading a single failed/pending slot from its locally cached browser Blob
  const handleRetrySlotUpload = useCallback(
    async (sceneId: string, slotId: string) => {
      const slot = (sceneMediaMap[sceneId] ?? []).find((s) => s.slotId === slotId);
      if (!slot) return;
      if (!slot.blob) {
        setNotice({
          tone: 'error',
          text: `Data lokal untuk "${slot.filename}" tidak ditemukan. Silakan gunakan tombol "Ganti File".`,
        });
        return;
      }

      patchSceneSlot(sceneId, slotId, {
        uploadStatus: 'uploading',
        uploadError: undefined,
      });
      setUploadingScenes((prev) => ({ ...prev, [sceneId]: true }));

      try {
        const uploaded = await uploadMediaFileToServer(slot.blob, slot.filename);
        patchSceneSlot(sceneId, slotId, {
          kind: uploaded.kind,
          serverFileId: uploaded.serverFileId,
          sourceDurationMs: uploaded.sourceDurationMs,
          uploadStatus: 'synced',
          uploadError: undefined,
        });
        setAppliedToast({
          id: Date.now(),
          message: `✓ "${slot.filename}" berhasil diunggah ulang ke server`,
        });
      } catch (err) {
        const errMsg =
          err instanceof Error ? err.message : `Gagal mengunggah ulang "${slot.filename}".`;
        patchSceneSlot(sceneId, slotId, {
          uploadStatus: 'error',
          uploadError: errMsg,
        });
        setNotice({ tone: 'error', text: errMsg });
      } finally {
        setUploadingScenes((prev) => ({ ...prev, [sceneId]: false }));
      }
    },
    [sceneMediaMap, patchSceneSlot]
  );

  // Retry uploading all failed/unsynced slots in a scene via controlled concurrency queue
  const handleRetrySceneUploads = useCallback(
    async (sceneId: string) => {
      const failedSlots = (sceneMediaMap[sceneId] ?? []).filter(
        (s) => (s.uploadStatus === 'error' || !s.serverFileId) && Boolean(s.blob)
      );
      if (failedSlots.length === 0) return;

      for (const s of failedSlots) {
        patchSceneSlot(sceneId, s.slotId, {
          uploadStatus: 'uploading',
          uploadError: undefined,
        });
      }
      setUploadingScenes((prev) => ({ ...prev, [sceneId]: true }));

      try {
        const results = await runControlledUploadQueue(
          failedSlots,
          (slot) => ({ blob: slot.blob as Blob, filename: slot.filename }),
          {
            concurrency: 2,
            onItemSettled: (res) => {
              if (res.ok && res.server) {
                patchSceneSlot(sceneId, res.item.slotId, {
                  kind: res.server.kind,
                  serverFileId: res.server.serverFileId,
                  sourceDurationMs: res.server.sourceDurationMs,
                  uploadStatus: 'synced',
                  uploadError: undefined,
                });
              } else {
                patchSceneSlot(sceneId, res.item.slotId, {
                  uploadStatus: 'error',
                  uploadError: res.error || `Gagal mengunggah ulang "${res.item.filename}".`,
                });
              }
            },
          }
        );

        const okCount = results.filter((r) => r.ok).length;
        const stillFailed = results.filter((r) => !r.ok);
        if (stillFailed.length > 0) {
          setNotice({
            tone: okCount > 0 ? 'warning' : 'error',
            text: `${okCount}/${failedSlots.length} berhasil, ${stillFailed.length} masih gagal (${stillFailed[0]?.error}).`,
          });
        } else {
          setAppliedToast({
            id: Date.now(),
            message: `✓ Seluruh ${okCount} media berhasil diunggah ulang ke server`,
          });
        }
      } finally {
        setUploadingScenes((prev) => ({ ...prev, [sceneId]: false }));
      }
    },
    [sceneMediaMap, patchSceneSlot]
  );

  const handleUpdateSceneSlots = useCallback(
    (sceneId: string, nextSlots: SceneMediaSlot[], toastMsg?: string) => {
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      setSceneMediaMap((prev) => ({ ...prev, [sceneId]: nextSlots }));
      void saveSceneMediaSlots(sceneId, nextSlots).catch(() => {});
      if (toastMsg) {
        setAppliedToast({ id: Date.now(), message: toastMsg });
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot]
  );

  const handleEvenDistributeScene = useCallback(
    (sceneId: string) => {
      const targetRow = rows.find((r) => r.id === sceneId);
      const current = sceneMediaMap[sceneId] ?? [];
      if (!targetRow || current.length === 0) return;

      const targetMs = Math.max(100, targetRow.endMs - targetRow.startMs);
      const balanced = distributeEvenDurations(current, targetMs, true);
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
      setSceneMediaMap((prev) => ({ ...prev, [sceneId]: balanced }));
      void saveSceneMediaSlots(sceneId, balanced).catch(() => {});
      setAppliedToast({
        id: Date.now(),
        message: `✓ Durasi ${balanced.length} media dibagi rata sesuai target VO (${(targetMs / 1000).toFixed(3).replace('.', ',')} dtk)`,
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot]
  );

  const handleRequestDeleteSlot = useCallback(
    (sceneId: string, slotId: string, filename: string) => {
      setConfirmState({
        open: true,
        title: 'Hapus Media Dari Adegan?',
        message: `File "${filename}" akan dihapus dari adegan ini dan sisa durasi akan diseimbangkan otomatis. Aksi ini bisa dikembalikan lewat Undo.`,
        confirmLabel: 'Ya, Hapus Media',
        tone: 'danger',
        onConfirm: async () => {
          setConfirmState(CLOSED_CONFIRM);
          const targetRow = rows.find((r) => r.id === sceneId);
          const current = sceneMediaMap[sceneId] ?? [];
          pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);

          const remaining = current.filter((s) => s.slotId !== slotId);
          const targetMs = targetRow ? Math.max(100, targetRow.endMs - targetRow.startMs) : 1000;
          const nextSlots =
            remaining.length > 0 ? rebalanceSlotsToTarget(remaining, targetMs) : [];

          setSceneMediaMap((prev) => {
            const copy = { ...prev };
            if (nextSlots.length === 0) delete copy[sceneId];
            else copy[sceneId] = nextSlots;
            return copy;
          });
          await saveSceneMediaSlots(sceneId, nextSlots);
          setAppliedToast({
            id: Date.now(),
            message: `✓ Media "${filename}" berhasil dihapus dari adegan`,
          });
        },
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot]
  );

  const handleRequestClearSceneMedia = useCallback(
    (sceneId: string) => {
      const count = sceneMediaMap[sceneId]?.length ?? 0;
      if (count === 0) return;
      setConfirmState({
        open: true,
        title: 'Hapus Semua Media Pada Adegan Ini?',
        message: `Seluruh ${count} file media pada adegan ini akan dihapus. Anda masih dapat mengembalikannya melalui tombol Undo.`,
        confirmLabel: 'Ya, Hapus Semua Media',
        tone: 'danger',
        onConfirm: async () => {
          setConfirmState(CLOSED_CONFIRM);
          pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap);
          setSceneMediaMap((prev) => {
            const copy = { ...prev };
            delete copy[sceneId];
            return copy;
          });
          await deleteSceneMediaSlots(sceneId);
          setAppliedToast({
            id: Date.now(),
            message: `✓ Seluruh ${count} media pada adegan berhasil dihapus`,
          });
        },
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, pushUndoSnapshot]
  );

  // ==================== STEP 2: BULK PREFIX, CUSTOM OUTPUT NAME & VERIFIED MP4 DOWNLOAD ====================
  const handleChangeBulkPrefix = useCallback(
    (nextPrefix: string) => {
      setBulkPrefix(nextPrefix);
      void saveSceneNamingConfig({
        bulkPrefix: nextPrefix,
        customSceneNames,
      }).catch(() => {});
    },
    [customSceneNames]
  );

  const handleApplyPrefixToAll = useCallback(() => {
    const customCount = Object.keys(customSceneNames).length;
    const cleanPrefix = sanitizeFilenameBase(bulkPrefix);

    const applyNow = () => {
      setCustomSceneNames({});
      void saveSceneNamingConfig({
        bulkPrefix,
        customSceneNames: {},
      }).catch(() => {});
      setAppliedToast({
        id: Date.now(),
        message: cleanPrefix
          ? `✓ Prefix "${cleanPrefix}" diterapkan ke seluruh adegan (${cleanPrefix}_Adegan_01.mp4, dst.)`
          : '✓ Seluruh nama file output direset ke format standar (Adegan_01.mp4, dst.)',
      });
    };

    if (customCount > 0) {
      setConfirmState({
        open: true,
        title: 'Timpa Nama File Custom Dengan Prefix Massal?',
        message: `Terdapat ${customCount} adegan dengan nama file custom. Menerapkan Prefix Massal ke semua akan mengganti nama custom tersebut menjadi format "${cleanPrefix ? `${cleanPrefix}_Adegan_XX.mp4` : 'Adegan_XX.mp4'}". Lanjutkan?`,
        confirmLabel: 'Ya, Terapkan ke Semua',
        tone: 'warning',
        onConfirm: () => {
          setConfirmState(CLOSED_CONFIRM);
          applyNow();
        },
      });
      return;
    }

    applyNow();
  }, [bulkPrefix, customSceneNames]);

  const handleChangeSceneCustomName = useCallback(
    (sceneId: string, rawBaseName: string, sceneIndex: number) => {
      const cleaned = sanitizeFilenameBase(rawBaseName);
      const defaultBase = formatDefaultSceneOutputName(bulkPrefix, sceneIndex).replace(/\.mp4$/i, '');

      setCustomSceneNames((prev) => {
        const next = { ...prev };
        if (!cleaned || cleaned === defaultBase) {
          delete next[sceneId];
        } else {
          next[sceneId] = cleaned;
        }
        void saveSceneNamingConfig({
          bulkPrefix,
          customSceneNames: next,
        }).catch(() => {});
        return next;
      });
    },
    [bulkPrefix]
  );

  const handleResetSceneCustomName = useCallback(
    (sceneId: string) => {
      setCustomSceneNames((prev) => {
        if (!(sceneId in prev)) return prev;
        const next = { ...prev };
        delete next[sceneId];
        void saveSceneNamingConfig({
          bulkPrefix,
          customSceneNames: next,
        }).catch(() => {});
        return next;
      });
    },
    [bulkPrefix]
  );

  // v3 Camera Motion Handlers (Global, Per-Scene, Multi-Select Batch, Auto-Variasi, Reset)
  const handleUpdateGlobalCameraMotion = useCallback(
    (
      motion: CameraMotionConfig,
      scope: 'global_default' | 'all_override' | { sceneId: string }
    ) => {
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap, videoSettings);
      const clean = normalizeCameraMotion(motion);

      if (scope === 'global_default') {
        const globalMotion: CameraMotionConfig =
          clean.mode === 'global'
            ? createDefaultGlobalMotion()
            : { ...clean, mode: 'custom' };
        const nextSettings: VideoSettings = {
          ...videoSettings,
          subtleZoom: false,
          globalCameraMotion: globalMotion,
        };
        setVideoSettings(nextSettings);
        void saveVideoSettings(nextSettings).catch(() => {});
        setAppliedToast({
          id: Date.now(),
          message: `✓ Gerak Global diperbarui: ${describeCameraMotion(globalMotion)}`,
        });
        return;
      }

      if (scope === 'all_override') {
        const globalMotion: CameraMotionConfig =
          clean.mode === 'global'
            ? createDefaultGlobalMotion()
            : { ...clean, mode: 'custom' };
        const nextSettings: VideoSettings = {
          ...videoSettings,
          subtleZoom: false,
          globalCameraMotion: globalMotion,
        };
        setVideoSettings(nextSettings);
        void saveVideoSettings(nextSettings).catch(() => {});

        const nextMap = cloneSceneMediaMap(sceneMediaMap);
        let updatedCount = 0;
        for (const r of rows) {
          const slots = nextMap[r.id];
          if (!slots || slots.length === 0) continue;
          nextMap[r.id] = slots.map((s) => {
            updatedCount += 1;
            return { ...s, motion: createGlobalFollowMotion() };
          });
          void saveSceneMediaSlots(r.id, nextMap[r.id]).catch(() => {});
        }
        setSceneMediaMap(nextMap);
        setAppliedToast({
          id: Date.now(),
          message: `✓ Gerak "${describeCameraMotion(globalMotion)}" diterapkan ke semua ${updatedCount} media`,
        });
        return;
      }

      // Per-Scene Group override
      const targetSceneId = scope.sceneId;
      const slots = sceneMediaMap[targetSceneId] ?? [];
      if (slots.length === 0) return;
      const nextSlots = slots.map((s) => ({
        ...s,
        motion: clean.mode === 'global' ? createGlobalFollowMotion() : cloneCameraMotion(clean),
      }));
      setSceneMediaMap((prev) => ({ ...prev, [targetSceneId]: nextSlots }));
      void saveSceneMediaSlots(targetSceneId, nextSlots).catch(() => {});
      const scIdx = rows.findIndex((r) => r.id === targetSceneId);
      setAppliedToast({
        id: Date.now(),
        message: `✓ Gerak "${describeCameraMotion(clean)}" diterapkan ke Adegan #${scIdx + 1} (${nextSlots.length} media)`,
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, videoSettings, pushUndoSnapshot, cloneSceneMediaMap]
  );

  const handleUpdateSlotMotion = useCallback(
    (sceneId: string, slotId: string, motion: CameraMotionConfig) => {
      const slots = sceneMediaMap[sceneId] ?? [];
      if (!slots.some((s) => s.slotId === slotId)) return;
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap, videoSettings);
      const clean = normalizeCameraMotion(motion);
      let targetFilename = '';
      const nextSlots = slots.map((s) => {
        if (s.slotId !== slotId) return s;
        targetFilename = s.filename;
        return {
          ...s,
          motion: clean.mode === 'global' ? createGlobalFollowMotion() : cloneCameraMotion(clean),
        };
      });
      setSceneMediaMap((prev) => ({ ...prev, [sceneId]: nextSlots }));
      void saveSceneMediaSlots(sceneId, nextSlots).catch(() => {});
      setAppliedToast({
        id: Date.now(),
        message: `✓ Gerak "${targetFilename}": ${describeCameraMotion(clean)}`,
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, videoSettings, pushUndoSnapshot]
  );

  const handleBatchUpdateSlotMotions = useCallback(
    (
      targets: Array<{ sceneId: string; slotId: string }>,
      motion: CameraMotionConfig,
      toastMsg?: string
    ) => {
      if (targets.length === 0) return;
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap, videoSettings);
      const clean = normalizeCameraMotion(motion);
      const byScene = new Map<string, Set<string>>();
      for (const t of targets) {
        if (!byScene.has(t.sceneId)) byScene.set(t.sceneId, new Set());
        byScene.get(t.sceneId)!.add(t.slotId);
      }
      const nextMap = cloneSceneMediaMap(sceneMediaMap);
      let count = 0;
      for (const [sceneId, slotIds] of byScene.entries()) {
        const slots = nextMap[sceneId];
        if (!slots) continue;
        nextMap[sceneId] = slots.map((s) => {
          if (!slotIds.has(s.slotId)) return s;
          count += 1;
          return {
            ...s,
            motion: clean.mode === 'global' ? createGlobalFollowMotion() : cloneCameraMotion(clean),
          };
        });
        void saveSceneMediaSlots(sceneId, nextMap[sceneId]).catch(() => {});
      }
      setSceneMediaMap(nextMap);
      setAppliedToast({
        id: Date.now(),
        message:
          toastMsg ||
          `✓ Gerak "${describeCameraMotion(clean)}" diterapkan ke ${count} media terpilih`,
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, videoSettings, pushUndoSnapshot, cloneSceneMediaMap]
  );

  const handleApplyAutoVariasi = useCallback(
    (params: {
      zoomPercent: number;
      speed: number;
      scope: 'all' | 'selected' | { sceneId: string };
      selectedTargets: Array<{ sceneId: string; slotId: string }>;
      skipVideo: boolean;
    }) => {
      const selectedSet = new Set(params.selectedTargets.map((t) => `${t.sceneId}::${t.slotId}`));
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap, videoSettings);
      const nextMap = cloneSceneMediaMap(sceneMediaMap);
      let variationIndex = 0;
      let updatedCount = 0;
      let skippedVideoCount = 0;

      for (const r of rows) {
        if (typeof params.scope === 'object' && params.scope.sceneId !== r.id) continue;
        const slots = nextMap[r.id];
        if (!slots || slots.length === 0) continue;
        let sceneChanged = false;
        nextMap[r.id] = slots.map((s) => {
          if (params.scope === 'selected' && !selectedSet.has(`${r.id}::${s.slotId}`)) {
            return s;
          }
          if (params.skipVideo && s.kind === 'video') {
            skippedVideoCount += 1;
            return s;
          }
          const built = buildAutoVariasiMotionForIndex(
            variationIndex,
            params.zoomPercent,
            params.speed
          );
          variationIndex += 1;
          updatedCount += 1;
          sceneChanged = true;
          return { ...s, motion: built };
        });
        if (sceneChanged) {
          void saveSceneMediaSlots(r.id, nextMap[r.id]).catch(() => {});
        }
      }

      setSceneMediaMap(nextMap);
      const speedText = params.speed.toFixed(2).replace('.', ',');
      setAppliedToast({
        id: Date.now(),
        message: `✓ Auto-Variasi diterapkan ke ${updatedCount} media (Zoom ${params.zoomPercent}% · Speed ${speedText}×${
          skippedVideoCount > 0 ? ` · ${skippedVideoCount} MP4 dilewati` : ''
        })`,
      });
    },
    [rows, appliedBoundaries, sceneMediaMap, videoSettings, pushUndoSnapshot, cloneSceneMediaMap]
  );

  const handleResetMotions = useCallback(
    (params: {
      scope: 'all' | 'selected' | { sceneId: string };
      selectedTargets: Array<{ sceneId: string; slotId: string }>;
      kindFilter: 'both' | 'image' | 'video';
    }) => {
      const selectedSet = new Set(params.selectedTargets.map((t) => `${t.sceneId}::${t.slotId}`));
      pushUndoSnapshot(rows, appliedBoundaries, sceneMediaMap, videoSettings);

      const matchesKind = (kind: 'image' | 'video') =>
        params.kindFilter === 'both' || params.kindFilter === kind;

      // When resetting ALL for both kinds, also reset global camera motion back to Diam (100%)
      if (params.scope === 'all' && params.kindFilter === 'both') {
        const nextSettings: VideoSettings = {
          ...videoSettings,
          subtleZoom: false,
          globalCameraMotion: createDefaultGlobalMotion(),
        };
        setVideoSettings(nextSettings);
        void saveVideoSettings(nextSettings).catch(() => {});
      }

      const nextMap = cloneSceneMediaMap(sceneMediaMap);
      let resetCount = 0;

      for (const r of rows) {
        if (typeof params.scope === 'object' && params.scope.sceneId !== r.id) continue;
        const slots = nextMap[r.id];
        if (!slots || slots.length === 0) continue;
        let sceneChanged = false;
        nextMap[r.id] = slots.map((s) => {
          if (params.scope === 'selected' && !selectedSet.has(`${r.id}::${s.slotId}`)) {
            return s;
          }
          if (!matchesKind(s.kind)) return s;
          resetCount += 1;
          sceneChanged = true;
          return { ...s, motion: createGlobalFollowMotion() };
        });
        if (sceneChanged) {
          void saveSceneMediaSlots(r.id, nextMap[r.id]).catch(() => {});
        }
      }

      setSceneMediaMap(nextMap);
      const kindLabel =
        params.kindFilter === 'image'
          ? 'Gambar'
          : params.kindFilter === 'video'
            ? 'Video MP4'
            : 'Gambar & Video';
      if (params.scope === 'all' && params.kindFilter === 'both') {
        setAppliedToast({
          id: Date.now(),
          message: `✓ Semua pengaturan gerak kamera (${resetCount} media + Global) direset ke Diam (100%)`,
        });
      } else {
        setAppliedToast({
          id: Date.now(),
          message: `✓ Gerak kamera ${resetCount} media (${kindLabel}) direset ke Global`,
        });
      }
    },
    [rows, appliedBoundaries, sceneMediaMap, videoSettings, pushUndoSnapshot, cloneSceneMediaMap]
  );

  // Per-scene FFmpeg MP4 render with automatic server asset recovery, unified H.264 Main@4.0 CFR, & fingerprint cache
  const handleRenderScene = useCallback(
    async (sceneIndex: number) => {
      const row = rows[sceneIndex];
      if (!row || !vo) return;
      const slots = sceneMediaMap[row.id] ?? [];
      if (slots.length === 0) {
        setNotice({
          tone: 'warning',
          text: `Adegan #${sceneIndex + 1} belum memiliki media untuk dirender.`,
        });
        return;
      }

      const outputFilename = resolveSceneOutputFilename(
        bulkPrefix,
        customSceneNames[row.id],
        sceneIndex
      );

      setRenderingScenes((prev) => ({ ...prev, [row.id]: true }));
      setRenderErrors((prev) => {
        const copy = { ...prev };
        delete copy[row.id];
        return copy;
      });

      try {
        // 1. Ensure VO & every media file exist on server (auto re-upload if server restarted)
        const { voHash, syncedSlots } = await ensureSceneAssetsReadyOnServer(vo, slots);

        // Update any refreshed serverFileIds in state + IndexedDB
        const changedIds = syncedSlots.some(
          (s, i) => s.serverFileId !== slots[i]?.serverFileId
        );
        if (changedIds) {
          setSceneMediaMap((prev) => ({ ...prev, [row.id]: syncedSlots }));
          await saveSceneMediaSlots(row.id, syncedSlots);
        }

        // 2. Compute deterministic fingerprint for cache hit / miss
        const fingerprint = computeSceneRenderFingerprint(row, syncedSlots, videoSettings, voHash);

        const resp = await fetch('/api/export/render', {
          method: 'POST',
          credentials: 'same-origin',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'X-Workspace-Token': getWorkspaceToken(),
          },
          body: JSON.stringify({
            voHash,
            sceneId: row.id,
            sceneIndex,
            outputFilename,
            startMs: row.startMs,
            endMs: row.endMs,
            text: row.text,
            fingerprint,
            settings: videoSettings,
            slots: syncedSlots.map((s) => ({
              serverFileId: s.serverFileId,
              kind: s.kind,
              fit: s.fit,
              durationMs: s.durationMs,
              motion: s.motion,
            })),
          }),
        });

        const payload = await parseJsonApiResponse<{
          ok?: boolean;
          cached?: boolean;
          render?: SceneRenderResult;
          error?: string;
        }>(resp, 'POST /api/export/render');
        if (!payload.render) {
          throw new Error(payload.error || `Gagal merender Adegan #${sceneIndex + 1}.`);
        }

        const renderRes: SceneRenderResult = payload.render;
        setSceneRenders((prev) => {
          const next = { ...prev, [row.id]: renderRes };
          void saveSceneRenderResults(next).catch(() => {});
          return next;
        });

        setAppliedToast({
          id: Date.now(),
          message: payload.cached
            ? `✓ ${outputFilename} dimuat instan dari cache render MP4 terverifikasi`
            : `✓ ${outputFilename} selesai dirender (H.264/AAC) & siap diputar/diunduh`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Gagal merender klip MP4 adegan.';
        setRenderErrors((prev) => ({ ...prev, [row.id]: msg }));
      } finally {
        setRenderingScenes((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [rows, vo, sceneMediaMap, videoSettings, bulkPrefix, customSceneNames]
  );

  // Verified Blob download for rendered per-scene MP4 (NEVER direct <a href="/api/...">)
  const handleDownloadSceneMp4 = useCallback(
    async (sceneIndex: number) => {
      const row = rows[sceneIndex];
      if (!row) return;
      const renderRes = sceneRenders[row.id];
      if (!renderRes) {
        setNotice({
          tone: 'warning',
          text: `Adegan #${sceneIndex + 1} belum memiliki hasil render MP4. Klik "Render Video" terlebih dahulu.`,
        });
        return;
      }

      const outputFilename = resolveSceneOutputFilename(
        bulkPrefix,
        customSceneNames[row.id],
        sceneIndex
      );

      setDownloadingScenes((prev) => ({ ...prev, [row.id]: true }));
      setRenderErrors((prev) => {
        const copy = { ...prev };
        delete copy[row.id];
        return copy;
      });

      try {
        const url = `${renderRes.downloadUrl}?name=${encodeURIComponent(outputFilename)}`;
        await downloadVerifiedMp4(url, outputFilename);
        setAppliedToast({
          id: Date.now(),
          message: `✓ Unduhan MP4 terverifikasi dimulai: ${outputFilename}`,
        });
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : `Gagal mengunduh MP4 "${outputFilename}". Silakan render ulang.`;
        setRenderErrors((prev) => ({ ...prev, [row.id]: msg }));
        setNotice({ tone: 'error', text: msg });
      } finally {
        setDownloadingScenes((prev) => ({ ...prev, [row.id]: false }));
      }
    },
    [rows, sceneRenders, bulkPrefix, customSceneNames]
  );

  const handleProceedToStep2 = async () => {
    if (isDirty) {
      await handleApplyChanges();
    } else {
      await saveActiveTimestamps(rows);
    }
    // Rebalance any existing scene media durations if timestamp boundaries changed in Step 1
    let rebalancedAny = false;
    const nextMedia = cloneSceneMediaMap(sceneMediaMap);
    for (const r of rows) {
      const slots = nextMedia[r.id];
      if (!slots || slots.length === 0) continue;
      const targetMs = Math.max(100, r.endMs - r.startMs);
      const sum = slots.reduce((acc, s) => acc + s.durationMs, 0);
      if (Math.abs(sum - targetMs) > 2) {
        nextMedia[r.id] = rebalanceSlotsToTarget(slots, targetMs);
        rebalancedAny = true;
        void saveSceneMediaSlots(r.id, nextMedia[r.id]).catch(() => {});
      }
    }
    if (rebalancedAny) {
      setSceneMediaMap(nextMedia);
    }
    audioControllerRef.current?.stop();
    setStep(2);
  };

  const handleSelectStep = async (nextStep: WorkflowStep) => {
    if (nextStep > 1 && rows.length === 0) return;
    if (step === 1 && isDirty && nextStep > 1) {
      await handleApplyChanges();
    }
    audioControllerRef.current?.stop();
    setStep(nextStep);
  };

  const activeBoundaryLeft =
    boundaryModalIndex !== null ? rows[boundaryModalIndex] ?? null : null;
  const activeBoundaryRight =
    boundaryModalIndex !== null ? rows[boundaryModalIndex + 1] ?? null : null;
  const activeBoundaryAppliedRecord =
    activeBoundaryLeft && activeBoundaryRight
      ? appliedBoundaries[makeBoundaryKey(activeBoundaryLeft.id, activeBoundaryRight.id)] ?? null
      : null;
  const activeSplitSegment =
    splitModalIndex !== null ? rows[splitModalIndex] ?? null : null;

  const isPlayingFull = playback.isPlaying && playback.activeKey === 'full';

  const noticeClass = useMemo(() => {
    if (!notice) return '';
    if (notice.tone === 'success') return 'border-[#86EFAC] bg-[#F0FDF4] text-[#166534]';
    if (notice.tone === 'warning') return 'border-[#F59E0B] bg-[#FEF3C7] text-[#92400E]';
    if (notice.tone === 'error') return 'border-[#FCA5A5] bg-[#FEE2E2] text-[#DC2626]';
    return 'border-[#BFD7F5] bg-[#E7F3FF] text-[#1877F2]';
  }, [notice]);

  return (
    <div className="min-h-screen bg-[#F0F2F5] text-[#050505]">
      <Header
        currentStep={step}
        hasTimestamps={rows.length > 0}
        onSelectStep={handleSelectStep}
        onOpenResetDataModal={() => setResetDataModalOpen(true)}
      />

      {/* Prominent Green Confirmation Toast/Banner after Applying Boundary Suggestions */}
      {appliedToast && (
        <div
          role="status"
          aria-live="polite"
          className="sticky top-[53px] z-30 border-b border-[#16A34A] bg-[#DCFCE7] px-4 py-2.5"
        >
          <div className="mx-auto flex max-w-[1400px] flex-wrap items-center justify-between gap-3 lg:px-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#14532D] sm:text-sm">
              <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A]" />
              <span className="font-mono tabular-nums">{appliedToast.message}</span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={undoStack.length === 0}
                onClick={handleUndo}
                className="inline-flex items-center gap-1.5 rounded-md border border-[#16A34A] bg-white px-3 py-1 text-xs font-bold text-[#15803D] hover:bg-[#F0FDF4] disabled:opacity-40 whitespace-nowrap"
              >
                <Undo2 className="h-3.5 w-3.5" />
                <span>Urungkan (Undo)</span>
              </button>
              <button
                type="button"
                onClick={() => setAppliedToast(null)}
                className="inline-flex h-7 w-7 items-center justify-center rounded-md text-[#166534] hover:bg-[#BBF7D0]"
                aria-label="Tutup notifikasi konfirmasi"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </div>
        </div>
      )}

      <main className="mx-auto max-w-[1400px] px-4 py-4 lg:px-6">
        {/* Global Feedback Banner */}
        {notice && (
          <div
            role="status"
            className={`mb-4 flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-xs font-semibold ${noticeClass}`}
          >
            <span>{notice.text}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="rounded px-1.5 py-0.5 text-xs opacity-75 hover:opacity-100"
            >
              Tutup
            </button>
          </div>
        )}

        {/* Hidden file inputs for VO & CSV */}
        <input
          ref={voFileInputRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.ogg,.aac,.flac,.webm"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleUploadVo(file);
              e.target.value = '';
            }
          }}
        />
        <input
          ref={csvFileInputRef}
          type="file"
          accept=".csv,text/csv"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) {
              handleImportCsv(file);
              e.target.value = '';
            }
          }}
        />

        {/* ==================== LANGKAH 1: INPUT & TIMESTAMP ==================== */}
        {step === 1 && (
          <div className="space-y-4">
            {/* Stage 1 Action Control Card */}
            <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={uploadingVo || analyzing}
                  onClick={() => voFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3.5 py-2 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {uploadingVo ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Upload className="h-3.5 w-3.5" />
                  )}
                  <span>{uploadingVo ? 'MENGUNGGAH VO...' : 'UNGGAH VO'}</span>
                </button>

                <button
                  type="button"
                  disabled={!vo || uploadingVo || analyzing}
                  onClick={requestDeleteVo}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#FA383E] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#DC2626] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                  <span>HAPUS VO</span>
                </button>

                <button
                  type="button"
                  disabled={!vo || uploadingVo || analyzing}
                  onClick={() => handleAnalyzeVo(false)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-4 py-2 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  {analyzing ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Sparkles className="h-3.5 w-3.5" />
                  )}
                  <span>{analyzing ? 'MENGANALISIS VO...' : 'ANALISIS VO'}</span>
                </button>

                <button
                  type="button"
                  disabled={analyzing}
                  onClick={() => csvFileInputRef.current?.click()}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3.5 py-2 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] disabled:opacity-45 whitespace-nowrap shrink-0"
                >
                  <FileSpreadsheet className="h-3.5 w-3.5" />
                  <span>UNGGAH CSV SENDIRI</span>
                </button>

                <button
                  type="button"
                  disabled={rows.length === 0}
                  onClick={() => setShowTimestamps((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#E4E6EB] px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {showTimestamps ? (
                    <EyeOff className="h-3.5 w-3.5" />
                  ) : (
                    <Eye className="h-3.5 w-3.5" />
                  )}
                  <span>{showTimestamps ? 'SEMBUNYIKAN TIMESTAMP' : 'TAMPILKAN TIMESTAMP'}</span>
                </button>

                <button
                  type="button"
                  disabled={!vo || rows.length < 2 || checkingBoundaries || analyzing}
                  onClick={handleCheckAllBoundaries}
                  className="inline-flex items-center gap-1.5 rounded-md border border-[#F59E0B] bg-[#FEF3C7] px-3.5 py-2 text-xs font-bold text-[#B45309] hover:bg-[#FDE68A] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  {checkingBoundaries ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <ScanSearch className="h-3.5 w-3.5" />
                  )}
                  <span>{checkingBoundaries ? 'MEMERIKSA BATAS...' : 'PERIKSA SEMUA BATAS'}</span>
                </button>

                <button
                  type="button"
                  disabled={rows.length === 0}
                  onClick={handleDownloadCsv}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#42B72A] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#36A420] disabled:opacity-40 whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>UNDUH CSV</span>
                </button>
              </div>

              {/* Analysis progress bar */}
              {analyzing && (
                <div className="mt-3.5 rounded-md border border-[#BFD7F5] bg-[#F0F7FF] p-3">
                  <div className="flex items-center justify-between text-xs font-semibold text-[#1877F2]">
                    <span>{analysisMessage || 'Menganalisis audio VO...'}</span>
                    <span className="font-mono tabular-nums">{analysisPercent}%</span>
                  </div>
                  <div className="mt-2 h-2 w-full overflow-hidden rounded-sm bg-[#DBE7F2]">
                    <div
                      className="h-full bg-[#1877F2]"
                      style={{ width: `${Math.max(4, Math.min(100, analysisPercent))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Immediate VO Preview Audio Player */}
              {vo ? (
                <div className="mt-3.5">
                  <VoPlayer
                    vo={vo}
                    isPlayingFull={isPlayingFull}
                    currentMs={playback.currentMs}
                    playbackRate={playbackRate}
                    onPlayPause={() => {
                      if (isPlayingFull) {
                        audioControllerRef.current?.pause();
                      } else {
                        audioControllerRef.current?.playFull(
                          playback.activeKey === 'full' ? playback.currentMs : 0
                        );
                      }
                    }}
                    onStop={() => audioControllerRef.current?.stop(0)}
                    onSeek={(ms) => audioControllerRef.current?.seek(ms)}
                    onChangeRate={(rate) => {
                      setPlaybackRate(rate);
                      audioControllerRef.current?.setPlaybackRate(rate);
                    }}
                  />
                </div>
              ) : (
                <div className="mt-3.5 flex flex-wrap items-center justify-between gap-3 rounded-md border border-dashed border-[#BCC0C4] bg-[#F7F8FA] px-4 py-6">
                  <div>
                    <div className="text-sm font-semibold text-[#050505]">
                      Belum ada audio Voice Over yang diunggah
                    </div>
                    <p className="mt-0.5 text-xs text-[#65676B]">
                      Mendukung MP3, WAV, M4A, OGG, FLAC tanpa batas durasi (campuran Bahasa
                      Indonesia & Bahasa Inggris).
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => voFileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-4 py-2 text-xs font-bold text-white hover:bg-[#166FE5] whitespace-nowrap"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    <span>Pilih File Audio VO</span>
                  </button>
                </div>
              )}
            </section>

            {/* Timestamp Preview & Editor */}
            {rows.length > 0 && showTimestamps && (
              <TimestampEditor
                rows={rows}
                hasAudio={Boolean(vo)}
                boundaryChecks={boundaryChecks}
                appliedBoundaries={appliedBoundaries}
                selectedBoundaryKeys={selectedBoundaryKeys}
                selectableSuggestionCount={selectableSuggestionItems.length}
                selectedSuggestionCount={selectedSelectableItems.length}
                activePlaybackKey={playback.activeKey}
                isPlaying={playback.isPlaying}
                isDirty={isDirty}
                undoCount={undoStack.length}
                onToggleSelectBoundary={handleToggleSelectBoundary}
                onSelectAllSuggestions={handleSelectAllSuggestions}
                onClearSelectedSuggestions={handleClearSelectedSuggestions}
                onApplySelectedSuggestions={handleTriggerApplySelectedSuggestions}
                onOpenBatchModal={() => setBatchModalOpen(true)}
                onOpenBulkMergeModal={() => setBulkMergeModalOpen(true)}
                onPlaySegment={(row) =>
                  audioControllerRef.current?.playRange(row.startMs, row.endMs, `row_${row.id}`)
                }
                onPauseAudio={() => audioControllerRef.current?.pause()}
                onStopAudio={() => audioControllerRef.current?.stop()}
                onUpdateText={(id, text) => {
                  mutateRows((prev) => prev.map((r) => (r.id === id ? { ...r, text } : r)));
                }}
                onOpenBoundaryModal={handleOpenBoundaryModal}
                onQuickApplySafeSuggestion={(boundaryIdx, suggestedMs) =>
                  executeBoundaryChangesAtomically([
                    { boundaryIndex: boundaryIdx, newMs: suggestedMs, isProblematic: false },
                  ])
                }
                onRequestApplyProblematicSuggestion={handleRequestApplyProblematicRow}
                onRevertAppliedBoundary={handleRevertAppliedBoundary}
                onOpenSplitModal={handleOpenSplitModal}
                onRequestDeleteRow={handleRequestDeleteRow}
                onApplyAllChanges={handleApplyChanges}
                onCancelChanges={handleCancelChanges}
                onUndo={handleUndo}
              />
            )}

            {rows.length > 0 && !showTimestamps && (
              <div className="flex items-center justify-between rounded-lg border border-[#DADDE1] bg-white px-4 py-3 text-xs text-[#65676B]">
                <span className="tabular-nums">
                  Daftar timestamp ({rows.length} segmen) sedang disembunyikan.
                </span>
                <button
                  type="button"
                  onClick={() => setShowTimestamps(true)}
                  className="rounded-md bg-[#E4E6EB] px-3 py-1.5 font-semibold text-[#050505] hover:bg-[#D8DADF]"
                >
                  TAMPILKAN TIMESTAMP
                </button>
              </div>
            )}

            {/* Bottom Step 1 CTA -> Proceed to Step 2 */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
              <div className="text-xs text-[#65676B] tabular-nums">
                {rows.length > 0
                  ? `${rows.length} timestamp siap digunakan untuk tahap penyusunan media.`
                  : 'Unggah VO lalu klik ANALISIS VO atau UNGGAH CSV SENDIRI untuk melanjutkan.'}
              </div>

              <button
                type="button"
                disabled={rows.length === 0 || analyzing}
                onClick={handleProceedToStep2}
                className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#166FE5] disabled:opacity-40 whitespace-nowrap shrink-0"
              >
                <span>Gunakan Timestamp & Lanjut ke Susun Media</span>
                <ArrowRight className="h-4 w-4" />
              </button>
            </div>
          </div>
        )}

        {/* ==================== LANGKAH 2: SUSUN MEDIA ==================== */}
        {step === 2 && (
          <SceneCardList
            vo={vo}
            timestamps={rows}
            sceneMediaMap={sceneMediaMap}
            sceneRenders={sceneRenders}
            renderingScenes={renderingScenes}
            downloadingScenes={downloadingScenes}
            renderErrors={renderErrors}
            uploadingScenes={uploadingScenes}
            videoSettings={videoSettings}
            bulkPrefix={bulkPrefix}
            customSceneNames={customSceneNames}
            undoCount={undoStack.length}
            redoCount={redoStack.length}
            onUndo={handleUndo}
            onRedo={handleRedo}
            onUpdateGlobalCameraMotion={handleUpdateGlobalCameraMotion}
            onUpdateSlotMotion={handleUpdateSlotMotion}
            onBatchUpdateSlotMotions={handleBatchUpdateSlotMotions}
            onApplyAutoVariasi={handleApplyAutoVariasi}
            onResetMotions={handleResetMotions}
            onChangeBulkPrefix={handleChangeBulkPrefix}
            onApplyPrefixToAll={handleApplyPrefixToAll}
            onChangeSceneCustomName={handleChangeSceneCustomName}
            onResetSceneCustomName={handleResetSceneCustomName}
            onAddFilesToScene={handleAddFilesToScene}
            onBulkAssignOnePerScene={handleBulkAssignOnePerScene}
            onOpenAutoAssignModal={() => setAutoAssignModalOpen(true)}
            onReplaceSlotFile={handleReplaceSlotFile}
            onRetrySlotUpload={handleRetrySlotUpload}
            onRetrySceneUploads={handleRetrySceneUploads}
            onUpdateSceneSlots={handleUpdateSceneSlots}
            onEvenDistributeScene={handleEvenDistributeScene}
            onRequestDeleteSlot={handleRequestDeleteSlot}
            onRequestClearSceneMedia={handleRequestClearSceneMedia}
            onOpenEditModal={(sceneIdx) => setEditMediaSceneIndex(sceneIdx)}
            onOpenPreviewModal={(sceneIdx, tab) => {
              audioControllerRef.current?.stop();
              setPreviewModalState({ sceneIndex: sceneIdx, tab });
            }}
            onPlayAudioRange={(startMs, endMs, key) =>
              audioControllerRef.current?.playRange(startMs, endMs, key)
            }
            onPauseAudio={() => audioControllerRef.current?.pause()}
            onStopAudio={() => audioControllerRef.current?.stop()}
            onRenderScene={handleRenderScene}
            onDownloadSceneMp4={handleDownloadSceneMp4}
            onBack={() => {
              audioControllerRef.current?.stop();
              setStep(1);
            }}
            onNext={() => {
              audioControllerRef.current?.stop();
              setStep(3);
            }}
          />
        )}

        {/* ==================== LANGKAH 3: PENGATURAN VIDEO ==================== */}
        {step === 3 && (
          <VideoSettingsTab
            settings={videoSettings}
            sampleMedia={(() => {
              for (const r of rows) {
                const slots = sceneMediaMap[r.id] ?? [];
                const found = slots.find((s) => Boolean(s.objectUrl));
                if (found && found.objectUrl) {
                  return {
                    url: found.objectUrl,
                    kind: found.kind,
                    filename: found.filename,
                  };
                }
              }
              return null;
            })()}
            totalRenderedSceneCount={Object.keys(sceneRenders).length}
            staleRenderCountIfChanged={(() => {
              if (!vo) return 0;
              let stale = 0;
              for (const r of rows) {
                const stored = sceneRenders[r.id];
                const slots = sceneMediaMap[r.id] ?? [];
                if (!stored || slots.length === 0) continue;
                const currentFp = computeSceneRenderFingerprint(r, slots, videoSettings, vo.hash);
                if (stored.fingerprint !== currentFp) stale++;
              }
              return stale;
            })()}
            onApply={(next) => {
              setVideoSettings(next);
              void saveVideoSettings(next).catch(() => {});
              const renderedCount = Object.keys(sceneRenders).length;
              setAppliedToast({
                id: Date.now(),
                message:
                  renderedCount > 0
                    ? `✓ Pengaturan video diterapkan (${next.aspectRatio} · ${next.resolution} · ${next.fps} fps). Render ulang klip di Langkah 2 agar mengikuti pengaturan baru.`
                    : `✓ Pengaturan video berhasil diterapkan (${next.aspectRatio} · ${next.resolution} · ${next.fps} fps)`,
              });
            }}
            onRequestResetDefault={(onConfirmReset) => {
              setConfirmState({
                open: true,
                title: 'Reset Pengaturan Video ke Default?',
                message:
                  'Seluruh pengaturan video (rasio aspek, resolusi, FPS, skala, gaya latar, bingkai, dan aturan klip) akan dikembalikan ke nilai bawaan (16:9 · 1080p · 30 fps · Muat Utuh · Latar Blur). Lanjutkan?',
                confirmLabel: 'Ya, Reset Default',
                tone: 'warning',
                onConfirm: () => {
                  setConfirmState(CLOSED_CONFIRM);
                  onConfirmReset();
                },
              });
            }}
            onBack={() => {
              audioControllerRef.current?.stop();
              setStep(2);
            }}
            onNext={() => {
              audioControllerRef.current?.stop();
              setStep(4);
            }}
          />
        )}

        {/* ==================== LANGKAH 4: EKSPOR VIDEO ==================== */}
        {step === 4 && (
          <ExportVideoTab
            vo={vo}
            timestamps={rows}
            sceneMediaMap={sceneMediaMap}
            sceneRenders={sceneRenders}
            settings={videoSettings}
            bulkPrefix={bulkPrefix}
            customSceneNames={customSceneNames}
            exportedRecords={exportedRecords}
            onChangeBulkPrefix={(nextPrefix) => {
              setBulkPrefix(nextPrefix);
              void saveSceneNamingConfig({
                bulkPrefix: nextPrefix,
                customSceneNames,
              }).catch(() => {});
            }}
            onSyncSceneMediaSlots={(sceneId, syncedSlots) => {
              setSceneMediaMap((prev) => ({ ...prev, [sceneId]: syncedSlots }));
              void saveSceneMediaSlots(sceneId, syncedSlots).catch(() => {});
            }}
            onUpdateSceneRenderCache={(sceneId, renderRes) => {
              setSceneRenders((prev) => {
                const next = { ...prev, [sceneId]: renderRes };
                void saveSceneRenderResults(next).catch(() => {});
                return next;
              });
            }}
            onSaveExportedRecords={(records) => {
              setExportedRecords(records);
              void saveExportedMp4Records(records).catch(() => {});
            }}
            onClearAllSceneRenderCaches={() => {
              setSceneRenders({});
              void saveSceneRenderResults({}).catch(() => {});
            }}
            onRequestConfirm={(opts) => {
              setConfirmState({
                open: true,
                title: opts.title,
                message: opts.message,
                confirmLabel: opts.confirmLabel,
                tone: opts.tone,
                onConfirm: () => {
                  setConfirmState(CLOSED_CONFIRM);
                  void opts.onConfirm();
                },
              });
            }}
            onNotify={(tone, text) => {
              if (tone === 'success') {
                setAppliedToast({ id: Date.now(), message: text });
              } else {
                setNotice({ tone, text });
              }
            }}
            onBack={() => setStep(3)}
            onGoToStep2={() => setStep(2)}
          />
        )}
      </main>

      {/* Step 2: Focused Per-Scene Edit Media Modal */}
      {editMediaSceneIndex !== null && rows[editMediaSceneIndex] && (
        <EditMediaModal
          open={true}
          row={rows[editMediaSceneIndex]}
          sceneIndex={editMediaSceneIndex}
          slots={sceneMediaMap[rows[editMediaSceneIndex].id] ?? []}
          uploading={Boolean(uploadingScenes[rows[editMediaSceneIndex].id])}
          onAddFiles={handleAddFilesToScene}
          onReplaceSlotFile={handleReplaceSlotFile}
          onRetrySlotUpload={handleRetrySlotUpload}
          onRetrySceneUploads={handleRetrySceneUploads}
          onUpdateSlots={handleUpdateSceneSlots}
          onEvenDistribute={handleEvenDistributeScene}
          onRequestDeleteSlot={handleRequestDeleteSlot}
          onRequestClearSceneMedia={handleRequestClearSceneMedia}
          onOpenPreview={(idx) => {
            audioControllerRef.current?.stop();
            setPreviewModalState({ sceneIndex: idx, tab: 'simulation' });
          }}
          onClose={() => setEditMediaSceneIndex(null)}
        />
      )}

      {/* Step 2: Compact Autoplay Scene Preview & Rendered MP4 Modal */}
      {previewModalState !== null && rows[previewModalState.sceneIndex] && (
        <CompactPreviewModal
          open={true}
          row={rows[previewModalState.sceneIndex]}
          sceneIndex={previewModalState.sceneIndex}
          slots={sceneMediaMap[rows[previewModalState.sceneIndex].id] ?? []}
          renderResult={(() => {
            const r = rows[previewModalState.sceneIndex];
            const slots = sceneMediaMap[r.id] ?? [];
            const stored = sceneRenders[r.id];
            if (!stored || !vo || slots.length === 0) return null;
            const fp = computeSceneRenderFingerprint(r, slots, videoSettings, vo.hash);
            return stored.fingerprint === fp ? stored : null;
          })()}
          outputFilename={resolveSceneOutputFilename(
            bulkPrefix,
            customSceneNames[rows[previewModalState.sceneIndex].id],
            previewModalState.sceneIndex
          )}
          initialTab={previewModalState.tab}
          hasAudio={Boolean(vo)}
          videoSettings={videoSettings}
          activePlaybackKey={playback.activeKey}
          isPlaying={playback.isPlaying}
          playbackMs={playback.currentMs}
          undoCount={undoStack.length}
          onApplySlots={handleUpdateSceneSlots}
          onUndo={handleUndo}
          onPlayRange={(startMs, endMs, key) =>
            audioControllerRef.current?.playRange(startMs, endMs, key)
          }
          onPauseAudio={() => audioControllerRef.current?.pause()}
          onStopAudio={() => audioControllerRef.current?.stop()}
          onClose={() => setPreviewModalState(null)}
        />
      )}

      {/* Batch Boundary Interactive Checklist Modal */}
      <BatchBoundaryModal
        open={batchModalOpen}
        totalBoundaries={Math.max(0, rows.length - 1)}
        safeCount={safeBoundaryCount}
        items={batchSuggestionItems}
        selectedKeys={selectedBoundaryKeys}
        onToggleKey={handleToggleSelectBoundary}
        onSelectAll={handleSelectAllSuggestions}
        onSelectOnlySafe={handleSelectOnlySafeSuggestions}
        onClearSelection={handleClearSelectedSuggestions}
        onInspectBoundary={(idx) => handleOpenBoundaryModal(idx)}
        onApplySelected={handleTriggerApplySelectedSuggestions}
        onClose={() => setBatchModalOpen(false)}
      />

      {/* Boundary Edit Modal */}
      {boundaryModalIndex !== null && activeBoundaryLeft && activeBoundaryRight && (
        <BoundaryModal
          open={true}
          boundaryIndex={boundaryModalIndex}
          leftSegment={activeBoundaryLeft}
          rightSegment={activeBoundaryRight}
          checkResult={boundaryChecks.get(boundaryModalIndex) ?? null}
          appliedRecord={activeBoundaryAppliedRecord}
          pcm={pcm}
          calibration={calibration}
          playheadMs={playback.currentMs}
          isPlaying={playback.isPlaying}
          onPlayRange={(startMs, endMs, key) =>
            audioControllerRef.current?.playRange(startMs, endMs, key)
          }
          onStopAudio={() => audioControllerRef.current?.stop()}
          onApply={(newMs, isProblematic) => {
            executeBoundaryChangesAtomically([
              { boundaryIndex: boundaryModalIndex, newMs, isProblematic },
            ]);
            setBoundaryModalIndex(null);
          }}
          onClose={() => setBoundaryModalIndex(null)}
        />
      )}

      {/* Word-Based Audio Split & Sentence Merger Modal */}
      {splitModalIndex !== null && activeSplitSegment && (
        <SplitModal
          open={true}
          segmentIndex={splitModalIndex}
          totalSegments={rows.length}
          segment={activeSplitSegment}
          prevSegment={splitModalIndex > 0 ? rows[splitModalIndex - 1] ?? null : null}
          nextSegment={splitModalIndex < rows.length - 1 ? rows[splitModalIndex + 1] ?? null : null}
          pcm={pcm}
          calibration={calibration}
          playheadMs={playback.currentMs}
          activePlaybackKey={playback.activeKey}
          isPlaying={playback.isPlaying}
          onPlayRange={(startMs, endMs, key) =>
            audioControllerRef.current?.playRange(startMs, endMs, key)
          }
          onPauseAudio={() => audioControllerRef.current?.pause()}
          onStopAudio={() => audioControllerRef.current?.stop()}
          onApplySplit={(payload) => handleApplySplit(splitModalIndex, payload)}
          onClose={() => setSplitModalIndex(null)}
        />
      )}

      {/* Explicit Confirmation Modal for Problematic / Exploratory Boundaries */}
      {problematicConfirm.open && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/55 p-4"
          role="dialog"
          aria-modal="true"
          aria-label="Konfirmasi Penerapan Batas Bermasalah"
        >
          <div className="w-full max-w-xl rounded-lg border border-[#DADDE1] bg-white">
            <div className="flex items-center justify-between border-b border-[#DADDE1] bg-[#FEF3C7] px-5 py-3.5">
              <div className="flex items-center gap-2.5">
                <span className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-[#D97706] text-white">
                  <AlertTriangle className="h-4 w-4" />
                </span>
                <div>
                  <h2 className="text-sm font-bold text-[#92400E]">
                    Konfirmasi Penerapan Batas Bermasalah ({problematicConfirm.items.length})
                  </h2>
                  <p className="text-xs text-[#92400E]">
                    Batas berikut berstatus perlu cek / eksploratif (&lt; 160 ms jeda hening aman).
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setProblematicConfirm(CLOSED_PROBLEMATIC_CONFIRM)}
                className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#92400E] hover:bg-[#FDE68A]"
                aria-label="Tutup konfirmasi"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[55vh] space-y-2.5 overflow-y-auto p-5">
              {problematicConfirm.items.map((item) => (
                <div
                  key={item.boundaryIndex}
                  className="rounded-md border border-[#F59E0B] bg-[#FFFBEB] p-3 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-[#050505]">
                      Adegan #{item.boundaryIndex + 1} → #{item.boundaryIndex + 2}
                    </span>
                    <span className="font-mono font-bold text-[#050505] tabular-nums">
                      <span className="text-[#65676B]">{formatMs(item.oldMs)}</span> →{' '}
                      <span className="text-[#D97706]">{formatMs(item.newMs)}</span>
                    </span>
                  </div>
                  <p className="mt-1.5 leading-relaxed text-[#92400E]">
                    <strong>Alasan Peringatan:</strong> {item.reason}
                  </p>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-5 py-3">
              <div>
                {problematicConfirm.singleBoundaryIndexForWaveform !== null && (
                  <button
                    type="button"
                    onClick={() => {
                      const idx = problematicConfirm.singleBoundaryIndexForWaveform!;
                      setProblematicConfirm(CLOSED_PROBLEMATIC_CONFIRM);
                      handleOpenBoundaryModal(idx);
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-2 text-xs font-bold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
                  >
                    <SlidersHorizontal className="h-3.5 w-3.5" />
                    <span>Periksa di Waveform</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setProblematicConfirm(CLOSED_PROBLEMATIC_CONFIRM)}
                  className="rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                >
                  Batalkan
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const changes = problematicConfirm.allChangesToApply;
                    setProblematicConfirm(CLOSED_PROBLEMATIC_CONFIRM);
                    setBatchModalOpen(false);
                    executeBoundaryChangesAtomically(changes);
                  }}
                  className="rounded-md bg-[#D97706] px-4 py-2 text-xs font-bold text-white hover:bg-[#B45309] whitespace-nowrap"
                >
                  Ya, Terapkan Batas
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top-Right RESET & DATA Management Modal */}
      <ResetDataModal
        open={resetDataModalOpen}
        hasActiveSession={Boolean(vo || rows.length > 0)}
        onClose={() => setResetDataModalOpen(false)}
        onExecuteStartNewAnalysis={executeStartNewAnalysis}
        onExecuteClearCacheVo={executeClearCacheVo}
        onExecuteDeleteVoAndTimestamps={executeDeleteVoAndTimestamps}
        onExecuteDeleteAllData={executeDeleteAllData}
      />

      {/* Step 2 Auto-Assign Media Modal (Excel/CSV Filename-to-VO Matcher) */}
      <AutoAssignMediaModal
        open={autoAssignModalOpen}
        timestamps={rows}
        sceneMediaMap={sceneMediaMap}
        onApply={handleAutoAssignMediaFromSchedule}
        onClose={() => setAutoAssignModalOpen(false)}
      />

      {/* Step 1 Bulk Timestamp Merge Modal (Per-N, Smart Duration & Custom Preview) */}
      <BulkMergeModal
        open={bulkMergeModalOpen}
        rows={rows}
        boundaryChecks={boundaryChecks}
        sceneMediaMap={sceneMediaMap}
        onApply={(groups, label) => {
          void handleApplyBulkMerge(groups, label);
        }}
        onClose={() => setBulkMergeModalOpen(false)}
      />

      {/* General Destructive / Reset Confirmation Dialog */}
      <ConfirmDialog
        open={confirmState.open}
        title={confirmState.title}
        message={confirmState.message}
        confirmLabel={confirmState.confirmLabel}
        tone={confirmState.tone}
        onConfirm={confirmState.onConfirm}
        onCancel={() => setConfirmState(CLOSED_CONFIRM)}
      />
    </div>
  );
}
