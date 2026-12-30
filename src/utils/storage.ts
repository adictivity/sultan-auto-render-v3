import type {
  AnalysisCacheEntry,
  MediaAsset,
  SceneMediaSlot,
  SceneRenderResult,
  TimestampRow,
  VideoSettings,
  VoMetadata,
} from '../types';
import { DEFAULT_VIDEO_SETTINGS, normalizeVideoSettings } from './videoConfig';

export { DEFAULT_VIDEO_SETTINGS };

const DB_NAME = 'sultan_auto_render_db_v2';
const DB_VERSION = 1;

const STORE_STATE = 'app_state';
const STORE_ANALYSIS_CACHE = 'analysis_cache';
const STORE_MEDIA = 'scene_media';

interface StoredSceneMediaRecord {
  sceneId: string;
  slots: Array<Omit<SceneMediaSlot, 'objectUrl'>>;
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE);
      }
      if (!db.objectStoreNames.contains(STORE_ANALYSIS_CACHE)) {
        db.createObjectStore(STORE_ANALYSIS_CACHE, { keyPath: 'hash' });
      }
      if (!db.objectStoreNames.contains(STORE_MEDIA)) {
        db.createObjectStore(STORE_MEDIA, { keyPath: 'sceneId' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(storeName: string, key: IDBValidKey): Promise<T | undefined> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut<T>(storeName: string, value: T, key?: IDBValidKey): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const store = tx.objectStore(storeName);
    const req = key !== undefined ? store.put(value, key) : store.put(value);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function idbDelete(storeName: string, key: IDBValidKey): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).delete(key);
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function idbClearStore(storeName: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readwrite');
    const req = tx.objectStore(storeName).clear();
    req.onsuccess = () => resolve();
    req.onerror = () => reject(req.error);
  });
}

async function idbGetAll<T>(storeName: string): Promise<T[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, 'readonly');
    const req = tx.objectStore(storeName).getAll();
    req.onsuccess = () => resolve((req.result as T[]) ?? []);
    req.onerror = () => reject(req.error);
  });
}

export async function saveActiveVo(vo: VoMetadata | null): Promise<void> {
  if (!vo) {
    await idbDelete(STORE_STATE, 'active_vo');
  } else {
    await idbPut(STORE_STATE, vo, 'active_vo');
  }
}

export async function loadActiveVo(): Promise<VoMetadata | null> {
  return (await idbGet<VoMetadata>(STORE_STATE, 'active_vo')) ?? null;
}

export async function saveActiveVoBlob(blob: Blob | null): Promise<void> {
  if (!blob) {
    await idbDelete(STORE_STATE, 'active_vo_blob');
  } else {
    await idbPut(STORE_STATE, blob, 'active_vo_blob');
  }
}

export async function loadActiveVoBlob(): Promise<Blob | null> {
  return (await idbGet<Blob>(STORE_STATE, 'active_vo_blob')) ?? null;
}

export async function saveActiveTimestamps(rows: TimestampRow[]): Promise<void> {
  await idbPut(STORE_STATE, rows, 'active_timestamps');
}

export async function loadActiveTimestamps(): Promise<TimestampRow[]> {
  return (await idbGet<TimestampRow[]>(STORE_STATE, 'active_timestamps')) ?? [];
}

export async function saveAnalysisCache(entry: AnalysisCacheEntry): Promise<void> {
  await idbPut(STORE_ANALYSIS_CACHE, entry);
}

export async function getAnalysisCacheByHash(hash: string): Promise<AnalysisCacheEntry | null> {
  return (await idbGet<AnalysisCacheEntry>(STORE_ANALYSIS_CACHE, hash)) ?? null;
}

export async function clearLocalVoCache(): Promise<void> {
  await idbClearStore(STORE_ANALYSIS_CACHE);
}

/**
 * Persists multi-slot scene media in IndexedDB (omitting ephemeral objectUrls).
 */
export async function saveSceneMediaSlots(
  sceneId: string,
  slots: SceneMediaSlot[]
): Promise<void> {
  if (slots.length === 0) {
    await idbDelete(STORE_MEDIA, sceneId);
    return;
  }
  const storable: StoredSceneMediaRecord = {
    sceneId,
    slots: slots.map(({ objectUrl: _omit, ...rest }) => rest),
  };
  await idbPut(STORE_MEDIA, storable);
}

/**
 * Loads all persisted scene media slots, seamlessly migrating any legacy single-MediaAsset rows.
 */
