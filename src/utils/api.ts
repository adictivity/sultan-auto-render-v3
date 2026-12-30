import type { SceneMediaSlot, VoMetadata } from '../types';
import { loadActiveVoBlob } from './storage';

export interface UploadedServerMedia {
  sessionId: string;
  serverFileId: string;
  sha256: string;
  kind: 'image' | 'video';
  size: number;
  ready: boolean;
  sourceDurationMs?: number;
}

interface UploadInitResponse {
  ok: boolean;
  sessionId?: string;
  uploadUrl?: string;
  kind?: 'image' | 'video';
  ext?: string;
  error?: string;
}

interface UploadCompleteResponse {
  ok: boolean;
  sessionId?: string;
  size?: number;
  sha256?: string;
  ready?: boolean;
  code?: string;
  error?: string;
  media?: {
    serverFileId: string;
    kind: 'image' | 'video';
    size: number;
    sourceDurationMs?: number;
  };
}

class UploadApiError extends Error {
  status: number;
  code?: string;
  retryable: boolean;

  constructor(message: string, status: number, opts?: { code?: string; retryable?: boolean }) {
    super(message);
    this.name = 'UploadApiError';
    this.status = status;
    this.code = opts?.code;
    this.retryable = Boolean(opts?.retryable);
  }
}

function sanitizeSnippet(raw: string, maxLen = 160): string {
  const collapsed = raw.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '(kosong)';
  return collapsed.length > maxLen ? `${collapsed.slice(0, maxLen)}…` : collapsed;
}

/**
 * Parses an API response strictly as JSON and produces a clear diagnostic error
 * (endpoint + HTTP status + Content-Type + snippet) whenever a proxy or server
 * unexpectedly returns HTML/non-JSON (such as an SPA fallback on HTTP 200).
 */
export async function parseJsonApiResponse<T extends { ok?: boolean; error?: string; code?: string }>(
  resp: Response,
  endpointLabel: string
): Promise<T> {
  const contentType = resp.headers.get('content-type') || '';
  const isJson = contentType.toLowerCase().includes('application/json') || contentType.toLowerCase().includes('+json');

  const rawText = await resp.text().catch(() => '');

  if (!isJson) {
    const snippet = sanitizeSnippet(rawText);
    throw new UploadApiError(
      `Respons server bukan JSON pada ${endpointLabel} (HTTP ${resp.status}, Content-Type: ${contentType || 'tidak ada'}). Cuplikan: "${snippet}"`,
      resp.status,
      { retryable: resp.status >= 500 || resp.status === 200 }
    );
  }

  let data: T;
  try {
    data = JSON.parse(rawText) as T;
  } catch {
    const snippet = sanitizeSnippet(rawText);
    throw new UploadApiError(
      `JSON respons tidak valid pada ${endpointLabel} (HTTP ${resp.status}). Cuplikan: "${snippet}"`,
      resp.status,
      { retryable: resp.status >= 500 }
    );
  }

  // Accept any 2xx status (200-299) as long as data.ok !== false
  if (!resp.ok || data.ok === false) {
    const isExpired =
      resp.status === 404 ||
      resp.status === 410 ||
      data.code === 'SESSION_EXPIRED' ||
      /kedaluwarsa|expired|sesi/i.test(data.error || '');

    throw new UploadApiError(
      data.error || `Permintaan gagal pada ${endpointLabel} (HTTP ${resp.status}).`,
      resp.status,
      {
        code: data.code,
        retryable: isExpired || resp.status >= 500 || resp.status === 429,
      }
    );
  }

  return data;
}

/**
 * Safely extracts an error message from a failed non-JSON or streaming HTTP response
 * without EVER throwing "Unexpected token '<'" on HTML error pages.
 */
export async function extractSafeErrorFromResponse(
  resp: Response,
  endpointLabel: string,
  fallbackMessage: string
): Promise<string> {
  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const rawText = await resp.text().catch(() => '');

  if (contentType.includes('application/json') || contentType.includes('+json')) {
    try {
      const parsed = JSON.parse(rawText) as { error?: string; message?: string };
      if (parsed?.error) return parsed.error;
      if (parsed?.message) return parsed.message;
    } catch {
      // Fall through to snippet diagnostic
    }
  }

  const trimmed = rawText.trim();
  if (/^<!doctype|^<html/i.test(trimmed) || contentType.includes('text/html')) {
    return `Server mengembalikan halaman HTML (bukan data API) pada ${endpointLabel} (HTTP ${resp.status}). Pastikan endpoint API tersedia dan coba lagi.`;
  }

  const snippet = sanitizeSnippet(rawText, 140);
  if (snippet && snippet !== '(kosong)') {
    return `${fallbackMessage} (${endpointLabel}, HTTP ${resp.status}): ${snippet}`;
  }
  return `${fallbackMessage} (${endpointLabel}, HTTP ${resp.status}).`;
}

