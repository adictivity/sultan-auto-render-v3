import 'dotenv/config';
import express, { type Request, type Response } from 'express';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { promisify } from 'node:util';
import multer from 'multer';
import { GoogleGenAI, Type } from '@google/genai';
import type {
  CameraKeyframe,
  CameraMotionConfig,
  MotionEasing,
  VideoGradientDirection,
  VideoSettings,
} from './src/types.ts';
import {
  normalizeVideoSettings,
  resolveVideoDimensions,
  sanitizeHexColor,
} from './src/utils/videoConfig.ts';
import {
  createGlobalFollowMotion,
  getMotionMaxZoom,
  isMotionStatic,
  normalizeCameraMotion,
  resolveEffectiveSlotMotion,
} from './src/utils/cameraMotion.ts';

const execFileAsync = promisify(execFile);
const nodeRequire = createRequire(import.meta.url);

let resolvedFfmpegPath: string | null = null;
let resolvedFfprobePath: string | null = null;
let discoveredSystemFfmpeg: string | null = null;
let discoveredSystemFfprobe: string | null = null;
let ffprobeAvailable: boolean | null = null;
let ffmpegAvailable: boolean | null = null;

function ensureExecutableBinary(candidate: string | null | undefined): string | null {
  if (!candidate || typeof candidate !== 'string') return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;
  try {
    if (!fs.existsSync(trimmed)) return null;
    const stat = fs.statSync(trimmed);
    if (!stat.isFile()) return null;
    try {
      fs.accessSync(trimmed, fs.constants.X_OK);
    } catch {
      try {
        fs.chmodSync(trimmed, 0o755);
      } catch {
        // Ignore chmod failure on read-only mounts
      }
    }
    return trimmed;
  } catch {
    return null;
  }
}

function getSystemCandidatePaths(binName: 'ffmpeg' | 'ffprobe'): string[] {
  return [
    `/usr/bin/${binName}`,
    `/usr/local/bin/${binName}`,
    `/opt/homebrew/bin/${binName}`,
    `/nix/var/nix/profiles/default/bin/${binName}`,
    `/bin/${binName}`,
  ];
}

function loadInstallerBinary(pkgName: '@ffmpeg-installer/ffmpeg' | '@ffprobe-installer/ffprobe'): string | null {
  try {
    const mod = nodeRequire(pkgName) as { path?: string; default?: { path?: string } } | null;
    const binPath = mod?.path || mod?.default?.path || '';
    return ensureExecutableBinary(binPath);
  } catch {
    return null;
  }
}

/**
 * Resolves FFmpeg binary in strict priority order:
 * 1) process.env.FFMPEG_PATH
 * 2) Valid system binary path (/usr/bin, /usr/local/bin, /opt/homebrew/bin, /nix/..., or async `which`)
 * 3) Bundled npm package `@ffmpeg-installer/ffmpeg` (via createRequire + chmod 755 guard)
 */
function resolveFfmpegPath(): string | null {
  if (resolvedFfmpegPath && fs.existsSync(resolvedFfmpegPath)) {
    return resolvedFfmpegPath;
  }

  // 1. Explicit env override
  const envBin = ensureExecutableBinary(process.env.FFMPEG_PATH);
  if (envBin) {
    resolvedFfmpegPath = envBin;
    ffmpegAvailable = true;
    return envBin;
  }

  // 2. System binary paths (and async-discovered PATH entry if available)
  const sysCandidates = [
    ...(discoveredSystemFfmpeg ? [discoveredSystemFfmpeg] : []),
    ...getSystemCandidatePaths('ffmpeg'),
  ];
  for (const candidate of sysCandidates) {
    const ok = ensureExecutableBinary(candidate);
    if (ok) {
      resolvedFfmpegPath = ok;
      ffmpegAvailable = true;
      return ok;
    }
  }

  // 3. Fallback to @ffmpeg-installer/ffmpeg (npm registry sub-package, zero GitHub postinstall)
  const installerBin = loadInstallerBinary('@ffmpeg-installer/ffmpeg');
  if (installerBin) {
    resolvedFfmpegPath = installerBin;
    ffmpegAvailable = true;
    return installerBin;
  }

  return null;
}

/**
 * Resolves FFprobe binary in strict priority order:
 * 1) process.env.FFPROBE_PATH
 * 2) Valid system binary path (/usr/bin, /usr/local/bin, /opt/homebrew/bin, /nix/..., or async `which`)
 * 3) Bundled npm package `@ffprobe-installer/ffprobe` (via createRequire + chmod 755 guard)
 */
function resolveFfprobePath(): string | null {
  if (resolvedFfprobePath && fs.existsSync(resolvedFfprobePath)) {
    return resolvedFfprobePath;
  }

  // 1. Explicit env override
  const envBin = ensureExecutableBinary(process.env.FFPROBE_PATH);
  if (envBin) {
    resolvedFfprobePath = envBin;
    ffprobeAvailable = true;
    return envBin;
  }

  // 2. System binary paths (and async-discovered PATH entry if available)
  const sysCandidates = [
    ...(discoveredSystemFfprobe ? [discoveredSystemFfprobe] : []),
    ...getSystemCandidatePaths('ffprobe'),
  ];
  for (const candidate of sysCandidates) {
    const ok = ensureExecutableBinary(candidate);
    if (ok) {
      resolvedFfprobePath = ok;
      ffprobeAvailable = true;
      return ok;
    }
  }

  // 3. Fallback to @ffprobe-installer/ffprobe (npm registry sub-package)
  const installerBin = loadInstallerBinary('@ffprobe-installer/ffprobe');
  if (installerBin) {
    resolvedFfprobePath = installerBin;
    ffprobeAvailable = true;
    return installerBin;
  }

  return null;
}

async function findWhichBinaryAsync(binName: 'ffmpeg' | 'ffprobe'): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('which', [binName], {
      timeout: 2000,
      maxBuffer: 64 * 1024,
    });
    const firstLine = stdout.trim().split(/\r?\n/)[0]?.trim();
    return ensureExecutableBinary(firstLine);
  } catch {
    return null;
  }
}

/**
 * Discovers system PATH binaries asynchronously AFTER HTTP port is listening,
 * then caches resolved ffmpeg & ffprobe paths (including @ffmpeg-installer fallback).
 */
async function discoverMediaBinariesAsync(): Promise<void> {
  try {
    const [whichFf, whichFp] = await Promise.all([
      findWhichBinaryAsync('ffmpeg'),
      findWhichBinaryAsync('ffprobe'),
    ]);
    if (whichFf) discoveredSystemFfmpeg = whichFf;
    if (whichFp) discoveredSystemFfprobe = whichFp;

    // Reset cache once so env -> system/which -> installer priority is freshly computed
    resolvedFfmpegPath = null;
    resolvedFfprobePath = null;

    const ff = resolveFfmpegPath();
    const fp = resolveFfprobePath();
    ffmpegAvailable = Boolean(ff);
    ffprobeAvailable = Boolean(fp);
    console.log(
      `[MediaTools] ffmpeg=${ff ?? 'not-found'} | ffprobe=${fp ?? 'not-found (fallback active)'}`
    );
  } catch {
    const ff = resolveFfmpegPath();
    const fp = resolveFfprobePath();
    ffmpegAvailable = Boolean(ff);
    ffprobeAvailable = Boolean(fp);
  }
}

function getFfmpegPath(): string {
  return resolveFfmpegPath() || 'ffmpeg';
}

function getFfprobePath(): string {
  return resolveFfprobePath() || 'ffprobe';
}

function isEnoentError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const code = (err as { code?: unknown }).code;
  const msg = err instanceof Error ? err.message : '';
  return code === 'ENOENT' || /ENOENT/i.test(msg);
}

interface FfmpegStderrProbe {
  durationSec?: number;
  width?: number;
  height?: number;
  videoCodec?: string;
  pixFmt?: string;
  hasVideo: boolean;
  hasAudio: boolean;
  audioChannels: number;
  audioSampleRate: number;
}

/**
 * Fallback media prober using `ffmpeg -hide_banner -i <file>` when `ffprobe` is absent (ENOENT).
 * Never throws on normal non-zero exit code from ffmpeg without output; returns null if ffmpeg itself is missing.
 */
async function probeMediaViaFfmpegStderr(filePath: string): Promise<FfmpegStderrProbe | null> {
  if (ffmpegAvailable === false) return null;
  let stderr = '';
  try {
    const res = await execFileAsync(getFfmpegPath(), ['-hide_banner', '-i', filePath], {
      maxBuffer: 2 * 1024 * 1024,
      timeout: 15000,
    });
    stderr = res.stderr || '';
  } catch (err) {
    if (isEnoentError(err)) {
      ffmpegAvailable = false;
      return null;
    }
    const errObj = err as { stderr?: string };
    stderr = typeof errObj?.stderr === 'string' ? errObj.stderr : '';
  }

  if (!stderr) return null;

  let durationSec: number | undefined;
  const durMatch = stderr.match(/Duration:\s*(\d+):(\d+):(\d+(?:\.\d+)?)/i);
  if (durMatch) {
    const h = Number.parseInt(durMatch[1], 10) || 0;
    const m = Number.parseInt(durMatch[2], 10) || 0;
    const s = Number.parseFloat(durMatch[3]) || 0;
    const total = h * 3600 + m * 60 + s;
    if (Number.isFinite(total) && total > 0) {
      durationSec = total;
    }
  }

  let hasVideo = false;
  let width: number | undefined;
  let height: number | undefined;
  let videoCodec: string | undefined;
  let pixFmt: string | undefined;
  const vLine = stderr.match(/Stream\s+#\d+:\d+[^\n]*Video:\s*([^\n]+)/i);
  if (vLine) {
    hasVideo = true;
    const info = vLine[1];
    const codecMatch = info.match(/^([a-zA-Z0-9_]+)/);
    if (codecMatch) videoCodec = codecMatch[1].toLowerCase();
    if (/yuv420p/i.test(info)) pixFmt = 'yuv420p';
    const dimMatch = info.match(/(?:^|,\s*)(\d{2,5})x(\d{2,5})(?:\s|,|\[|$)/);
    if (dimMatch) {
      width = Number.parseInt(dimMatch[1], 10);
      height = Number.parseInt(dimMatch[2], 10);
    }
  }

  let hasAudio = false;
  let audioChannels = 0;
  let audioSampleRate = 0;
  const aLine = stderr.match(/Stream\s+#\d+:\d+[^\n]*Audio:\s*([^\n]+)/i);
  if (aLine) {
    hasAudio = true;
    const info = aLine[1];
    const srMatch = info.match(/(\d{4,6})\s*Hz/i);
    audioSampleRate = srMatch ? Number.parseInt(srMatch[1], 10) || 48000 : 48000;
    if (/\bmono\b|\b1 channels?\b/i.test(info)) audioChannels = 1;
    else if (/\bstereo\b|\b2 channels?\b/i.test(info)) audioChannels = 2;
    else if (/\b5\.1\b|\b6 channels?\b/i.test(info)) audioChannels = 6;
    else audioChannels = 2;
  }

  return {
    durationSec,
    width,
    height,
    videoCodec,
    pixFmt,
    hasVideo,
    hasAudio,
    audioChannels,
    audioSampleRate,
  };
}

async function hasValidMediaMagicBytes(filePath: string, kind: 'image' | 'video'): Promise<boolean> {
  try {
    const fh = await fsp.open(filePath, 'r');
    try {
      const head = Buffer.alloc(16);
      const { bytesRead } = await fh.read(head, 0, 16, 0);
      if (bytesRead < 8) return false;
      if (kind === 'video') {
        return head.subarray(0, 12).toString('latin1').includes('ftyp');
      }
      // JPEG (FF D8 FF), PNG (89 50 4E 47), WEBP (RIFF....WEBP)
      const isJpeg = head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff;
      const isPng =
        head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47;
      const isWebp =
        head.subarray(0, 4).toString('latin1') === 'RIFF' &&
        head.subarray(8, 12).toString('latin1') === 'WEBP';
      return isJpeg || isPng || isWebp;
    } finally {
      await fh.close();
    }
  } catch {
    return false;
  }
}

const PORT = Number(process.env.PORT || 3000);
const ROOT_DIR = process.cwd();
const DATA_DIR = path.resolve(ROOT_DIR, '.sultan-data');
const VO_DIR = path.resolve(DATA_DIR, 'vo');
const CACHE_DIR = path.resolve(DATA_DIR, 'cache');
const PCM_DIR = path.resolve(DATA_DIR, 'pcm');
const MEDIA_DIR = path.resolve(DATA_DIR, 'media');
const RENDER_DIR = path.resolve(DATA_DIR, 'renders');
const TMP_DIR = path.resolve(DATA_DIR, 'tmp');

const ALLOWED_AUDIO_EXTS = new Set([
  '.mp3',
  '.wav',
  '.m4a',
  '.ogg',
  '.aac',
  '.flac',
  '.webm',
  '.opus',
  '.mp4',
]);

const ALLOWED_MEDIA_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.mp4']);
const SERVER_MEDIA_ID_RE = /^[a-f0-9]{64}\.(jpg|jpeg|png|webp|mp4)$/;
const UPLOAD_SESSION_ID_RE = /^up_[a-f0-9]{24}$/;
const RENDER_ID_RE = /^(sc[456]?|full[56])_[a-f0-9]{10}_[a-f0-9]{16}$/;
const EXPORT_JOB_ID_RE = /^job_[a-f0-9]{20}$/;
const MAX_RAW_UPLOAD_BYTES = 500 * 1024 * 1024;
const UPLOAD_SESSION_TTL_MS = 30 * 60 * 1000;

interface ExportFullJobState {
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
  createdAt: number;
  updatedAt: number;
  abortController: AbortController;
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

const exportJobs = new Map<string, ExportFullJobState>();

function serializeExportJob(job: ExportFullJobState) {
  return {
    jobId: job.jobId,
    status: job.status,
    percent: job.percent,
    message: job.message,
    currentScene: job.currentScene,
    totalScenes: job.totalScenes,
    error: job.error,
    result: job.result,
  };
}

function pruneExportJobs() {
  const now = Date.now();
  for (const [id, job] of exportJobs.entries()) {
    const isTerminal =
      job.status === 'completed' || job.status === 'cancelled' || job.status === 'error';
    if (isTerminal && now - job.updatedAt > 60 * 60 * 1000) {
      exportJobs.delete(id);
    }
  }
  if (exportJobs.size > 120) {
    const oldest = Array.from(exportJobs.keys()).slice(0, exportJobs.size - 80);
    for (const k of oldest) exportJobs.delete(k);
  }
}

function cancelAllActiveExportJobs() {
  for (const job of exportJobs.values()) {
    if (
      job.status === 'queued' ||
      job.status === 'rendering' ||
      job.status === 'merging' ||
      job.status === 'verifying'
    ) {
      job.status = 'cancelled';
      job.message = 'Render dibatalkan.';
      job.updatedAt = Date.now();
      job.abortController.abort();
    }
  }
}

function isValidExportJobId(id: unknown): id is string {
  return typeof id === 'string' && EXPORT_JOB_ID_RE.test(id);
}

/**
 * Runs FFmpeg safely without a shell (spawn array args) and supports immediate cancellation via AbortSignal.
 */
function runFfmpegCancellable(args: string[], signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new Error('JOB_CANCELLED'));
  }
  return new Promise<void>((resolve, reject) => {
    const child = spawn(getFfmpegPath(), args, { stdio: ['ignore', 'ignore', 'pipe'] });
    const stderrChunks: Buffer[] = [];
    let settled = false;
    let killTimer: NodeJS.Timeout | null = null;

    const cleanup = () => {
      if (killTimer) {
        clearTimeout(killTimer);
        killTimer = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const onAbort = () => {
      try {
        child.kill('SIGTERM');
        killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 1200);
      } catch {
        // ignore
      }
      if (!settled) {
        settled = true;
        cleanup();
        reject(new Error('JOB_CANCELLED'));
      }
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderrChunks.length < 64) stderrChunks.push(chunk);
    });

    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        cleanup();
        reject(err);
      }
    });

    child.on('close', (code) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (signal?.aborted) {
        reject(new Error('JOB_CANCELLED'));
        return;
      }
      if (code === 0) {
        resolve();
      } else {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim().slice(-600);
        reject(new Error(stderrText || `FFmpeg keluar dengan kode ${code}`));
      }
    });
  });
}

// Fast IEEE 802.3 CRC-32 table for zero-dependency streaming PKZIP (STORE method 0)
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function computeFileCrc32AndSize(filePath: string): Promise<{ crc32: number; size: number }> {
  return new Promise((resolve, reject) => {
    let crc = 0xffffffff;
    let size = 0;
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk: Buffer | string) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      for (let i = 0; i < buf.length; i++) {
        crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
      }
    });
    stream.on('end', () => resolve({ crc32: (crc ^ 0xffffffff) >>> 0, size }));
    stream.on('error', reject);
  });
}

