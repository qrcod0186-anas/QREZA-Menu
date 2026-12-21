interface SearchBarProps {
  value: string;
  onChange: (value: string) => void;
  onClear: () => void;
}

export function SearchBar({ value, onChange, onClear }: SearchBarProps) {
  return (
    <div className="px-4 pt-3">
      <div className="relative">
        <i className="fa-solid fa-magnifying-glass absolute right-3.5 top-1/2 -translate-y-1/2 text-gold/70 text-xs" />
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="ابحث عن صنف..."
          className="w-full bg-charcoal border border-gold/30 rounded-xl pr-9 pl-9 py-2.5 text-xs text-white placeholder:text-neutral-500 focus:border-gold outline-none transition-colors"
        />
        {value && (
          <button
            type="button"
            onClick={onClear}
            aria-label="مسح البحث"
            className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-gold text-xs"
          >
            <i className="fa-solid fa-xmark" />
          </button>
        )}
      </div>
    </div>
  );
}