/**
 * Safe JSON fetch wrapper for all frontend API calls:
 * - Always attaches same-origin credentials, Accept: application/json, and X-Workspace-Token
 * - Preserves FormData boundaries by never forcing Content-Type unless caller provided one
 * - Strictly validates Content-Type is JSON before parsing so HTML responses never trigger
 *   "Unexpected token '<', '<!doctype '... is not valid JSON"
 */
export async function fetchJsonSafe<
  T extends { ok?: boolean; error?: string; code?: string } = {
    ok?: boolean;
    error?: string;
    code?: string;
  }
>(url: string, init?: RequestInit, endpointLabel?: string): Promise<T> {
  const method = (init?.method || 'GET').toUpperCase();
  const label = endpointLabel || `${method} ${url}`;
  const headers = new Headers(init?.headers || {});
  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }
  if (!headers.has('X-Workspace-Token')) {
    headers.set('X-Workspace-Token', getWorkspaceToken());
  }

  let resp: Response;
  try {
    resp = await fetch(url, {
      ...init,
      method,
      credentials: init?.credentials ?? 'same-origin',
      headers,
    });
  } catch (err) {
    throw new UploadApiError(
      `Koneksi gagal pada ${label}: ${err instanceof Error ? err.message : 'Network error'}`,
      0,
      { retryable: true }
    );
  }

  return parseJsonApiResponse<T>(resp, label);
}

/**
 * Best-effort browser-side audio duration probe (non-blocking, 1.5s timeout)
 * sent alongside VO uploads so server always has a safe duration fallback even if ffprobe fails.
 */
export function probeBrowserAudioDurationMs(blob: Blob): Promise<number> {
  if (typeof window === 'undefined' || typeof Audio === 'undefined') {
    return Promise.resolve(0);
  }
  return new Promise<number>((resolve) => {
    const objectUrl = URL.createObjectURL(blob);
    const audio = new Audio();
    audio.preload = 'metadata';
    let settled = false;

    const finish = (ms: number) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(objectUrl);
      resolve(Number.isFinite(ms) && ms > 0 ? Math.round(ms) : 0);
    };

    const timer = window.setTimeout(() => finish(0), 1500);
    audio.onloadedmetadata = () => {
      finish(Number.isFinite(audio.duration) ? audio.duration * 1000 : 0);
    };
    audio.onerror = () => finish(0);
    audio.src = objectUrl;
  });
}

const WORKSPACE_TOKEN_KEY = 'sultan_workspace_token_v1';
let memoryWorkspaceToken: string | null = null;

/**
 * Stable workspace identifier sent via X-Workspace-Token header across upload/render/download fetches.
 */