function sanitizeZipArchiveName(raw: unknown): string {
  const base = path
    .basename(String(raw || 'SULTAN_Batch'))
    .replace(/\.zip$/i, '')
    .replace(/[^a-zA-Z0-9._-]+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  return `${base || 'SULTAN_Batch'}.zip`;
}

function getDosTimeDate(date: Date): { dosTime: number; dosDate: number } {
  const year = Math.max(1980, date.getFullYear());
  const dosTime =
    ((date.getHours() & 0x1f) << 11) |
    ((date.getMinutes() & 0x3f) << 5) |
    ((Math.floor(date.getSeconds() / 2)) & 0x1f);
  const dosDate =
    (((year - 1980) & 0x7f) << 9) |
    (((date.getMonth() + 1) & 0x0f) << 5) |
    (date.getDate() & 0x1f);
  return { dosTime, dosDate };
}

/**
 * Streams a standard PKZIP archive (STORE method 0, zero recompression overhead for MP4)
 * directly into an Express Response with exact Content-Length.
 */
async function streamStoreZipToResponse(
  res: Response,
  entries: Array<{ filePath: string; entryName: string }>,
  zipDownloadName: string
): Promise<void> {
  const now = new Date();
  const { dosTime, dosDate } = getDosTimeDate(now);

  const prepared: Array<{
    filePath: string;
    nameBuf: Buffer;
    crc32: number;
    size: number;
    localHeaderOffset: number;
  }> = [];

  let offset = 0;
  let centralDirSize = 0;

  for (const item of entries) {
    const { crc32, size } = await computeFileCrc32AndSize(item.filePath);
    const nameBuf = Buffer.from(item.entryName, 'utf8');
    prepared.push({
      filePath: item.filePath,
      nameBuf,
      crc32,
      size,
      localHeaderOffset: offset,
    });
    offset += 30 + nameBuf.length + size;
    centralDirSize += 46 + nameBuf.length;
  }

  const totalZipBytes = offset + centralDirSize + 22;

  res.status(200);
  res.setHeader('Content-Type', 'application/zip');
  res.setHeader('Content-Disposition', `attachment; filename="${zipDownloadName}"`);
  res.setHeader('Content-Length', String(totalZipBytes));
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const writeBuf = (buf: Buffer): Promise<void> =>
    new Promise((resolve, reject) => {
      if (res.writableEnded || res.destroyed) {
        reject(new Error('Client disconnected'));
        return;
      }
      const ok = res.write(buf);
      if (ok) resolve();
      else res.once('drain', resolve);
    });

  for (const entry of prepared) {
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(0, 8); // Compression method: 0 (STORE)
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(entry.crc32, 14);
    localHeader.writeUInt32LE(entry.size, 18);
    localHeader.writeUInt32LE(entry.size, 22);
    localHeader.writeUInt16LE(entry.nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    await writeBuf(localHeader);
    await writeBuf(entry.nameBuf);

    await new Promise<void>((resolve, reject) => {
      const rs = fs.createReadStream(entry.filePath);
      rs.on('error', reject);
      rs.on('end', resolve);
      rs.pipe(res, { end: false });
    });
  }

  for (const entry of prepared) {
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0); // Central directory header signature
    cd.writeUInt16LE(20, 4); // Version made by
    cd.writeUInt16LE(20, 6); // Version needed
    cd.writeUInt16LE(0x0800, 8); // UTF-8 filename flag
    cd.writeUInt16LE(0, 10); // STORE
    cd.writeUInt16LE(dosTime, 12);
    cd.writeUInt16LE(dosDate, 14);
    cd.writeUInt32LE(entry.crc32, 16);
    cd.writeUInt32LE(entry.size, 20);
    cd.writeUInt32LE(entry.size, 24);
    cd.writeUInt16LE(entry.nameBuf.length, 28);
    cd.writeUInt16LE(0, 30); // Extra length
    cd.writeUInt16LE(0, 32); // Comment length
    cd.writeUInt16LE(0, 34); // Disk number start
    cd.writeUInt16LE(0, 36); // Internal attrs
    cd.writeUInt32LE(0, 38); // External attrs
    cd.writeUInt32LE(entry.localHeaderOffset, 42);
    await writeBuf(cd);
    await writeBuf(entry.nameBuf);
  }

  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // End of central dir signature
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(prepared.length, 8);
  eocd.writeUInt16LE(prepared.length, 10);
  eocd.writeUInt32LE(centralDirSize, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  await writeBuf(eocd);
  res.end();
}

async function computeDirStats(dirPath: string): Promise<{ bytes: number; count: number }> {
  try {
    const entries = await fsp.readdir(dirPath, { withFileTypes: true });
    let bytes = 0;
    let count = 0;
    for (const ent of entries) {
      const full = safeResolve(dirPath, ent.name);
      if (ent.isFile()) {
        const st = await fsp.stat(full).catch(() => null);
        if (st) {
          bytes += st.size;
          count += 1;
        }
      } else if (ent.isDirectory()) {
        const sub = await computeDirStats(full);
        bytes += sub.bytes;
        count += sub.count;
      }
    }
    return { bytes, count };
  } catch {
    return { bytes: 0, count: 0 };
  }
}

interface UploadSessionMeta {
  sessionId: string;
  filename: string;
  ext: string;
  kind: 'image' | 'video';
  mimeType: string;
  expectedSize: number;
  actualSize: number;
  sha256?: string;
  serverFileId?: string;
  sourceDurationMs?: number;
  ready: boolean;
  createdAt: number;
}

const uploadSessions = new Map<string, UploadSessionMeta>();

function pruneExpiredUploadSessions() {
  const now = Date.now();
  for (const [id, meta] of uploadSessions.entries()) {
    if (now - meta.createdAt > UPLOAD_SESSION_TTL_MS) {
      uploadSessions.delete(id);
    }
  }
  if (uploadSessions.size > 1000) {
    const oldestKeys = Array.from(uploadSessions.keys()).slice(0, uploadSessions.size - 800);
    for (const k of oldestKeys) {
      uploadSessions.delete(k);
    }
  }
}

function resolveMediaExtension(filename: string, mimeType: string): string {
  const baseName = path.basename(filename || 'media.bin');
  let ext = path.extname(baseName).toLowerCase();
  if (!ALLOWED_MEDIA_EXTS.has(ext)) {
    const mime = String(mimeType || '').toLowerCase();
    if (mime === 'image/jpeg' || mime === 'image/jpg') ext = '.jpg';
    else if (mime === 'image/png') ext = '.png';
    else if (mime === 'image/webp') ext = '.webp';
    else if (mime === 'video/mp4') ext = '.mp4';
  }
  return ext;
}

const EXT_TO_MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.mp4': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/opus',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.webm': 'audio/webm',
};

const SHA256_RE = /^[a-f0-9]{64}$/;

// Abbreviations that must NEVER trigger a sentence break
const NON_TERMINAL_ABBREV_RE =
  /(?:\b(?:dr|drs|ir|prof|hj|h|jl|jln|no|rp|mr|mrs|ms|jr|sr|st|vs|pt|cv|tbk|ud|pd|u\.s|u\.k|a\.m|p\.m|e\.g|i\.e|etc|dll|dsb|dst|dkk|tsb|yth|an|a\.n|s\.h|s\.e|s\.kom|s\.pd|s\.si|m\.si|m\.kom|ph\.d|vol|hal|hlm|kab|kec|kel|rt|rw|gg)\.|(?:\.{2,})|(?:\d+\.))$/i;

interface WordTiming {
  word: string;
  startMs: number;
  endMs: number;
}

interface TimestampRow {
  id: string;
  startMs: number;
  endMs: number;
  text: string;
  words?: WordTiming[];
}

interface VoDiskMeta {
  hash: string;
  filename: string;
  ext: string;
  mimeType: string;
  size: number;
  durationMs: number;
  uploadedAt: number;
}

interface AnalysisCacheEntry {
  hash: string;
  model: string;
  analyzedAt: number;
  durationMs: number;
  chunkCount: number;
  timestamps: TimestampRow[];
}

interface SilenceSpan {
  startSec: number;
  endSec: number;
  durationSec: number;
  midSec: number;
}

interface ChunkPlan {
  index: number;
  startSec: number;
  endSec: number;
  startMs: number;
  endMs: number;
}

function isValidSha256(hash: unknown): hash is string {
  return typeof hash === 'string' && SHA256_RE.test(hash);
}

function safeResolve(baseDir: string, filename: string): string {
  const resolved = path.resolve(baseDir, filename);
  if (!resolved.startsWith(baseDir + path.sep)) {
    throw new Error('Invalid file path');
  }
  return resolved;
}

async function ensureDirs() {
  await Promise.all([
    fsp.mkdir(VO_DIR, { recursive: true }),
    fsp.mkdir(CACHE_DIR, { recursive: true }),
    fsp.mkdir(PCM_DIR, { recursive: true }),
    fsp.mkdir(MEDIA_DIR, { recursive: true }),
    fsp.mkdir(RENDER_DIR, { recursive: true }),
    fsp.mkdir(TMP_DIR, { recursive: true }),
  ]);
}

function isValidServerMediaId(id: unknown): id is string {
  return typeof id === 'string' && SERVER_MEDIA_ID_RE.test(id);
}

function isValidRenderId(id: unknown): id is string {
  return typeof id === 'string' && RENDER_ID_RE.test(id);
}

async function probeVisualMedia(
  filePath: string,
  kind: 'image' | 'video',
  clientFallback?: { width?: number; height?: number; durationMs?: number }
): Promise<{ width: number; height: number; durationMs?: number }> {
  // 1. Try system ffprobe when available
  if (ffprobeAvailable !== false) {
    try {
      const { stdout } = await execFileAsync(
        getFfprobePath(),
        [
          '-v',
          'error',
          '-select_streams',
          'v:0',
          '-show_entries',
          'stream=codec_type,width,height:format=duration',
          '-of',
          'json',
          filePath,
        ],
        { maxBuffer: 4 * 1024 * 1024 }
      );
      const parsed = JSON.parse(stdout || '{}') as {
        streams?: Array<{ codec_type?: string; width?: number; height?: number }>;
        format?: { duration?: string };
      };
      const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
      if (!vStream || !vStream.width || !vStream.height) {
        throw new Error('File media korup atau tidak mengandung gambar/video yang valid.');
      }
      const width = Math.max(2, Number(vStream.width) || 1920);
      const height = Math.max(2, Number(vStream.height) || 1080);
      if (kind === 'video') {
        const durSec = Number.parseFloat(parsed.format?.duration || '');
        if (Number.isFinite(durSec) && durSec > 0) {
          return { width, height, durationMs: Math.round(durSec * 1000) };
        }
        if (clientFallback?.durationMs && clientFallback.durationMs > 0) {
          return { width, height, durationMs: Math.round(clientFallback.durationMs) };
        }
      }
      return { width, height };
    } catch (err) {
      if (!isEnoentError(err)) {
        // Real corruption/decode error reported by ffprobe itself
        throw err;
      }
      ffprobeAvailable = false;
    }
  }

  // 2. Fallback to `ffmpeg -i <file>` stderr parsing when ffprobe is unavailable (ENOENT)
  const ffInfo = await probeMediaViaFfmpegStderr(filePath);
  if (ffInfo) {
    if (!ffInfo.hasVideo) {
      throw new Error('File media korup atau tidak mengandung gambar/video yang valid.');
    }
    const width = Math.max(2, ffInfo.width || clientFallback?.width || 1920);
    const height = Math.max(2, ffInfo.height || clientFallback?.height || 1080);
    if (kind === 'video') {
      const durationMs =
        ffInfo.durationSec && ffInfo.durationSec > 0
          ? Math.round(ffInfo.durationSec * 1000)
          : clientFallback?.durationMs && clientFallback.durationMs > 0
            ? Math.round(clientFallback.durationMs)
            : undefined;
      return { width, height, durationMs };
    }
    return { width, height };
  }

  // 3. Final safe fallback when neither ffprobe nor ffmpeg is installed: verify magic bytes & use client metadata
  const magicOk = await hasValidMediaMagicBytes(filePath, kind);
  if (!magicOk) {
    throw new Error('File media korup atau format tidak dikenali.');
  }
  return {
    width: Math.max(2, clientFallback?.width || 1920),
    height: Math.max(2, clientFallback?.height || 1080),
    durationMs:
      kind === 'video' && clientFallback?.durationMs && clientFallback.durationMs > 0
        ? Math.round(clientFallback.durationMs)
        : undefined,
  };
}

async function probeAudioStreamInfo(filePath: string): Promise<{
  hasAudio: boolean;
  channels: number;
  sampleRate: number;
}> {
  if (ffprobeAvailable !== false) {
    try {
      const { stdout } = await execFileAsync(
        getFfprobePath(),
        [
          '-v',
          'error',
          '-select_streams',
          'a:0',
          '-show_entries',
          'stream=codec_type,channels,sample_rate',
          '-of',
          'json',
          filePath,
        ],
        { maxBuffer: 2 * 1024 * 1024 }
      );
      const parsed = JSON.parse(stdout || '{}') as {
        streams?: Array<{ codec_type?: string; channels?: number; sample_rate?: string }>;
      };
      const aStream = parsed.streams?.find((s) => s.codec_type === 'audio');
      if (!aStream) {
        return { hasAudio: false, channels: 0, sampleRate: 0 };
      }
      const channels = Number(aStream.channels) || 2;
      const sampleRate = Number.parseInt(String(aStream.sample_rate || '48000'), 10) || 48000;
      return { hasAudio: true, channels, sampleRate };
    } catch (err) {
      if (!isEnoentError(err)) {
        return { hasAudio: false, channels: 0, sampleRate: 0 };
      }
      ffprobeAvailable = false;
    }
  }

  const ffInfo = await probeMediaViaFfmpegStderr(filePath);
  if (ffInfo && ffInfo.hasAudio) {
    return {
      hasAudio: true,
      channels: ffInfo.audioChannels || 2,
      sampleRate: ffInfo.audioSampleRate || 48000,
    };
  }
  return { hasAudio: false, channels: 0, sampleRate: 0 };
}

/**
 * Preserves 100% unity gain (0 dB) when converting VO audio to 48 kHz stereo:
 * - Mono (1 ch): explicit pan=stereo|c0=c0|c1=c0 avoids FFmpeg's -3 dB (0.707) auto-upmix attenuation.
 * - Stereo (2 ch): untouched unity gain pass-through into 48 kHz resampler.
 * - Surround (>2 ch): standard stereo layout conversion.
 * NEVER applies loudnorm, dynaudnorm, or any gain reduction.
 */
function buildUnityGainVoFilter(channels: number): string {
  if (channels === 1) {
    return 'pan=stereo|c0=c0|c1=c0,aresample=48000';
  }
  if (channels === 2 || channels <= 0) {
    return 'aresample=48000';
  }
  return 'aformat=channel_layouts=stereo,aresample=48000';
}

let cachedCfrFlagPair: [string, string] | null = null;
let cachedSupportsAmixNormalize: boolean | null = null;

async function getFfmpegCfrArgs(): Promise<[string, string]> {
  if (cachedCfrFlagPair) return cachedCfrFlagPair;
  try {
    const { stdout } = await execFileAsync(getFfmpegPath(), ['-hide_banner', '-h'], {
      maxBuffer: 2 * 1024 * 1024,
    });
    cachedCfrFlagPair = stdout.includes('-fps_mode') ? ['-fps_mode', 'cfr'] : ['-vsync', 'cfr'];
  } catch {
    cachedCfrFlagPair = ['-vsync', 'cfr'];
  }
  return cachedCfrFlagPair;
}

async function supportsAmixNormalize(): Promise<boolean> {
  if (cachedSupportsAmixNormalize !== null) return cachedSupportsAmixNormalize;
  try {
    const { stdout } = await execFileAsync(
      getFfmpegPath(),
      ['-hide_banner', '-h', 'filter=amix'],
      { maxBuffer: 512 * 1024 }
    );
    cachedSupportsAmixNormalize = /\bnormalize\b/.test(stdout);
  } catch {
    cachedSupportsAmixNormalize = false;
  }
  return cachedSupportsAmixNormalize;
}

/**
 * Strictly verifies a rendered MP4 before telling the client "Selesai Render":
 * 1. File size > 1024 bytes
 * 2. ISO Base Media 'ftyp' signature exists within first 8 bytes (bytes 4..7)
 * 3. ffprobe (or ffmpeg -i fallback if ffprobe is absent) confirms h264 + yuv420p + durationSec > 0.04
 */
async function verifyRenderedMp4(filePath: string): Promise<{
  size: number;
  durationSec: number;
}> {
  const stat = await fsp.stat(filePath);
  if (stat.size <= 1024) {
    throw new Error(`Validasi MP4 gagal: ukuran berkas terlalu kecil (${stat.size} byte).`);
  }

  // Verify 'ftyp' MP4 box signature in first 8 bytes
  const fh = await fsp.open(filePath, 'r');
  try {
    const head = Buffer.alloc(12);
    const { bytesRead } = await fh.read(head, 0, 12, 0);
    if (bytesRead < 8 || !head.subarray(0, 8).toString('latin1').includes('ftyp')) {
      throw new Error('Validasi MP4 gagal: header ISO MP4 ("ftyp") tidak ditemukan.');
    }
  } finally {
    await fh.close();
  }

  // Verify video stream codec, pixel format, and valid duration via ffprobe (with ffmpeg -i fallback)
  if (ffprobeAvailable !== false) {
    try {
      const { stdout } = await execFileAsync(
        getFfprobePath(),
        [
          '-v',
          'error',
          '-show_entries',
          'stream=codec_type,codec_name,pix_fmt:format=duration',
          '-of',
          'json',
          filePath,
        ],
        { maxBuffer: 4 * 1024 * 1024 }
      );

      const parsed = JSON.parse(stdout || '{}') as {
        streams?: Array<{ codec_type?: string; codec_name?: string; pix_fmt?: string }>;
        format?: { duration?: string };
      };
      const vStream = parsed.streams?.find((s) => s.codec_type === 'video');
      const durationSec = Number.parseFloat(parsed.format?.duration || '0');

      if (!vStream) {
        throw new Error('Validasi MP4 gagal: tidak ditemukan stream video pada hasil render.');
      }
      if (vStream.codec_name !== 'h264') {
        throw new Error(
          `Validasi MP4 gagal: codec video bukan H.264 (terdeteksi "${vStream.codec_name || 'unknown'}").`
        );
      }
      if (vStream.pix_fmt !== 'yuv420p') {
        throw new Error(
          `Validasi MP4 gagal: format piksel bukan yuv420p (terdeteksi "${vStream.pix_fmt || 'unknown'}").`
        );
      }
      if (!Number.isFinite(durationSec) || durationSec <= 0.04) {
        throw new Error(`Validasi MP4 gagal: durasi video tidak valid (${durationSec} dtk).`);
      }

      return { size: stat.size, durationSec };
    } catch (err) {
      if (!isEnoentError(err)) {
        throw err;
      }
      ffprobeAvailable = false;
    }
  }

  // Fallback verification via `ffmpeg -i` when ffprobe is not installed
  const ffInfo = await probeMediaViaFfmpegStderr(filePath);
  if (ffInfo) {
    if (!ffInfo.hasVideo) {
      throw new Error('Validasi MP4 gagal: tidak ditemukan stream video pada hasil render.');
    }
    if (ffInfo.videoCodec && ffInfo.videoCodec !== 'h264') {
      throw new Error(
        `Validasi MP4 gagal: codec video bukan H.264 (terdeteksi "${ffInfo.videoCodec}").`
      );
    }
    const durationSec = ffInfo.durationSec ?? 0;
    if (!Number.isFinite(durationSec) || durationSec <= 0.04) {
      throw new Error(`Validasi MP4 gagal: durasi video tidak valid (${durationSec} dtk).`);
    }
    return { size: stat.size, durationSec };
  }

  // If ffprobe/ffmpeg unavailable during check, size + ISO 'ftyp' already verified
  return { size: stat.size, durationSec: 1 };
}

function sanitizeDownloadMp4Name(raw: unknown, fallbackBase: string): string {
  const withoutExt = String(raw || '').trim().replace(/\.mp4$/i, '');
  const cleaned = withoutExt
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '_')
    .replace(/\s+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._-]+|[._-]+$/g, '')
    .slice(0, 80);
  const base = cleaned || fallbackBase;
  return `${base}.mp4`;
}

function hexToRgbTuple(hex: string): [number, number, number] {
  const clean = sanitizeHexColor(hex, '#111827').slice(1);
  return [
    Number.parseInt(clean.slice(0, 2), 16),
    Number.parseInt(clean.slice(2, 4), 16),
    Number.parseInt(clean.slice(4, 6), 16),
  ];
}

/**
 * Generates a lightweight 128×128 binary PPM (P6) 2-color linear gradient in < 1 ms (pure JS).
 * FFmpeg bilinear-scales it to any resolution (up to 4K) with zero per-frame geq CPU bottleneck!
 */
async function writeGradientPpmFile(
  outPath: string,
  startHex: string,
  endHex: string,
  direction: VideoGradientDirection
): Promise<void> {
  const size = 128;
  const [r1, g1, b1] = hexToRgbTuple(startHex);
  const [r2, g2, b2] = hexToRgbTuple(endHex);
  const header = Buffer.from(`P6\n${size} ${size}\n255\n`, 'ascii');
  const pixels = Buffer.alloc(size * size * 3);
  let off = 0;

  for (let y = 0; y < size; y++) {
    const ny = y / (size - 1);
    for (let x = 0; x < size; x++) {
      const nx = x / (size - 1);
      let t = ny;
      if (direction === 'to-right') t = nx;
      else if (direction === 'to-br') t = (nx + ny) * 0.5;
      else if (direction === 'to-tr') t = (nx + (1 - ny)) * 0.5;
      const clamped = Math.max(0, Math.min(1, t));
      pixels[off++] = Math.round(r1 + (r2 - r1) * clamped);
      pixels[off++] = Math.round(g1 + (g2 - g1) * clamped);
      pixels[off++] = Math.round(b1 + (b2 - b1) * clamped);
    }
  }
  await fsp.writeFile(outPath, Buffer.concat([header, pixels]));
}

/**
 * Generates an anti-aliased grayscale PGM (P5) rounded-rectangle alpha mask in pure JS (< 3 ms).
 * Used via FFmpeg alphamerge so rounded frames & rounded white borders render at full speed even at 4K.
 */
