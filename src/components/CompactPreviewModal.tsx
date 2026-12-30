import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Download,
  Film,
  Loader2,
  PlayCircle,
  RotateCcw,
  X,
} from 'lucide-react';
import type { SceneMediaSlot, SceneRenderResult, TimestampRow, VideoSettings } from '../types';
import { CompactPreviewPlayer } from './CompactPreviewPlayer';
import { downloadVerifiedMp4, fetchVerifiedMp4Blob } from '../utils/api';
import { formatMs } from '../utils/time';

interface CompactPreviewModalProps {
  open: boolean;
  row: TimestampRow | null;
  sceneIndex: number;
  slots: SceneMediaSlot[];
  renderResult: SceneRenderResult | null;
  outputFilename: string;
  initialTab?: 'simulation' | 'rendered';
  hasAudio: boolean;
  videoSettings: VideoSettings;
  activePlaybackKey: string | null;
  isPlaying: boolean;
  playbackMs: number;
  undoCount: number;
  onApplySlots: (sceneId: string, nextSlots: SceneMediaSlot[], toastMsg?: string) => void;
  onUndo: () => void;
  onPlayRange: (startMs: number, endMs: number, key: string) => void;
  onPauseAudio: () => void;
  onStopAudio: () => void;
  onClose: () => void;
}

