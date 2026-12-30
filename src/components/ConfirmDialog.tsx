import { AlertTriangle, X } from 'lucide-react';

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: string;
  confirmLabel: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning' | 'primary';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel = 'Batalkan',
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;

  const confirmClass =
    tone === 'danger'
      ? 'bg-[#FA383E] hover:bg-[#DC2626] text-white'
      : tone === 'warning'
        ? 'bg-[#D97706] hover:bg-[#B45309] text-white'
        : 'bg-[#1877F2] hover:bg-[#166FE5] text-white';

  const iconBg =
    tone === 'danger'
      ? 'bg-[#FEE2E2] text-[#DC2626]'
      : tone === 'warning'
        ? 'bg-[#FEF3C7] text-[#D97706]'
        : 'bg-[#E7F3FF] text-[#1877F2]';

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-dialog-title"
    >
      <div className="w-full max-w-md rounded-lg border border-[#DADDE1] bg-white">
        <div className="flex items-center justify-between border-b border-[#DADDE1] px-4 py-3">
          <div className="flex items-center gap-2.5">
            <span className={`inline-flex h-8 w-8 items-center justify-center rounded-md ${iconBg}`}>
              <AlertTriangle className="h-4 w-4" />
            </span>
            <h2 id="confirm-dialog-title" className="text-base font-bold text-[#050505]">
              {title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onCancel}
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#65676B] hover:bg-[#E4E6EB] hover:text-[#050505]"
            aria-label="Tutup dialog"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="px-4 py-4 text-sm leading-relaxed text-[#050505]">{message}</div>

        <div className="flex items-center justify-end gap-2 border-t border-[#DADDE1] bg-[#F7F8FA] px-4 py-3">
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md bg-[#E4E6EB] px-4 py-2 text-sm font-semibold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap shrink-0"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`rounded-md px-4 py-2 text-sm font-semibold whitespace-nowrap shrink-0 ${confirmClass}`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
