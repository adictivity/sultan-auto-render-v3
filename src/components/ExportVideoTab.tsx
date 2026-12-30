import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  CheckSquare,
  Download,
  FileSpreadsheet,
  FileText,
  Film,
  Layers,
  Loader2,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Video,
  Volume2,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type {
  ExportedMp4Record,
  ExportFullJobStatus,
  ExportMode,
  SceneMediaSlot,
  SceneRenderResult,
  TimestampRow,
  VideoSettings,
  VoMetadata,
} from '../types';
import {
  cancelFullVideoExportJob,
  checkServerRendersExist,
  deleteServerRenderedFile,
  downloadVerifiedMp4,
  downloadVerifiedZip,
  ensureSceneAssetsReadyOnServer,
  fetchVerifiedMp4Blob,
  getWorkspaceToken,
  parseJsonApiResponse,
  pollFullVideoExportJob,
  resetServerExports,
  startFullVideoExportJob,
} from '../utils/api';
import { computeSceneRenderFingerprint } from '../utils/duration';
import {
  exportTimestampsToCsv,
  exportTimestampsToSrt,
  formatMs,
  triggerFileDownload,
} from '../utils/time';
import {
  buildBatchSceneExportFilename,
  buildBatchZipFilename,
  buildFullVideoExportFilename,
  buildSingleSceneExportFilename,
  computeFullProjectRenderFingerprint,
  formatFileSizeBytes,
  formatVideoResolutionLabel,
  resolveVideoDimensions,
  videoSettingsFingerprint,
} from '../utils/videoConfig';

interface ExportVideoTabProps {
  vo: VoMetadata | null;
  timestamps: TimestampRow[];
  sceneMediaMap: Record<string, SceneMediaSlot[]>;
  sceneRenders: Record<string, SceneRenderResult>;
  settings: VideoSettings;
  bulkPrefix: string;
  customSceneNames: Record<string, string>;
  exportedRecords: ExportedMp4Record[];
  onChangeBulkPrefix: (nextPrefix: string) => void;
  onSyncSceneMediaSlots: (sceneId: string, slots: SceneMediaSlot[]) => void;
  onUpdateSceneRenderCache: (sceneId: string, render: SceneRenderResult) => void;
  onSaveExportedRecords: (records: ExportedMp4Record[]) => void;
  onClearAllSceneRenderCaches: () => void;
  onRequestConfirm: (opts: {
    title: string;
    message: string;
    confirmLabel: string;
    tone: 'primary' | 'warning' | 'danger';
    onConfirm: () => void | Promise<void>;
  }) => void;
  onNotify: (tone: 'info' | 'success' | 'warning' | 'error', text: string) => void;
  onBack: () => void;
  onGoToStep2: () => void;
}

const BG_LABELS: Record<VideoSettings['backgroundType'], string> = {
  blur: 'Latar Blur',
  black: 'Hitam Pekat',
  solid: 'Warna Solid',
  gradient: 'Gradien',
};

const MODE_LABELS: Record<ExportMode, string> = {
  single: '1 Adegan',
  batch: 'Batch',
  full: 'Video Utuh',
};