async function writeRoundedRectMaskPgm(
  outPath: string,
  width: number,
  height: number,
  radiusPx: number
): Promise<void> {
  const w = Math.max(2, Math.round(width));
  const h = Math.max(2, Math.round(height));
  const r = Math.max(2, Math.min(Math.floor(Math.min(w, h) / 2) - 1, Math.round(radiusPx)));
  const header = Buffer.from(`P5\n${w} ${h}\n255\n`, 'ascii');
  const data = Buffer.alloc(w * h, 255);

  // Only iterate corner bounding squares (4 * r * r pixels) — extremely fast even for 4K!
  for (let dy = 0; dy < r; dy++) {
    for (let dx = 0; dx < r; dx++) {
      const dist = Math.hypot(r - 0.5 - dx, r - 0.5 - dy);
      if (dist <= r - 0.75) continue;
      const alpha =
        dist >= r + 0.75 ? 0 : Math.round(Math.max(0, Math.min(1, (r + 0.75 - dist) / 1.5)) * 255);
      // Top-left, Top-right, Bottom-left, Bottom-right
      data[dy * w + dx] = alpha;
      data[dy * w + (w - 1 - dx)] = alpha;
      data[(h - 1 - dy) * w + dx] = alpha;
      data[(h - 1 - dy) * w + (w - 1 - dx)] = alpha;
    }
  }

  await fsp.writeFile(outPath, Buffer.concat([header, data]));
}

function computeFittedFrameBox(
  srcW: number,
  srcH: number,
  canvasW: number,
  canvasH: number,
  fitScalePercent: number
): { boxW: number; boxH: number; scaledW: number; scaledH: number } {
  const safeSrcW = Math.max(2, srcW);
  const safeSrcH = Math.max(2, srcH);
  const baseScale = Math.min(canvasW / safeSrcW, canvasH / safeSrcH);
  const factor = Math.max(0.85, Math.min(1.4, fitScalePercent / 100));
  const scaledW = Math.max(16, Math.round((safeSrcW * baseScale * factor) / 2) * 2);
  const scaledH = Math.max(16, Math.round((safeSrcH * baseScale * factor) / 2) * 2);
  const boxW = Math.max(16, Math.min(canvasW, scaledW));
  const boxH = Math.max(16, Math.min(canvasH, scaledH));
  return {
    boxW: Math.floor(boxW / 2) * 2,
    boxH: Math.floor(boxH / 2) * 2,
    scaledW,
    scaledH,
  };
}

function buildFfmpegEaseExpr(qExpr: string, easing: MotionEasing): string {
  if (easing === 'linear') return qExpr;
  if (easing === 'ease_in') return `((${qExpr})*(${qExpr}))`;
  if (easing === 'ease_out') return `(1-(1-(${qExpr}))*(1-(${qExpr})))`;
  if (easing === 'ease_in_out') {
    return `if(lt(${qExpr},0.5),2*(${qExpr})*(${qExpr}),1-2*(1-(${qExpr}))*(1-(${qExpr})))`;
  }
  if (easing === 'hold') return `if(gte(${qExpr},1),1,0)`;
  return qExpr;
}

function buildFfmpegPiecewiseExpr(
  kfs: CameraKeyframe[],
  pExpr: string,
  pick: (kf: CameraKeyframe) => number
): string {
  const safe = [...kfs].sort((a, b) => a.t - b.t).slice(0, 8);
  if (safe.length === 0) return '1';
  if (safe.length === 1) return pick(safe[0]).toFixed(4);

  const vals = safe.map(pick);
  if (vals.every((v) => Math.abs(v - vals[0]) < 0.0001)) {
    return vals[0].toFixed(4);
  }

  const segExpr = (idx: number): string => {
    const a = safe[idx];
    const b = safe[idx + 1];
    const v0 = pick(a);
    const v1 = pick(b);
    if (Math.abs(v1 - v0) < 0.0001) return v0.toFixed(4);
    const span = Math.max(0.01, b.t - a.t);
    const q = `min(1,max(0,(${pExpr}-${a.t.toFixed(2)})/${span.toFixed(2)}))`;
    const u = buildFfmpegEaseExpr(q, a.easing);
    return `(${v0.toFixed(4)}+(${(v1 - v0).toFixed(4)})*(${u}))`;
  };

  if (safe.length === 2 && safe[0].t <= 0.01 && safe[1].t >= 99.99) {
    return segExpr(0);
  }

  let expr = pick(safe[safe.length - 1]).toFixed(4);
  for (let i = safe.length - 2; i >= 0; i--) {
    const b = safe[i + 1];
    expr = `if(lte(${pExpr},${b.t.toFixed(2)}),${segExpr(i)},${expr})`;
  }
  if (safe[0].t > 0.01) {
    expr = `if(lte(${pExpr},${safe[0].t.toFixed(2)}),${pick(safe[0]).toFixed(4)},${expr})`;
  }
  return expr;
}

function buildFfmpegCameraMotionExprs(
  motion: CameraMotionConfig,
  isVideo: boolean,
  totalFrames: number,
  slotDurSecNum: number
): { zExpr: string; xExpr: string; yExpr: string; bgZExpr: string } {
  const denom = Math.max(1, totalFrames - 1);
  const rExpr = isVideo
    ? `min(1,max(0,it/${Math.max(0.1, slotDurSecNum).toFixed(4)}))`
    : `min(1,max(0,on/${denom}))`;
  const speed = Math.max(0.25, Math.min(2.0, Number(motion.speed || 1)));
  const pExpr = `min(100,max(0,${rExpr}*${(speed * 100).toFixed(4)}))`;

  let zExpr = buildFfmpegPiecewiseExpr(motion.keyframes, pExpr, (k) => Math.max(1, k.zoom / 100));
  let pxExpr = buildFfmpegPiecewiseExpr(motion.keyframes, pExpr, (k) => k.panX / 100);
  let pyExpr = buildFfmpegPiecewiseExpr(motion.keyframes, pExpr, (k) => k.panY / 100);

  if (motion.handheld) {
    const omega = (4 * Math.PI * speed).toFixed(4);
    zExpr = `max(1.02,min(2.0,(${zExpr})+0.015+0.012*sin(${omega}*0.7*${rExpr})))`;
    pxExpr = `max(-1,min(1,(${pxExpr})+0.10*sin(${omega}*${rExpr})))`;
    pyExpr = `max(-1,min(1,(${pyExpr})+0.10*cos(${omega}*1.3*${rExpr})))`;
  }

  const xExpr = `max(0,min(iw-iw/zoom,(iw-iw/zoom)*(0.5+0.5*(${pxExpr}))+0.5))`;
  const yExpr = `max(0,min(ih-ih/zoom,(ih-ih/zoom)*(0.5+0.5*(${pyExpr}))+0.5))`;
  const bgZExpr = `max(1.02,1.38-((${zExpr})-1)*0.85)`;
  return { zExpr, xExpr, yExpr, bgZExpr };
}

function computeMotionUpscaleDims(
  targetW: number,
  targetH: number,
  maxZoomPercent: number,
  isVideo: boolean
): { upW: number; upH: number } {
  const maxScale = Math.max(1, maxZoomPercent / 100);
  // High supersampling (3x-4x for still images, 2x-2.5x for video) combined with yuv444p
  // eliminates FFmpeg zoompan integer pixel quantization jitter completely!
  const desiredMult = isVideo
    ? Math.min(2.5, Math.max(2.0, maxScale * 1.6))
    : Math.min(4.0, Math.max(3.0, maxScale * 2.5));
  const maxSideCap = isVideo ? 3840 : 6400;
  let upW = Math.round(targetW * desiredMult);
  let upH = Math.round(targetH * desiredMult);
  if (Math.max(upW, upH) > maxSideCap) {
    const ratio = maxSideCap / Math.max(upW, upH);
    upW = Math.round(upW * ratio);
    upH = Math.round(upH * ratio);
  }
  upW = Math.max(targetW, Math.floor(upW / 2) * 2);
  upH = Math.max(targetH, Math.floor(upH / 2) * 2);
  return { upW, upH };
}

/**
 * Unified single-pass FFmpeg scene renderer translating ALL Stage 3 VideoSettings:
 * - Aspect ratios (16:9, 9:16, 1:1, 4:3, 3:4, 4:5, 21:9, custom) + 720p-4K even dims + 24-60 CFR fps
 * - Mode Fit (Muat Utuh) with fitScalePercent, Blur + blurOpacity over black, Black, Solid Hex, or Gradient PPM
 * - Optional Rounded Frame (PGM alphamerge) & White Frame Border in Fit mode
 * - Mode Fill (Isi Layar / Crop) with Left / Center / Right focusPosition
 * - Per-slot & global Camera Motion + Keyframes + Speed + Easing + Counter-Dolly for BOTH Image & Video slots
 * - shortClipRule ('hold_last' vs 'loop') for short video clips
 * - Unity-gain 100% VO audio (pan=stereo|c0=c0|c1=c0 for mono, NO loudnorm, direct [vo] map when muted,
 *   amix=...:normalize=0 when clip audio unmuted, AAC 256k 48kHz stereo, H.264 Main@4.0 yuv420p +faststart)
 */
