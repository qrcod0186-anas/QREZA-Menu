interface CartBarProps {
  count: number;
  grandTotal: number;
  onOpenCart: () => void;
}

export function CartBar({ count, grandTotal, onOpenCart }: CartBarProps) {
  if (count === 0) return null;

  return (
    <div className="fixed bottom-0 left-1/2 -translate-x-1/2 w-full max-w-[480px] bg-charcoal/95 backdrop-blur-md border-t border-gold/45 px-4 py-3 z-30 shadow-[0_-10px_30px_rgba(0,0,0,0.85)]">
      <div className="flex items-center justify-between gap-3">
        <div>
          <div className="text-[11px] text-neutral-400">
            في السلة (<span className="text-gold-light font-bold">{count}</span> أصناف)
          </div>
          <div className="text-lg font-extrabold text-gold-gradient leading-tight">
            <span>{grandTotal}</span> ج.م
          </div>
        </div>
        <button
          type="button"
          onClick={onOpenCart}
          className="px-5 py-2.5 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs sm:text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center gap-2 shadow-lg"
        >
          <i className="fa-solid fa-bag-shopping" />
          <span>مراجعة السلة</span>
        </button>
      </div>
    </div>
  );
}