export function getWorkspaceToken(): string {
  if (memoryWorkspaceToken) return memoryWorkspaceToken;
  try {
    const existing =
      typeof localStorage !== 'undefined' ? localStorage.getItem(WORKSPACE_TOKEN_KEY) : null;
    if (existing && /^[a-zA-Z0-9_-]{8,64}$/.test(existing)) {
      memoryWorkspaceToken = existing;
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `ws_${crypto.randomUUID().replace(/-/g, '')}`
        : `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(WORKSPACE_TOKEN_KEY, generated);
    }
    memoryWorkspaceToken = generated;
    return generated;
  } catch {
    memoryWorkspaceToken = `ws_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
    return memoryWorkspaceToken;
  }
}

/**
 * Fetches a rendered MP4 via authenticated same-origin fetch + X-Workspace-Token,
 * strictly validating HTTP 2xx, Content-Type: video/mp4 (NEVER text/html!),
 * size > 1024 bytes, and ISO MP4 'ftyp' header signature in the first 8 bytes.
 */
export async function fetchVerifiedMp4Blob(
  url: string,
  endpointLabel = url
): Promise<Blob> {
  let resp: Response;
  try {
    resp = await fetch(url, {
      method: 'GET',
      credentials: 'same-origin',
      headers: {
        'X-Workspace-Token': getWorkspaceToken(),
        Accept: 'video/mp4,application/octet-stream',
      },
    });
  } catch (err) {
    throw new Error(
      `Gagal mengunduh file MP4 dari ${endpointLabel}: ${err instanceof Error ? err.message : 'Koneksi terputus'}`
    );
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();

  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    let serverErr = '';
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed?.error) serverErr = parsed.error;
    } catch {
      serverErr = sanitizeSnippet(raw, 140);
    }
    throw new Error(
      serverErr || `Server gagal mengirim file MP4 (HTTP ${resp.status} pada ${endpointLabel}).`
    );
  }

  if (!contentType.includes('video/mp4')) {
    const preview = sanitizeSnippet(await resp.text().catch(() => ''), 140);
    throw new Error(
      `File yang diterima bukan video MP4 (Content-Type: ${contentType || 'kosong'}, HTTP ${resp.status}). Cuplikan: "${preview}". Silakan render ulang adegan ini.`
    );
  }

  const blob = await resp.blob();
  if (blob.size <= 1024) {
    throw new Error(
      `Ukuran file MP4 terlalu kecil atau kosong (${blob.size} byte). Silakan render ulang adegan ini.`
    );
  }

  // Verify MP4 ISO Base Media header signature ('ftyp' within first 8 bytes: bytes 4..7)
  const headBuf = await blob.slice(0, 12).arrayBuffer();
  const headBytes = new Uint8Array(headBuf);
  const first8Ascii = Array.from(headBytes.slice(0, 8))
    .map((b) => (b >= 32 && b <= 126 ? String.fromCharCode(b) : '.'))
    .join('');

  if (!first8Ascii.includes('ftyp')) {
    throw new Error(
      `Header berkas MP4 tidak valid (signature "ftyp" tidak ditemukan di 8 byte awal). Kemungkinan file rusak atau terpotong proxy — silakan render ulang.`
    );
  }

  return blob;
}

/**
 * Fetches & verifies the MP4 Blob first, then saves it locally using URL.createObjectURL(blob)
 * so reverse proxies can NEVER hijack direct <a href> navigation into an HTML file.
 */
export async function downloadVerifiedMp4(
  url: string,
  outputFilename: string
): Promise<void> {
  const safeName = outputFilename.toLowerCase().endsWith('.mp4')
    ? outputFilename
    : `${outputFilename}.mp4`;
  const blob = await fetchVerifiedMp4Blob(url, `GET ${url}`);
  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
  }
}

async function runSingleSessionUpload(
  file: Blob,
  filename: string
): Promise<UploadedServerMedia> {
  const mimeType = file.type || 'application/octet-stream';

  // Step 1: Initialize upload session via JSON POST
  const initEndpoint = '/api/uploads/init';
  let initResp: Response;
  try {
    initResp = await fetch(initEndpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({
        filename,
        mimeType,
        size: file.size,
      }),
    });
  } catch (err) {
    throw new UploadApiError(
      `Koneksi gagal saat memulai sesi unggah "${filename}": ${err instanceof Error ? err.message : 'Network error'}`,
      0,
      { retryable: true }
    );
  }

  const initData = await parseJsonApiResponse<UploadInitResponse>(
    initResp,
    `POST ${initEndpoint}`
  );

  if (!initData.sessionId) {
    throw new UploadApiError(
      `Server tidak mengembalikan sessionId pada POST ${initEndpoint} (HTTP ${initResp.status}).`,
      initResp.status,
      { retryable: true }
    );
  }

  // Step 2: Upload raw binary payload via POST /api/uploads/:sessionId (more stable across reverse proxies than PUT)
  const uploadEndpoint = initData.uploadUrl || `/api/uploads/${encodeURIComponent(initData.sessionId)}`;
  let uploadResp: Response;
  try {
    uploadResp = await fetch(uploadEndpoint, {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': mimeType,
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: file,
    });
  } catch (err) {
    throw new UploadApiError(
      `Koneksi terputus saat mengunggah "${filename}" ke ${uploadEndpoint}: ${err instanceof Error ? err.message : 'Network error'}`,
      0,
      { retryable: true }
    );
  }

  const uploadData = await parseJsonApiResponse<UploadCompleteResponse>(
    uploadResp,
    `POST ${uploadEndpoint}`
  );

  const serverFileId = uploadData.media?.serverFileId;
  if (!uploadData.ready || !serverFileId || !uploadData.sha256) {
    throw new UploadApiError(
      `Respons unggah tidak lengkap untuk "${filename}" pada POST ${uploadEndpoint} (HTTP ${uploadResp.status}).`,
      uploadResp.status,
      { retryable: true }
    );
  }

  return {
    sessionId: uploadData.sessionId || initData.sessionId,
    serverFileId,
    sha256: uploadData.sha256,
    kind: uploadData.media?.kind || initData.kind || 'image',
    size: uploadData.size ?? file.size,
    ready: true,
    sourceDurationMs: uploadData.media?.sourceDurationMs,
  };
}