export function CompactPreviewModal({
  open,
  row,
  sceneIndex,
  slots,
  renderResult,
  outputFilename,
  initialTab = 'simulation',
  hasAudio,
  videoSettings,
  activePlaybackKey,
  isPlaying,
  playbackMs,
  undoCount,
  onApplySlots,
  onUndo,
  onPlayRange,
  onPauseAudio,
  onStopAudio,
  onClose,
}: CompactPreviewModalProps) {
  const [tab, setTab] = useState<'simulation' | 'rendered'>(initialTab);
  const [mp4BlobUrl, setMp4BlobUrl] = useState<string | null>(null);
  const [mp4Loading, setMp4Loading] = useState(false);
  const [mp4Error, setMp4Error] = useState<string | null>(null);
  const [downloadingMp4, setDownloadingMp4] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab === 'rendered' && renderResult ? 'rendered' : 'simulation');
    }
  }, [open, initialTab, renderResult]);

  // Verified fetch for "Putar MP4" (credentials: 'same-origin' + X-Workspace-Token + video/mp4 + ftyp check)
  const loadVerifiedMp4ForPreview = useCallback(async (url: string) => {
    setMp4Loading(true);
    setMp4Error(null);
    try {
      const blob = await fetchVerifiedMp4Blob(url, `GET ${url}`);
      const objUrl = URL.createObjectURL(blob);
      setMp4BlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return objUrl;
      });
    } catch (err) {
      setMp4Error(
        err instanceof Error
          ? err.message
          : 'Gagal memuat file MP4 hasil render dari server.'
      );
      setMp4BlobUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
    } finally {
      setMp4Loading(false);
    }
  }, []);

  useEffect(() => {
    if (!open || tab !== 'rendered' || !renderResult) {
      return;
    }
    void loadVerifiedMp4ForPreview(renderResult.streamUrl);
  }, [open, tab, renderResult, loadVerifiedMp4ForPreview]);

  // Cleanup verified Blob URL on close or unmount
  useEffect(() => {
    return () => {
      if (mp4BlobUrl) URL.revokeObjectURL(mp4BlobUrl);
    };
  }, [mp4BlobUrl]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onStopAudio();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose, onStopAudio]);

  if (!open || !row) return null;

  const handleClose = () => {
    onStopAudio();
    onClose();
  };

  const handleDownloadVerified = async () => {
    if (!renderResult) return;
    setDownloadingMp4(true);
    setMp4Error(null);
    try {
      const dlUrl = `${renderResult.downloadUrl}?name=${encodeURIComponent(outputFilename)}`;
      await downloadVerifiedMp4(dlUrl, outputFilename);
    } catch (err) {
      setMp4Error(
        err instanceof Error ? err.message : 'Gagal mengunduh file MP4 terverifikasi.'
      );
    } finally {
      setDownloadingMp4(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="compact-preview-title"
    >
      <div className="flex max-h-[94vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-[#DADDE1] bg-white">
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-[#DADDE1] px-4 py-3">
          <div className="min-w-0">
            <h3 id="compact-preview-title" className="text-sm font-bold text-[#050505]">
              Pratinjau Adegan #{sceneIndex + 1}
            </h3>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 font-mono text-xs text-[#65676B] tabular-nums">
              <span>
                {formatMs(row.startMs)} – {formatMs(row.endMs)} · {slots.length} media
              </span>
              <span className="rounded bg-[#F0F2F5] px-1.5 py-0.5 text-[11px] font-semibold text-[#050505]">
                {outputFilename}
              </span>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {renderResult && (
              <div className="flex items-center rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-0.5">
                <button
                  type="button"
                  onClick={() => setTab('simulation')}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold ${
                    tab === 'simulation'
                      ? 'bg-[#1877F2] text-white'
                      : 'text-[#65676B] hover:text-[#050505]'
                  }`}
                >
                  <PlayCircle className="h-3.5 w-3.5" />
                  <span>Simulasi Media</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onStopAudio();
                    setTab('rendered');
                  }}
                  className={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-semibold ${
                    tab === 'rendered'
                      ? 'bg-[#16A34A] text-white'
                      : 'text-[#65676B] hover:text-[#050505]'
                  }`}
                >
                  <Film className="h-3.5 w-3.5" />
                  <span>Hasil Render MP4</span>
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleClose}
              className="rounded-md bg-[#E4E6EB] p-1.5 text-[#050505] hover:bg-[#D8DADF]"
              aria-label="Tutup pratinjau adegan"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="overflow-y-auto p-4">
          {tab === 'rendered' && renderResult ? (
            <div className="space-y-3">
              {mp4Loading ? (
                <div className="flex h-64 flex-col items-center justify-center gap-2 rounded-lg border border-[#DADDE1] bg-[#0F172A] text-xs font-semibold text-white">
                  <Loader2 className="h-6 w-6 animate-spin text-[#60A5FA]" />
                  <span>Memverifikasi header MP4 & memuat pratinjau...</span>
                </div>
              ) : mp4Error ? (
                <div className="space-y-3 rounded-lg border border-[#FCA5A5] bg-[#FEF2F2] p-4 text-xs text-[#DC2626]">
                  <div className="flex items-start gap-2 font-semibold">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                    <span className="break-words">{mp4Error}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => void loadVerifiedMp4ForPreview(renderResult.streamUrl)}
                    className="inline-flex items-center gap-1.5 rounded-md bg-[#1877F2] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#166FE5]"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Muat Ulang MP4</span>
                  </button>
                </div>
              ) : mp4BlobUrl ? (
                <div className="overflow-hidden rounded-lg border border-[#DADDE1] bg-[#0F172A]">
                  <video
                    key={mp4BlobUrl}
                    src={mp4BlobUrl}
                    controls
                    autoPlay
                    playsInline
                    className="mx-auto max-h-[420px] w-full bg-black"
                  />
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#86EFAC] bg-[#F0FDF4] px-3.5 py-2.5 text-xs">
                <span className="font-semibold text-[#166534]">
                  ✓ MP4 terverifikasi H.264/AAC ({(renderResult.size / (1024 * 1024)).toFixed(2)} MB) ·{' '}
                  <span className="font-mono">{outputFilename}</span>
                </span>
                <button
                  type="button"
                  disabled={downloadingMp4}
                  onClick={() => void handleDownloadVerified()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#16A34A] px-3 py-1.5 text-xs font-bold text-white hover:bg-[#15803D] disabled:opacity-45"
                >
                  {downloadingMp4 ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Download className="h-3.5 w-3.5" />
                  )}
                  <span>{downloadingMp4 ? 'Mengunduh...' : 'Unduh MP4'}</span>
                </button>
              </div>
            </div>
          ) : (
            <CompactPreviewPlayer
              row={row}
              sceneIndex={sceneIndex}
              slots={slots}
              hasAudio={hasAudio}
              videoSettings={videoSettings}
              activePlaybackKey={activePlaybackKey}
              isPlaying={isPlaying}
              playbackMs={playbackMs}
              autoPlay
              undoCount={undoCount}
              onApplySlots={(nextSlots, toastMsg) => onApplySlots(row.id, nextSlots, toastMsg)}
              onUndo={onUndo}
              onPlayRange={onPlayRange}
              onPauseAudio={onPauseAudio}
              onStopAudio={onStopAudio}
            />
          )}

          {/* Narrative text box */}
          <div className="mt-3 rounded-md border border-[#DADDE1] bg-[#F7F8FA] px-3 py-2 text-xs text-[#050505]">
            <span className="font-bold text-[#65676B]">Narasi: </span>
            {row.text}
          </div>
        </div>
      </div>
    </div>
  );
}
