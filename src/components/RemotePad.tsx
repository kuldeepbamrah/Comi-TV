import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, CornerDownLeft, Undo2, X } from 'lucide-react';
import { moveSpatialFocus, triggerTvSelect } from '../hooks/useTvNavigation.ts';

interface RemotePadProps {
  hasModalOpen: boolean;
  onBack: () => void;
  onClose: () => void;
}

export function RemotePad({ hasModalOpen, onBack, onClose }: RemotePadProps) {
  const scope = hasModalOpen ? '[data-tv-modal="true"]' : undefined;

  const keepTvFocus = (e: React.SyntheticEvent) => {
    e.preventDefault();
  };

  return (
    <div
      aria-label="Virtual TV Remote Control"
      className="fixed bottom-5 right-5 z-[60] flex flex-col items-center gap-3 rounded-2xl border border-white/15 bg-[#13151E]/95 p-4 shadow-2xl backdrop-blur-md"
    >
      <div className="flex w-full items-center justify-between gap-4">
        <span className="text-xs font-medium text-zinc-300">TV D-Pad</span>
        <button
          type="button"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={onClose}
          aria-label="Hide TV remote"
          className="rounded-md p-1 text-zinc-400 hover:bg-white/10 hover:text-white"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      </div>

      <div className="grid grid-cols-3 gap-1.5">
        <div />
        <button
          type="button"
          aria-label="D-pad Up"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={() => moveSpatialFocus('up', scope)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 active:scale-95"
        >
          <ArrowUp className="h-4 w-4" aria-hidden="true" />
        </button>
        <div />

        <button
          type="button"
          aria-label="D-pad Left"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={() => moveSpatialFocus('left', scope)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 active:scale-95"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="D-pad OK"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={() => triggerTvSelect(scope)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-[#E50914] text-xs font-bold text-white hover:bg-[#F42432] active:scale-95"
        >
          <CornerDownLeft className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="D-pad Right"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={() => moveSpatialFocus('right', scope)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 active:scale-95"
        >
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </button>

        <div />
        <button
          type="button"
          aria-label="D-pad Down"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={() => moveSpatialFocus('down', scope)}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/10 text-white hover:bg-white/20 active:scale-95"
        >
          <ArrowDown className="h-4 w-4" aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label="TV Back"
          onPointerDown={keepTvFocus}
          onMouseDown={keepTvFocus}
          onClick={onBack}
          className="flex h-10 w-10 items-center justify-center rounded-lg bg-white/5 text-zinc-300 hover:bg-white/15 hover:text-white active:scale-95"
        >
          <Undo2 className="h-4 w-4" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