/**
 * Uploads a single media file using the 2-step session binary protocol (/api/uploads/init -> POST /api/uploads/:sessionId)
 * with automatic 1x fresh-session retry if the session expired or a transient error occurred.
 */
export async function uploadMediaFileToServer(
  file: Blob,
  filename: string
): Promise<UploadedServerMedia> {
  try {
    return await runSingleSessionUpload(file, filename);
  } catch (firstErr) {
    const shouldRetry =
      firstErr instanceof UploadApiError ? firstErr.retryable : true;
    if (!shouldRetry) {
      throw firstErr;
    }
    // Automatic 1x retry creating a brand new session
    return await runSingleSessionUpload(file, filename);
  }
}

export interface QueuedUploadItemResult<T> {
  item: T;
  ok: boolean;
  server?: UploadedServerMedia;
  error?: string;
}

/**
 * Runs a bounded-concurrency upload queue (default 2 parallel workers) so multi-file,
 * Drag & Drop, and full folder uploads remain stable without overwhelming the server.
 */
export async function runControlledUploadQueue<T>(
  items: T[],
  getFile: (item: T) => { blob: Blob; filename: string },
  options?: {
    concurrency?: number;
    onItemSettled?: (result: QueuedUploadItemResult<T>, index: number) => void;
  }
): Promise<QueuedUploadItemResult<T>[]> {
  const concurrency = Math.max(1, Math.min(3, options?.concurrency ?? 2));
  const results: QueuedUploadItemResult<T>[] = new Array(items.length);
  let cursor = 0;

  async function worker() {
    while (cursor < items.length) {
      const idx = cursor++;
      const item = items[idx];
      const { blob, filename } = getFile(item);
      try {
        const server = await uploadMediaFileToServer(blob, filename);
        const res: QueuedUploadItemResult<T> = { item, ok: true, server };
        results[idx] = res;
        options?.onItemSettled?.(res, idx);
      } catch (err) {
        const res: QueuedUploadItemResult<T> = {
          item,
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : `Gagal mengunggah file "${filename}" ke server.`,
        };
        results[idx] = res;
        options?.onItemSettled?.(res, idx);
      }
    }
  }

  const workers = Array.from(
    { length: Math.min(concurrency, Math.max(1, items.length)) },
    () => worker()
  );
  await Promise.all(workers);
  return results;
}

/**
 * Convenience wrapper matching legacy signature for batch File[] uploads.
 */
export async function uploadMediaFilesQueued(
  files: File[],
  concurrency = 2
): Promise<{
  uploaded: Array<{ file: File; server: UploadedServerMedia }>;
  failed: Array<{ filename: string; error: string }>;
}> {
  const settled = await runControlledUploadQueue(
    files,
    (file) => ({ blob: file, filename: file.name }),
    { concurrency }
  );

  const uploaded: Array<{ file: File; server: UploadedServerMedia }> = [];
  const failed: Array<{ filename: string; error: string }> = [];

  for (const r of settled) {
    if (r.ok && r.server) {
      uploaded.push({ file: r.item, server: r.server });
    } else {
      failed.push({
        filename: r.item.name,
        error: r.error || 'Gagal mengunggah media.',
      });
    }
  }
  return { uploaded, failed };
}

/**
 * Verifies that the active VO audio AND every media slot in a scene exist on the server.
 * Automatically re-uploads any expired/missing VO or media blobs from local IndexedDB
 * using the same reliable session binary protocol before rendering.
 */