function sleepMs(ms: number): Promise<void> {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function ExportVideoTab({
  vo,
  timestamps,
  sceneMediaMap,
  sceneRenders,
  settings,
  bulkPrefix,
  customSceneNames,
  exportedRecords,
  onChangeBulkPrefix,
  onSyncSceneMediaSlots,
  onUpdateSceneRenderCache,
  onSaveExportedRecords,
  onClearAllSceneRenderCaches,
  onRequestConfirm,
  onNotify,
  onBack,
  onGoToStep2,
}: ExportVideoTabProps) {
  const [mode, setMode] = useState<ExportMode>('single');

  // Mode 1: Single Scene state
  const readyScenes = useMemo(
    () =>
      timestamps
        .map((row, index) => ({
          row,
          index,
          slots: sceneMediaMap[row.id] ?? [],
        }))
        .filter((item) => item.slots.length > 0),
    [timestamps, sceneMediaMap]
  );

  const missingScenes = useMemo(
    () =>
      timestamps
        .map((row, index) => ({ row, index }))
        .filter((item) => (sceneMediaMap[item.row.id]?.length ?? 0) === 0),
    [timestamps, sceneMediaMap]
  );

  const [selectedSingleSceneId, setSelectedSingleSceneId] = useState<string>(
    () => readyScenes[0]?.row.id ?? ''
  );
  const [singleCustomName, setSingleCustomName] = useState('');
  const [singleRendering, setSingleRendering] = useState(false);
  const [singleResult, setSingleResult] = useState<ExportedMp4Record | null>(null);

  // Mode 2: Batch state
  const [selectedBatchIds, setSelectedBatchIds] = useState<Set<string>>(
    () => new Set(readyScenes.map((s) => s.row.id))
  );
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchProgress, setBatchProgress] = useState<{
    current: number;
    total: number;
    label: string;
    reusedCount: number;
  } | null>(null);
  const [batchResults, setBatchResults] = useState<ExportedMp4Record[]>([]);
  const [batchDownloadingSeq, setBatchDownloadingSeq] = useState<string | null>(null);
  const [batchDownloadingZip, setBatchDownloadingZip] = useState(false);
  const batchCancelRef = useRef(false);

  // Mode 3: Full Video state
  const [fullCustomName, setFullCustomName] = useState('');
  const [fullJob, setFullJob] = useState<ExportFullJobStatus | null>(null);
  const [fullRendering, setFullRendering] = useState(false);
  const [fullResult, setFullResult] = useState<ExportedMp4Record | null>(null);
  const fullJobIdRef = useRef<string | null>(null);
  const fullPollCancelRef = useRef(false);

  // Shared UI states
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [resettingExport, setResettingExport] = useState(false);
  const [serverVerifiedRenderIds, setServerVerifiedRenderIds] = useState<Set<string>>(new Set());

  // Verified MP4 Player modal state
  const [playerRecord, setPlayerRecord] = useState<ExportedMp4Record | null>(null);
  const [playerBlobUrl, setPlayerBlobUrl] = useState<string | null>(null);
  const [playerLoading, setPlayerLoading] = useState(false);
  const [playerError, setPlayerError] = useState<string | null>(null);

  const dims = useMemo(() => resolveVideoDimensions(settings), [settings]);
  const resLabel = useMemo(() => formatVideoResolutionLabel(settings), [settings]);
  const currentSettingsFp = useMemo(() => videoSettingsFingerprint(settings), [settings]);

  // Keep selectedSingleSceneId valid if readyScenes changes
  useEffect(() => {
    if (readyScenes.length === 0) {
      setSelectedSingleSceneId('');
      return;
    }
    if (!readyScenes.some((s) => s.row.id === selectedSingleSceneId)) {
      setSelectedSingleSceneId(readyScenes[0].row.id);
    }
  }, [readyScenes, selectedSingleSceneId]);

  // Prune batch selection if scenes were removed/emptied
  useEffect(() => {
    const readySet = new Set(readyScenes.map((s) => s.row.id));
    setSelectedBatchIds((prev) => {
      const next = new Set<string>();
      for (const id of prev) {
        if (readySet.has(id)) next.add(id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [readyScenes]);

  // Clean up polling & player blob URL on unmount
  useEffect(() => {
    return () => {
      fullPollCancelRef.current = true;
      batchCancelRef.current = true;
    };
  }, []);

  useEffect(() => {
    return () => {
      if (playerBlobUrl) URL.revokeObjectURL(playerBlobUrl);
    };
  }, [playerBlobUrl]);

  // Compute current fingerprints per scene & for full project
  const sceneFingerprintMap = useMemo(() => {
    const map = new Map<string, string>();
    if (!vo) return map;
    for (const row of timestamps) {
      const slots = sceneMediaMap[row.id] ?? [];
      if (slots.length > 0) {
        map.set(row.id, computeSceneRenderFingerprint(row, slots, settings, vo.hash));
      }
    }
    return map;
  }, [vo, timestamps, sceneMediaMap, settings]);

  const fullProjectFingerprint = useMemo(() => {
    if (!vo || timestamps.length === 0) return '';
    return computeFullProjectRenderFingerprint(timestamps, sceneMediaMap, settings, vo.hash);
  }, [vo, timestamps, sceneMediaMap, settings]);

  // Verify which Stage 2 cached renders are currently alive on server (Smart Cache Reuse indicator)
  useEffect(() => {
    const candidateIds = Object.values(sceneRenders)
      .map((r) => r.renderId)
      .filter(Boolean);
    if (candidateIds.length === 0) {
      setServerVerifiedRenderIds(new Set());
      return;
    }
    let active = true;
    void checkServerRendersExist(candidateIds).then((existing) => {
      if (active) setServerVerifiedRenderIds(existing);
    });
    return () => {
      active = false;
    };
  }, [sceneRenders]);

  const isSceneSmartCached = useCallback(
    (sceneId: string): SceneRenderResult | null => {
      const cached = sceneRenders[sceneId];
      const expectedFp = sceneFingerprintMap.get(sceneId);
      if (!cached || !expectedFp) return null;
      if (cached.fingerprint !== expectedFp) return null;
      if (!serverVerifiedRenderIds.has(cached.renderId)) return null;
      return cached;
    },
    [sceneRenders, sceneFingerprintMap, serverVerifiedRenderIds]
  );

  // Upsert a record into persistent exportedRecords list (newest first, deduped by renderId + mode)
  const upsertExportedRecord = useCallback(
    (record: ExportedMp4Record) => {
      const filtered = exportedRecords.filter(
        (r) => !(r.renderId === record.renderId && r.mode === record.mode)
      );
      onSaveExportedRecords([record, ...filtered]);
    },
    [exportedRecords, onSaveExportedRecords]
  );

  // Resolved real-time filename previews
  const selectedSingleEntry = useMemo(
    () => readyScenes.find((s) => s.row.id === selectedSingleSceneId) ?? null,
    [readyScenes, selectedSingleSceneId]
  );

  const singlePreviewFilename = useMemo(() => {
    if (!selectedSingleEntry) return 'Pilih adegan terlebih dahulu';
    return buildSingleSceneExportFilename(
      bulkPrefix,
      singleCustomName,
      customSceneNames[selectedSingleEntry.row.id],
      selectedSingleEntry.index
    );
  }, [selectedSingleEntry, bulkPrefix, singleCustomName, customSceneNames]);

  const selectedBatchEntries = useMemo(
    () => readyScenes.filter((s) => selectedBatchIds.has(s.row.id)),
    [readyScenes, selectedBatchIds]
  );

  const fullPreviewFilename = useMemo(
    () => buildFullVideoExportFilename(bulkPrefix, fullCustomName, vo?.filename),
    [bulkPrefix, fullCustomName, vo?.filename]
  );

  const batchZipPreviewFilename = useMemo(
    () => buildBatchZipFilename(bulkPrefix, Math.max(1, selectedBatchEntries.length)),
    [bulkPrefix, selectedBatchEntries.length]
  );

  // Helper: Render or Smart-Cache-Reuse a single scene via POST /api/export/render
  const renderOrReuseSingleScene = useCallback(
    async (
      entry: { row: TimestampRow; index: number; slots: SceneMediaSlot[] },
      outputFilename: string,
      recordMode: 'single' | 'batch'
    ): Promise<{ record: ExportedMp4Record; reused: boolean }> => {
      if (!vo) throw new Error('Audio VO belum tersedia.');

      // 1. Ensure VO & scene media files are synced on server
      const { voHash, syncedSlots } = await ensureSceneAssetsReadyOnServer(vo, entry.slots);
      const idsChanged = syncedSlots.some(
        (s, idx) => s.serverFileId !== entry.slots[idx]?.serverFileId
      );
      if (idsChanged) {
        onSyncSceneMediaSlots(entry.row.id, syncedSlots);
      }

      const fingerprint = computeSceneRenderFingerprint(
        entry.row,
        syncedSlots,
        settings,
        voHash
      );

      // 2. Smart Cache Reuse: check Stage 2 render cache first + verify on server!
      const localCached = sceneRenders[entry.row.id];
      if (localCached && localCached.fingerprint === fingerprint) {
        const alive = await checkServerRendersExist([localCached.renderId]);
        if (alive.has(localCached.renderId)) {
          const rec: ExportedMp4Record = {
            id: `exp_${recordMode}_${localCached.renderId}_${Date.now()}`,
            renderId: localCached.renderId,
            mode: recordMode,
            filename: outputFilename,
            streamUrl: localCached.streamUrl,
            downloadUrl: localCached.downloadUrl,
            sceneId: entry.row.id,
            sceneIndex: entry.index,
            fingerprint,
            settingsFingerprint: currentSettingsFp,
            width: dims.width,
            height: dims.height,
            resolutionLabel: `${dims.width}×${dims.height}`,
            fps: settings.fps,
            durationMs: localCached.durationMs,
            size: localCached.size,
            createdAt: Date.now(),
            cached: true,
          };
          return { record: rec, reused: true };
        }
      }

      // 3. Call server unified FFmpeg Stage 3 pipeline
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
          sceneId: entry.row.id,
          sceneIndex: entry.index,
          outputFilename,
          startMs: entry.row.startMs,
          endMs: entry.row.endMs,
          text: entry.row.text,
          fingerprint,
          settings,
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
        throw new Error(payload.error || `Gagal merender Adegan #${entry.index + 1}.`);
      }

      onUpdateSceneRenderCache(entry.row.id, payload.render);
      setServerVerifiedRenderIds((prev) => new Set(prev).add(payload.render!.renderId));

      const rec: ExportedMp4Record = {
        id: `exp_${recordMode}_${payload.render.renderId}_${Date.now()}`,
        renderId: payload.render.renderId,
        mode: recordMode,
        filename: outputFilename,
        streamUrl: payload.render.streamUrl,
        downloadUrl: payload.render.downloadUrl,
        sceneId: entry.row.id,
        sceneIndex: entry.index,
        fingerprint,
        settingsFingerprint: currentSettingsFp,
        width: dims.width,
        height: dims.height,
        resolutionLabel: `${dims.width}×${dims.height}`,
        fps: settings.fps,
        durationMs: payload.render.durationMs,
        size: payload.render.size,
        createdAt: Date.now(),
        cached: Boolean(payload.cached),
      };
      return { record: rec, reused: Boolean(payload.cached) };
    },
    [
      vo,
      settings,
      sceneRenders,
      currentSettingsFp,
      dims.width,
      dims.height,
      onSyncSceneMediaSlots,
      onUpdateSceneRenderCache,
    ]
  );

  // Mode 1: Render 1 Adegan
  const handleRenderSingle = async () => {
    if (!selectedSingleEntry || !vo) return;
    setErrorMsg(null);
    setSingleRendering(true);
    try {
      const { record, reused } = await renderOrReuseSingleScene(
        selectedSingleEntry,
        singlePreviewFilename,
        'single'
      );
      setSingleResult(record);
      upsertExportedRecord(record);
      onNotify(
        'success',
        reused
          ? `✓ ${record.filename} langsung siap dari Smart Cache render terverifikasi.`
          : `✓ ${record.filename} selesai dirender (H.264 Main · ${record.fps} fps) dan siap diunduh.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal merender 1 adegan.';
      setErrorMsg(msg);
    } finally {
      setSingleRendering(false);
    }
  };

  // Mode 2: Render Beberapa Adegan (Batch)
  const handleRenderBatch = async () => {
    if (!vo || selectedBatchEntries.length === 0) return;
    setErrorMsg(null);
    setBatchRunning(true);
    setBatchResults([]);
    batchCancelRef.current = false;

    const total = selectedBatchEntries.length;
    const completed: ExportedMp4Record[] = [];
    let reusedCount = 0;

    try {
      for (let i = 0; i < total; i++) {
        if (batchCancelRef.current) {
          onNotify('warning', `Render massal dibatalkan setelah ${completed.length} dari ${total} adegan.`);
          break;
        }
        const entry = selectedBatchEntries[i];
        const filename = buildBatchSceneExportFilename(
          bulkPrefix,
          customSceneNames[entry.row.id],
          entry.index
        );
        setBatchProgress({
          current: i + 1,
          total,
          label: `Merender Adegan ${i + 1} dari ${total} (#${entry.index + 1}: ${filename})...`,
          reusedCount,
        });

        const { record, reused } = await renderOrReuseSingleScene(entry, filename, 'batch');
        if (reused) reusedCount += 1;
        completed.push(record);
        setBatchResults([...completed]);
      }

      if (completed.length > 0) {
        const completedKeys = new Set(completed.map((c) => `${c.mode}:${c.renderId}`));
        const merged = [
          ...completed.slice().reverse(),
          ...exportedRecords.filter((r) => !completedKeys.has(`${r.mode}:${r.renderId}`)),
        ];
        onSaveExportedRecords(merged);
      }

      if (!batchCancelRef.current && completed.length === total) {
        onNotify(
          'success',
          `✓ Render massal selesai (${completed.length} file MP4${reusedCount > 0 ? `, ${reusedCount} dari Smart Cache` : ''}). Siap diunduh!`
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal saat render massal adegan.';
      setErrorMsg(msg);
      if (completed.length > 0) {
        const completedKeys = new Set(completed.map((c) => `${c.mode}:${c.renderId}`));
        const merged = [
          ...completed.slice().reverse(),
          ...exportedRecords.filter((r) => !completedKeys.has(`${r.mode}:${r.renderId}`)),
        ];
        onSaveExportedRecords(merged);
      }
    } finally {
      setBatchRunning(false);
      setBatchProgress(null);
    }
  };

  // Mode 2: Sequential Verified Download (~350ms gap)
  const handleDownloadBatchSequential = async () => {
    if (batchResults.length === 0) return;
    setErrorMsg(null);
    try {
      for (let i = 0; i < batchResults.length; i++) {
        const rec = batchResults[i];
        setBatchDownloadingSeq(`Mengunduh ${i + 1} dari ${batchResults.length}: ${rec.filename}...`);
        const url = `${rec.downloadUrl}?name=${encodeURIComponent(rec.filename)}`;
        await downloadVerifiedMp4(url, rec.filename);
        if (i < batchResults.length - 1) {
          await sleepMs(360);
        }
      }
      onNotify('success', `✓ ${batchResults.length} file MP4 terverifikasi selesai diunduh berurutan.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengunduh beberapa file MP4.';
      setErrorMsg(msg);
      onNotify('error', msg);
    } finally {
      setBatchDownloadingSeq(null);
    }
  };

  // Mode 2: Verified ZIP Download
  const handleDownloadBatchZip = async () => {
    if (batchResults.length === 0) return;
    setErrorMsg(null);
    setBatchDownloadingZip(true);
    try {
      const zipName = buildBatchZipFilename(bulkPrefix, batchResults.length);
      await downloadVerifiedZip(
        batchResults.map((r) => ({ renderId: r.renderId, filename: r.filename })),
        zipName
      );
      onNotify('success', `✓ Arsip ZIP terverifikasi diunduh: ${zipName}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membuat/mengunduh file ZIP.';
      setErrorMsg(msg);
      onNotify('error', msg);
    } finally {
      setBatchDownloadingZip(false);
    }
  };

  // Mode 3: Render Video Utuh (non-blocking background job + live polling + cancellation)
  const handleRenderFullVideo = async () => {
    if (!vo || timestamps.length === 0) return;
    setErrorMsg(null);
    setFullRendering(true);
    setFullResult(null);
    fullPollCancelRef.current = false;
    fullJobIdRef.current = null;

    setFullJob({
      jobId: '',
      status: 'queued',
      percent: 1,
      message: 'Memverifikasi aset VO & media seluruh adegan di server...',
      currentScene: 0,
      totalScenes: timestamps.length,
    });

    try {
      const allSlots = timestamps.flatMap((t) => sceneMediaMap[t.id] ?? []);
      const { voHash, syncedSlots } = await ensureSceneAssetsReadyOnServer(vo, allSlots);
      const syncedBySlotId = new Map(syncedSlots.map((s) => [s.slotId, s]));

      // Build updated slots map & sync back any refreshed serverFileIds
      const syncedSceneMap: Record<string, SceneMediaSlot[]> = {};
      for (const row of timestamps) {
        const orig = sceneMediaMap[row.id] ?? [];
        const next = orig.map((sl) => syncedBySlotId.get(sl.slotId) ?? sl);
        syncedSceneMap[row.id] = next;
        if (next.some((s, idx) => s.serverFileId !== orig[idx]?.serverFileId)) {
          onSyncSceneMediaSlots(row.id, next);
        }
      }

      if (fullPollCancelRef.current) {
        setFullRendering(false);
        setFullJob(null);
        return;
      }

      const fullFp = computeFullProjectRenderFingerprint(timestamps, syncedSceneMap, settings, voHash);
      const scenePayload = timestamps.map((row, idx) => {
        const slots = syncedSceneMap[row.id] ?? [];
        const scFp =
          slots.length > 0 ? computeSceneRenderFingerprint(row, slots, settings, voHash) : '';
        return {
          sceneId: row.id,
          sceneIndex: idx,
          startMs: row.startMs,
          endMs: row.endMs,
          text: row.text,
          fingerprint: scFp,
          slots: slots
            .filter((s) => Boolean(s.serverFileId))
            .map((s) => ({
              serverFileId: s.serverFileId!,
              kind: s.kind,
              fit: s.fit,
              durationMs: s.durationMs,
              motion: s.motion,
            })),
        };
      });

      const initialJob = await startFullVideoExportJob({
        voHash,
        fingerprint: fullFp,
        outputFilename: fullPreviewFilename,
        settings,
        scenes: scenePayload,
      });

      fullJobIdRef.current = initialJob.jobId;
      setFullJob(initialJob);

      let latestJob = initialJob;
      while (
        !fullPollCancelRef.current &&
        latestJob.status !== 'completed' &&
        latestJob.status !== 'cancelled' &&
        latestJob.status !== 'error'
      ) {
        await sleepMs(750);
        if (fullPollCancelRef.current) break;
        latestJob = await pollFullVideoExportJob(initialJob.jobId);
        setFullJob(latestJob);
      }

      if (latestJob.status === 'completed' && latestJob.result) {
        const res = latestJob.result;
        const rec: ExportedMp4Record = {
          id: `exp_full_${res.renderId}_${Date.now()}`,
          renderId: res.renderId,
          mode: 'full',
          filename: fullPreviewFilename,
          streamUrl: res.streamUrl,
          downloadUrl: res.downloadUrl,
          sceneIds: timestamps.map((t) => t.id),
          fingerprint: fullFp,
          settingsFingerprint: currentSettingsFp,
          width: dims.width,
          height: dims.height,
          resolutionLabel: `${dims.width}×${dims.height}`,
          fps: settings.fps,
          durationMs: res.durationMs,
          size: res.size,
          createdAt: Date.now(),
        };
        setFullResult(rec);
        upsertExportedRecord(rec);
        onNotify('success', `✓ Video utuh "${rec.filename}" selesai dirender & siap diunduh!`);
      } else if (latestJob.status === 'cancelled') {
        onNotify('warning', 'Render video utuh dibatalkan.');
      } else if (latestJob.status === 'error') {
        throw new Error(latestJob.error || 'Gagal merender video utuh.');
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal merender video utuh.';
      setErrorMsg(msg);
      onNotify('error', msg);
    } finally {
      setFullRendering(false);
    }
  };

  const handleCancelFullVideo = async () => {
    fullPollCancelRef.current = true;
    if (fullJobIdRef.current) {
      await cancelFullVideoExportJob(fullJobIdRef.current);
    }
    setFullJob((prev) =>
      prev ? { ...prev, status: 'cancelled', message: 'Render dibatalkan oleh pengguna.' } : null
    );
    setFullRendering(false);
  };

  // Verified single MP4 download
  const handleDownloadRecord = async (record: ExportedMp4Record) => {
    setErrorMsg(null);
    setDownloadingId(record.id);
    try {
      const url = `${record.downloadUrl}?name=${encodeURIComponent(record.filename)}`;
      await downloadVerifiedMp4(url, record.filename);
      onNotify('success', `✓ Unduhan MP4 terverifikasi dimulai: ${record.filename}`);
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : `Gagal mengunduh "${record.filename}". Silakan render ulang.`;
      setErrorMsg(msg);
      onNotify('error', msg);
    } finally {
      setDownloadingId(null);
    }
  };

  // Verified MP4 modal playback
  const handleOpenMp4Player = async (record: ExportedMp4Record) => {
    if (playerBlobUrl) {
      URL.revokeObjectURL(playerBlobUrl);
      setPlayerBlobUrl(null);
    }
    setPlayerRecord(record);
    setPlayerLoading(true);
    setPlayerError(null);
    try {
      const blob = await fetchVerifiedMp4Blob(record.downloadUrl, `GET ${record.downloadUrl}`);
      const objUrl = URL.createObjectURL(blob);
      setPlayerBlobUrl(objUrl);
    } catch (err) {
      setPlayerError(
        err instanceof Error
          ? err.message
          : 'Gagal memuat file MP4 dari server. Silakan render ulang.'
      );
    } finally {
      setPlayerLoading(false);
    }
  };

  const handleCloseMp4Player = () => {
    if (playerBlobUrl) {
      URL.revokeObjectURL(playerBlobUrl);
      setPlayerBlobUrl(null);
    }
    setPlayerRecord(null);
    setPlayerError(null);
  };

  // Delete single exported MP4 record (with confirmation)
  const handleRequestDeleteRecord = (record: ExportedMp4Record) => {
    onRequestConfirm({
      title: 'Hapus Hasil Ekspor MP4?',
      message: `File "${record.filename}" (${formatFileSizeBytes(record.size)}) akan dihapus dari daftar ekspor dan penyimpanan server. Lanjutkan?`,
      confirmLabel: 'Hapus MP4',
      tone: 'danger',
      onConfirm: async () => {
        try {
          await deleteServerRenderedFile(record.renderId);
        } catch {
          // Proceed clearing UI list even if file was already gone
        }
        onSaveExportedRecords(exportedRecords.filter((r) => r.id !== record.id));
        if (singleResult?.id === record.id) setSingleResult(null);
        if (fullResult?.id === record.id) setFullResult(null);
        setBatchResults((prev) => prev.filter((r) => r.id !== record.id));
        onNotify('info', `File "${record.filename}" dihapus dari daftar hasil ekspor.`);
      },
    });
  };

  // Reset Ekspor (confirmation -> reset mode, checkboxes, prefix/custom inputs, browser & server exports)
  const handleRequestResetExport = () => {
    onRequestConfirm({
      title: 'Reset Ekspor Video?',
      message:
        'Mode ekspor akan dikembalikan ke default, checklist adegan & input prefix/nama file kustom dikosongkan, serta seluruh hasil MP4 tersimpan di browser dan server akan dibersihkan. Audio VO, timestamp, media adegan, dan Pengaturan Video tetap aman.',
      confirmLabel: 'Ya, Reset Ekspor',
      tone: 'danger',
      onConfirm: async () => {
        setResettingExport(true);
        try {
          batchCancelRef.current = true;
          fullPollCancelRef.current = true;
          if (fullJobIdRef.current) {
            await cancelFullVideoExportJob(fullJobIdRef.current);
          }
          await resetServerExports();
          setMode('single');
          setSingleCustomName('');
          setFullCustomName('');
          setSelectedBatchIds(new Set());
          setSingleResult(null);
          setBatchResults([]);
          setFullResult(null);
          setFullJob(null);
          setErrorMsg(null);
          onChangeBulkPrefix('');
          onSaveExportedRecords([]);
          onClearAllSceneRenderCaches();
          setServerVerifiedRenderIds(new Set());
          onNotify('success', '✓ Sesi ekspor & hasil MP4 berhasil direset bersih.');
        } catch (err) {
          onNotify(
            'error',
            err instanceof Error ? err.message : 'Gagal mereset ekspor di server.'
          );
        } finally {
          setResettingExport(false);
        }
      },
    });
  };

  // Detect whether an ExportedMp4Record is outdated compared to current VideoSettings / content
  const isRecordStale = useCallback(
    (rec: ExportedMp4Record): boolean => {
      if (rec.settingsFingerprint !== currentSettingsFp) return true;
      if (rec.mode === 'full') {
        return Boolean(fullProjectFingerprint && rec.fingerprint !== fullProjectFingerprint);
      }
      if (rec.sceneId) {
        const curFp = sceneFingerprintMap.get(rec.sceneId);
        return !curFp || curFp !== rec.fingerprint;
      }
      return false;
    },
    [currentSettingsFp, fullProjectFingerprint, sceneFingerprintMap]
  );

  const anyBusy = singleRendering || batchRunning || fullRendering || resettingExport;
  const projectBaseName = (vo?.filename || 'sultan_project').replace(/\.[^.]+$/, '');

  return (
    <div className="space-y-4">
      {/* ==================== HEADER RINGKASAN PENGATURAN VIDEO AKTIF ==================== */}
      <section className="rounded-lg border border-[#DADDE1] bg-white p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#050505]">Langkah 4: Ekspor Video</h2>
            <p className="mt-0.5 text-xs text-[#65676B]">
              Render 1 adegan, beberapa adegan secara massal, atau gabungkan semua adegan utuh
              sesuai Pengaturan Video aktif.
            </p>
          </div>

          <button
            type="button"
            disabled={anyBusy}
            onClick={handleRequestResetExport}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] px-3.5 py-2 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] disabled:opacity-45 whitespace-nowrap"
          >
            {resettingExport ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <RotateCcw className="h-3.5 w-3.5" />
            )}
            <span>Reset Ekspor</span>
          </button>
        </div>

        {/* Active Video Settings Summary Grid */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#65676B]">Dimensi & Rasio</div>
            <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
              {resLabel}
            </div>
            <div className="mt-0.5 text-[11px] text-[#65676B]">
              H.264 Main · yuv420p · +faststart
            </div>
          </div>

          <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#65676B]">Frame Rate & Mode Skala</div>
            <div className="mt-0.5 text-xs font-bold text-[#050505]">
              <span className="font-mono tabular-nums">{settings.fps} FPS</span> (CFR) ·{' '}
              {settings.scaleMode === 'fit' ? 'Muat Utuh (Fit)' : 'Isi Layar (Fill)'}
            </div>
            <div className="mt-0.5 text-[11px] text-[#65676B]">
              {settings.scaleMode === 'fit'
                ? `${BG_LABELS[settings.backgroundType]} · Skala ${settings.fitScalePercent}%`
                : `Fokus ${settings.focusPosition === 'left' ? 'Kiri' : settings.focusPosition === 'right' ? 'Kanan' : 'Tengah'}`}
            </div>
          </div>

          <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#65676B]">Audio VO & Klip</div>
            <div className="mt-0.5 flex items-center gap-1.5 text-xs font-bold text-[#050505]">
              {settings.muteClipAudioWhenVoActive ? (
                <VolumeX className="h-3.5 w-3.5 text-[#1877F2]" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-[#16A34A]" />
              )}
              <span>
                {vo ? `VO Aktif (${formatMs(vo.durationMs)})` : 'VO Belum Ada'}
              </span>
            </div>
            <div className="mt-0.5 text-[11px] text-[#65676B]">
              {settings.muteClipAudioWhenVoActive
                ? 'Audio klip dibisukan · VO Unity Gain'
                : 'Audio klip aktif + VO Unity Gain'}
            </div>
          </div>

          <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2.5">
            <div className="text-[11px] font-medium text-[#65676B]">Kesiapan Adegan</div>
            <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
              {readyScenes.length} dari {timestamps.length} adegan terisi
            </div>
            <div className="mt-0.5 text-[11px] text-[#65676B]">
              {missingScenes.length === 0
                ? 'Semua adegan siap ekspor'
                : `${missingScenes.length} adegan belum ada media`}
            </div>
          </div>
        </div>
      </section>

      {/* ==================== PREFIX & PRATINJAU NAMA FILE REAL-TIME ==================== */}
      <section className="rounded-lg border border-[#DADDE1] bg-white p-5">
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start">
          <div className="lg:col-span-5">
            <label
              htmlFor="stage4-prefix-input"
              className="block text-xs font-bold text-[#050505]"
            >
              Prefix Nama File (Berlaku untuk Semua Mode)
            </label>
            <input
              id="stage4-prefix-input"
              type="text"
              value={bulkPrefix}
              disabled={anyBusy}
              onChange={(e) => onChangeBulkPrefix(e.target.value)}
              placeholder="Contoh: Konten_Produk_01"
              className="mt-1.5 w-full rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-xs text-[#050505] placeholder:text-[#8A8D91] focus:border-[#1877F2] focus:outline-none disabled:bg-[#F0F2F5]"
            />
            <p className="mt-1 text-[11px] text-[#65676B]">
              Kosongkan untuk format bawaan. Nama file kustom per adegan dari Langkah 2 tetap
              dihormati pada mode Batch.
            </p>
          </div>

          <div className="lg:col-span-7">
            <div className="rounded-md border border-[#BFD7F5] bg-[#F5F9FF] p-3">
              <div className="text-[11px] font-bold uppercase tracking-wide text-[#1877F2]">
                Pratinjau Nama File Real-Time (
                {mode === 'single'
                  ? 'Mode 1: Satu Adegan'
                  : mode === 'batch'
                    ? 'Mode 2: Beberapa Adegan'
                    : 'Mode 3: Video Utuh'}
                )
              </div>

              {mode === 'single' && (
                <div className="mt-1.5 font-mono text-xs font-bold text-[#050505] break-all">
                  {singlePreviewFilename}
                </div>
              )}

              {mode === 'batch' && (
                <div className="mt-1.5 space-y-1">
                  {selectedBatchEntries.length === 0 ? (
                    <div className="text-xs text-[#65676B]">
                      Belum ada adegan terpilih pada daftar checkbox di bawah.
                    </div>
                  ) : (
                    <>
                      <div className="flex flex-wrap gap-1.5">
                        {selectedBatchEntries.slice(0, 4).map((entry) => (
                          <span
                            key={entry.row.id}
                            className="rounded border border-[#BFD7F5] bg-white px-2 py-0.5 font-mono text-[11px] font-semibold text-[#050505]"
                          >
                            {buildBatchSceneExportFilename(
                              bulkPrefix,
                              customSceneNames[entry.row.id],
                              entry.index
                            )}
                          </span>
                        ))}
                        {selectedBatchEntries.length > 4 && (
                          <span className="rounded border border-[#DADDE1] bg-white px-2 py-0.5 text-[11px] font-semibold text-[#65676B]">
                            +{selectedBatchEntries.length - 4} file lainnya
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-[#65676B]">
                        Nama arsip ZIP:{' '}
                        <span className="font-mono font-semibold text-[#050505]">
                          {batchZipPreviewFilename}
                        </span>
                      </div>
                    </>
                  )}
                </div>
              )}

              {mode === 'full' && (
                <div className="mt-1.5 font-mono text-xs font-bold text-[#050505] break-all">
                  {fullPreviewFilename}
                </div>
              )}
            </div>
          </div>
        </div>
      </section>

      {/* ==================== 3 MODE EKSPOR VIDEO ==================== */}
      <section className="rounded-lg border border-[#DADDE1] bg-white overflow-hidden">
        {/* Segmented Mode Bar */}
        <div className="grid grid-cols-1 border-b border-[#DADDE1] bg-[#F7F8FA] sm:grid-cols-3">
          <button
            type="button"
            disabled={anyBusy}
            onClick={() => {
              setMode('single');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-2 border-b-2 px-4 py-3 text-xs font-bold transition-colors disabled:opacity-50 ${
              mode === 'single'
                ? 'border-[#1877F2] bg-white text-[#1877F2]'
                : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5] hover:text-[#050505]'
            }`}
          >
            <Video className="h-4 w-4 shrink-0" />
            <span>1. Satu Adegan</span>
          </button>

          <button
            type="button"
            disabled={anyBusy}
            onClick={() => {
              setMode('batch');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-2 border-b-2 px-4 py-3 text-xs font-bold transition-colors disabled:opacity-50 ${
              mode === 'batch'
                ? 'border-[#1877F2] bg-white text-[#1877F2]'
                : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5] hover:text-[#050505]'
            }`}
          >
            <Layers className="h-4 w-4 shrink-0" />
            <span>2. Beberapa Adegan (Batch)</span>
          </button>

          <button
            type="button"
            disabled={anyBusy}
            onClick={() => {
              setMode('full');
              setErrorMsg(null);
            }}
            className={`flex items-center justify-center gap-2 border-b-2 px-4 py-3 text-xs font-bold transition-colors disabled:opacity-50 ${
              mode === 'full'
                ? 'border-[#1877F2] bg-white text-[#1877F2]'
                : 'border-transparent text-[#65676B] hover:bg-[#F0F2F5] hover:text-[#050505]'
            }`}
          >
            <Film className="h-4 w-4 shrink-0" />
            <span>3. Semua Adegan Secara Utuh</span>
          </button>
        </div>

        <div className="p-5">
          {errorMsg && (
            <div className="mb-4 flex items-start justify-between gap-2 rounded-md border border-[#FCA5A5] bg-[#FEE2E2] px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              <span>{errorMsg}</span>
              <button
                type="button"
                onClick={() => setErrorMsg(null)}
                className="shrink-0 text-[#DC2626] hover:opacity-70"
                aria-label="Tutup pesan error"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {/* ---------- MODE 1: SATU ADEGAN ---------- */}
          {mode === 'single' && (
            <div className="space-y-4">
              {readyScenes.length === 0 ? (
                <div className="rounded-md border border-[#FCD34D] bg-[#FFFBEB] p-4 text-xs text-[#92400E]">
                  Belum ada adegan yang memiliki media. Silakan tambahkan media di Langkah 2
                  terlebih dahulu.
                </div>
              ) : (
                <>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                    <div>
                      <label
                        htmlFor="single-scene-select"
                        className="block text-xs font-bold text-[#050505]"
                      >
                        Pilih Adegan Siap Render ({readyScenes.length} tersedia)
                      </label>
                      <select
                        id="single-scene-select"
                        value={selectedSingleSceneId}
                        disabled={anyBusy}
                        onChange={(e) => {
                          setSelectedSingleSceneId(e.target.value);
                          setSingleResult(null);
                        }}
                        className="mt-1.5 w-full rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-xs text-[#050505] focus:border-[#1877F2] focus:outline-none disabled:bg-[#F0F2F5]"
                      >
                        {readyScenes.map(({ row, index, slots }) => {
                          const cached = isSceneSmartCached(row.id);
                          const snippet = row.text.trim().slice(0, 48);
                          return (
                            <option key={row.id} value={row.id}>
                              {`#${String(index + 1).padStart(2, '0')} (${formatMs(row.startMs)}–${formatMs(row.endMs)}) · ${slots.length} media${cached ? ' · ✓ Cache' : ''} — ${snippet}${row.text.length > 48 ? '…' : ''}`}
                            </option>
                          );
                        })}
                      </select>

                      {selectedSingleEntry && isSceneSmartCached(selectedSingleEntry.row.id) && (
                        <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] font-semibold text-[#16A34A]">
                          <Zap className="h-3.5 w-3.5" />
                          <span>
                            Smart Cache tersedia dari Langkah 2 (pengaturan identik — instan tanpa
                            render ulang).
                          </span>
                        </div>
                      )}
                    </div>

                    <div>
                      <label
                        htmlFor="single-custom-name"
                        className="block text-xs font-bold text-[#050505]"
                      >
                        Nama File Kustom (Opsional)
                      </label>
                      <input
                        id="single-custom-name"
                        type="text"
                        value={singleCustomName}
                        disabled={anyBusy}
                        onChange={(e) => setSingleCustomName(e.target.value)}
                        placeholder={
                          selectedSingleEntry
                            ? buildSingleSceneExportFilename(
                                bulkPrefix,
                                '',
                                customSceneNames[selectedSingleEntry.row.id],
                                selectedSingleEntry.index
                              ).replace(/\.mp4$/i, '')
                            : 'Adegan_01'
                        }
                        className="mt-1.5 w-full rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-xs text-[#050505] placeholder:text-[#8A8D91] focus:border-[#1877F2] focus:outline-none disabled:bg-[#F0F2F5]"
                      />
                      <p className="mt-1 text-[11px] text-[#65676B]">
                        Kosongkan untuk mengikuti Prefix atau nama kustom adegan dari Langkah 2.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2.5">
                    <button
                      type="button"
                      disabled={!vo || !selectedSingleEntry || anyBusy}
                      onClick={() => void handleRenderSingle()}
                      className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
                    >
                      {singleRendering ? (
                        <Loader2 className="h-4 w-4 animate-spin" />
                      ) : (
                        <Film className="h-4 w-4" />
                      )}
                      <span>{singleRendering ? 'Merender 1 Adegan...' : 'Render 1 Adegan'}</span>
                    </button>
                  </div>

                  {/* Mode 1 Explicit Download Result Card */}
                  {singleResult && (
                    <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-4">
                      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 text-xs font-bold text-[#166534]">
                            <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A]" />
                            <span>Siap Diunduh (1 Adegan)</span>
                            {singleResult.cached && (
                              <span className="rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-bold text-[#15803D]">
                                Smart Cache
                              </span>
                            )}
                          </div>
                          <div className="mt-1 truncate font-mono text-xs font-bold text-[#050505]">
                            {singleResult.filename}
                          </div>
                          <div className="mt-0.5 font-mono text-[11px] text-[#166534] tabular-nums">
                            {singleResult.resolutionLabel} · {singleResult.fps} fps ·{' '}
                            {formatMs(singleResult.durationMs)} ·{' '}
                            {formatFileSizeBytes(singleResult.size)}
                          </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => void handleOpenMp4Player(singleResult)}
                            className="inline-flex items-center gap-1.5 rounded-md border border-[#DADDE1] bg-white px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#F0F2F5] whitespace-nowrap"
                          >
                            <Play className="h-3.5 w-3.5 text-[#1877F2]" />
                            <span>Putar MP4</span>
                          </button>

                          <button
                            type="button"
                            disabled={downloadingId === singleResult.id}
                            onClick={() => void handleDownloadRecord(singleResult)}
                            className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-4 py-2 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-50 whitespace-nowrap"
                          >
                            {downloadingId === singleResult.id ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                              <Download className="h-3.5 w-3.5" />
                            )}
                            <span>Unduh 1 Adegan</span>
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* ---------- MODE 2: BEBERAPA ADEGAN (BATCH) ---------- */}
          {mode === 'batch' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-xs font-bold text-[#050505]">
                  Pilih Adegan untuk Render Massal ({selectedBatchEntries.length} dipilih dari{' '}
                  {readyScenes.length} siap)
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={anyBusy || readyScenes.length === 0}
                    onClick={() => setSelectedBatchIds(new Set(readyScenes.map((s) => s.row.id)))}
                    className="inline-flex items-center gap-1 rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 py-1.5 text-xs font-bold text-[#1877F2] hover:bg-[#DBEAFE] disabled:opacity-45"
                  >
                    <CheckSquare className="h-3.5 w-3.5" />
                    <span>Pilih Semua Siap</span>
                  </button>
                  <button
                    type="button"
                    disabled={anyBusy || selectedBatchIds.size === 0}
                    onClick={() => setSelectedBatchIds(new Set())}
                    className="inline-flex items-center gap-1 rounded border border-[#DADDE1] bg-[#E4E6EB] px-2.5 py-1.5 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-45"
                  >
                    <Square className="h-3.5 w-3.5" />
                    <span>Kosongkan</span>
                  </button>
                </div>
              </div>

              {/* Scrollable Scene Checklist */}
              <div className="max-h-72 overflow-y-auto rounded-md border border-[#DADDE1] divide-y divide-[#DADDE1]">
                {timestamps.map((row, idx) => {
                  const slots = sceneMediaMap[row.id] ?? [];
                  const hasMedia = slots.length > 0;
                  const checked = selectedBatchIds.has(row.id);
                  const cached = hasMedia ? isSceneSmartCached(row.id) : null;
                  const resolvedName = buildBatchSceneExportFilename(
                    bulkPrefix,
                    customSceneNames[row.id],
                    idx
                  );

                  return (
                    <label
                      key={row.id}
                      className={`flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs ${
                        hasMedia
                          ? 'cursor-pointer hover:bg-[#F7F8FA]'
                          : 'cursor-not-allowed bg-[#F7F8FA] opacity-60'
                      }`}
                    >
                      <div className="flex min-w-0 items-center gap-2.5">
                        <input
                          type="checkbox"
                          disabled={!hasMedia || anyBusy}
                          checked={checked}
                          onChange={(e) => {
                            const next = new Set(selectedBatchIds);
                            if (e.target.checked) next.add(row.id);
                            else next.delete(row.id);
                            setSelectedBatchIds(next);
                          }}
                          className="h-4 w-4 rounded border-[#DADDE1] accent-[#1877F2]"
                        />
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono font-bold text-[#050505] tabular-nums">
                              #{String(idx + 1).padStart(2, '0')}
                            </span>
                            <span className="font-mono text-[11px] text-[#65676B] tabular-nums">
                              {formatMs(row.startMs)}–{formatMs(row.endMs)}
                            </span>
                            {hasMedia ? (
                              <span className="rounded bg-[#E7F3FF] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[#1877F2]">
                                {resolvedName}
                              </span>
                            ) : (
                              <span className="rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-bold text-[#B45309]">
                                Belum ada media
                              </span>
                            )}
                            {cached && (
                              <span className="inline-flex items-center gap-0.5 rounded bg-[#DCFCE7] px-1.5 py-0.5 text-[10px] font-bold text-[#15803D]">
                                <Check className="h-3 w-3" />
                                Cache Siap
                              </span>
                            )}
                          </div>
                          <div className="mt-0.5 truncate text-[11px] text-[#65676B]">
                            {row.text}
                          </div>
                        </div>
                      </div>

                      <div className="shrink-0 font-mono text-[11px] text-[#65676B] tabular-nums">
                        {slots.length} media
                      </div>
                    </label>
                  );
                })}
              </div>

              {/* Action Buttons + Cancel */}
              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!vo || selectedBatchEntries.length === 0 || anyBusy}
                  onClick={() => void handleRenderBatch()}
                  className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
                >
                  {batchRunning ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Layers className="h-4 w-4" />
                  )}
                  <span>
                    {batchRunning
                      ? 'Sedang Merender Massal...'
                      : `Render Beberapa Adegan (${selectedBatchEntries.length})`}
                  </span>
                </button>

                {batchRunning && (
                  <button
                    type="button"
                    onClick={() => {
                      batchCancelRef.current = true;
                    }}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#FCA5A5] bg-[#FEE2E2] px-4 py-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] whitespace-nowrap"
                  >
                    <X className="h-4 w-4" />
                    <span>Batalkan</span>
                  </button>
                )}
              </div>

              {/* Real-Time Batch Progress Bar */}
              {batchRunning && batchProgress && (
                <div className="rounded-md border border-[#BFD7F5] bg-[#F5F9FF] p-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#1877F2]">
                    <span className="truncate">{batchProgress.label}</span>
                    <span className="font-mono tabular-nums shrink-0">
                      {Math.round((batchProgress.current / Math.max(1, batchProgress.total)) * 100)}
                      %
                    </span>
                  </div>
                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#DBEAFE]">
                    <div
                      className="h-full bg-[#1877F2] transition-all duration-200"
                      style={{
                        width: `${Math.round(
                          (batchProgress.current / Math.max(1, batchProgress.total)) * 100
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Mode 2 Explicit Batch Download Result Card */}
              {!batchRunning && batchResults.length > 0 && (
                <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-4 space-y-3">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div>
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#166534]">
                        <CheckCircle2 className="h-4 w-4 text-[#16A34A]" />
                        <span>
                          Render Massal Selesai — {batchResults.length} File MP4 Siap Diunduh
                        </span>
                      </div>
                      <p className="mt-0.5 text-[11px] text-[#166534]">
                        Total ukuran:{' '}
                        <span className="font-mono font-bold tabular-nums">
                          {formatFileSizeBytes(batchResults.reduce((sum, r) => sum + r.size, 0))}
                        </span>
                        {batchDownloadingSeq && ` · ${batchDownloadingSeq}`}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={Boolean(batchDownloadingSeq) || batchDownloadingZip}
                        onClick={() => void handleDownloadBatchSequential()}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-4 py-2 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-50 whitespace-nowrap"
                      >
                        {batchDownloadingSeq ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>Unduh Beberapa Adegan ({batchResults.length} File)</span>
                      </button>

                      <button
                        type="button"
                        disabled={Boolean(batchDownloadingSeq) || batchDownloadingZip}
                        onClick={() => void handleDownloadBatchZip()}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-4 py-2 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-50 whitespace-nowrap"
                      >
                        {batchDownloadingZip ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Archive className="h-3.5 w-3.5" />
                        )}
                        <span>
                          {batchDownloadingZip ? 'Mengemas ZIP...' : 'Unduh Semua sebagai ZIP'}
                        </span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* ---------- MODE 3: SEMUA ADEGAN SECARA UTUH ---------- */}
          {mode === 'full' && (
            <div className="space-y-4">
              {missingScenes.length > 0 && (
                <div className="flex flex-col gap-2.5 rounded-md border border-[#F59E0B] bg-[#FFFBEB] p-3.5 sm:flex-row sm:items-center sm:justify-between">
                  <div className="flex items-start gap-2 text-xs text-[#92400E]">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#D97706]" />
                    <div>
                      <div className="font-bold">
                        Perhatian: {missingScenes.length} dari {timestamps.length} adegan belum
                        memiliki media!
                      </div>
                      <p className="mt-0.5 text-[11px] leading-relaxed">
                        Adegan tanpa media (
                        {missingScenes
                          .slice(0, 6)
                          .map((m) => `#${m.index + 1}`)
                          .join(', ')}
                        {missingScenes.length > 6 ? ', ...' : ''}) akan diisi kanvas latar polos
                        agar audio VO tetap tersambung utuh. Anda dapat melengkapinya dulu di
                        Langkah 2 atau tetap lanjut render.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={onGoToStep2}
                    className="shrink-0 rounded-md border border-[#D97706] bg-white px-3 py-1.5 text-xs font-bold text-[#B45309] hover:bg-[#FEF3C7] whitespace-nowrap"
                  >
                    Lengkapi di Langkah 2
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
                <div>
                  <label
                    htmlFor="full-custom-name"
                    className="block text-xs font-bold text-[#050505]"
                  >
                    Nama File Video Utuh Kustom (Opsional)
                  </label>
                  <input
                    id="full-custom-name"
                    type="text"
                    value={fullCustomName}
                    disabled={anyBusy}
                    onChange={(e) => setFullCustomName(e.target.value)}
                    placeholder={buildFullVideoExportFilename(
                      bulkPrefix,
                      '',
                      vo?.filename
                    ).replace(/\.mp4$/i, '')}
                    className="mt-1.5 w-full rounded-md border border-[#DADDE1] bg-white px-3 py-2 text-xs text-[#050505] placeholder:text-[#8A8D91] focus:border-[#1877F2] focus:outline-none disabled:bg-[#F0F2F5]"
                  />
                  <p className="mt-1 text-[11px] text-[#65676B]">
                    Default otomatis mengikuti{' '}
                    <span className="font-mono font-semibold text-[#050505]">
                      {buildFullVideoExportFilename(bulkPrefix, '', vo?.filename)}
                    </span>
                    .
                  </p>
                </div>

                <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3 text-xs text-[#4B5563]">
                  <div className="font-bold text-[#050505]">Pipeline Anti-Timeout & Sinkron VO</div>
                  <p className="mt-1 text-[11px] leading-relaxed">
                    Berjalan di latar belakang server (aman untuk video panjang/4K), otomatis
                    memakai ulang Smart Cache per adegan, lalu menyambungkan audio VO dari{' '}
                    <span className="font-mono font-semibold">00:00.000</span> hingga selesai tanpa
                    putus PTS/DTS.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={!vo || timestamps.length === 0 || anyBusy}
                  onClick={() => void handleRenderFullVideo()}
                  className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2.5 text-sm font-bold text-white hover:bg-[#166FE5] disabled:opacity-45 whitespace-nowrap"
                >
                  {fullRendering ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Film className="h-4 w-4" />
                  )}
                  <span>{fullRendering ? 'Merender Video Utuh...' : 'Render Video Utuh'}</span>
                </button>

                {fullRendering && (
                  <button
                    type="button"
                    onClick={() => void handleCancelFullVideo()}
                    className="inline-flex items-center gap-1.5 rounded-md border border-[#FCA5A5] bg-[#FEE2E2] px-4 py-2.5 text-xs font-bold text-[#DC2626] hover:bg-[#FECACA] whitespace-nowrap"
                  >
                    <X className="h-4 w-4" />
                    <span>Batalkan</span>
                  </button>
                )}
              </div>

              {/* Background Job Progress Bar */}
              {fullRendering && fullJob && (
                <div className="rounded-md border border-[#BFD7F5] bg-[#F5F9FF] p-3.5">
                  <div className="flex items-center justify-between gap-2 text-xs font-bold text-[#1877F2]">
                    <span className="truncate">{fullJob.message}</span>
                    <span className="font-mono tabular-nums shrink-0">{fullJob.percent}%</span>
                  </div>
                  <div className="mt-2 h-2.5 w-full overflow-hidden rounded-full bg-[#DBEAFE]">
                    <div
                      className="h-full bg-[#1877F2] transition-all duration-300"
                      style={{ width: `${Math.max(3, Math.min(100, fullJob.percent))}%` }}
                    />
                  </div>
                </div>
              )}

              {/* Mode 3 Explicit Full Video Download Result Card */}
              {!fullRendering && fullResult && (
                <div className="rounded-md border border-[#86EFAC] bg-[#F0FDF4] p-4">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-xs font-bold text-[#166534]">
                        <CheckCircle2 className="h-4 w-4 shrink-0 text-[#16A34A]" />
                        <span>Video Utuh Siap Diunduh ({timestamps.length} Adegan)</span>
                      </div>
                      <div className="mt-1 truncate font-mono text-xs font-bold text-[#050505]">
                        {fullResult.filename}
                      </div>
                      <div className="mt-0.5 font-mono text-[11px] text-[#166534] tabular-nums">
                        {fullResult.resolutionLabel} · {fullResult.fps} fps ·{' '}
                        {formatMs(fullResult.durationMs)} · {formatFileSizeBytes(fullResult.size)}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleOpenMp4Player(fullResult)}
                        className="inline-flex items-center gap-1.5 rounded-md border border-[#DADDE1] bg-white px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#F0F2F5] whitespace-nowrap"
                      >
                        <Play className="h-3.5 w-3.5 text-[#1877F2]" />
                        <span>Putar MP4</span>
                      </button>

                      <button
                        type="button"
                        disabled={downloadingId === fullResult.id}
                        onClick={() => void handleDownloadRecord(fullResult)}
                        className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-4 py-2 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-50 whitespace-nowrap"
                      >
                        {downloadingId === fullResult.id ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <Download className="h-3.5 w-3.5" />
                        )}
                        <span>Unduh Video Utuh</span>
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </section>

      {/* ==================== DAFTAR HASIL MP4 TERSIMPAN ==================== */}
      <section className="rounded-lg border border-[#DADDE1] bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#050505]">
              Hasil MP4 Tersimpan ({exportedRecords.length})
            </h3>
            <p className="mt-0.5 text-xs text-[#65676B]">
              Semua file MP4 hasil ekspor diverifikasi header MP4 (`ftyp`) sebelum diunduh agar 100%
              dapat diputar di Media Player laptop.
            </p>
          </div>

          {/* Quick Data Exports (CSV / SRT) */}
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              disabled={timestamps.length === 0}
              onClick={() =>
                triggerFileDownload(
                  exportTimestampsToCsv(timestamps),
                  `${projectBaseName}_timestamps.csv`,
                  'text/csv;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-2.5 py-1.5 text-[11px] font-bold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-45 whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5 text-[#16A34A]" />
              <span>CSV</span>
            </button>
            <button
              type="button"
              disabled={timestamps.length === 0}
              onClick={() =>
                triggerFileDownload(
                  exportTimestampsToSrt(timestamps),
                  `${projectBaseName}_subtitles.srt`,
                  'text/plain;charset=utf-8'
                )
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-2.5 py-1.5 text-[11px] font-bold text-[#050505] hover:bg-[#E4E6EB] disabled:opacity-45 whitespace-nowrap"
            >
              <FileText className="h-3.5 w-3.5 text-[#1877F2]" />
              <span>SRT</span>
            </button>
          </div>
        </div>

        {exportedRecords.length === 0 ? (
          <div className="mt-4 rounded-md border border-dashed border-[#DADDE1] bg-[#F7F8FA] px-4 py-7 text-center text-xs text-[#65676B]">
            Belum ada file MP4 yang diekspor pada sesi ini. Pilih salah satu mode di atas lalu klik
            tombol render untuk membuat file MP4.
          </div>
        ) : (
          <div className="mt-4 divide-y divide-[#DADDE1] rounded-md border border-[#DADDE1]">
            {exportedRecords.map((rec) => {
              const stale = isRecordStale(rec);
              const isDl = downloadingId === rec.id;
              return (
                <div
                  key={rec.id}
                  className="flex flex-col gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between hover:bg-[#F7F8FA]"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="truncate font-mono text-xs font-bold text-[#050505]">
                        {rec.filename}
                      </span>
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                          rec.mode === 'full'
                            ? 'bg-[#E7F3FF] text-[#1877F2]'
                            : rec.mode === 'batch'
                              ? 'bg-[#EEF2FF] text-[#4338CA]'
                              : 'bg-[#F0F2F5] text-[#050505]'
                        }`}
                      >
                        {MODE_LABELS[rec.mode]}
                      </span>
                      {stale && (
                        <span className="inline-flex items-center gap-1 rounded bg-[#FEF3C7] px-1.5 py-0.5 text-[10px] font-bold text-[#B45309]">
                          <AlertTriangle className="h-3 w-3" />
                          Perlu Render Ulang
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-[#65676B] tabular-nums">
                      <span>{rec.resolutionLabel}</span>
                      <span>·</span>
                      <span>{rec.fps} fps</span>
                      <span>·</span>
                      <span>{formatMs(rec.durationMs)}</span>
                      <span>·</span>
                      <span>{formatFileSizeBytes(rec.size)}</span>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => void handleOpenMp4Player(rec)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#DADDE1] bg-white px-3 py-1.5 text-xs font-bold text-[#050505] hover:bg-[#E4E6EB] whitespace-nowrap"
                    >
                      <Play className="h-3.5 w-3.5 text-[#1877F2]" />
                      <span>Putar MP4</span>
                    </button>

                    <button
                      type="button"
                      disabled={isDl}
                      onClick={() => void handleDownloadRecord(rec)}
                      className="inline-flex items-center gap-1 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-50 whitespace-nowrap"
                    >
                      {isDl ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Download className="h-3.5 w-3.5" />
                      )}
                      <span>Unduh MP4</span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleRequestDeleteRecord(rec)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] px-2.5 py-1.5 text-xs font-bold text-[#DC2626] hover:bg-[#FEE2E2] whitespace-nowrap"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                      <span>Hapus</span>
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* ==================== NAVIGASI BAWAH ==================== */}
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
        <button
          type="button"
          disabled={anyBusy}
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-45 whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Kembali ke Pengaturan Video</span>
        </button>
      </div>

      {/* ==================== MODAL PEMUTAR MP4 TERVERIFIKASI ==================== */}
      {playerRecord && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-3xl overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
            <div className="flex items-center justify-between border-b border-[#DADDE1] bg-[#F7F8FA] px-4 py-3">
              <div className="min-w-0">
                <div className="truncate font-mono text-xs font-bold text-[#050505]">
                  {playerRecord.filename}
                </div>
                <div className="font-mono text-[11px] text-[#65676B] tabular-nums">
                  {playerRecord.resolutionLabel} · {playerRecord.fps} fps ·{' '}
                  {formatMs(playerRecord.durationMs)} · {formatFileSizeBytes(playerRecord.size)}
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseMp4Player}
                className="rounded-md p-1.5 text-[#65676B] hover:bg-[#E4E6EB] hover:text-[#050505]"
                aria-label="Tutup pemutar MP4"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="bg-black p-3 flex items-center justify-center min-h-[280px] max-h-[70vh]">
              {playerLoading ? (
                <div className="flex flex-col items-center gap-2 text-xs text-white/80">
                  <Loader2 className="h-6 w-6 animate-spin text-[#1877F2]" />
                  <span>Memuat & memverifikasi video MP4...</span>
                </div>
              ) : playerError ? (
                <div className="max-w-md rounded-md border border-[#FCA5A5] bg-[#FEE2E2] p-3.5 text-center text-xs font-medium text-[#DC2626]">
                  {playerError}
                </div>
              ) : playerBlobUrl ? (
                <video
                  src={playerBlobUrl}
                  controls
                  autoPlay
                  playsInline
                  className="max-h-[64vh] w-auto max-w-full rounded"
                />
              ) : null}
            </div>

            <div className="flex items-center justify-end gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-4 py-2.5">
              <button
                type="button"
                disabled={downloadingId === playerRecord.id}
                onClick={() => void handleDownloadRecord(playerRecord)}
                className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-4 py-2 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-50"
              >
                <Download className="h-3.5 w-3.5" />
                <span>Unduh MP4</span>
              </button>
              <button
                type="button"
                onClick={handleCloseMp4Player}
                className="rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF]"
              >
                Tutup
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
