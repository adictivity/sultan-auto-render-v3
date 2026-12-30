import { Check, RotateCcw } from 'lucide-react';
import type { WorkflowStep } from '../types';

interface HeaderProps {
  currentStep: WorkflowStep;
  hasTimestamps: boolean;
  onSelectStep: (step: WorkflowStep) => void;
  onOpenResetDataModal: () => void;
}

const STEPS: { id: WorkflowStep; label: string }[] = [
  { id: 1, label: 'Langkah 1: Input & Timestamp' },
  { id: 2, label: 'Langkah 2: Susun Media' },
  { id: 3, label: 'Langkah 3: Pengaturan Video' },
  { id: 4, label: 'Langkah 4: Ekspor Video' },
];

export function Header({
  currentStep,
  hasTimestamps,
  onSelectStep,
  onOpenResetDataModal,
}: HeaderProps) {
  return (
    <header className="sticky top-0 z-40 border-b border-[#DADDE1] bg-white">
      <div className="mx-auto flex max-w-[1400px] items-center justify-between gap-4 px-4 py-2.5 lg:px-6">
        {/* Zone 1: Clean single-line brand wordmark */}
        <button
          type="button"
          onClick={() => onSelectStep(1)}
          className="text-left text-lg font-bold tracking-tight text-[#1877F2] whitespace-nowrap shrink-0"
        >
          SULTAN AUTO RENDER
        </button>

        {/* Zone 2: Sequential 4-Step Workflow Stepper */}
        <nav
          aria-label="Alur Kerja 4 Langkah"
          className="hidden xl:flex items-center gap-1 rounded-md border border-[#DADDE1] bg-[#F0F2F5] p-1"
        >
          {STEPS.map((step) => {
            const isActive = currentStep === step.id;
            const isCompleted = currentStep > step.id;
            const isLocked = step.id > 1 && !hasTimestamps;

            return (
              <button
                key={step.id}
                type="button"
                disabled={isLocked}
                onClick={() => onSelectStep(step.id)}
                className={`flex items-center gap-2 rounded px-3 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-[#1877F2] text-white'
                    : isLocked
                      ? 'cursor-not-allowed text-[#8A8D91]'
                      : 'text-[#050505] hover:bg-[#E4E6EB]'
                }`}
              >
                <span
                  className={`inline-flex h-4 w-4 items-center justify-center rounded-full text-[11px] font-bold tabular-nums ${
                    isActive
                      ? 'bg-white text-[#1877F2]'
                      : isCompleted
                        ? 'bg-[#42B72A] text-white'
                        : 'bg-[#DADDE1] text-[#050505]'
                  }`}
                >
                  {isCompleted ? <Check className="h-3 w-3" /> : step.id}
                </span>
                <span>{step.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Zone 3: RESET & DATA Modal Trigger */}
        <div className="shrink-0">
          <button
            type="button"
            onClick={onOpenResetDataModal}
            className="inline-flex items-center gap-1.5 rounded-md border border-[#DADDE1] bg-[#E4E6EB] px-3.5 py-2 text-xs font-bold text-[#050505] hover:bg-[#D8DADF] whitespace-nowrap shrink-0"
            aria-haspopup="dialog"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            <span>RESET & DATA</span>
          </button>
        </div>
      </div>

      {/* Compact responsive stepper for viewports < xl */}
      <div className="border-t border-[#DADDE1] bg-[#F7F8FA] px-4 py-2 xl:hidden">
        <div className="flex items-center gap-1.5 overflow-x-auto">
          {STEPS.map((step) => {
            const isActive = currentStep === step.id;
            const isCompleted = currentStep > step.id;
            const isLocked = step.id > 1 && !hasTimestamps;
            return (
              <button
                key={step.id}
                type="button"
                disabled={isLocked}
                onClick={() => onSelectStep(step.id)}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                  isActive
                    ? 'bg-[#1877F2] text-white'
                    : isLocked
                      ? 'cursor-not-allowed text-[#8A8D91]'
                      : 'bg-white border border-[#DADDE1] text-[#050505]'
                }`}
              >
                <span className="tabular-nums">{isCompleted ? '✓' : step.id}.</span>
                <span>{step.label.replace(/^Langkah \d+:\s*/, '')}</span>
              </button>
            );
          })}
        </div>
      </div>
    </header>
  );
}