export async function ensureSceneAssetsReadyOnServer(
  vo: VoMetadata,
  slots: SceneMediaSlot[]
): Promise<{ voHash: string; syncedSlots: SceneMediaSlot[] }> {
  // 1. Verify VO exists on server; re-upload from IndexedDB backup blob if missing
  let voHash = vo.hash;
  const voInfoRes = await fetch(`/api/vo/${vo.hash}/info`, {
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  }).catch(() => null);

  if (!voInfoRes || !voInfoRes.ok) {
    const savedBlob = await loadActiveVoBlob();
    if (!savedBlob) {
      throw new Error(
        'Sesi file audio VO di server sudah kedaluwarsa. Silakan unggah ulang audio VO di Langkah 1.'
      );
    }
    const fd = new FormData();
    fd.append('audio', savedBlob, vo.filename);
    if (vo.durationMs > 0) {
      fd.append('durationMs', String(Math.round(vo.durationMs)));
    }
    const reupPayload = await fetchJsonSafe<{
      ok?: boolean;
      vo?: { hash: string };
      error?: string;
    }>(
      '/api/vo/upload',
      {
        method: 'POST',
        body: fd,
      },
      'POST /api/vo/upload'
    );
    if (!reupPayload.vo?.hash) {
      throw new Error(reupPayload.error || 'Gagal mengunggah ulang audio VO ke server.');
    }
    voHash = reupPayload.vo.hash;
  }

  // 2. Batch check which serverFileIds currently exist on server
  const candidateIds = slots
    .map((s) => s.serverFileId)
    .filter((id): id is string => Boolean(id));

  let existingSet = new Set<string>();
  if (candidateIds.length > 0) {
    const checkRes = await fetch('/api/media/check', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify({ fileIds: candidateIds }),
    }).catch(() => null);

    if (checkRes && checkRes.ok) {
      const checkJson = await parseJsonApiResponse<{ ok?: boolean; existing?: string[] }>(
        checkRes,
        'POST /api/media/check'
      ).catch(() => null);
      if (checkJson && Array.isArray(checkJson.existing)) {
        existingSet = new Set<string>(checkJson.existing);
      }
    }
  }

  // 3. Re-upload any missing or failed media slots cleanly in sequence
  const syncedSlots: SceneMediaSlot[] = [];
  for (const slot of slots) {
    if (slot.serverFileId && existingSet.has(slot.serverFileId)) {
      syncedSlots.push({
        ...slot,
        uploadStatus: 'synced',
        uploadError: undefined,
      });
      continue;
    }
    if (!slot.blob) {
      throw new Error(
        `File media "${slot.filename}" tidak ditemukan di server maupun cache lokal. Silakan ganti file ini.`
      );
    }
    const uploaded = await uploadMediaFileToServer(slot.blob, slot.filename);
    syncedSlots.push({
      ...slot,
      serverFileId: uploaded.serverFileId,
      sourceDurationMs: uploaded.sourceDurationMs ?? slot.sourceDurationMs,
      uploadStatus: 'synced',
      uploadError: undefined,
    });
  }

  return { voHash, syncedSlots };
}

/**
 * Checks which rendered MP4 IDs still exist and are verified on the server (for Smart Cache Reuse).
 */
export async function checkServerRendersExist(renderIds: string[]): Promise<Set<string>> {
  const unique = Array.from(new Set(renderIds.filter(Boolean)));
  if (unique.length === 0) return new Set();
  try {
    const resp = await fetch('/api/export/check', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({ renderIds: unique }),
    });
    const data = await parseJsonApiResponse<{ ok?: boolean; existing?: string[] }>(
      resp,
      'POST /api/export/check'
    );
    return new Set(Array.isArray(data.existing) ? data.existing : []);
  } catch {
    return new Set();
  }
}

/**
 * Fetches & verifies a ZIP archive from POST /api/export/zip (checking HTTP 2xx,
 * Content-Type: application/zip, size >= 22, and PK\x03\x04 ZIP header signature)
 * before triggering a clean Blob download.
 */
