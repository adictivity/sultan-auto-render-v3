import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Database,
  HardDrive,
  Loader2,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { StorageSummary } from '../types';
import { fetchServerStorageSummary } from '../utils/api';
import { estimateBrowserStorageBytes } from '../utils/storage';
import { formatFileSizeBytes } from '../utils/videoConfig';

interface ResetDataModalProps {
  open: boolean;
  hasActiveSession: boolean;
  onClose: () => void;
  onExecuteStartNewAnalysis: () => Promise<void> | void;
  onExecuteClearCacheVo: () => Promise<void>;
  onExecuteDeleteVoAndTimestamps: () => Promise<void>;
  onExecuteDeleteAllData: () => Promise<void>;
}

type PendingAction = 'new_analysis' | 'clear_cache' | 'delete_vo_ts' | 'delete_all' | null;

export function ResetDataModal({
  open,
  hasActiveSession,
  onClose,
  onExecuteStartNewAnalysis,
  onExecuteClearCacheVo,
  onExecuteDeleteVoAndTimestamps,
  onExecuteDeleteAllData,
}: ResetDataModalProps) {
  const [summary, setSummary] = useState<StorageSummary | null>(null);
  const [loadingSummary, setLoadingSummary] = useState(false);
  const [summaryError, setSummaryError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<PendingAction>(null);
  const [runningAction, setRunningAction] = useState<PendingAction>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoadingSummary(true);
    setSummaryError(null);
    try {
      const [server, browser] = await Promise.all([
        fetchServerStorageSummary(),
        estimateBrowserStorageBytes(),
      ]);
      setSummary({
        server,
        browserEstimateBytes: browser.usage,
        browserQuotaBytes: browser.quota,
      });
    } catch (err) {
      setSummaryError(
        err instanceof Error ? err.message : 'Gagal memuat informasi penyimpanan.'
      );
    } finally {
      setLoadingSummary(false);
    }
  }, []);

  useEffect(() => {
    if (!open) {
      setPendingAction(null);
      setActionError(null);
      return;
    }
    void loadSummary();
  }, [open, loadSummary]);

  useEffect(() => {
    if (!open) return;
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !runningAction) {
        if (pendingAction) setPendingAction(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', handleEsc);
    return () => window.removeEventListener('keydown', handleEsc);
  }, [open, pendingAction, runningAction, onClose]);

  if (!open) return null;

  const runAction = async (action: Exclude<PendingAction, null>) => {
    setRunningAction(action);
    setActionError(null);
    try {
      if (action === 'new_analysis') {
        await onExecuteStartNewAnalysis();
      } else if (action === 'clear_cache') {
        await onExecuteClearCacheVo();
      } else if (action === 'delete_vo_ts') {
        await onExecuteDeleteVoAndTimestamps();
      } else if (action === 'delete_all') {
        await onExecuteDeleteAllData();
      }
      setPendingAction(null);
      onClose();
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Terjadi kesalahan saat menjalankan pembersihan data.'
      );
    } finally {
      setRunningAction(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-data-modal-title"
    >
      {/* Main Reset & Data Modal */}
      <div className="w-full max-w-2xl rounded-lg border border-[#DADDE1] bg-white overflow-hidden">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[#DADDE1] bg-[#F7F8FA] px-5 py-3.5">
          <div className="flex items-center gap-2">
            <RotateCcw className="h-4 w-4 text-[#1877F2]" />
            <h2 id="reset-data-modal-title" className="text-sm font-bold text-[#050505]">
              RESET & DATA APLIKASI
            </h2>
          </div>
          <button
            type="button"
            disabled={Boolean(runningAction)}
            onClick={onClose}
            className="rounded-md p-1 text-[#65676B] hover:bg-[#E4E6EB] hover:text-[#050505] disabled:opacity-40"
            aria-label="Tutup menu Reset & Data"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="max-h-[82vh] overflow-y-auto p-5 space-y-4">
          {/* Storage Summary Card */}
          <div className="rounded-md border border-[#DADDE1] bg-[#F7F8FA] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs font-bold text-[#050505]">
                <HardDrive className="h-4 w-4 text-[#1877F2]" />
                <span>Ringkasan Data Tersimpan</span>
              </div>
              <button
                type="button"
                disabled={loadingSummary}
                onClick={() => void loadSummary()}
                className="inline-flex items-center gap-1 rounded border border-[#DADDE1] bg-white px-2.5 py-1 text-[11px] font-semibold text-[#050505] hover:bg-[#F0F2F5] disabled:opacity-50"
              >
                <RefreshCw className={`h-3 w-3 ${loadingSummary ? 'animate-spin' : ''}`} />
                <span>Segarkan</span>
              </button>
            </div>

            {summaryError ? (
              <div className="mt-2 text-xs text-[#DC2626]">{summaryError}</div>
            ) : !summary ? (
              <div className="mt-2.5 flex items-center gap-2 text-xs text-[#65676B]">
                <Loader2 className="h-3.5 w-3.5 animate-spin text-[#1877F2]" />
                <span>Menghitung ukuran penyimpanan server & browser...</span>
              </div>
            ) : (
              <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
                <div className="rounded border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] text-[#65676B]">Audio VO & PCM</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {formatFileSizeBytes(summary.server.voBytes + summary.server.pcmBytes)}
                  </div>
                  <div className="text-[10px] text-[#65676B]">
                    {summary.server.voCount} berkas VO
                  </div>
                </div>

                <div className="rounded border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] text-[#65676B]">Cache Analisis VO</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {formatFileSizeBytes(summary.server.cacheBytes)}
                  </div>
                  <div className="text-[10px] text-[#65676B]">
                    {summary.server.cacheCount} cache SHA-256
                  </div>
                </div>

                <div className="rounded border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] text-[#65676B]">Media Adegan</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {formatFileSizeBytes(summary.server.mediaBytes)}
                  </div>
                  <div className="text-[10px] text-[#65676B]">
                    {summary.server.mediaCount} file di server
                  </div>
                </div>

                <div className="rounded border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] text-[#65676B]">Hasil Render MP4</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {formatFileSizeBytes(summary.server.renderBytes)}
                  </div>
                  <div className="text-[10px] text-[#65676B]">
                    {summary.server.renderCount} file MP4
                  </div>
                </div>

                <div className="rounded border border-[#BFD7F5] bg-[#E7F3FF] px-2.5 py-2">
                  <div className="text-[11px] font-semibold text-[#1877F2]">Total Server</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {formatFileSizeBytes(summary.server.totalBytes)}
                  </div>
                  <div className="text-[10px] text-[#1877F2]">Folder proyek aktif</div>
                </div>

                <div className="rounded border border-[#DADDE1] bg-white px-2.5 py-2">
                  <div className="text-[11px] text-[#65676B]">Estimasi Browser</div>
                  <div className="mt-0.5 font-mono text-xs font-bold text-[#050505] tabular-nums">
                    {summary.browserEstimateBytes !== undefined
                      ? formatFileSizeBytes(summary.browserEstimateBytes)
                      : 'Tidak tersedia'}
                  </div>
                  <div className="text-[10px] text-[#65676B]">IndexedDB & cache lokal</div>
                </div>
              </div>
            )}
          </div>

          {actionError && (
            <div className="rounded-md border border-[#FCA5A5] bg-[#FEE2E2] px-3.5 py-2.5 text-xs font-medium text-[#DC2626]">
              {actionError}
            </div>
          )}

          {/* 4 Required Actions */}
          <div className="space-y-2.5">
            {/* Action 4: MULAI ANALISIS VO BARU */}
            <div className="flex flex-col gap-2.5 rounded-md border border-[#BFD7F5] bg-[#F5F9FF] p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-[#1877F2]">
                  <Sparkles className="h-4 w-4 shrink-0" />
                  <span>MULAI ANALISIS VO BARU</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#4B5563]">
                  Membersihkan sesi VO & timestamp aktif di layar dan kembali ke Langkah 1: Input &
                  Timestamp untuk proyek baru.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(runningAction)}
                onClick={() => {
                  if (hasActiveSession) setPendingAction('new_analysis');
                  else void runAction('new_analysis');
                }}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#1877F2] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#166FE5] disabled:opacity-50 whitespace-nowrap"
              >
                <Sparkles className="h-3.5 w-3.5" />
                <span>Mulai Baru</span>
              </button>
            </div>

            {/* Action 1: CLEAR CACHE VO */}
            <div className="flex flex-col gap-2.5 rounded-md border border-[#DADDE1] bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-[#050505]">
                  <Database className="h-4 w-4 shrink-0 text-[#65676B]" />
                  <span>CLEAR CACHE VO</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#65676B]">
                  Menghapus cache analisis SHA-256 & cache sementara VO di browser dan server.
                  Daftar timestamp & media aktif di layar tetap aman.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(runningAction)}
                onClick={() => setPendingAction('clear_cache')}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md border border-[#DADDE1] bg-[#E4E6EB] px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-50 whitespace-nowrap"
              >
                <Database className="h-3.5 w-3.5" />
                <span>Clear Cache</span>
              </button>
            </div>

            {/* Action 2: HAPUS SEMUA DATA VO DAN TIMESTAMP */}
            <div className="flex flex-col gap-2.5 rounded-md border border-[#FCD34D] bg-[#FFFBEB] p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-[#B45309]">
                  <Trash2 className="h-4 w-4 shrink-0" />
                  <span>HAPUS SEMUA DATA VO DAN TIMESTAMP</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#78350F]">
                  Menghapus file VO, cache analisis, seluruh jadwal timestamp, media adegan, dan
                  hasil render MP4. Pengaturan Video Anda tetap dipertahankan.
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(runningAction)}
                onClick={() => setPendingAction('delete_vo_ts')}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#D97706] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#B45309] disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Hapus VO & Media</span>
              </button>
            </div>

            {/* Action 3: HAPUS SEMUA DATA */}
            <div className="flex flex-col gap-2.5 rounded-md border border-[#FCA5A5] bg-[#FEF2F2] p-3.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <div className="flex items-center gap-2 text-xs font-bold text-[#DC2626]">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>HAPUS SEMUA DATA</span>
                </div>
                <p className="mt-1 text-xs leading-relaxed text-[#991B1B]">
                  Menghapus permanen SELURUH penyimpanan aplikasi di browser & server (VO, cache,
                  timestamp, media, hasil ekspor MP4, dan mengembalikan Pengaturan Video ke
                  default).
                </p>
              </div>
              <button
                type="button"
                disabled={Boolean(runningAction)}
                onClick={() => setPendingAction('delete_all')}
                className="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md bg-[#DC2626] px-3.5 py-2 text-xs font-bold text-white hover:bg-[#B91C1C] disabled:opacity-50 whitespace-nowrap"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>Hapus Semua</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* Dedicated Confirmation Popup (with bold RED warning popup for HAPUS SEMUA DATA) */}
      {pendingAction && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
          role="alertdialog"
          aria-modal="true"
        >
          {pendingAction === 'delete_all' ? (
            <div className="w-full max-w-md overflow-hidden rounded-lg border-2 border-[#DC2626] bg-white">
              <div className="flex items-center gap-2.5 bg-[#DC2626] px-5 py-3.5 text-white">
                <AlertTriangle className="h-5 w-5 shrink-0" />
                <h3 className="text-sm font-extrabold tracking-wide">
                  PERINGATAN KERAS: HAPUS SEMUA DATA
                </h3>
              </div>
              <div className="p-5">
                <p className="text-sm font-bold text-[#991B1B]">
                  Apakah Anda benar-benar yakin ingin menghapus SELURUH data aplikasi?
                </p>
                <p className="mt-2 text-xs leading-relaxed text-[#374151]">
                  Tindakan ini bersifat <strong>permanen dan tidak dapat dibatalkan</strong>. Semua
                  data berikut di browser maupun server akan dihapus total:
                </p>
                <ul className="mt-2.5 list-disc space-y-1 pl-5 text-xs text-[#7F1D1D]">
                  <li>Audio VO aktif & seluruh cache analisis SHA-256</li>
                  <li>Seluruh daftar timestamp & penyesuaian batas jeda</li>
                  <li>Semua file foto/video adegan & nama file kustom</li>
                  <li>Semua hasil render MP4 & riwayat ekspor tersimpan</li>
                  <li>Pengaturan Video akan direset kembali ke default</li>
                </ul>

                <div className="mt-5 flex items-center justify-end gap-2">
                  <button
                    type="button"
                    disabled={Boolean(runningAction)}
                    onClick={() => setPendingAction(null)}
                    className="rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-50"
                  >
                    Batal
                  </button>
                  <button
                    type="button"
                    disabled={Boolean(runningAction)}
                    onClick={() => void runAction('delete_all')}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#DC2626] px-4 py-2 text-xs font-bold text-white hover:bg-[#B91C1C] disabled:opacity-50"
                  >
                    {runningAction === 'delete_all' && (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    )}
                    <span>Ya, Hapus Semua Data Permanen</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <div className="w-full max-w-md rounded-lg border border-[#DADDE1] bg-white p-5">
              <h3 className="text-sm font-bold text-[#050505]">
                {pendingAction === 'new_analysis' && 'Mulai Analisis VO Baru?'}
                {pendingAction === 'clear_cache' && 'Bersihkan Cache VO?'}
                {pendingAction === 'delete_vo_ts' && 'Hapus Semua Data VO dan Timestamp?'}
              </h3>
              <p className="mt-2 text-xs leading-relaxed text-[#4B5563]">
                {pendingAction === 'new_analysis' &&
                  'Sesi VO dan daftar timestamp aktif di layar akan dikosongkan dan Anda akan dikembalikan ke Langkah 1: Input & Timestamp. Cache SHA-256 tetap tersimpan.'}
                {pendingAction === 'clear_cache' &&
                  'Cache analisis SHA-256 di browser dan server akan dihapus. Analisis berikutnya pada audio yang sama akan diproses ulang dari awal.'}
                {pendingAction === 'delete_vo_ts' &&
                  'Seluruh file VO, cache analisis, daftar timestamp, media adegan, dan hasil render MP4 akan dihapus. Pengaturan Video tetap disimpan.'}
              </p>
              <div className="mt-5 flex items-center justify-end gap-2">
                <button
                  type="button"
                  disabled={Boolean(runningAction)}
                  onClick={() => setPendingAction(null)}
                  className="rounded-md bg-[#E4E6EB] px-4 py-2 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={Boolean(runningAction)}
                  onClick={() => void runAction(pendingAction)}
                  className={`inline-flex items-center gap-1.5 rounded-md px-4 py-2 text-xs font-bold text-white disabled:opacity-50 ${
                    pendingAction === 'new_analysis'
                      ? 'bg-[#1877F2] hover:bg-[#166FE5]'
                      : 'bg-[#D97706] hover:bg-[#B45309]'
                  }`}
                >
                  {runningAction === pendingAction && (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  )}
                  <span>
                    {pendingAction === 'new_analysis' && 'Ya, Mulai Baru'}
                    {pendingAction === 'clear_cache' && 'Ya, Clear Cache VO'}
                    {pendingAction === 'delete_vo_ts' && 'Ya, Hapus VO & Timestamp'}
                  </span>
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