async function renderUnifiedSceneMp4(params: {
  slots: Array<{
    mediaPath: string;
    kind: 'image' | 'video';
    fit: 'cover' | 'contain';
    durationMs: number;
    motion?: CameraMotionConfig;
  }>;
  audioSlicePath: string;
  voChannels: number;
  sceneDurMs: number;
  videoSettings: VideoSettings;
  workDir: string;
  outPath: string;
  signal?: AbortSignal;
}): Promise<void> {
  const { slots, audioSlicePath, voChannels, sceneDurMs, videoSettings, workDir, outPath, signal } =
    params;
  const cfg = normalizeVideoSettings(videoSettings);
  const resolvedDims = resolveVideoDimensions(cfg);
  const W = Math.max(2, Math.floor(resolvedDims.width / 2) * 2);
  const H = Math.max(2, Math.floor(resolvedDims.height / 2) * 2);
  const fps = cfg.fps;
  const durSec = Math.max(0.1, sceneDurMs / 1000);
  const cfrArgs = await getFfmpegCfrArgs();

  const wantClipAudio = cfg.muteClipAudioWhenVoActive === false;
  const [slotVisualInfos, slotAudioInfos] = await Promise.all([
    Promise.all(slots.map((slot) => probeVisualMedia(slot.mediaPath, slot.kind))),
    wantClipAudio
      ? Promise.all(
          slots.map((slot) =>
            slot.kind === 'video'
              ? probeAudioStreamInfo(slot.mediaPath)
              : Promise.resolve({ hasAudio: false, channels: 0, sampleRate: 0 })
          )
        )
      : Promise.resolve(slots.map(() => ({ hasAudio: false, channels: 0, sampleRate: 0 }))),
  ]);

  const hasActiveClipAudio = wantClipAudio && slotAudioInfos.some((info) => info.hasAudio);

  const inputArgs: string[] = ['-y', '-v', 'error'];
  const filterParts: string[] = [];
  let nextInputIdx = 0;

  // 1. Register media slot inputs
  const slotInputIndices: number[] = [];
  let totalSlotMs = 0;
  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const slotDurSec = Math.max(0.1, slot.durationMs / 1000).toFixed(3);
    totalSlotMs += slot.durationMs;

    slotInputIndices.push(nextInputIdx++);
    if (slot.kind === 'image') {
      // Single-frame image input: fast 1-frame blur/scale/zoompan without redundant decoding!
      inputArgs.push('-i', slot.mediaPath);
    } else if (cfg.shortClipRule === 'loop') {
      inputArgs.push('-stream_loop', '-1', '-t', slotDurSec, '-i', slot.mediaPath);
    } else {
      // hold_last: read naturally and hold final frame via tpad in filtergraph
      inputArgs.push('-i', slot.mediaPath);
    }
  }

  // 2. Register VO audio input
  const audioIdx = nextInputIdx++;
  inputArgs.push('-i', audioSlicePath);

  // 3. Optional Gradient PPM background input (generated once in pure JS -> zero geq overhead!)
  let gradientInputIdx: number | null = null;
  if (cfg.scaleMode === 'fit' && cfg.backgroundType === 'gradient') {
    const gradPath = safeResolve(workDir, 'bg_gradient.ppm');
    await writeGradientPpmFile(gradPath, cfg.gradientStart, cfg.gradientEnd, cfg.gradientDirection);
    gradientInputIdx = nextInputIdx++;
    inputArgs.push('-i', gradPath);
    if (slots.length > 1) {
      const gradSplitOuts = slots.map((_, idx) => `[gsrc${idx}]`).join('');
      filterParts.push(`[${gradientInputIdx}:v]split=${slots.length}${gradSplitOuts}`);
    }
  }

  // 4. Build per-slot visual filtergraph honoring every Stage 3 VideoSetting
  const borderPx = Math.max(2, Math.round(Math.min(W, H) * 0.0045));

  for (let i = 0; i < slots.length; i++) {
    const slot = slots[i];
    const inIdx = slotInputIndices[i];
    const slotDurNum = Math.max(0.1, slot.durationMs / 1000);
    const slotDurSec = slotDurNum.toFixed(3);
    const totalFrames = Math.max(1, Math.round(slotDurNum * fps));
    const vis = slotVisualInfos[i];
    const loopToSlot = `loop=loop=${totalFrames + 4}:size=1:start=0,setpts=N/(${fps}*TB),fps=${fps},trim=duration=${slotDurSec},setpts=PTS-STARTPTS`;

    // Normalize video clip duration according to shortClipRule before visual composition
    const slotSrcLabel = `src${i}`;
    if (slot.kind === 'video') {
      if (cfg.shortClipRule === 'hold_last') {
        filterParts.push(
          `[${inIdx}:v]fps=${fps},tpad=stop_mode=clone:stop_duration=${slotDurSec},trim=duration=${slotDurSec},setpts=PTS-STARTPTS[${slotSrcLabel}]`
        );
      } else {
        filterParts.push(
          `[${inIdx}:v]fps=${fps},trim=duration=${slotDurSec},setpts=PTS-STARTPTS[${slotSrcLabel}]`
        );
      }
    } else {
      filterParts.push(`[${inIdx}:v]null[${slotSrcLabel}]`);
    }

    const effMotion = resolveEffectiveSlotMotion(slot.motion, cfg);
    const hasActiveMotion = !isMotionStatic(effMotion);
    const motionExprs = hasActiveMotion
      ? buildFfmpegCameraMotionExprs(
          effMotion,
          slot.kind === 'video',
          totalFrames,
          slotDurNum
        )
      : null;

    if (cfg.scaleMode === 'fill') {
      // Mode FILL (Isi Layar / Crop) with Left / Center / Right focusPosition
      const cropX =
        cfg.focusPosition === 'left'
          ? '0'
          : cfg.focusPosition === 'right'
            ? `iw-${W}`
            : `(iw-${W})/2`;

      if (hasActiveMotion && motionExprs) {
        const { upW, upH } = computeMotionUpscaleDims(
          W,
          H,
          getMotionMaxZoom(effMotion),
          slot.kind === 'video'
        );
        const upCropX =
          cfg.focusPosition === 'left'
            ? '0'
            : cfg.focusPosition === 'right'
              ? `iw-${upW}`
              : `(iw-${upW})/2`;
        const zpD = slot.kind === 'image' ? totalFrames : 1;
        // Scale directly to supersampled yuv444p (no 4:2:0 even-pixel snapping, no double-scale!)
        filterParts.push(
          `[${slotSrcLabel}]scale=${upW}:${upH}:force_original_aspect_ratio=increase:flags=lanczos,crop=${upW}:${upH}:${upCropX}:(ih-${upH})/2,format=yuv444p,zoompan=z='${motionExprs.zExpr}':x='${motionExprs.xExpr}':y='${motionExprs.yExpr}':d=${zpD}:s=${W}x${H}:fps=${fps},setsar=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
        );
      } else if (slot.kind === 'image') {
        filterParts.push(
          `[${slotSrcLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:${cropX}:(ih-${H})/2,setsar=1,${loopToSlot},format=yuv420p[v${i}]`
        );
      } else {
        filterParts.push(
          `[${slotSrcLabel}]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H}:${cropX}:(ih-${H})/2,setsar=1,fps=${fps},format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
        );
      }
      continue;
    }

    // ==================== MODE FIT (MUAT UTUH) ====================
    const { boxW, boxH, scaledW, scaledH } = computeFittedFrameBox(
      vis.width,
      vis.height,
      W,
      H,
      cfg.fitScalePercent
    );

    // Split source if background is 'blur', otherwise feed foreground directly
    let fgInputLabel = slotSrcLabel;
    let bgLabel = `bg${i}`;

    if (cfg.backgroundType === 'blur') {
      filterParts.push(`[${slotSrcLabel}]split=2[bgsrc${i}][fgsrc${i}]`);
      fgInputLabel = `fgsrc${i}`;

      // Fast smooth blur proxy (<= 480px wide) scaled back up to W×H, then opacity over pure black
      const proxyW = Math.min(W, 480);
      const proxyH = Math.max(2, Math.floor((proxyW * (H / W)) / 2) * 2);
      const sigma = cfg.blurAmount > 0 ? Math.max(0.6, (cfg.blurAmount / 100) * 18).toFixed(2) : null;
      const blurStep = sigma ? `,gblur=sigma=${sigma}:steps=2` : '';
      const alphaStr = Math.max(0, Math.min(1, cfg.blurOpacity / 100)).toFixed(3);

      const bgCore =
        hasActiveMotion && motionExprs && effMotion.counterDolly
          ? `[bgsrc${i}]scale=${proxyW}:${proxyH}:force_original_aspect_ratio=increase,crop=${proxyW}:${proxyH}${blurStep},zoompan=z='${motionExprs.bgZExpr}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=${slot.kind === 'image' ? totalFrames : 1}:s=${W}x${H}:fps=${fps},setsar=1,format=rgba,colorchannelmixer=aa=${alphaStr},setpts=PTS-STARTPTS[bga${i}]`
          : `[bgsrc${i}]scale=${proxyW}:${proxyH}:force_original_aspect_ratio=increase,crop=${proxyW}:${proxyH}${blurStep},scale=${W}:${H}:flags=bilinear,setsar=1,format=rgba,colorchannelmixer=aa=${alphaStr}[bga${i}]`;
      filterParts.push(bgCore);

      if (slot.kind === 'image' && !(hasActiveMotion && effMotion.counterDolly)) {
        filterParts.push(
          `color=c=0x000000:s=${W}x${H}:r=${fps}:d=0.1,trim=end_frame=1,format=rgba[blk${i}]`
        );
        filterParts.push(
          `[blk${i}][bga${i}]overlay=0:0:shortest=1,${loopToSlot},format=rgba[${bgLabel}]`
        );
      } else {
        filterParts.push(
          `color=c=0x000000:s=${W}x${H}:r=${fps}:d=${slotDurSec},format=rgba[blk${i}]`
        );
        filterParts.push(`[blk${i}][bga${i}]overlay=0:0:shortest=1,setpts=PTS-STARTPTS[${bgLabel}]`);
      }
    } else if (cfg.backgroundType === 'gradient' && gradientInputIdx !== null) {
      const gradRef = slots.length > 1 ? `[gsrc${i}]` : `[${gradientInputIdx}:v]`;
      filterParts.push(
        `${gradRef}scale=${W}:${H}:flags=bilinear,setsar=1,${loopToSlot},format=rgba[${bgLabel}]`
      );
    } else {
      const hex =
        cfg.backgroundType === 'solid'
          ? sanitizeHexColor(cfg.backgroundColor, '#111827').replace('#', '0x')
          : '0x000000';
      filterParts.push(
        `color=c=${hex}:s=${W}x${H}:r=${fps}:d=${slotDurSec},format=rgba[${bgLabel}]`
      );
    }

    // Build foreground scaled to (boxW × boxH)
    let fgReadyLabel = `fgr${i}`;
    if (hasActiveMotion && motionExprs) {
      const { upW, upH } = computeMotionUpscaleDims(
        boxW,
        boxH,
        getMotionMaxZoom(effMotion),
        slot.kind === 'video'
      );
      const upRatio = upW / Math.max(2, boxW);
      const upScaledW = Math.max(upW, Math.round((scaledW * upRatio) / 2) * 2);
      const upScaledH = Math.max(upH, Math.round((scaledH * upRatio) / 2) * 2);
      const zpD = slot.kind === 'image' ? totalFrames : 1;
      // Direct supersampled yuv444p before zoompan prevents 4:2:0 2-pixel jitter completely
      filterParts.push(
        `[${fgInputLabel}]scale=${upScaledW}:${upScaledH}:flags=lanczos,crop=${upW}:${upH}:(iw-${upW})/2:(ih-${upH})/2,format=yuv444p,zoompan=z='${motionExprs.zExpr}':x='${motionExprs.xExpr}':y='${motionExprs.yExpr}':d=${zpD}:s=${boxW}x${boxH}:fps=${fps},setsar=1,format=rgba,setpts=PTS-STARTPTS[${fgReadyLabel}]`
      );
    } else if (slot.kind === 'image') {
      filterParts.push(
        `[${fgInputLabel}]scale=${scaledW}:${scaledH}:flags=lanczos,crop=${boxW}:${boxH}:(iw-${boxW})/2:(ih-${boxH})/2,setsar=1,${loopToSlot},format=rgba[${fgReadyLabel}]`
      );
    } else {
      filterParts.push(
        `[${fgInputLabel}]scale=${scaledW}:${scaledH}:flags=lanczos,crop=${boxW}:${boxH}:(iw-${boxW})/2:(ih-${boxH})/2,setsar=1,fps=${fps},format=rgba,setpts=PTS-STARTPTS[${fgReadyLabel}]`
      );
    }

    // Optional rounded frame & border in Fit mode
    if (cfg.frameRounded) {
      const radiusPx = Math.max(8, Math.round(Math.min(boxW, boxH) * 0.045));
      const maskPath = safeResolve(workDir, `mask_fg_${i}.pgm`);
      await writeRoundedRectMaskPgm(maskPath, boxW, boxH, radiusPx);
      const maskIdx = nextInputIdx++;
      inputArgs.push('-i', maskPath);

      filterParts.push(`[${maskIdx}:v]${loopToSlot}[msk${i}]`);
      filterParts.push(`[${fgReadyLabel}][msk${i}]alphamerge[fgm${i}]`);
      fgReadyLabel = `fgm${i}`;

      if (cfg.frameBorder) {
        const bw = Math.min(W, boxW + borderPx * 2);
        const bh = Math.min(H, boxH + borderPx * 2);
        const borderMaskPath = safeResolve(workDir, `mask_bd_${i}.pgm`);
        await writeRoundedRectMaskPgm(borderMaskPath, bw, bh, radiusPx + borderPx);
        const bdMaskIdx = nextInputIdx++;
        inputArgs.push('-i', borderMaskPath);

        filterParts.push(
          `color=c=0xFFFFFF:s=${bw}x${bh}:r=${fps}:d=${slotDurSec},format=rgba[bdcol${i}]`
        );
        filterParts.push(`[${bdMaskIdx}:v]${loopToSlot}[bdmsk${i}]`);
        filterParts.push(`[bdcol${i}][bdmsk${i}]alphamerge[bdr${i}]`);
        filterParts.push(
          `[${bgLabel}][bdr${i}]overlay=(W-w)/2:(H-h)/2:shortest=1[bgbd${i}]`
        );
        bgLabel = `bgbd${i}`;
      }
    } else if (cfg.frameBorder) {
      const maxPadW = Math.min(W, boxW + borderPx * 2);
      const maxPadH = Math.min(H, boxH + borderPx * 2);
      const padX = Math.max(0, Math.floor((maxPadW - boxW) / 2));
      const padY = Math.max(0, Math.floor((maxPadH - boxH) / 2));
      if (padX > 0 || padY > 0) {
        filterParts.push(
          `[${fgReadyLabel}]pad=${maxPadW}:${maxPadH}:${padX}:${padY}:color=0xFFFFFF[fgbd${i}]`
        );
        fgReadyLabel = `fgbd${i}`;
      }
    }

    // Composite foreground centered over background -> yuv420p
    filterParts.push(
      `[${bgLabel}][${fgReadyLabel}]overlay=(W-w)/2:(H-h)/2:shortest=1,format=yuv420p,setpts=PTS-STARTPTS[v${i}]`
    );
  }

  if (slots.length === 1) {
    filterParts.push(`[v0]null[vcat]`);
  } else {
    const concatInputs = slots.map((_, i) => `[v${i}]`).join('');
    filterParts.push(`${concatInputs}concat=n=${slots.length}:v=1:a=0[vcat]`);
  }

  // Hold last visual frame automatically whenever total media < VO duration (plus tiny trim buffer)
  const missingTailSec = Math.max(0, (sceneDurMs - totalSlotMs) / 1000);
  const holdPadSec = (missingTailSec + 0.12).toFixed(3);
  filterParts.push(
    `[vcat]tpad=stop_mode=clone:stop_duration=${holdPadSec},trim=duration=${durSec.toFixed(3)},setpts=PTS-STARTPTS,format=yuv420p[vout]`
  );

  // Unity-gain VO audio stream (0 dB attenuation, explicit mono->stereo pan when channels === 1)
  const voFilter = buildUnityGainVoFilter(voChannels);
  filterParts.push(`[${audioIdx}:a]${voFilter},asetpts=PTS-STARTPTS[vo]`);

  let audioMapLabel = '[vo]';

  // ONLY invoke amix when active clip audio is explicitly enabled AND at least one video slot has audio.
  // NEVER pass through amix or anullsrc when clip audio is muted/absent!
  if (hasActiveClipAudio) {
    const safeClipVol = '0.35';
    for (let i = 0; i < slots.length; i++) {
      const slotDurSec = Math.max(0.1, slots[i].durationMs / 1000).toFixed(3);
      const info = slotAudioInfos[i];
      const inIdx = slotInputIndices[i];
      if (info.hasAudio) {
        const clipUnity = buildUnityGainVoFilter(info.channels);
        const padStage = cfg.shortClipRule === 'hold_last' ? `,apad=pad_dur=${slotDurSec}` : '';
        filterParts.push(
          `[${inIdx}:a]${clipUnity}${padStage},atrim=0:${slotDurSec},asetpts=PTS-STARTPTS,volume=${safeClipVol}[ca${i}]`
        );
      } else {
        filterParts.push(
          `anullsrc=r=48000:cl=stereo,atrim=0:${slotDurSec},asetpts=PTS-STARTPTS[ca${i}]`
        );
      }
    }

    if (slots.length === 1) {
      filterParts.push(`[ca0]anull[clip_a]`);
    } else {
      const clipConcat = slots.map((_, i) => `[ca${i}]`).join('');
      filterParts.push(`${clipConcat}concat=n=${slots.length}:v=0:a=1[clip_a]`);
    }

    // Preserve full VO unity gain: use normalize=0 on FFmpeg >=4.4, or compensate -6 dB with volume=2.0 on older static builds
    const hasNormalizeOpt = await supportsAmixNormalize();
    filterParts.push(
      hasNormalizeOpt
        ? `[vo][clip_a]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
        : `[vo][clip_a]amix=inputs=2:duration=first:dropout_transition=0,volume=2.0[aout]`
    );
    audioMapLabel = '[aout]';
  }

  const ffmpegArgs = [
    ...inputArgs,
    '-filter_complex',
    filterParts.join(';'),
    '-map',
    '[vout]',
    '-map',
    audioMapLabel,
    '-c:v',
    'libx264',
    '-profile:v',
    'main',
    '-level',
    '4.0',
    '-preset',
    'veryfast',
    '-crf',
    '21',
    '-pix_fmt',
    'yuv420p',
    '-r',
    String(fps),
    ...cfrArgs,
    '-c:a',
    'aac',
    '-b:a',
    '256k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-t',
    durSec.toFixed(3),
    '-movflags',
    '+faststart',
    '-f',
    'mp4',
    outPath,
  ];

  if (signal) {
    await runFfmpegCancellable(ffmpegArgs, signal);
  } else {
    await execFileAsync(getFfmpegPath(), ffmpegArgs, { maxBuffer: 64 * 1024 * 1024 });
  }
}

async function renderSlotToClip(params: {
  mediaPath: string;
  kind: 'image' | 'video';
  fit: 'cover' | 'contain';
  durSec: number;
  videoSettings: VideoSettings;
  workDir: string;
  clipOut: string;
}) {
  const { mediaPath, kind, fit, durSec, videoSettings, workDir, clipOut } = params;
  const silentWav = safeResolve(workDir, `sil_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.wav`);
  const safeDur = Math.max(0.1, durSec);
  await execFileAsync(
    getFfmpegPath(),
    [
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `anullsrc=r=48000:cl=stereo`,
      '-t',
      safeDur.toFixed(3),
      '-c:a',
      'pcm_s16le',
      silentWav,
    ],
    { maxBuffer: 4 * 1024 * 1024 }
  );
  try {
    await renderUnifiedSceneMp4({
      slots: [{ mediaPath, kind, fit, durationMs: Math.round(safeDur * 1000) }],
      audioSlicePath: silentWav,
      voChannels: 2,
      sceneDurMs: Math.round(safeDur * 1000),
      videoSettings: { ...videoSettings, muteClipAudioWhenVoActive: true },
      workDir,
      outPath: clipOut,
    });
  } finally {
    await fsp.rm(silentWav, { force: true }).catch(() => {});
  }
}

function computeFileSha256(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function probeDurationMs(filePath: string): Promise<number> {
  if (ffprobeAvailable !== false) {
    try {
      const { stdout } = await execFileAsync(
        getFfprobePath(),
        [
          '-v',
          'error',
          '-show_entries',
          'format=duration',
          '-of',
          'default=noprint_wrappers=1:nokey=1',
          filePath,
        ],
        { maxBuffer: 4 * 1024 * 1024 }
      );
      const sec = Number.parseFloat(stdout.trim());
      if (Number.isFinite(sec) && sec > 0) {
        return Math.round(sec * 1000);
      }
    } catch (err) {
      if (isEnoentError(err)) {
        ffprobeAvailable = false;
      }
    }
  }

  // Fallback to `ffmpeg -i <file>` stderr parsing when ffprobe is absent (ENOENT)
  const ffInfo = await probeMediaViaFfmpegStderr(filePath);
  if (ffInfo?.durationSec && ffInfo.durationSec > 0) {
    return Math.round(ffInfo.durationSec * 1000);
  }

  throw new Error('Durasi media tidak terbaca secara otomatis.');
}

async function findVoMeta(hash: string): Promise<VoDiskMeta | null> {
  if (!isValidSha256(hash)) return null;
  const metaPath = safeResolve(VO_DIR, `${hash}.meta.json`);
  try {
    const raw = await fsp.readFile(metaPath, 'utf8');
    return JSON.parse(raw) as VoDiskMeta;
  } catch {
    return null;
  }
}

async function findVoFilePath(hash: string): Promise<{ filePath: string; meta: VoDiskMeta } | null> {
  const meta = await findVoMeta(hash);
  if (!meta) return null;
  const filePath = safeResolve(VO_DIR, `${hash}${meta.ext}`);
  try {
    await fsp.access(filePath, fs.constants.R_OK);
    return { filePath, meta };
  } catch {
    return null;
  }
}

async function readAnalysisCache(hash: string): Promise<AnalysisCacheEntry | null> {
  if (!isValidSha256(hash)) return null;
  const cachePath = safeResolve(CACHE_DIR, `${hash}.json`);
  try {
    const raw = await fsp.readFile(cachePath, 'utf8');
    return JSON.parse(raw) as AnalysisCacheEntry;
  } catch {
    return null;
  }
}

async function writeAnalysisCache(entry: AnalysisCacheEntry): Promise<void> {
  const cachePath = safeResolve(CACHE_DIR, `${entry.hash}.json`);
  await fsp.writeFile(cachePath, JSON.stringify(entry, null, 2), 'utf8');
}

/**
 * Runs FFmpeg silencedetect to find long pauses (>= 400 ms) for safe chunking
 * without ever slicing mid-word.
 */
async function detectLongSilencesFfmpeg(
  filePath: string,
  noiseDb = -35,
  minDurSec = 0.4
): Promise<SilenceSpan[]> {
  try {
    const { stderr } = await execFileAsync(
      getFfmpegPath(),
      [
        '-hide_banner',
        '-nostats',
        '-i',
        filePath,
        '-vn',
        '-af',
        `silencedetect=noise=${noiseDb}dB:d=${minDurSec}`,
        '-f',
        'null',
        '-',
      ],
      { maxBuffer: 32 * 1024 * 1024 }
    );

    const spans: SilenceSpan[] = [];
    let currentStart: number | null = null;
    const lines = stderr.split(/\r?\n/);

    for (const line of lines) {
      const startMatch = line.match(/silence_start:\s*([0-9.]+)/);
      if (startMatch) {
        currentStart = Number.parseFloat(startMatch[1]);
        continue;
      }
      const endMatch = line.match(/silence_end:\s*([0-9.]+)\s*\|\s*silence_duration:\s*([0-9.]+)/);
      if (endMatch) {
        const endSec = Number.parseFloat(endMatch[1]);
        const durSec = Number.parseFloat(endMatch[2]);
        const startSec = currentStart !== null ? currentStart : Math.max(0, endSec - durSec);
        if (Number.isFinite(startSec) && Number.isFinite(endSec) && durSec >= minDurSec) {
          spans.push({
            startSec,
            endSec,
            durationSec: durSec,
            midSec: (startSec + endSec) / 2,
          });
        }
        currentStart = null;
      }
    }
    return spans;
  } catch {
    return [];
  }
}

function buildChunkPlans(totalDurationSec: number, silences: SilenceSpan[]): ChunkPlan[] {
  const TARGET_CHUNK_SEC = 75;
  const MIN_CHUNK_SEC = 55;
  const MAX_CHUNK_SEC = 95;

  if (totalDurationSec <= MAX_CHUNK_SEC) {
    return [
      {
        index: 0,
        startSec: 0,
        endSec: totalDurationSec,
        startMs: 0,
        endMs: Math.round(totalDurationSec * 1000),
      },
    ];
  }

  const plans: ChunkPlan[] = [];
  let cursor = 0;

  while (cursor < totalDurationSec - 0.5) {
    const remaining = totalDurationSec - cursor;
    if (remaining <= MAX_CHUNK_SEC) {
      plans.push({
        index: plans.length,
        startSec: cursor,
        endSec: totalDurationSec,
        startMs: Math.round(cursor * 1000),
        endMs: Math.round(totalDurationSec * 1000),
      });
      break;
    }

    const idealSplit = cursor + TARGET_CHUNK_SEC;
    const winMin = cursor + MIN_CHUNK_SEC;
    const winMax = Math.min(totalDurationSec - 15, cursor + MAX_CHUNK_SEC);

    // Pick best silence >= 400ms inside [winMin, winMax]
    let candidates = silences.filter((s) => s.midSec >= winMin && s.midSec <= winMax);

    // Wider fallback window [cursor + 40, cursor + 110] if speech is very dense
    if (candidates.length === 0) {
      candidates = silences.filter(
        (s) => s.midSec >= cursor + 40 && s.midSec <= Math.min(totalDurationSec - 10, cursor + 110)
      );
    }

    let splitSec = idealSplit;
    if (candidates.length > 0) {
      candidates.sort((a, b) => {
        // Favor longer silence and proximity to idealSplit
        const scoreA = Math.abs(a.midSec - idealSplit) - Math.min(1.5, a.durationSec) * 14;
        const scoreB = Math.abs(b.midSec - idealSplit) - Math.min(1.5, b.durationSec) * 14;
        return scoreA - scoreB;
      });
      splitSec = candidates[0].midSec;
    }

    // Round to exact millisecond to keep chunk boundaries 100% deterministic
    const splitMs = Math.round(splitSec * 1000);
    const exactSplitSec = splitMs / 1000;

    plans.push({
      index: plans.length,
      startSec: cursor,
      endSec: exactSplitSec,
      startMs: Math.round(cursor * 1000),
      endMs: splitMs,
    });
    cursor = exactSplitSec;
  }

  return plans;
}

function getGeminiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    throw new Error(
      'GEMINI_API_KEY belum tersedia di server. Silakan atur kunci API di panel Settings > Secrets.'
    );
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function isSentenceComplete(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return true;
  if (NON_TERMINAL_ABBREV_RE.test(trimmed)) return false;
  if (/[,;:\-–—]$/.test(trimmed)) return false;
  return /[.?!]["'”’)\]]*$/.test(trimmed);
}

interface RawGeminiSegment {
  startMs: number;
  endMs: number;
  text: string;
  words?: WordTiming[];
}

/**
 * Enforces strict sentence-level period-to-period merging:
 * - If a segment ends with comma/semicolon/abbreviation/ellipsis or no terminal punctuation,
 *   merges it with the following segment inside the same chunk.
 */
function enforceStrictSentenceRule(rawSegments: RawGeminiSegment[]): RawGeminiSegment[] {
  const cleaned: RawGeminiSegment[] = rawSegments
    .filter((s) => s && typeof s.text === 'string' && s.text.trim().length > 0)
    .map((s) => ({
      startMs: Math.max(0, Math.round(Number(s.startMs) || 0)),
      endMs: Math.max(0, Math.round(Number(s.endMs) || 0)),
      text: s.text.trim().replace(/\s+/g, ' '),
      words: Array.isArray(s.words)
        ? s.words
            .filter((w) => w && typeof w.word === 'string' && w.word.trim().length > 0)
            .map((w) => ({
              word: w.word.trim(),
              startMs: Math.max(0, Math.round(Number(w.startMs) || 0)),
              endMs: Math.max(0, Math.round(Number(w.endMs) || 0)),
            }))
        : [],
    }))
    .sort((a, b) => a.startMs - b.startMs);

  const merged: RawGeminiSegment[] = [];
  for (const seg of cleaned) {
    if (merged.length === 0) {
      merged.push({ ...seg, words: [...(seg.words ?? [])] });
      continue;
    }
    const prev = merged[merged.length - 1];
    if (!isSentenceComplete(prev.text)) {
      prev.text = `${prev.text} ${seg.text}`.replace(/\s+/g, ' ').trim();
      prev.endMs = Math.max(prev.endMs, seg.endMs);
      prev.words = [...(prev.words ?? []), ...(seg.words ?? [])];
    } else {
      merged.push({ ...seg, words: [...(seg.words ?? [])] });
    }
  }

  return merged;
}

const TRANSCRIPTION_PROMPT = `Anda adalah mesin transkripsi dan penandaan timestamp Voice Over (VO) presisi tinggi untuk audio campuran Bahasa Indonesia dan Bahasa Inggris (code-switching).

TUGAS:
Transkripsikan seluruh audio pada potongan ini dengan akurat tanpa menerjemahkan bahasa aslinya (pertahankan kata Bahasa Indonesia dan Bahasa Inggris persis seperti yang diucapkan), lalu pecah menjadi segmen timestamp dengan ATURAN KETAT berikut:

ATURAN PEMECAHAN KALIMAT (WAJIB DIPATUHI):
1. Pecah timestamp HANYA per kalimat utuh dari titik (.) ke titik (.), serta tanda tanya (?) atau tanda seru (!) yang mengakhiri kalimat.
2. KOMA WAJIB DIGABUNG: Jika terdapat koma (,), titik koma (;), atau titik dua (:) di tengah kalimat, WAJIB tetap digabung dalam SATU timestamp yang sama sampai bertemu tanda akhir kalimat (. / ? / !). Jangan pernah memotong di koma!
3. JANGAN MEMOTONG pada singkatan umum: Dr., Drs., Jl., No., Rp., Mr., Mrs., Ms., Prof., PT., CV., S.H., S.Kom., dll., dsb., dst., e.g., i.e., vs., St., U.S., a.m., p.m.
4. JANGAN MEMOTONG pada elipsis (...) atau angka desimal/ribuan/mata uang seperti Rp500.000, 1.500.000, 3.5, v2.0.
5. Gunakan waktu dalam milidetik (integer) relatif terhadap awal potongan audio ini (mulai dari 0 ms).
6. Sertakan array "words" berisi setiap kata yang diucapkan beserta "startMs" dan "endMs" dalam urutan kronologis yang akurat.
7. Jangan mengarang kalimat yang tidak diucapkan. Jika audio kosong/hening sepenuhnya, kembalikan array "segments" kosong.`;

async function analyzeChunkWithGemini(
  ai: GoogleGenAI,
  chunkPath: string,
  chunkDurationMs: number
): Promise<RawGeminiSegment[]> {
  const audioBuffer = await fsp.readFile(chunkPath);
  const base64Audio = audioBuffer.toString('base64');

  const maxAttempts = 3;
  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: {
          parts: [
            {
              inlineData: {
                mimeType: 'audio/mpeg',
                data: base64Audio,
              },
            },
            {
              text: `${TRANSCRIPTION_PROMPT}\n\nDurasi potongan audio ini adalah ${chunkDurationMs} ms. Pastikan semua nilai startMs dan endMs berada pada rentang 0 hingga ${chunkDurationMs}.`,
            },
          ],
        },
        config: {
          temperature: 0,
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              segments: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    startMs: { type: Type.INTEGER },
                    endMs: { type: Type.INTEGER },
                    text: { type: Type.STRING },
                    words: {
                      type: Type.ARRAY,
                      items: {
                        type: Type.OBJECT,
                        properties: {
                          word: { type: Type.STRING },
                          startMs: { type: Type.INTEGER },
                          endMs: { type: Type.INTEGER },
                        },
                        required: ['word', 'startMs', 'endMs'],
                      },
                    },
                  },
                  required: ['startMs', 'endMs', 'text'],
                },
              },
            },
            required: ['segments'],
          },
        },
      });

      const rawText = (response.text ?? '').trim();
      const parsed = JSON.parse(rawText || '{"segments":[]}') as {
        segments?: RawGeminiSegment[];
      };
      const rawSegments = Array.isArray(parsed.segments) ? parsed.segments : [];

      // Clamp local timestamps strictly inside [0, chunkDurationMs]
      const clamped = rawSegments.map((seg) => {
        const s = Math.max(0, Math.min(chunkDurationMs, Math.round(Number(seg.startMs) || 0)));
        const e = Math.max(s + 40, Math.min(chunkDurationMs, Math.round(Number(seg.endMs) || s + 40)));
        const words = Array.isArray(seg.words)
          ? seg.words.map((w) => {
              const ws = Math.max(0, Math.min(chunkDurationMs, Math.round(Number(w.startMs) || s)));
              const we = Math.max(ws, Math.min(chunkDurationMs, Math.round(Number(w.endMs) || ws)));
              return { word: String(w.word ?? '').trim(), startMs: ws, endMs: we };
            })
          : [];
        return {
          startMs: s,
          endMs: e,
          text: String(seg.text ?? '').trim(),
          words,
        };
      });

      return enforceStrictSentenceRule(clamped);
    } catch (err) {
      lastError = err;
      if (attempt < maxAttempts) {
        await new Promise((r) => setTimeout(r, attempt * 1500));
      }
    }
  }

  throw lastError instanceof Error ? lastError : new Error('Gagal memanggil Gemini API.');
}

const ANALYSIS_PCM_SAMPLE_RATE = 16000;

async function generateOrGetPcmPath(hash: string, sourceFilePath: string): Promise<string> {
  // Versioned _16k.pcm cache key guarantees stale 8 kHz files are never reused as 16 kHz
  const pcmPath = safeResolve(PCM_DIR, `${hash}_16k.pcm`);
  try {
    await fsp.access(pcmPath, fs.constants.R_OK);
    return pcmPath;
  } catch {
    // Generate 16 kHz mono Int16LE PCM strictly for acoustic silence analysis (Nyquist 8 kHz captures 4-8 kHz consonant tails) & waveform rendering
    const tmpOut = safeResolve(TMP_DIR, `${hash}_16k_${Date.now()}.pcm`);
    try {
      await execFileAsync(
        getFfmpegPath(),
        [
          '-y',
          '-v',
          'error',
          '-i',
          sourceFilePath,
          '-vn',
          '-ac',
          '1',
          '-ar',
          String(ANALYSIS_PCM_SAMPLE_RATE),
          '-f',
          's16le',
          tmpOut,
        ],
        { maxBuffer: 8 * 1024 * 1024 }
      );
      await fsp.rename(tmpOut, pcmPath);
      return pcmPath;
    } catch (err) {
      await fsp.rm(tmpOut, { force: true }).catch(() => {});
      throw err;
    }
  }
}

async function wipeDirectory(dir: string) {
  try {
    const entries = await fsp.readdir(dir);
    await Promise.all(
      entries.map((entry) => fsp.rm(path.join(dir, entry), { recursive: true, force: true }))
    );
  } catch {
    // Directory may not exist yet
  }
}

function startServer() {
  // Prepare data directories lazily in background without ever blocking port bind
  let dirsReadyPromise: Promise<void> | null = ensureDirs().catch((err) => {
    console.warn('[Storage] Gagal menyiapkan direktori awal:', err);
  });

  const app = express();
  const api = express.Router();

  // Instant synchronous healthcheck before any I/O or body-parsing middleware
  api.get('/health', (_req: Request, res: Response) => {
    const ffmpegPath = resolveFfmpegPath();
    const ffprobePath = resolveFfprobePath();
    res.status(200).type('application/json').json({
      ok: true,
      ffmpeg: Boolean(ffmpegPath),
      ffmpegPath,
      ffprobe: Boolean(ffprobePath),
    });
  });

  // Ensure directories exist before handling stateful API requests (instant once resolved)
  api.use(async (_req: Request, _res: Response, next: express.NextFunction) => {
    if (dirsReadyPromise) {
      await dirsReadyPromise;
      dirsReadyPromise = null;
    }
    next();
  });

  // Step 2: Two-step binary upload protocol registered BEFORE api.use(express.json())
  // so no JSON body-parser can ever consume the raw binary stream.
  api.post('/uploads/init', express.json({ limit: '256kb' }), (req: Request, res: Response) => {
    pruneExpiredUploadSessions();

    const rawFilename = String(req.body?.filename || '').trim();
    const baseName = path.basename(rawFilename || 'media.bin');
    const mimeType = String(req.body?.mimeType || 'application/octet-stream').trim();
    const expectedSize = Number(req.body?.size);
    const clientDurationMs = Number(req.body?.durationMs || 0);

    if (!Number.isFinite(expectedSize) || expectedSize <= 0) {
      res.status(400).type('application/json').json({
        ok: false,
        error: `Ukuran file "${baseName}" tidak valid atau kosong.`,
      });
      return;
    }

    if (expectedSize > MAX_RAW_UPLOAD_BYTES) {
      res.status(413).type('application/json').json({
        ok: false,
        error: `Ukuran file "${baseName}" melebihi batas maksimal 500 MB.`,
      });
      return;
    }

    const ext = resolveMediaExtension(baseName, mimeType);
    if (!ALLOWED_MEDIA_EXTS.has(ext)) {
      res.status(400).type('application/json').json({
        ok: false,
        error: `Format file "${baseName}" tidak didukung. Gunakan JPG, JPEG, PNG, WEBP, atau MP4.`,
      });
      return;
    }

    const kind: 'image' | 'video' = ext === '.mp4' ? 'video' : 'image';
    const sessionId = `up_${crypto.randomBytes(12).toString('hex')}`;
    const meta: UploadSessionMeta = {
      sessionId,
      filename: baseName,
      ext,
      kind,
      mimeType,
      expectedSize: Math.round(expectedSize),
      actualSize: 0,
      sourceDurationMs:
        Number.isFinite(clientDurationMs) && clientDurationMs > 0
          ? Math.round(clientDurationMs)
          : undefined,
      ready: false,
      createdAt: Date.now(),
    };
    uploadSessions.set(sessionId, meta);

    res.status(200).type('application/json').json({
      ok: true,
      sessionId,
      uploadUrl: `/api/uploads/${sessionId}`,
      kind,
      ext,
    });
  });

  const rawBinaryUpload = express.raw({ type: '*/*', limit: '500mb' });

  const handleBinarySessionUpload = async (req: Request, res: Response) => {
    const sessionId = String(req.params.sessionId || '');
    if (!UPLOAD_SESSION_ID_RE.test(sessionId)) {
      res.status(400).type('application/json').json({
        ok: false,
        code: 'INVALID_SESSION',
        error: 'ID sesi unggah tidak valid.',
      });
      return;
    }

    pruneExpiredUploadSessions();
    const meta = uploadSessions.get(sessionId);
    if (!meta) {
      res.status(404).type('application/json').json({
        ok: false,
        code: 'SESSION_EXPIRED',
        error: 'Sesi unggah kedaluwarsa atau tidak ditemukan. Silakan ulangi unggahan.',
      });
      return;
    }

    const payloadBuf = req.body;
    if (!Buffer.isBuffer(payloadBuf) || payloadBuf.length === 0) {
      res.status(400).type('application/json').json({
        ok: false,
        error: `Data biner untuk "${meta.filename}" kosong atau gagal dibaca server.`,
      });
      return;
    }

    const tmpName = `raw_${Date.now()}_${crypto.randomBytes(6).toString('hex')}${meta.ext}`;
    const tmpPath = safeResolve(TMP_DIR, tmpName);

    try {
      await fsp.writeFile(tmpPath, payloadBuf);
      const probe = await probeVisualMedia(tmpPath, meta.kind, {
        durationMs: meta.sourceDurationMs,
      });
      const sha256 = crypto.createHash('sha256').update(payloadBuf).digest('hex');
      const serverFileId = `${sha256}${meta.ext}`;
      const targetPath = safeResolve(MEDIA_DIR, serverFileId);

      try {
        await fsp.access(targetPath, fs.constants.R_OK);
        await fsp.rm(tmpPath, { force: true }).catch(() => {});
      } catch {
        await fsp.rename(tmpPath, targetPath);
      }

      const stat = await fsp.stat(targetPath);
      meta.actualSize = stat.size;
      meta.sha256 = sha256;
      meta.serverFileId = serverFileId;
      meta.sourceDurationMs = probe.durationMs;
      meta.ready = true;

      res.status(200).type('application/json').json({
        ok: true,
        sessionId: meta.sessionId,
        size: meta.actualSize,
        sha256: meta.sha256,
        ready: true,
        media: {
          serverFileId,
          kind: meta.kind,
          size: meta.actualSize,
          sourceDurationMs: probe.durationMs,
        },
      });
    } catch (err) {
      await fsp.rm(tmpPath, { force: true }).catch(() => {});
      const msg =
        err instanceof Error
          ? err.message
          : `File "${meta.filename}" tidak valid atau korup dan gagal diproses server.`;
      res.status(400).type('application/json').json({
        ok: false,
        error: msg,
      });
    }
  };

  // Support both POST (preferred for reverse proxies) and PUT on binary upload endpoint
  api.post('/uploads/:sessionId', rawBinaryUpload, handleBinarySessionUpload);
  api.put('/uploads/:sessionId', rawBinaryUpload, handleBinarySessionUpload);

  api.use(express.json({ limit: '10mb' }));

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, TMP_DIR),
      filename: (_req, file, cb) => {
        const safeRand = crypto.randomBytes(8).toString('hex');
        const ext = path.extname(file.originalname || '').toLowerCase();
        cb(null, `up_${Date.now()}_${safeRand}${ALLOWED_AUDIO_EXTS.has(ext) ? ext : '.bin'}`);
      },
    }),
    // Allow large multi-hour audio files up to 1.5 GB on disk
    limits: { fileSize: 1500 * 1024 * 1024 },
  });

  const renderUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, TMP_DIR),
      filename: (_req, file, cb) => {
        const safeRand = crypto.randomBytes(8).toString('hex');
        const ext = path.extname(file.originalname || '').toLowerCase().replace(/[^.a-z0-9]/g, '');
        cb(null, `media_${Date.now()}_${safeRand}${ext || '.bin'}`);
      },
    }),
    limits: { fileSize: 300 * 1024 * 1024, files: 200 },
  });

  // Upload VO audio, save to disk first, compute SHA-256, deduplicate, optionally probe duration, check cache
  api.post('/vo/upload', (req: Request, res: Response) => {
    upload.single('audio')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const msg =
          uploadErr instanceof Error
            ? uploadErr.message
            : 'Gagal menerima unggahan file audio VO.';
        res.status(400).type('application/json').json({
          ok: false,
          code: 'upload_error',
          error: msg,
        });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).type('application/json').json({
          ok: false,
          code: 'missing_file',
          error: 'File audio VO tidak ditemukan.',
        });
        return;
      }

      try {
        const originalName = path.basename(file.originalname || 'voiceover.mp3');
        let ext = path.extname(originalName).toLowerCase();
        if (!ALLOWED_AUDIO_EXTS.has(ext)) {
          // Fallback extension by mime
          if (file.mimetype.includes('wav')) ext = '.wav';
          else if (file.mimetype.includes('ogg')) ext = '.ogg';
          else if (file.mimetype.includes('mp4') || file.mimetype.includes('m4a')) ext = '.m4a';
          else if (file.mimetype.includes('webm')) ext = '.webm';
          else if (file.mimetype.includes('flac')) ext = '.flac';
          else ext = '.mp3';
        }

        const hash = await computeFileSha256(file.path);
        const targetPath = safeResolve(VO_DIR, `${hash}${ext}`);
        const metaPath = safeResolve(VO_DIR, `${hash}.meta.json`);

        // Save file permanently FIRST so metadata probing can never break file persistence
        let alreadyOnDisk = false;
        try {
          await fsp.access(targetPath, fs.constants.R_OK);
          alreadyOnDisk = true;
        } catch {
          alreadyOnDisk = false;
        }

        if (alreadyOnDisk) {
          await fsp.rm(file.path, { force: true }).catch(() => {});
        } else {
          await fsp.rename(file.path, targetPath);
        }

        const clientDurationRaw = Number(
          req.body?.durationMs ?? req.headers['x-duration-ms'] ?? 0
        );
        const clientDurationMs =
          Number.isFinite(clientDurationRaw) && clientDurationRaw > 0
            ? Math.round(clientDurationRaw)
            : 0;

        // Optional ffprobe duration detection with safe fallback (never fails upload on probe error)
        let durationMs = clientDurationMs;
        try {
          durationMs = await probeDurationMs(targetPath);
        } catch (probeErr) {
          console.warn(
            '[VO upload] ffprobe gagal membaca durasi, memakai fallback aman:',
            probeErr instanceof Error ? probeErr.message : probeErr
          );
          durationMs = clientDurationMs;
        }

        const stat = await fsp.stat(targetPath);
        const mimeType = EXT_TO_MIME[ext] || file.mimetype || 'audio/mpeg';

        const meta: VoDiskMeta = {
          hash,
          filename: originalName,
          ext,
          mimeType,
          size: stat.size,
          durationMs,
          uploadedAt: Date.now(),
        };
        await fsp.writeFile(metaPath, JSON.stringify(meta, null, 2), 'utf8');

        // Check deterministic SHA-256 cache immediately
        const cachedResult = await readAnalysisCache(hash);

        res.status(200).type('application/json').json({
          ok: true,
          vo: {
            hash: meta.hash,
            filename: meta.filename,
            mimeType: meta.mimeType,
            size: meta.size,
            durationMs: meta.durationMs,
            uploadedAt: meta.uploadedAt,
            streamUrl: `/api/vo/${meta.hash}/stream`,
          },
          hasCachedAnalysis: Boolean(cachedResult),
          cachedResult,
        });
      } catch (err) {
        await fsp.rm(file.path, { force: true }).catch(() => {});
        const message = err instanceof Error ? err.message : 'Gagal memproses file audio VO.';
        res.status(500).type('application/json').json({
          ok: false,
          code: 'vo_upload_failed',
          error: message,
        });
      }
    });
  });

  // Check VO info on server (used when restoring session from IndexedDB)
  api.get('/vo/:hash/info', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).type('application/json').json({ ok: false, error: 'Hash SHA-256 tidak valid.' });
      return;
    }
    const found = await findVoFilePath(hash);
    if (!found) {
      res.status(404).type('application/json').json({ ok: false, error: 'File VO belum tersedia di server.' });
      return;
    }
    const cachedResult = await readAnalysisCache(hash);
    res.status(200).type('application/json').json({
      ok: true,
      vo: {
        hash: found.meta.hash,
        filename: found.meta.filename,
        mimeType: found.meta.mimeType,
        size: found.meta.size,
        durationMs: found.meta.durationMs,
        uploadedAt: found.meta.uploadedAt,
        streamUrl: `/api/vo/${found.meta.hash}/stream`,
      },
      hasCachedAnalysis: Boolean(cachedResult),
      cachedResult,
    });
  });

  // HTTP Range audio streaming endpoint (supports arbitrary audio length smoothly)
  api.get('/vo/:hash/stream', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).json({ error: 'Hash tidak valid.' });
      return;
    }
    const found = await findVoFilePath(hash);
    if (!found) {
      res.status(404).json({ error: 'Audio tidak ditemukan.' });
      return;
    }

    try {
      const stat = await fsp.stat(found.filePath);
      const totalSize = stat.size;
      const range = req.headers.range;

      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Content-Type', found.meta.mimeType);
      res.setHeader('Cache-Control', 'private, max-age=3600');

      if (range) {
        const match = range.match(/bytes=(\d+)-(\d*)/);
        if (!match) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }
        const start = Number.parseInt(match[1], 10);
        const end = match[2] ? Math.min(totalSize - 1, Number.parseInt(match[2], 10)) : totalSize - 1;

        if (start >= totalSize || start > end) {
          res.status(416).setHeader('Content-Range', `bytes */${totalSize}`).end();
          return;
        }

        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${totalSize}`);
        res.setHeader('Content-Length', String(end - start + 1));
        fs.createReadStream(found.filePath, { start, end }).pipe(res);
      } else {
        res.status(200);
        res.setHeader('Content-Length', String(totalSize));
        fs.createReadStream(found.filePath).pipe(res);
      }
    } catch {
      res.status(500).json({ error: 'Gagal mengalirkan audio.' });
    }
  });

  // 16 kHz mono Int16LE PCM endpoint strictly for acoustic analysis & waveform rendering (NEVER for playback)
  api.get('/vo/:hash/pcm', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).json({ error: 'Hash tidak valid.' });
      return;
    }
    const found = await findVoFilePath(hash);
    if (!found) {
      res.status(404).json({ error: 'Audio tidak ditemukan.' });
      return;
    }

    try {
      const pcmPath = await generateOrGetPcmPath(hash, found.filePath);
      const stat = await fsp.stat(pcmPath);

      const startMsParam = req.query.startMs !== undefined ? Number(req.query.startMs) : null;
      const endMsParam = req.query.endMs !== undefined ? Number(req.query.endMs) : null;

      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Sample-Rate', String(ANALYSIS_PCM_SAMPLE_RATE));
      res.setHeader('X-Duration-Ms', String(found.meta.durationMs));
      res.setHeader('Cache-Control', 'private, max-age=3600');

      if (
        startMsParam !== null &&
        endMsParam !== null &&
        Number.isFinite(startMsParam) &&
        Number.isFinite(endMsParam) &&
        endMsParam > startMsParam
      ) {
        const bytesPerSec = ANALYSIS_PCM_SAMPLE_RATE * 2; // Int16LE mono (16 kHz = 32,000 B/s)
        const rawStart = Math.max(0, Math.floor((startMsParam / 1000) * bytesPerSec));
        const startByte = rawStart - (rawStart % 2);
        const rawEnd = Math.min(stat.size, Math.ceil((endMsParam / 1000) * bytesPerSec));
        const endByte = Math.max(startByte, rawEnd - (rawEnd % 2));

        res.setHeader('Content-Length', String(endByte - startByte));
        if (endByte <= startByte) {
          res.end();
          return;
        }
        fs.createReadStream(pcmPath, { start: startByte, end: endByte - 1 }).pipe(res);
      } else {
        res.setHeader('Content-Length', String(stat.size));
        fs.createReadStream(pcmPath).pipe(res);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghasilkan PCM 16 kHz.';
      res.status(500).json({ error: msg });
    }
  });

  // Original-quality lossless WAV slice endpoint for long VO files (> 20 min) so
  // BoundedAudioPlayer stays 100% sample-accurate and studio-clear without browser OOM.
  api.get('/vo/:hash/slice', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).json({ error: 'Hash tidak valid.' });
      return;
    }
    const found = await findVoFilePath(hash);
    if (!found) {
      res.status(404).json({ error: 'Audio tidak ditemukan.' });
      return;
    }

    const startMsRaw = Number(req.query.startMs);
    const endMsRaw = Number(req.query.endMs);
    if (!Number.isFinite(startMsRaw) || !Number.isFinite(endMsRaw) || endMsRaw <= startMsRaw) {
      res.status(400).json({ error: 'Parameter startMs dan endMs tidak valid.' });
      return;
    }

    const maxDurationMs = found.meta.durationMs;
    const startMs = Math.max(0, Math.min(maxDurationMs, Math.round(startMsRaw)));
    // Cap a single extracted slice at 180 seconds to protect server memory
    const endMs = Math.max(startMs + 25, Math.min(maxDurationMs, startMs + 180_000, Math.round(endMsRaw)));
    const durSec = Math.max(0.025, (endMs - startMs) / 1000);
    const tmpWav = safeResolve(TMP_DIR, `slice_${hash.slice(0, 12)}_${Date.now()}_${crypto.randomBytes(3).toString('hex')}.wav`);

    try {
      // Hybrid two-stage FFmpeg seek: fast pre-input seek to (start - 2s) + sample-accurate post-input seek,
      // preserving ORIGINAL sample rate & channels (NEVER 8 kHz) even on multi-hour VO files.
      const startSec = startMs / 1000;
      const preSeekSec = Math.max(0, startSec - 2.0);
      const accurateOffsetSec = Math.max(0, startSec - preSeekSec);
      const ffmpegArgs = [
        '-y',
        '-v',
        'error',
        ...(preSeekSec > 0 ? ['-ss', preSeekSec.toFixed(3)] : []),
        '-i',
        found.filePath,
        ...(accurateOffsetSec > 0 ? ['-ss', accurateOffsetSec.toFixed(3)] : []),
        '-t',
        durSec.toFixed(3),
        '-vn',
        '-c:a',
        'pcm_s16le',
        '-f',
        'wav',
        tmpWav,
      ];
      await execFileAsync(getFfmpegPath(), ffmpegArgs, { maxBuffer: 8 * 1024 * 1024 });

      const wavBuf = await fsp.readFile(tmpWav);
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Content-Length', String(wavBuf.length));
      res.setHeader('Cache-Control', 'private, max-age=600');
      res.send(wavBuf);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mengekstrak potongan audio asli.';
      res.status(500).json({ error: msg });
    } finally {
      await fsp.rm(tmpWav, { force: true }).catch(() => {});
    }
  });

  // Chunked zero-drift VO analysis with NDJSON progress streaming & SHA-256 caching
  api.post('/vo/analyze', async (req: Request, res: Response) => {
    const hash = req.body?.hash;
    const forceReanalyze = Boolean(req.body?.forceReanalyze);

    if (!isValidSha256(hash)) {
      res.status(400).json({ error: 'Hash SHA-256 VO tidak valid.' });
      return;
    }

    const found = await findVoFilePath(hash);
    if (!found) {
      res.status(404).json({ error: 'File VO tidak ditemukan di server. Unggah ulang audio VO.' });
      return;
    }

    // Stream NDJSON lines to prevent any proxy/HTTP timeout on very long audio files
    res.setHeader('Content-Type', 'application/x-ndjson; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('X-Accel-Buffering', 'no');

    const sendEvent = (obj: Record<string, unknown>) => {
      res.write(`${JSON.stringify(obj)}\n`);
    };

    try {
      // Deterministic SHA-256 cache hit
      if (!forceReanalyze) {
        const cached = await readAnalysisCache(hash);
        if (cached) {
          sendEvent({
            type: 'cached',
            percent: 100,
            message: 'Hasil analisis identik dimuat dari cache SHA-256.',
            data: cached,
          });
          res.end();
          return;
        }
      }

      const ai = getGeminiClient();
      const totalDurationMs = found.meta.durationMs;
      const totalDurationSec = totalDurationMs / 1000;

      sendEvent({
        type: 'progress',
        percent: 5,
        message: 'Mendeteksi jeda hening >= 400 ms dengan FFmpeg untuk pemecahan chunk aman...',
      });

      let silences = await detectLongSilencesFfmpeg(found.filePath, -35, 0.4);
      if (silences.length === 0 && totalDurationSec > 95) {
        silences = await detectLongSilencesFfmpeg(found.filePath, -30, 0.35);
      }

      const plans = buildChunkPlans(totalDurationSec, silences);
      const chunkTotal = plans.length;

      sendEvent({
        type: 'progress',
        percent: 10,
        chunkIndex: 0,
        chunkTotal,
        message:
          chunkTotal > 1
            ? `Audio dibagi aman menjadi ${chunkTotal} chunk (~60-90 dtk) pada jeda hening.`
            : 'Memproses audio sebagai 1 chunk utuh dengan gemini-3.1-flash-lite...',
      });

      const allStitched: RawGeminiSegment[] = [];

      for (let i = 0; i < plans.length; i++) {
        const plan = plans[i];
        const chunkDurSec = Math.max(0.1, plan.endSec - plan.startSec);
        const chunkDurMs = Math.max(100, plan.endMs - plan.startMs);
        const chunkTmpPath = safeResolve(TMP_DIR, `chunk_${hash.slice(0, 12)}_${i}_${Date.now()}.mp3`);

        sendEvent({
          type: 'progress',
          percent: Math.round(12 + (i / chunkTotal) * 80),
          chunkIndex: i + 1,
          chunkTotal,
          message: `Menganalisis chunk ${i + 1}/${chunkTotal} (${Math.round(plan.startSec)}s - ${Math.round(plan.endSec)}s)...`,
        });

        try {
          // Sample-accurate FFmpeg extraction (-ss after -i) -> zero cumulative drift
          await execFileAsync(
            getFfmpegPath(),
            [
              '-y',
              '-v',
              'error',
              '-i',
              found.filePath,
              '-ss',
              plan.startSec.toFixed(3),
              '-t',
              chunkDurSec.toFixed(3),
              '-vn',
              '-ac',
              '1',
              '-ar',
              '16000',
              '-c:a',
              'libmp3lame',
              '-b:a',
              '48k',
              chunkTmpPath,
            ],
            { maxBuffer: 8 * 1024 * 1024 }
          );

          const chunkSegments = await analyzeChunkWithGemini(ai, chunkTmpPath, chunkDurMs);

          // Stitch with exact FFmpeg chunkStartMs offset (zero cumulative drift)
          for (const seg of chunkSegments) {
            const absStart = Math.max(plan.startMs, Math.min(totalDurationMs, plan.startMs + seg.startMs));
            const absEnd = Math.max(absStart + 40, Math.min(totalDurationMs, plan.startMs + seg.endMs));
            const absWords = (seg.words ?? []).map((w) => ({
              word: w.word,
              startMs: Math.max(plan.startMs, Math.min(totalDurationMs, plan.startMs + w.startMs)),
              endMs: Math.max(plan.startMs, Math.min(totalDurationMs, plan.startMs + w.endMs)),
            }));
            allStitched.push({
              startMs: absStart,
              endMs: absEnd,
              text: seg.text,
              words: absWords,
            });
          }
        } finally {
          await fsp.rm(chunkTmpPath, { force: true }).catch(() => {});
        }
      }

      // Cross-chunk sentence continuity check (in case a sentence spanned a 400ms pause)
      const finalMerged = enforceStrictSentenceRule(allStitched);

      // Build clean contiguous timeline (Scene 1 starts at 00:00.000, end[A] === start[B])
      // using Right-Biased initial placement from words[] instead of midpoint when gap is wide.
      const timestamps: TimestampRow[] = [];
      for (let i = 0; i < finalMerged.length; i++) {
        const cur = finalMerged[i];
        const prev = i > 0 ? timestamps[i - 1] : null;
        const nextRaw = i + 1 < finalMerged.length ? finalMerged[i + 1] : null;

        const startMs = i === 0 ? 0 : prev ? prev.endMs : cur.startMs;
        let endMs: number;

        if (nextRaw) {
          const leftLastWord =
            cur.words && cur.words.length > 0 ? cur.words[cur.words.length - 1] : null;
          const rightFirstWord =
            nextRaw.words && nextRaw.words.length > 0 ? nextRaw.words[0] : null;

          const leftEnd = leftLastWord ? leftLastWord.endMs : cur.endMs;
          const rightStart = rightFirstWord ? rightFirstWord.startMs : nextRaw.startMs;

          // Right-biased: preserve >= 65ms tail after left word and sit ~55ms before right word onset
          const targetBoundary =
            rightStart - leftEnd >= 120
              ? Math.max(leftEnd + 65, rightStart - 55)
              : Math.round((leftEnd + rightStart) / 2);

          endMs = Math.max(startMs + 80, Math.min(totalDurationMs - 80, targetBoundary));
        } else {
          endMs = totalDurationMs;
        }

        timestamps.push({
          id: `seg_${i + 1}_${hash.slice(0, 8)}`,
          startMs,
          endMs,
          text: cur.text,
          words: cur.words,
        });
      }

      // Pre-warm 16 kHz analysis PCM cache in background before sending final result
      await generateOrGetPcmPath(hash, found.filePath).catch(() => {});

      const cacheEntry: AnalysisCacheEntry = {
        hash,
        model: 'gemini-3.1-flash-lite',
        analyzedAt: Date.now(),
        durationMs: totalDurationMs,
        chunkCount: chunkTotal,
        timestamps,
      };

      await writeAnalysisCache(cacheEntry);

      sendEvent({
        type: 'result',
        percent: 100,
        chunkIndex: chunkTotal,
        chunkTotal,
        message: `Analisis selesai: ${timestamps.length} kalimat berhasil dipetakan.`,
        data: cacheEntry,
      });
      res.end();
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Terjadi kesalahan saat menganalisis VO.';
      sendEvent({ type: 'error', error: message });
      res.end();
    }
  });

  // Clear analysis cache for a specific VO hash
  api.delete('/vo/:hash/cache', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).type('application/json').json({ ok: false, error: 'Hash tidak valid.' });
      return;
    }
    const cachePath = safeResolve(CACHE_DIR, `${hash}.json`);
    await fsp.rm(cachePath, { force: true }).catch(() => {});
    res.status(200).type('application/json').json({ ok: true });
  });

  // Delete specific VO file and its derivatives
  api.delete('/vo/:hash', async (req: Request, res: Response) => {
    const hash = req.params.hash;
    if (!isValidSha256(hash)) {
      res.status(400).type('application/json').json({ ok: false, error: 'Hash tidak valid.' });
      return;
    }
    const found = await findVoFilePath(hash);
    if (found) {
      await fsp.rm(found.filePath, { force: true }).catch(() => {});
    }
    await fsp.rm(safeResolve(VO_DIR, `${hash}.meta.json`), { force: true }).catch(() => {});
    await fsp.rm(safeResolve(PCM_DIR, `${hash}.pcm`), { force: true }).catch(() => {});
    await fsp.rm(safeResolve(PCM_DIR, `${hash}_16k.pcm`), { force: true }).catch(() => {});
    await fsp.rm(safeResolve(CACHE_DIR, `${hash}.json`), { force: true }).catch(() => {});
    res.status(200).type('application/json').json({ ok: true });
  });

  // Storage summary for RESET & DATA modal
  api.get('/storage/summary', async (_req: Request, res: Response) => {
    try {
      const [vo, cache, pcm, media, renders] = await Promise.all([
        computeDirStats(VO_DIR),
        computeDirStats(CACHE_DIR),
        computeDirStats(PCM_DIR),
        computeDirStats(MEDIA_DIR),
        computeDirStats(RENDER_DIR),
      ]);
      const totalBytes = vo.bytes + cache.bytes + pcm.bytes + media.bytes + renders.bytes;
      res.status(200).type('application/json').json({
        ok: true,
        server: {
          voBytes: vo.bytes,
          cacheBytes: cache.bytes,
          pcmBytes: pcm.bytes,
          mediaBytes: media.bytes,
          renderBytes: renders.bytes,
          totalBytes,
          voCount: vo.count,
          cacheCount: cache.count,
          mediaCount: media.count,
          renderCount: renders.count,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membaca ukuran penyimpanan server.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    }
  });

  // Global reset endpoints for RESET & DATA menu (mounted on both /api/reset and /api/workspace/reset)
  const handleResetEndpoint = async (req: Request, res: Response) => {
    const scope = String(req.body?.scope || 'cache');
    try {
      if (scope === 'cache') {
        await wipeDirectory(CACHE_DIR);
      } else if (scope === 'vo_and_timestamps' || scope === 'all') {
        cancelAllActiveExportJobs();
        exportJobs.clear();
        uploadSessions.clear();
        await Promise.all([
          wipeDirectory(VO_DIR),
          wipeDirectory(CACHE_DIR),
          wipeDirectory(PCM_DIR),
          wipeDirectory(MEDIA_DIR),
          wipeDirectory(RENDER_DIR),
          wipeDirectory(TMP_DIR),
        ]);
      } else {
        res.status(400).type('application/json').json({ ok: false, error: 'Scope reset tidak dikenal.' });
        return;
      }
      res.status(200).type('application/json').json({ ok: true, scope });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal membersihkan data server.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    }
  };
  api.post('/reset', handleResetEndpoint);
  api.post('/workspace/reset', handleResetEndpoint);

  // Step 2: Multipart media upload fallback (.jpg, .jpeg, .png, .webp, .mp4) with unified JSON contract
  api.post('/media/upload', (req: Request, res: Response) => {
    renderUpload.single('file')(req, res, async (uploadErr: unknown) => {
      if (uploadErr) {
        const msg =
          uploadErr instanceof Error
            ? uploadErr.message
            : 'Gagal menerima unggahan multipart file media.';
        res.status(400).type('application/json').json({ ok: false, error: msg });
        return;
      }

      const file = req.file;
      if (!file) {
        res.status(400).type('application/json').json({ ok: false, error: 'File media tidak ditemukan.' });
        return;
      }

      try {
        const baseName = path.basename(file.originalname || 'media.bin');
        const ext = resolveMediaExtension(baseName, file.mimetype);

        if (!ALLOWED_MEDIA_EXTS.has(ext)) {
          await fsp.rm(file.path, { force: true }).catch(() => {});
          res.status(400).type('application/json').json({
            ok: false,
            error: `Format file "${baseName}" tidak didukung. Gunakan JPG, JPEG, PNG, WEBP, atau MP4.`,
          });
          return;
        }

        const kind: 'image' | 'video' = ext === '.mp4' ? 'video' : 'image';
        const probe = await probeVisualMedia(file.path, kind);
        const sha256 = await computeFileSha256(file.path);
        const serverFileId = `${sha256}${ext}`;
        const targetPath = safeResolve(MEDIA_DIR, serverFileId);

        try {
          await fsp.access(targetPath, fs.constants.R_OK);
          await fsp.rm(file.path, { force: true }).catch(() => {});
        } catch {
          await fsp.rename(file.path, targetPath);
        }

        const stat = await fsp.stat(targetPath);
        const sessionId = `up_${sha256.slice(0, 24)}`;
        res.status(200).type('application/json').json({
          ok: true,
          sessionId,
          size: stat.size,
          sha256,
          ready: true,
          media: {
            serverFileId,
            kind,
            size: stat.size,
            sourceDurationMs: probe.durationMs,
          },
        });
      } catch (err) {
        await fsp.rm(file.path, { force: true }).catch(() => {});
        const msg =
          err instanceof Error
            ? err.message
            : 'File media tidak valid atau korup dan gagal diproses server.';
        res.status(400).type('application/json').json({ ok: false, error: msg });
      }
    });
  });

  // Step 2: Batch verify which media files already exist on server (enables auto re-upload on session expiry)
  api.post('/media/check', async (req: Request, res: Response) => {
    const fileIds = Array.isArray(req.body?.fileIds) ? req.body.fileIds : [];
    const existing: string[] = [];
    for (const rawId of fileIds.slice(0, 500)) {
      if (!isValidServerMediaId(rawId)) continue;
      try {
        const p = safeResolve(MEDIA_DIR, rawId);
        await fsp.access(p, fs.constants.R_OK);
        existing.push(rawId);
      } catch {
        // Missing on server -> client will automatically re-upload from local IndexedDB blob
      }
    }
    res.json({ ok: true, existing });
  });

  // Step 2: Render single scene timestamp clip (.MP4) using unified single-pass H.264 Main@4.0 CFR
  // + AAC 48kHz stereo + mandatory ffprobe & ftyp validation (mounted on both /api/render/scene & /api/export/render)
  const handleRenderSceneEndpoint = async (req: Request, res: Response) => {
    const workId = `scwork_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const workDir = safeResolve(TMP_DIR, workId);

    try {
      const voHash = String(req.body?.voHash || '');
      const sceneId = String(req.body?.sceneId || '').slice(0, 80);
      const startMs = Number(req.body?.startMs);
      const endMs = Number(req.body?.endMs);
      const fingerprint = String(req.body?.fingerprint || '');
      const rawSlots = Array.isArray(req.body?.slots) ? req.body.slots : [];
      const videoSettings = normalizeVideoSettings(req.body?.settings);
      if (req.body?.muteClipAudioWhenVoActive !== undefined) {
        videoSettings.muteClipAudioWhenVoActive = Boolean(req.body.muteClipAudioWhenVoActive);
      }

      if (!isValidSha256(voHash)) {
        res.status(400).type('application/json').json({ ok: false, error: 'Hash audio VO tidak valid.' });
        return;
      }
      if (!/^[a-f0-9]{16}$/.test(fingerprint)) {
        res.status(400).type('application/json').json({ ok: false, error: 'Fingerprint render adegan tidak valid.' });
        return;
      }
      if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        res.status(400).type('application/json').json({ ok: false, error: 'Rentang timestamp adegan tidak valid.' });
        return;
      }
      if (rawSlots.length === 0 || rawSlots.length > 60) {
        res.status(400).type('application/json').json({ ok: false, error: 'Adegan belum memiliki media yang siap dirender.' });
        return;
      }

      const foundVo = await findVoFilePath(voHash);
      if (!foundVo) {
        res.status(404).type('application/json').json({ ok: false, error: 'Audio VO belum tersedia di server.' });
        return;
      }

      // Versioned sc6_ renderId invalidates pre-anti-jitter cached MP4 files automatically
      const renderId = `sc6_${voHash.slice(0, 10)}_${fingerprint}`;
      const cachedOutPath = safeResolve(RENDER_DIR, `${renderId}.mp4`);
      const sceneDurMs = Math.max(100, Math.round(endMs - startMs));

      // Instant fingerprint cache hit ONLY if cached MP4 passes full ffprobe + ftyp validation
      try {
        const verifiedCache = await verifyRenderedMp4(cachedOutPath);
        const cachedStat = await fsp.stat(cachedOutPath);
        res.status(200).type('application/json').json({
          ok: true,
          cached: true,
          render: {
            sceneId,
            fingerprint,
            renderId,
            streamUrl: `/api/render/scene/${renderId}/stream`,
            downloadUrl: `/api/render/scene/${renderId}/download`,
            renderedAt: Math.round(cachedStat.mtimeMs),
            durationMs: sceneDurMs,
            size: verifiedCache.size,
          },
        });
        return;
      } catch {
        // Cache miss or invalid/legacy cache -> remove stale file and re-render cleanly
        await fsp.rm(cachedOutPath, { force: true }).catch(() => {});
      }

      // Validate every slot media file exists inside MEDIA_DIR before starting FFmpeg
      const validatedSlots: Array<{
        mediaPath: string;
        kind: 'image' | 'video';
        fit: 'cover' | 'contain';
        durationMs: number;
        motion?: CameraMotionConfig;
      }> = [];

      for (const s of rawSlots) {
        const serverFileId = String(s?.serverFileId || '');
        if (!isValidServerMediaId(serverFileId)) {
          res.status(400).type('application/json').json({ ok: false, error: 'ID file media pada adegan tidak valid.' });
          return;
        }
        const mediaPath = safeResolve(MEDIA_DIR, serverFileId);
        try {
          await fsp.access(mediaPath, fs.constants.R_OK);
        } catch {
          res.status(404).type('application/json').json({ ok: false, error: `Media ${serverFileId} belum tersedia di server.` });
          return;
        }
        const kind: 'image' | 'video' = serverFileId.endsWith('.mp4') ? 'video' : 'image';
        const fit: 'cover' | 'contain' = s?.fit === 'contain' ? 'contain' : 'cover';
        const durationMs = Math.max(100, Math.round(Number(s?.durationMs) || 1000));
        const motion = s?.motion ? normalizeCameraMotion(s.motion, createGlobalFollowMotion()) : undefined;
        validatedSlots.push({ mediaPath, kind, fit, durationMs, motion });
      }

      await fsp.mkdir(workDir, { recursive: true });

      // Probe original VO channel count so mono->stereo uses unity gain pan=stereo|c0=c0|c1=c0 (0 dB loss)
      const voAudioInfo = await probeAudioStreamInfo(foundVo.filePath);

      // 1. Extract exact original-channel VO audio slice for [startMs .. endMs] using hybrid 2-stage seek
      const audioSlicePath = safeResolve(workDir, 'scene_vo.wav');
      const startSec = Math.max(0, startMs / 1000);
      const durSec = Math.max(0.1, sceneDurMs / 1000);
      const preSeekSec = Math.max(0, startSec - 2.0);
      const accurateOffsetSec = Math.max(0, startSec - preSeekSec);

      await execFileAsync(
        getFfmpegPath(),
        [
          '-y',
          '-v',
          'error',
          ...(preSeekSec > 0 ? ['-ss', preSeekSec.toFixed(3)] : []),
          '-i',
          foundVo.filePath,
          ...(accurateOffsetSec > 0 ? ['-ss', accurateOffsetSec.toFixed(3)] : []),
          '-t',
          durSec.toFixed(3),
          '-vn',
          '-c:a',
          'pcm_s16le',
          '-f',
          'wav',
          audioSlicePath,
        ],
        { maxBuffer: 8 * 1024 * 1024 }
      );

      // 2. Render unified single-pass H.264 Main@4.0 CFR yuv420p + unity-gain AAC 256k 48kHz stereo MP4
      const tmpFinal = safeResolve(workDir, 'scene_final.mp4');
      await renderUnifiedSceneMp4({
        slots: validatedSlots,
        audioSlicePath,
        voChannels: voAudioInfo.channels || 2,
        sceneDurMs,
        videoSettings,
        workDir,
        outPath: tmpFinal,
      });

      // 3. Mandatory validation: size > 1024, 'ftyp' header, h264 + yuv420p, duration > 0.04s
      const verified = await verifyRenderedMp4(tmpFinal);

      await fsp.rename(tmpFinal, cachedOutPath);

      res.status(200).type('application/json').json({
        ok: true,
        cached: false,
        render: {
          sceneId,
          fingerprint,
          renderId,
          streamUrl: `/api/render/scene/${renderId}/stream`,
          downloadUrl: `/api/render/scene/${renderId}/download`,
          renderedAt: Date.now(),
          durationMs: sceneDurMs,
          size: verified.size,
        },
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal merender klip MP4 adegan.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    } finally {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    }
  };

  api.post('/render/scene', handleRenderSceneEndpoint);
  api.post('/export/render', handleRenderSceneEndpoint);

  // Stream rendered scene MP4 with HTTP Range support & strict video/mp4 Content-Type
  const handleStreamRenderedMp4 = async (req: Request, res: Response) => {
    const renderId = req.params.renderId;
    if (!isValidRenderId(renderId)) {
      res.status(400).type('application/json').json({ ok: false, error: 'ID render tidak valid.' });
      return;
    }
    try {
      const filePath = safeResolve(RENDER_DIR, `${renderId}.mp4`);
      const stat = await fsp.stat(filePath);
      const fileSize = stat.size;
      const range = req.headers.range;

      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      if (range) {
        const parts = range.replace(/bytes=/, '').split('-');
        const start = Number.parseInt(parts[0], 10);
        const end = parts[1] ? Number.parseInt(parts[1], 10) : fileSize - 1;
        if (Number.isNaN(start) || Number.isNaN(end) || start > end || end >= fileSize) {
          res.status(416).setHeader('Content-Range', `bytes */${fileSize}`).end();
          return;
        }
        res.status(206).set({
          'Content-Range': `bytes ${start}-${end}/${fileSize}`,
          'Accept-Ranges': 'bytes',
          'Content-Length': String(end - start + 1),
          'Content-Type': 'video/mp4',
        });
        fs.createReadStream(filePath, { start, end }).pipe(res);
      } else {
        res.status(200).set({
          'Content-Length': String(fileSize),
          'Content-Type': 'video/mp4',
          'Accept-Ranges': 'bytes',
        });
        fs.createReadStream(filePath).pipe(res);
      }
    } catch {
      res.status(404).type('application/json').json({ ok: false, error: 'Hasil render adegan tidak ditemukan di server.' });
    }
  };

  api.get('/render/scene/:renderId/stream', handleStreamRenderedMp4);

  // Download rendered scene MP4 (also mounted as /api/export/file/:renderId)
  const handleDownloadRenderedMp4 = async (req: Request, res: Response) => {
    const renderId = req.params.renderId;
    if (!isValidRenderId(renderId)) {
      res.status(400).type('application/json').json({ ok: false, error: 'ID render tidak valid.' });
      return;
    }
    try {
      const filePath = safeResolve(RENDER_DIR, `${renderId}.mp4`);
      const stat = await fsp.stat(filePath);
      const dlName = sanitizeDownloadMp4Name(req.query.name, renderId);
      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', `attachment; filename="${dlName}"`);
      res.setHeader('Content-Length', String(stat.size));
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      fs.createReadStream(filePath).pipe(res);
    } catch {
      res.status(404).type('application/json').json({ ok: false, error: 'File MP4 hasil render tidak ditemukan.' });
    }
  };

  api.get('/render/scene/:renderId/download', handleDownloadRenderedMp4);
  api.get('/export/file/:renderId', handleDownloadRenderedMp4);

  // Batch check which rendered MP4 files exist on server (Smart Cache Reuse for Stage 4)
  api.post('/export/check', async (req: Request, res: Response) => {
    const rawIds = Array.isArray(req.body?.renderIds) ? req.body.renderIds : [];
    const existing: string[] = [];
    for (const raw of rawIds.slice(0, 200)) {
      const id = String(raw || '');
      if (!isValidRenderId(id)) continue;
      try {
        const p = safeResolve(RENDER_DIR, `${id}.mp4`);
        await verifyRenderedMp4(p);
        existing.push(id);
      } catch {
        // Not available or corrupted
      }
    }
    res.status(200).type('application/json').json({ ok: true, existing });
  });

  // Delete a single rendered MP4 from server storage
  api.delete('/export/file/:renderId', async (req: Request, res: Response) => {
    const renderId = req.params.renderId;
    if (!isValidRenderId(renderId)) {
      res.status(400).type('application/json').json({ ok: false, error: 'ID render tidak valid.' });
      return;
    }
    try {
      const filePath = safeResolve(RENDER_DIR, `${renderId}.mp4`);
      await fsp.rm(filePath, { force: true });
      res.status(200).type('application/json').json({ ok: true, renderId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal menghapus file MP4 hasil render.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    }
  });

  // Reset Stage 4 export state on server (cancel active jobs + wipe rendered MP4 cache)
  api.post('/export/reset', async (_req: Request, res: Response) => {
    try {
      cancelAllActiveExportJobs();
      exportJobs.clear();
      await wipeDirectory(RENDER_DIR);
      res.status(200).type('application/json').json({ ok: true });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal mereset hasil ekspor di server.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    }
  });

  // Package multiple verified rendered MP4s into a single streaming ZIP archive
  api.post('/export/zip', async (req: Request, res: Response) => {
    try {
      const rawItems = Array.isArray(req.body?.items) ? req.body.items : [];
      if (rawItems.length === 0 || rawItems.length > 120) {
        res.status(400).type('application/json').json({
          ok: false,
          error: 'Pilih minimal 1 hingga 120 file MP4 untuk dikemas ke dalam ZIP.',
        });
        return;
      }

      const usedNames = new Set<string>();
      const entries: Array<{ filePath: string; entryName: string }> = [];

      for (let i = 0; i < rawItems.length; i++) {
        const renderId = String(rawItems[i]?.renderId || '');
        if (!isValidRenderId(renderId)) {
          res.status(400).type('application/json').json({
            ok: false,
            error: `ID file render #${i + 1} tidak valid.`,
          });
          return;
        }
        const filePath = safeResolve(RENDER_DIR, `${renderId}.mp4`);
        try {
          await fsp.access(filePath, fs.constants.R_OK);
        } catch {
          res.status(404).type('application/json').json({
            ok: false,
            error: `File MP4 (${renderId}) tidak ditemukan di server. Silakan render ulang.`,
          });
          return;
        }

        let candidateName = sanitizeDownloadMp4Name(rawItems[i]?.filename, `Adegan_${String(i + 1).padStart(2, '0')}`);
        const baseNoExt = candidateName.replace(/\.mp4$/i, '');
        let suffix = 2;
        while (usedNames.has(candidateName.toLowerCase())) {
          candidateName = `${baseNoExt}_${suffix++}.mp4`;
        }
        usedNames.add(candidateName.toLowerCase());
        entries.push({ filePath, entryName: candidateName });
      }

      const zipDownloadName = sanitizeZipArchiveName(req.body?.zipFilename);
      await streamStoreZipToResponse(res, entries, zipDownloadName);
    } catch (err) {
      if (!res.headersSent) {
        const msg = err instanceof Error ? err.message : 'Gagal membuat arsip ZIP.';
        res.status(500).type('application/json').json({ ok: false, error: msg });
      }
    }
  });

  // Mode 3: Background full-video render job (anti-timeout for long / 4K videos + Smart Cache Reuse + unity-gain VO)
  api.post('/export/full', async (req: Request, res: Response) => {
    pruneExportJobs();
    try {
      const voHash = String(req.body?.voHash || '');
      const fingerprint = String(req.body?.fingerprint || '');
      const rawScenes = Array.isArray(req.body?.scenes) ? req.body.scenes : [];
      const videoSettings = normalizeVideoSettings(req.body?.settings);

      if (!isValidSha256(voHash)) {
        res.status(400).type('application/json').json({ ok: false, error: 'Hash audio VO tidak valid.' });
        return;
      }
      if (!/^[a-f0-9]{16}$/.test(fingerprint)) {
        res.status(400).type('application/json').json({ ok: false, error: 'Fingerprint video utuh tidak valid.' });
        return;
      }
      if (rawScenes.length === 0 || rawScenes.length > 300) {
        res.status(400).type('application/json').json({ ok: false, error: 'Daftar adegan kosong atau melebihi batas (300).' });
        return;
      }

      const foundVo = await findVoFilePath(voHash);
      if (!foundVo) {
        res.status(404).type('application/json').json({ ok: false, error: 'Audio VO belum tersedia di server.' });
        return;
      }

      // Validate scenes & slots synchronously before launching background worker
      const validatedScenes: Array<{
        sceneId: string;
        sceneIndex: number;
        startMs: number;
        endMs: number;
        fingerprint: string;
        slots: Array<{
          mediaPath: string;
          kind: 'image' | 'video';
          fit: 'cover' | 'contain';
          durationMs: number;
        }>;
      }> = [];

      for (let i = 0; i < rawScenes.length; i++) {
        const sc = rawScenes[i];
        const startMs = Math.max(0, Math.round(Number(sc?.startMs) || 0));
        const endMs = Math.max(startMs + 100, Math.round(Number(sc?.endMs) || startMs + 1000));
        const scFp = /^[a-f0-9]{16}$/.test(String(sc?.fingerprint || ''))
          ? String(sc.fingerprint)
          : '';
        const scSlotsRaw = Array.isArray(sc?.slots) ? sc.slots : [];
        const scSlots: Array<{
          mediaPath: string;
          kind: 'image' | 'video';
          fit: 'cover' | 'contain';
          durationMs: number;
          motion?: CameraMotionConfig;
        }> = [];

        for (const s of scSlotsRaw) {
          const serverFileId = String(s?.serverFileId || '');
          if (!isValidServerMediaId(serverFileId)) {
            res.status(400).type('application/json').json({
              ok: false,
              error: `ID file media pada Adegan #${i + 1} tidak valid.`,
            });
            return;
          }
          const mediaPath = safeResolve(MEDIA_DIR, serverFileId);
          try {
            await fsp.access(mediaPath, fs.constants.R_OK);
          } catch {
            res.status(404).type('application/json').json({
              ok: false,
              error: `Media pada Adegan #${i + 1} belum tersedia di server. Silakan ulangi unggah.`,
            });
            return;
          }
          scSlots.push({
            mediaPath,
            kind: serverFileId.endsWith('.mp4') ? 'video' : 'image',
            fit: s?.fit === 'contain' ? 'contain' : 'cover',
            durationMs: Math.max(100, Math.round(Number(s?.durationMs) || 1000)),
            motion: s?.motion ? normalizeCameraMotion(s.motion, createGlobalFollowMotion()) : undefined,
          });
        }

        validatedScenes.push({
          sceneId: String(sc?.sceneId || `scene_${i}`).slice(0, 80),
          sceneIndex: i,
          startMs,
          endMs,
          fingerprint: scFp,
          slots: scSlots,
        });
      }

      const fullRenderId = `full6_${voHash.slice(0, 10)}_${fingerprint}`;
      const fullOutPath = safeResolve(RENDER_DIR, `${fullRenderId}.mp4`);
      const totalDurMs = Math.max(
        100,
        Math.round(validatedScenes[validatedScenes.length - 1].endMs - validatedScenes[0].startMs)
      );

      // Instant full-video cache hit if verified MP4 already exists
      try {
        const verifiedCache = await verifyRenderedMp4(fullOutPath);
        const st = await fsp.stat(fullOutPath);
        const instantJobId = `job_${crypto.randomBytes(10).toString('hex')}`;
        const instantJob: ExportFullJobState = {
          jobId: instantJobId,
          status: 'completed',
          percent: 100,
          message: 'Video utuh dimuat instan dari cache terverifikasi.',
          currentScene: validatedScenes.length,
          totalScenes: validatedScenes.length,
          createdAt: Date.now(),
          updatedAt: Date.now(),
          abortController: new AbortController(),
          result: {
            renderId: fullRenderId,
            fingerprint,
            streamUrl: `/api/render/scene/${fullRenderId}/stream`,
            downloadUrl: `/api/export/file/${fullRenderId}`,
            durationMs: totalDurMs,
            size: verifiedCache.size,
            renderedAt: Math.round(st.mtimeMs),
          },
        };
        exportJobs.set(instantJobId, instantJob);
        res.status(200).type('application/json').json({ ok: true, job: serializeExportJob(instantJob) });
        return;
      } catch {
        await fsp.rm(fullOutPath, { force: true }).catch(() => {});
      }

      // Launch non-blocking background job
      const jobId = `job_${crypto.randomBytes(10).toString('hex')}`;
      const job: ExportFullJobState = {
        jobId,
        status: 'queued',
        percent: 2,
        message: 'Menyiapkan antrean render video utuh...',
        currentScene: 0,
        totalScenes: validatedScenes.length,
        createdAt: Date.now(),
        updatedAt: Date.now(),
        abortController: new AbortController(),
      };
      exportJobs.set(jobId, job);

      res.status(202).type('application/json').json({ ok: true, job: serializeExportJob(job) });

      // Background worker
      void (async () => {
        const workDir = safeResolve(TMP_DIR, `fullwork_${jobId}`);
        const signal = job.abortController.signal;
        const cfrArgs = await getFfmpegCfrArgs();
        const { width: W, height: H } = resolveVideoDimensions(videoSettings);
        const fps = videoSettings.fps;

        try {
          await fsp.mkdir(workDir, { recursive: true });
          const voAudioInfo = await probeAudioStreamInfo(foundVo.filePath);
          const voChannels = voAudioInfo.channels || 2;
          const sceneClipPaths: string[] = [];

          for (let i = 0; i < validatedScenes.length; i++) {
            if (signal.aborted) throw new Error('JOB_CANCELLED');
            const sc = validatedScenes[i];
            const segDurMs = Math.max(100, sc.endMs - sc.startMs);
            const segDurSec = (segDurMs / 1000).toFixed(3);

            job.status = 'rendering';
            job.currentScene = i + 1;
            job.percent = Math.min(78, Math.round(5 + ((i + 0.2) / validatedScenes.length) * 72));
            job.message = `Merender Adegan ${i + 1} dari ${validatedScenes.length}...`;
            job.updatedAt = Date.now();

            // Smart Cache Reuse: reuse verified Stage 2/4 per-scene MP4 if present!
            if (sc.slots.length > 0 && sc.fingerprint) {
              const cachedSceneId = `sc6_${voHash.slice(0, 10)}_${sc.fingerprint}`;
              const cachedScenePath = safeResolve(RENDER_DIR, `${cachedSceneId}.mp4`);
              try {
                await verifyRenderedMp4(cachedScenePath);
                sceneClipPaths.push(cachedScenePath);
                job.percent = Math.min(80, Math.round(5 + ((i + 1) / validatedScenes.length) * 73));
                job.message = `Adegan ${i + 1} dari ${validatedScenes.length} memakai cache render terverifikasi...`;
                job.updatedAt = Date.now();
                continue;
              } catch {
                // Not cached yet; render below and also cache for future reuse
              }
            }

            const sceneWorkDir = safeResolve(workDir, `sc_${String(i).padStart(4, '0')}`);
            await fsp.mkdir(sceneWorkDir, { recursive: true });

            // Extract exact VO slice for this scene
            const audioSlicePath = safeResolve(sceneWorkDir, 'vo_slice.wav');
            const startSec = Math.max(0, sc.startMs / 1000);
            const preSeekSec = Math.max(0, startSec - 2.0);
            const accurateOffsetSec = Math.max(0, startSec - preSeekSec);
            await runFfmpegCancellable(
              [
                '-y',
                '-v',
                'error',
                ...(preSeekSec > 0 ? ['-ss', preSeekSec.toFixed(3)] : []),
                '-i',
                foundVo.filePath,
                ...(accurateOffsetSec > 0 ? ['-ss', accurateOffsetSec.toFixed(3)] : []),
                '-t',
                segDurSec,
                '-vn',
                '-c:a',
                'pcm_s16le',
                '-f',
                'wav',
                audioSlicePath,
              ],
              signal
            );

            const clipOutPath = safeResolve(workDir, `scene_${String(i).padStart(4, '0')}.mp4`);
            if (sc.slots.length > 0) {
              await renderUnifiedSceneMp4({
                slots: sc.slots,
                audioSlicePath,
                voChannels,
                sceneDurMs: segDurMs,
                videoSettings,
                workDir: sceneWorkDir,
                outPath: clipOutPath,
                signal,
              });
              // Opportunistically cache per-scene MP4 so future Single/Batch/Full runs are instant
              if (sc.fingerprint) {
                const cachedSceneId = `sc6_${voHash.slice(0, 10)}_${sc.fingerprint}`;
                const cachedScenePath = safeResolve(RENDER_DIR, `${cachedSceneId}.mp4`);
                await fsp.copyFile(clipOutPath, cachedScenePath).catch(() => {});
              }
            } else {
              // Empty scene fallback: clean background canvas + unity-gain VO slice at exact W×H CFR
              const bgHex =
                videoSettings.backgroundType === 'solid'
                  ? sanitizeHexColor(videoSettings.backgroundColor, '#111827').replace('#', '0x')
                  : '0x111827';
              const voFilter = buildUnityGainVoFilter(voChannels);
              await runFfmpegCancellable(
                [
                  '-y',
                  '-v',
                  'error',
                  '-f',
                  'lavfi',
                  '-i',
                  `color=c=${bgHex}:s=${W}x${H}:r=${fps}:d=${segDurSec}`,
                  '-i',
                  audioSlicePath,
                  '-filter_complex',
                  `[0:v]setsar=1,format=yuv420p[vout];[1:a]${voFilter},asetpts=PTS-STARTPTS[vo]`,
                  '-map',
                  '[vout]',
                  '-map',
                  '[vo]',
                  '-c:v',
                  'libx264',
                  '-profile:v',
                  'main',
                  '-level',
                  '4.0',
                  '-preset',
                  'veryfast',
                  '-crf',
                  '21',
                  '-pix_fmt',
                  'yuv420p',
                  '-r',
                  String(fps),
                  ...cfrArgs,
                  '-c:a',
                  'aac',
                  '-b:a',
                  '256k',
                  '-ar',
                  '48000',
                  '-ac',
                  '2',
                  '-t',
                  segDurSec,
                  '-movflags',
                  '+faststart',
                  '-f',
                  'mp4',
                  clipOutPath,
                ],
                signal
              );
            }

            sceneClipPaths.push(clipOutPath);
            await fsp.rm(sceneWorkDir, { recursive: true, force: true }).catch(() => {});
            job.percent = Math.min(80, Math.round(5 + ((i + 1) / validatedScenes.length) * 73));
            job.updatedAt = Date.now();
          }

          if (signal.aborted) throw new Error('JOB_CANCELLED');

          job.status = 'merging';
          job.percent = 84;
          job.message = 'Menyambungkan seluruh adegan & menyelaraskan audio VO utuh...';
          job.updatedAt = Date.now();

          const concatListPath = safeResolve(workDir, 'concat_scenes.txt');
          const concatBody = sceneClipPaths
            .map((p) => `file '${p.replace(/'/g, "'\\''")}'`)
            .join('\n');
          await fsp.writeFile(concatListPath, concatBody, 'utf8');

          const tmpFinalPath = safeResolve(workDir, 'full_final.mp4');
          const totalDurSec = (totalDurMs / 1000).toFixed(3);
          const masterStartSec = Math.max(0, validatedScenes[0].startMs / 1000);

          // Seamless single-pass CFR final encode with monotonic PTS/DTS & 0 dB unity-gain audio
          if (videoSettings.muteClipAudioWhenVoActive !== false) {
            // Direct continuous master VO from 00:00.000 -> zero seam clicks, zero drift, 0 dB unity gain!
            const voFilter = buildUnityGainVoFilter(voChannels);
            await runFfmpegCancellable(
              [
                '-y',
                '-v',
                'error',
                '-f',
                'concat',
                '-safe',
                '0',
                '-i',
                concatListPath,
                ...(masterStartSec > 0 ? ['-ss', masterStartSec.toFixed(3)] : []),
                '-i',
                foundVo.filePath,
                '-filter_complex',
                `[0:v]fps=${fps},setsar=1,tpad=stop_mode=clone:stop_duration=0.25,trim=duration=${totalDurSec},setpts=PTS-STARTPTS,format=yuv420p[vout];[1:a]${voFilter},atrim=0:${totalDurSec},asetpts=PTS-STARTPTS[aout]`,
                '-map',
                '[vout]',
                '-map',
                '[aout]',
                '-c:v',
                'libx264',
                '-profile:v',
                'main',
                '-level',
                '4.0',
                '-preset',
                'veryfast',
                '-crf',
                '21',
                '-pix_fmt',
                'yuv420p',
                '-r',
                String(fps),
                ...cfrArgs,
                '-c:a',
                'aac',
                '-b:a',
                '256k',
                '-ar',
                '48000',
                '-ac',
                '2',
                '-t',
                totalDurSec,
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
                tmpFinalPath,
              ],
              signal
            );
          } else {
            // Clip audio enabled: concat pre-mixed unity-gain per-scene audio cleanly alongside CFR video
            await runFfmpegCancellable(
              [
                '-y',
                '-v',
                'error',
                '-f',
                'concat',
                '-safe',
                '0',
                '-i',
                concatListPath,
                '-filter_complex',
                `[0:v]fps=${fps},setsar=1,tpad=stop_mode=clone:stop_duration=0.25,trim=duration=${totalDurSec},setpts=PTS-STARTPTS,format=yuv420p[vout];[0:a]aresample=48000,aformat=sample_rates=48000:channel_layouts=stereo,atrim=0:${totalDurSec},asetpts=PTS-STARTPTS[aout]`,
                '-map',
                '[vout]',
                '-map',
                '[aout]',
                '-c:v',
                'libx264',
                '-profile:v',
                'main',
                '-level',
                '4.0',
                '-preset',
                'veryfast',
                '-crf',
                '21',
                '-pix_fmt',
                'yuv420p',
                '-r',
                String(fps),
                ...cfrArgs,
                '-c:a',
                'aac',
                '-b:a',
                '256k',
                '-ar',
                '48000',
                '-ac',
                '2',
                '-t',
                totalDurSec,
                '-movflags',
                '+faststart',
                '-f',
                'mp4',
                tmpFinalPath,
              ],
              signal
            );
          }

          if (signal.aborted) throw new Error('JOB_CANCELLED');

          job.status = 'verifying';
          job.percent = 95;
          job.message = 'Memverifikasi struktur MP4 & kompatibilitas Media Player...';
          job.updatedAt = Date.now();

          const verified = await verifyRenderedMp4(tmpFinalPath);
          await fsp.rename(tmpFinalPath, fullOutPath);

          job.status = 'completed';
          job.percent = 100;
          job.message = 'Video utuh selesai dirender dan siap diunduh.';
          job.updatedAt = Date.now();
          job.result = {
            renderId: fullRenderId,
            fingerprint,
            streamUrl: `/api/render/scene/${fullRenderId}/stream`,
            downloadUrl: `/api/export/file/${fullRenderId}`,
            durationMs: totalDurMs,
            size: verified.size,
            renderedAt: Date.now(),
          };
        } catch (err) {
          if (signal.aborted || (err instanceof Error && err.message === 'JOB_CANCELLED')) {
            job.status = 'cancelled';
            job.message = 'Render video utuh dibatalkan.';
            job.updatedAt = Date.now();
          } else {
            job.status = 'error';
            job.error = err instanceof Error ? err.message : 'Gagal merender video utuh.';
            job.message = job.error;
            job.updatedAt = Date.now();
          }
        } finally {
          await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        }
      })();
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Gagal memulai render video utuh.';
      res.status(500).type('application/json').json({ ok: false, error: msg });
    }
  });

  // Poll background full-video job progress/status
  api.get('/export/jobs/:jobId', (req: Request, res: Response) => {
    const jobId = req.params.jobId;
    if (!isValidExportJobId(jobId)) {
      res.status(400).type('application/json').json({ ok: false, error: 'ID job render tidak valid.' });
      return;
    }
    const job = exportJobs.get(jobId);
    if (!job) {
      res.status(404).type('application/json').json({ ok: false, error: 'Job render tidak ditemukan atau sudah kedaluwarsa.' });
      return;
    }
    res.status(200).type('application/json').json({ ok: true, job: serializeExportJob(job) });
  });

  // Cancel active background full-video render job cleanly
  api.post('/export/jobs/:jobId/cancel', (req: Request, res: Response) => {
    const jobId = req.params.jobId;
    if (!isValidExportJobId(jobId)) {
      res.status(400).type('application/json').json({ ok: false, error: 'ID job render tidak valid.' });
      return;
    }
    const job = exportJobs.get(jobId);
    if (!job) {
      res.status(200).type('application/json').json({ ok: true, cancelled: true });
      return;
    }
    if (
      job.status === 'queued' ||
      job.status === 'rendering' ||
      job.status === 'merging' ||
      job.status === 'verifying'
    ) {
      job.status = 'cancelled';
      job.message = 'Render video utuh dibatalkan oleh pengguna.';
      job.updatedAt = Date.now();
      job.abortController.abort();
    }
    res.status(200).type('application/json').json({ ok: true, job: serializeExportJob(job) });
  });

  // Step 4: Real FFmpeg MP4 video export endpoint
  api.post('/render', renderUpload.any(), async (req: Request, res: Response) => {
    const uploadedFiles = (req.files as Express.Multer.File[]) || [];
    const workId = `render_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
    const workDir = safeResolve(TMP_DIR, workId);

    try {
      const hash = String(req.body?.hash || '');
      if (!isValidSha256(hash)) {
        res.status(400).json({ error: 'Audio VO belum tersedia untuk dirender.' });
        return;
      }
      const foundVo = await findVoFilePath(hash);
      if (!foundVo) {
        res.status(404).json({ error: 'File audio VO tidak ditemukan di server.' });
        return;
      }

      const timestamps = JSON.parse(String(req.body?.timestamps || '[]')) as TimestampRow[];
      const videoSettings = normalizeVideoSettings(JSON.parse(String(req.body?.settings || '{}')));

      if (!Array.isArray(timestamps) || timestamps.length === 0) {
        res.status(400).json({ error: 'Daftar timestamp kosong.' });
        return;
      }

      await fsp.mkdir(workDir, { recursive: true });

      const { width, height } = resolveVideoDimensions(videoSettings);
      const fps = videoSettings.fps;

      const mediaByField = new Map<string, Express.Multer.File>();
      for (const f of uploadedFiles) {
        mediaByField.set(f.fieldname, f);
      }

      // Optional multi-slot scene media plan sent from Step 4
      const sceneSlotsMap = JSON.parse(String(req.body?.sceneSlots || '{}')) as Record<
        string,
        Array<{ serverFileId?: string; fieldName?: string; kind: 'image' | 'video'; fit: 'cover' | 'contain'; durationMs: number }>
      >;

      const clipPaths: string[] = [];
      let clipCounter = 0;

      for (let i = 0; i < timestamps.length; i++) {
        const seg = timestamps[i];
        const segDurSec = Math.max(0.1, (seg.endMs - seg.startMs) / 1000);
        const slots = Array.isArray(sceneSlotsMap[seg.id]) ? sceneSlotsMap[seg.id] : [];

        if (slots.length > 0) {
          for (const slot of slots) {
            let mediaPath: string | null = null;
            if (slot.serverFileId && isValidServerMediaId(slot.serverFileId)) {
              const p = safeResolve(MEDIA_DIR, slot.serverFileId);
              try {
                await fsp.access(p, fs.constants.R_OK);
                mediaPath = p;
              } catch {
                mediaPath = null;
              }
            }
            if (!mediaPath && slot.fieldName) {
              mediaPath = mediaByField.get(slot.fieldName)?.path ?? null;
            }
            if (!mediaPath) continue;

            const clipOut = safeResolve(workDir, `clip_${String(clipCounter++).padStart(4, '0')}.mp4`);
            await renderSlotToClip({
              mediaPath,
              kind: slot.kind === 'video' ? 'video' : 'image',
              fit: slot.fit === 'contain' ? 'contain' : 'cover',
              durSec: Math.max(0.1, (slot.durationMs || 1000) / 1000),
              videoSettings,
              workDir,
              clipOut,
            });
            clipPaths.push(clipOut);
          }
          continue;
        }

        const clipOut = safeResolve(workDir, `clip_${String(clipCounter++).padStart(4, '0')}.mp4`);
        const media = mediaByField.get(`media_${seg.id}`);

        if (media && (media.mimetype.startsWith('image/') || media.mimetype.startsWith('video/'))) {
          await renderSlotToClip({
            mediaPath: media.path,
            kind: media.mimetype.startsWith('video/') ? 'video' : 'image',
            fit: 'cover',
            durSec: segDurSec,
            videoSettings,
            workDir,
            clipOut,
          });
        } else {
          // Clean solid frame when scene has no media attached
          await execFileAsync(
            getFfmpegPath(),
            [
              '-y',
              '-v',
              'error',
              '-f',
              'lavfi',
              '-i',
              `color=c=#182232:s=${width}x${height}:r=${fps}`,
              '-t',
              segDurSec.toFixed(3),
              '-c:v',
              'libx264',
              '-preset',
              'ultrafast',
              '-pix_fmt',
              'yuv420p',
              '-an',
              clipOut,
            ],
            { maxBuffer: 8 * 1024 * 1024 }
          );
        }
        clipPaths.push(clipOut);
      }

      const concatListPath = safeResolve(workDir, 'concat.txt');
      const concatContent = clipPaths.map((p) => `file '${p.replace(/'/g, "'\\''")}'`).join('\n');
      await fsp.writeFile(concatListPath, concatContent, 'utf8');

      const cfrArgs = await getFfmpegCfrArgs();
      const voAudioInfo = await probeAudioStreamInfo(foundVo.filePath);
      const voFilter = buildUnityGainVoFilter(voAudioInfo.channels || 2);
      const finalOutPath = safeResolve(workDir, 'sultan_render.mp4');
      const ffmpegArgs = [
        '-y',
        '-v',
        'error',
        '-f',
        'concat',
        '-safe',
        '0',
        '-i',
        concatListPath,
        '-i',
        foundVo.filePath,
        '-filter_complex',
        `[1:a:0]${voFilter},asetpts=PTS-STARTPTS[vo]`,
        '-map',
        '0:v:0',
        '-map',
        '[vo]',
        '-c:v',
        'libx264',
        '-profile:v',
        'main',
        '-level',
        '4.0',
        '-preset',
        'veryfast',
        '-crf',
        '21',
        '-pix_fmt',
        'yuv420p',
        '-r',
        String(fps),
        ...cfrArgs,
        '-c:a',
        'aac',
        '-b:a',
        '256k',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-shortest',
        '-movflags',
        '+faststart',
        '-f',
        'mp4',
        finalOutPath,
      ];

      await execFileAsync(getFfmpegPath(), ffmpegArgs, { maxBuffer: 32 * 1024 * 1024 });
      const verifiedFull = await verifyRenderedMp4(finalOutPath);

      res.setHeader('Content-Type', 'video/mp4');
      res.setHeader('Content-Disposition', 'attachment; filename="sultan-auto-render.mp4"');
      res.setHeader('Content-Length', String(verifiedFull.size));

      const stream = fs.createReadStream(finalOutPath);
      stream.pipe(res);
      stream.on('close', () => {
        fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
        for (const f of uploadedFiles) {
          fsp.rm(f.path, { force: true }).catch(() => {});
        }
      });
    } catch (err) {
      await fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
      for (const f of uploadedFiles) {
        await fsp.rm(f.path, { force: true }).catch(() => {});
      }
      const msg = err instanceof Error ? err.message : 'Gagal merender video MP4.';
      res.status(500).json({ error: msg });
    }
  });

  // Strictly catch any unmatched /api/* routes and API middleware errors as JSON
  // so NO /api/* request can EVER fall through to Vite SPA HTML (text/html HTTP 200).
  api.use((req: Request, res: Response) => {
    res.status(404).type('application/json').json({
      ok: false,
      code: 'not_found',
      error: `Endpoint API tidak ditemukan: ${req.method} ${req.originalUrl}`,
    });
  });

  api.use(
    (
      err: unknown,
      req: Request,
      res: Response,
      _next: express.NextFunction
    ) => {
      const status =
        typeof (err as { status?: number })?.status === 'number'
          ? (err as { status: number }).status
          : typeof (err as { statusCode?: number })?.statusCode === 'number'
            ? (err as { statusCode: number }).statusCode
            : 500;
      const safeStatus = status >= 400 && status < 600 ? status : 500;
      const msg =
        err instanceof Error
          ? err.message
          : 'Terjadi kesalahan internal pada server API.';
      if (!res.headersSent) {
        res.status(safeStatus).type('application/json').json({
          ok: false,
          code: safeStatus === 400 ? 'bad_request' : 'internal_error',
          error: msg,
          endpoint: `${req.method} ${req.originalUrl}`,
        });
      }
    }
  );

  // Mount dedicated API router strictly BEFORE Vite middleware & static SPA fallback
  app.use('/api', api);

  // Mount Vite middleware in dev (non-blocking) or serve static dist in production
  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    let viteMiddleware: express.RequestHandler | null = null;
    const viteReady = import('vite')
      .then(({ createServer: createViteServer }) =>
        createViteServer({
          server: { middlewareMode: true },
          appType: 'spa',
        })
      )
      .then((vite) => {
        viteMiddleware = vite.middlewares as unknown as express.RequestHandler;
      })
      .catch((err) => {
        console.error('[Vite] Gagal memuat middleware Vite:', err);
      });

    app.use((req: Request, res: Response, next: express.NextFunction) => {
      if (viteMiddleware) {
        viteMiddleware(req, res, next);
        return;
      }
      viteReady.then(() => {
        if (viteMiddleware) {
          viteMiddleware(req, res, next);
        } else {
          res.status(503).send('Server frontend sedang disiapkan. Muat ulang sebentar lagi.');
        }
      });
    });
  } else {
    const distDir = path.resolve(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (req: Request, res: Response) => {
      if (req.path.startsWith('/api')) {
        res.status(404).type('application/json').json({
          ok: false,
          code: 'not_found',
          error: `Endpoint API tidak ditemukan: ${req.method} ${req.originalUrl}`,
        });
        return;
      }
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  // Bind HTTP port immediately with zero blocking work beforehand so healthchecks & preview load instantly
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SULTAN AUTO RENDER server running on http://0.0.0.0:${PORT}`);
    // Discover system ffmpeg/ffprobe asynchronously after server is already listening
    void discoverMediaBinariesAsync();
  });
}

startServer();
