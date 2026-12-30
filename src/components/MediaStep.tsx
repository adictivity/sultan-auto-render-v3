import { useRef } from 'react';
import { ArrowLeft, ArrowRight, Film, Image as ImageIcon, Trash2, Upload } from 'lucide-react';
import type { MediaAsset, TimestampRow } from '../types';
import { formatDurationSec, formatMs } from '../utils/time';

interface MediaStepProps {
  timestamps: TimestampRow[];
  mediaMap: Record<string, MediaAsset>;
  onAssignMedia: (sceneId: string, file: File) => void;
  onBulkAssignMedia: (files: FileList) => void;
  onToggleFit: (sceneId: string) => void;
  onRequestDeleteMedia: (sceneId: string) => void;
  onBack: () => void;
  onNext: () => void;
}

export function MediaStep({
  timestamps,
  mediaMap,
  onAssignMedia,
  onBulkAssignMedia,
  onToggleFit,
  onRequestDeleteMedia,
  onBack,
  onNext,
}: MediaStepProps) {
  const bulkInputRef = useRef<HTMLInputElement>(null);
  const assignedCount = timestamps.filter((t) => Boolean(mediaMap[t.id])).length;

  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-[#DADDE1] bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-[#050505]">Langkah 2: Susun Media</h2>
            <p className="mt-0.5 text-xs text-[#65676B] tabular-nums">
              {assignedCount} dari {timestamps.length} segmen memiliki media · Format gambar/video
              didukung.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <input
              ref={bulkInputRef}
              type="file"
              accept="image/*,video/*"
              multiple
              className="hidden"
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  onBulkAssignMedia(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              onClick={() => bulkInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3.5 py-2 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap"
            >
              <Upload className="h-3.5 w-3.5" />
              <span>Unggah Media Massal (Urut)</span>
            </button>
          </div>
        </div>
      </section>

      <section className="rounded-lg border border-[#DADDE1] bg-white overflow-hidden">
        <div className="divide-y divide-[#DADDE1]">
          {timestamps.map((row, idx) => {
            const asset = mediaMap[row.id];
            return (
              <div
                key={row.id}
                className="grid grid-cols-1 gap-4 p-4 md:grid-cols-[200px_1fr_auto] items-center"
              >
                {/* Preview box */}
                <div className="h-28 w-full overflow-hidden rounded-md border border-[#DADDE1] bg-[#F0F2F5] flex items-center justify-center">
                  {asset && asset.objectUrl ? (
                    asset.kind === 'image' ? (
                      <img
                        src={asset.objectUrl}
                        alt={asset.filename}
                        className={`h-full w-full ${
                          asset.fit === 'cover' ? 'object-cover' : 'object-contain'
                        }`}
                      />
                    ) : (
                      <video
                        src={asset.objectUrl}
                        muted
                        className={`h-full w-full ${
                          asset.fit === 'cover' ? 'object-cover' : 'object-contain'
                        }`}
                      />
                    )
                  ) : (
                    <div className="flex flex-col items-center gap-1 text-[#8A8D91]">
                      <ImageIcon className="h-6 w-6" />
                      <span className="text-[11px] font-medium">Belum ada media</span>
                    </div>
                  )}
                </div>

                {/* Scene details */}
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-[#65676B] font-mono tabular-nums">
                    <span className="font-bold text-[#050505]">Segmen #{idx + 1}</span>
                    <span>·</span>
                    <span>
                      {formatMs(row.startMs)} – {formatMs(row.endMs)}
                    </span>
                    <span>·</span>
                    <span>{formatDurationSec(row.endMs - row.startMs)}</span>
                  </div>
                  <p className="mt-1.5 text-sm leading-relaxed text-[#050505]">{row.text}</p>
                  {asset && (
                    <div className="mt-1.5 flex items-center gap-2 text-xs text-[#16A34A]">
                      {asset.kind === 'video' ? (
                        <Film className="h-3.5 w-3.5" />
                      ) : (
                        <ImageIcon className="h-3.5 w-3.5" />
                      )}
                      <span className="truncate font-medium">{asset.filename}</span>
                      <span className="text-[#65676B]">· Mode: {asset.fit}</span>
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[#BFD7F5] bg-[#E7F3FF] px-3 py-1.5 text-xs font-semibold text-[#1877F2] hover:bg-[#DBE7F2] whitespace-nowrap">
                    <Upload className="h-3.5 w-3.5" />
                    <span>{asset ? 'Ganti Media' : 'Pilih Media'}</span>
                    <input
                      type="file"
                      accept="image/*,video/*"
                      className="hidden"
                      onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (file) {
                          onAssignMedia(row.id, file);
                          e.target.value = '';
                        }
                      }}
                    />
                  </label>

                  {asset && (
                    <>
                      <button
                        type="button"
                        onClick={() => onToggleFit(row.id)}
                        className="rounded-md bg-[#E4E6EB] px-2.5 py-1.5 text-xs font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
                      >
                        Fit: {asset.fit === 'cover' ? 'Cover' : 'Contain'}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRequestDeleteMedia(row.id)}
                        className="inline-flex h-8 w-8 items-center justify-center rounded-md bg-[#FEE2E2] text-[#DC2626] hover:bg-[#FECACA]"
                        aria-label={`Hapus media segmen ${idx + 1}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Step Footer Navigation */}
      <div className="flex items-center justify-between gap-3 rounded-lg border border-[#DADDE1] bg-white p-4">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap"
        >
          <ArrowLeft className="h-4 w-4" />
          <span>Kembali ke Input & Timestamp</span>
        </button>

        <button
          type="button"
          onClick={onNext}
          className="inline-flex items-center gap-2 rounded-md bg-[#1877F2] px-5 py-2 text-sm font-semibold text-white hover:bg-[#166FE5] whitespace-nowrap"
        >
          <span>Lanjut ke Pengaturan Video</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