export async function downloadVerifiedZip(
  items: Array<{ renderId: string; filename: string }>,
  zipFilename: string
): Promise<void> {
  const safeZipName = zipFilename.toLowerCase().endsWith('.zip')
    ? zipFilename
    : `${zipFilename}.zip`;

  let resp: Response;
  try {
    resp = await fetch('/api/export/zip', {
      method: 'POST',
      credentials: 'same-origin',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/zip,application/octet-stream',
        'X-Workspace-Token': getWorkspaceToken(),
      },
      body: JSON.stringify({ items, zipFilename: safeZipName }),
    });
  } catch (err) {
    throw new Error(
      `Gagal mengunduh arsip ZIP: ${err instanceof Error ? err.message : 'Koneksi terputus'}`
    );
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  if (!resp.ok) {
    const raw = await resp.text().catch(() => '');
    let serverErr = '';
    try {
      const parsed = JSON.parse(raw) as { error?: string };
      if (parsed?.error) serverErr = parsed.error;
    } catch {
      serverErr = sanitizeSnippet(raw, 140);
    }
    throw new Error(serverErr || `Server gagal membuat arsip ZIP (HTTP ${resp.status}).`);
  }

  if (!contentType.includes('application/zip')) {
    const preview = sanitizeSnippet(await resp.text().catch(() => ''), 140);
    throw new Error(
      `File yang diterima bukan arsip ZIP (Content-Type: ${contentType || 'kosong'}, HTTP ${resp.status}). Cuplikan: "${preview}"`
    );
  }

  const blob = await resp.blob();
  if (blob.size < 22) {
    throw new Error(`Arsip ZIP kosong atau rusak (${blob.size} byte).`);
  }

  const headBuf = await blob.slice(0, 4).arrayBuffer();
  const h = new Uint8Array(headBuf);
  if (!(h[0] === 0x50 && h[1] === 0x4b && (h[2] === 0x03 || h[2] === 0x05))) {
    throw new Error(
      'Header berkas ZIP tidak valid (signature PK tidak ditemukan). Silakan coba unduh ulang.'
    );
  }

  const blobUrl = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = blobUrl;
    a.download = safeZipName;
    a.rel = 'noopener';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(blobUrl), 15000);
  }
}

/**
 * Starts a non-blocking server background job to render the full merged video (Mode 3).
 */
export async function startFullVideoExportJob(payload: {
  voHash: string;
  fingerprint: string;
  outputFilename: string;
  settings: import('../types').VideoSettings;
  scenes: Array<{
    sceneId: string;
    sceneIndex: number;
    startMs: number;
    endMs: number;
    text: string;
    fingerprint: string;
    slots: Array<{
      serverFileId: string;
      kind: 'image' | 'video';
      fit: 'cover' | 'contain';
      durationMs: number;
      motion?: import('../types').CameraMotionConfig;
    }>;
  }>;
}): Promise<import('../types').ExportFullJobStatus> {
  const resp = await fetch('/api/export/full', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
    body: JSON.stringify(payload),
  });
  const data = await parseJsonApiResponse<{
    ok?: boolean;
    job?: import('../types').ExportFullJobStatus;
    error?: string;
  }>(resp, 'POST /api/export/full');
  if (!data.job) {
    throw new Error(data.error || 'Server gagal memulai proses render video utuh.');
  }
  return data.job;
}

export async function pollFullVideoExportJob(
  jobId: string
): Promise<import('../types').ExportFullJobStatus> {
  const resp = await fetch(`/api/export/jobs/${encodeURIComponent(jobId)}`, {
    method: 'GET',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
  });
  const data = await parseJsonApiResponse<{
    ok?: boolean;
    job?: import('../types').ExportFullJobStatus;
    error?: string;
  }>(resp, `GET /api/export/jobs/${jobId}`);
  if (!data.job) {
    throw new Error(data.error || 'Status job render video utuh tidak ditemukan.');
  }
  return data.job;
}

export async function cancelFullVideoExportJob(jobId: string): Promise<void> {
  await fetch(`/api/export/jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
  }).catch(() => {});
}

export async function deleteServerRenderedFile(renderId: string): Promise<void> {
  const resp = await fetch(`/api/export/file/${encodeURIComponent(renderId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
  });
  if (resp.status === 404) return;
  await parseJsonApiResponse<{ ok?: boolean; error?: string }>(
    resp,
    `DELETE /api/export/file/${renderId}`
  );
}

export async function resetServerExports(): Promise<void> {
  const resp = await fetch('/api/export/reset', {
    method: 'POST',
    credentials: 'same-origin',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
    body: JSON.stringify({}),
  });
  await parseJsonApiResponse<{ ok?: boolean; error?: string }>(resp, 'POST /api/export/reset');
}

export async function fetchServerStorageSummary(): Promise<
  import('../types').StorageSummary['server']
> {
  const resp = await fetch('/api/storage/summary', {
    method: 'GET',
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      'X-Workspace-Token': getWorkspaceToken(),
    },
  });
  const data = await parseJsonApiResponse<{
    ok?: boolean;
    server?: import('../types').StorageSummary['server'];
    error?: string;
  }>(resp, 'GET /api/storage/summary');
  if (!data.server) {
    throw new Error(data.error || 'Gagal memuat ringkasan penyimpanan server.');
  }
  return data.server;
}

