const LETTERS = ['ALL', '#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.split('')];

interface AlphabetFilterBarProps {
  selected: string;
  onSelect: (letter: string) => void;
}

export function AlphabetFilterBar({ selected, onSelect }: AlphabetFilterBarProps) {
  return (
    <div
      role="group"
      aria-label="Filter alphabetically"
      className="no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-white/[0.07] bg-[#10121A] p-1.5"
    >
      {LETTERS.map((letter) => {
        const active = selected === letter;
        return (
          <button
            key={letter}
            type="button"
            onClick={() => onSelect(letter)}
            className={`tv-focusable min-w-[2rem] rounded-lg px-2 py-1 text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              active
                ? 'bg-[#E50914] text-white'
                : 'text-zinc-400 hover:bg-white/10 hover:text-white'
            }`}
          >
            {letter === 'ALL' ? 'All' : letter}
          </button>
        );
      })}
    </div>
  );
}

export function matchesAlphabetFilter(title: string, letter: string): boolean {
  if (letter === 'ALL') return true;
  const first = title.trim().charAt(0).toUpperCase();
  if (letter === '#') {
    return !/^[A-Z]$/.test(first);
  }
  return first === letter;
}