export async function loadAllSceneMediaSlots(): Promise<Record<string, SceneMediaSlot[]>> {
  const rawRecords = await idbGetAll<StoredSceneMediaRecord | MediaAsset>(STORE_MEDIA);
  const result: Record<string, SceneMediaSlot[]> = {};

  for (const rec of rawRecords) {
    if ('slots' in rec && Array.isArray(rec.slots)) {
      result[rec.sceneId] = rec.slots.map((slot) => {
        const normalizedStatus: SceneMediaSlot['uploadStatus'] =
          slot.uploadStatus === 'uploading'
            ? slot.serverFileId
              ? 'synced'
              : 'error'
            : slot.uploadStatus ?? (slot.serverFileId ? 'synced' : undefined);
        return {
          ...slot,
          uploadStatus: normalizedStatus,
          uploadError:
            slot.uploadStatus === 'uploading' && !slot.serverFileId
              ? 'Unggahan terhenti sebelum selesai. Klik "Coba Lagi Unggah".'
              : slot.uploadError,
          objectUrl: slot.blob ? URL.createObjectURL(slot.blob) : undefined,
        };
      });
    } else if ('filename' in rec && rec.sceneId) {
      // Legacy single-asset migration
      const legacy = rec as MediaAsset;
      result[legacy.sceneId] = [
        {
          slotId: `slot_migrated_${legacy.sceneId}`,
          sceneId: legacy.sceneId,
          filename: legacy.filename,
          mimeType: legacy.mimeType,
          kind: legacy.kind,
          fit: legacy.fit,
          durationMs: 3000,
          locked: false,
          blob: legacy.blob,
          objectUrl: legacy.blob ? URL.createObjectURL(legacy.blob) : undefined,
          size: legacy.size,
        },
      ];
    }
  }
  return result;
}

export async function deleteSceneMediaSlots(sceneId: string): Promise<void> {
  await idbDelete(STORE_MEDIA, sceneId);
}

export async function saveSceneRenderResults(
  renders: Record<string, SceneRenderResult>
): Promise<void> {
  await idbPut(STORE_STATE, renders, 'scene_renders');
}

export async function loadSceneRenderResults(): Promise<Record<string, SceneRenderResult>> {
  return (await idbGet<Record<string, SceneRenderResult>>(STORE_STATE, 'scene_renders')) ?? {};
}

export interface SceneNamingConfig {
  bulkPrefix: string;
  customSceneNames: Record<string, string>;
}

export async function saveSceneNamingConfig(config: SceneNamingConfig): Promise<void> {
  await idbPut(STORE_STATE, config, 'scene_naming');
}

export async function loadSceneNamingConfig(): Promise<SceneNamingConfig> {
  const stored = await idbGet<SceneNamingConfig>(STORE_STATE, 'scene_naming');
  return stored
    ? {
        bulkPrefix: typeof stored.bulkPrefix === 'string' ? stored.bulkPrefix : '',
        customSceneNames:
          stored.customSceneNames && typeof stored.customSceneNames === 'object'
            ? stored.customSceneNames
            : {},
      }
    : { bulkPrefix: '', customSceneNames: {} };
}

export async function saveVideoSettings(settings: VideoSettings): Promise<void> {
  await idbPut(STORE_STATE, settings, 'video_settings');
}

export async function loadVideoSettings(): Promise<VideoSettings> {
  const stored = await idbGet<unknown>(STORE_STATE, 'video_settings');
  return stored ? normalizeVideoSettings(stored) : { ...DEFAULT_VIDEO_SETTINGS };
}

export async function saveExportedMp4Records(
  records: import('../types').ExportedMp4Record[]
): Promise<void> {
  await idbPut(STORE_STATE, records, 'exported_mp4_records');
}

export async function loadExportedMp4Records(): Promise<import('../types').ExportedMp4Record[]> {
  return (
    (await idbGet<import('../types').ExportedMp4Record[]>(STORE_STATE, 'exported_mp4_records')) ??
    []
  );
}

export async function clearExportedMp4Records(): Promise<void> {
  await idbDelete(STORE_STATE, 'exported_mp4_records');
}

export async function estimateBrowserStorageBytes(): Promise<{
  usage?: number;
  quota?: number;
}> {
  try {
    if (typeof navigator !== 'undefined' && navigator.storage?.estimate) {
      const est = await navigator.storage.estimate();
      return {
        usage: typeof est.usage === 'number' ? est.usage : undefined,
        quota: typeof est.quota === 'number' ? est.quota : undefined,
      };
    }
  } catch {
    // Ignore browser privacy restrictions
  }
  return {};
}

export async function clearVoAndTimestampsStorage(): Promise<void> {
  await Promise.all([
    idbDelete(STORE_STATE, 'active_vo'),
    idbDelete(STORE_STATE, 'active_vo_blob'),
    idbDelete(STORE_STATE, 'active_timestamps'),
    idbDelete(STORE_STATE, 'scene_renders'),
    idbDelete(STORE_STATE, 'scene_naming'),
    idbDelete(STORE_STATE, 'exported_mp4_records'),
    idbClearStore(STORE_ANALYSIS_CACHE),
    idbClearStore(STORE_MEDIA),
  ]);
}

export async function clearAllAppStorage(): Promise<void> {
  await Promise.all([
    idbClearStore(STORE_STATE),
    idbClearStore(STORE_ANALYSIS_CACHE),
    idbClearStore(STORE_MEDIA),
  ]);
  try {
    localStorage.clear();
    sessionStorage.clear();
  } catch {
    // Ignore storage quota / privacy errors
  }
}

