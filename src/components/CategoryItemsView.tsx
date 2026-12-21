import { ITEM_FALLBACK_URL } from '../data/restaurantConfig';
import type { FeatureFlags, MenuCategory, MenuItem } from '../types/menu';

interface CategoryItemsViewProps {
  categories: MenuCategory[];
  items: MenuItem[];
  activeCategoryId: string | null;
  searchQuery: string;
  features: FeatureFlags;
  onGoHome: () => void;
  onSelectCategory: (categoryId: string) => void;
  onOpenItem: (item: MenuItem) => void;
}

export function CategoryItemsView({
  categories,
  items,
  activeCategoryId,
  searchQuery,
  features,
  onGoHome,
  onSelectCategory,
  onOpenItem,
}: CategoryItemsViewProps) {
  const sortedCategories = [...categories].sort((a, b) => a.order - b.order);
  const isSearchMode = searchQuery.trim() !== '';

  const activeCategory = isSearchMode
    ? null
    : categories.find((c) => c.id === activeCategoryId) || null;

  const list = isSearchMode
    ? items.filter((i) => {
        const q = searchQuery.trim().toLowerCase();
        return (
          i.name.toLowerCase().includes(q) || i.desc.toLowerCase().includes(q)
        );
      })
    : items
        .filter((i) => i.categoryId === activeCategoryId)
        .sort((a, b) => a.order - b.order);

  return (
    <section className="flex-grow flex flex-col">
      <div className="flex items-center justify-between pb-2 mb-2">
        <button
          type="button"
          onClick={onGoHome}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-charcoal border border-gold/40 text-gold-light text-xs font-bold hover:bg-gold/10 transition-colors"
        >
          <i className="fa-solid fa-arrow-right" />
          <span>الأقسام</span>
        </button>
        <div className="text-left">
          <h2 className="text-base font-bold text-gold-gradient">
            {isSearchMode ? 'نتائج البحث' : activeCategory?.titleAr ?? ''}
          </h2>
          <p className="text-[10px] text-neutral-400 font-playfair" dir="ltr">
            {isSearchMode ? `"${searchQuery}"` : activeCategory?.titleEn ?? ''}
          </p>
        </div>
      </div>

      {/* شريط تبويبات الأقسام */}
      <div className="flex gap-2 overflow-x-auto no-scrollbar pb-2.5 mb-3 border-b border-gold/20">
        {sortedCategories.map((cat) => {
          const isActive = !isSearchMode && activeCategoryId === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.id)}
              className={`shrink-0 px-3.5 py-1.5 rounded-full text-xs font-bold transition-all ${
                isActive
                  ? 'bg-gold text-obsidian shadow'
                  : 'bg-charcoal border border-gold/30 text-neutral-300 hover:border-gold/70'
              }`}
            >
              {cat.titleAr}
            </button>
          );
        })}
      </div>

      {/* قائمة الأصناف */}
      <div className="space-y-3 flex-grow">
        {list.length === 0 ? (
          <div className="text-center py-10 text-neutral-400 text-xs">
            لا توجد أصناف مطابقة.
          </div>
        ) : (
          list.map((item) => {
            const isUnavailable = !item.available || item.outOfStock;
            const priceLabel =
              features.sizesEnabled && item.sizes && item.sizes.length > 0
                ? `يبدأ من ${Math.min(...item.sizes.map((s) => s.price))} ج.م`
                : `${item.price} ج.م`;

            return (
              <article
                key={item.id}
                onClick={isUnavailable ? undefined : () => onOpenItem(item)}
                className={`menu-item-card ${
                  isUnavailable ? 'unavailable cursor-not-allowed' : 'cursor-pointer'
                } rounded-2xl p-3 flex gap-3 items-center`}
              >
                <div className="relative shrink-0">
                  <img
                    src={item.img}
                    onError={(e) => {
                      e.currentTarget.src = ITEM_FALLBACK_URL;
                    }}
                    alt={item.name}
                    className="w-20 h-20 rounded-xl object-cover border border-gold/25"
                  />
                  {item.outOfStock ? (
                    <span className="absolute inset-0 bg-black/70 rounded-xl flex items-center justify-center text-[10px] font-bold text-red-300 text-center p-1">
                      نفدت الكمية
                    </span>
                  ) : !item.available ? (
                    <span className="absolute inset-0 bg-black/70 rounded-xl flex items-center justify-center text-[10px] font-bold text-amber-300 text-center p-1">
                      غير متاح مؤقتاً
                    </span>
                  ) : null}
                </div>

                <div className="flex-grow min-w-0">
                  <h3 className="text-sm font-bold text-white truncate">
                    {item.name}
                  </h3>
                  <p className="text-[11px] text-neutral-400 line-clamp-2 mt-0.5 leading-relaxed">
                    {item.desc}
                  </p>
                  <div className="flex items-center flex-wrap gap-1.5 mt-1.5 text-[10px]">
                    {features.showPrepTime && item.prepTime && (
                      <span className="text-neutral-300 bg-white/5 px-2 py-0.5 rounded-full">
                        <i className="fa-regular fa-clock text-gold ml-1" />
                        {item.prepTime}
                      </span>
                    )}
                    {features.itemAvailabilityTimeEnabled && item.availableHours && (
                      <span className="text-amber-300 bg-amber-500/10 px-2 py-0.5 rounded-full">
                        {item.availableHours}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between mt-2">
                    <span className="text-xs sm:text-sm font-extrabold text-gold-light">
                      {priceLabel}
                    </span>
                    {!isUnavailable && (
                      <span className="text-[10px] font-bold bg-gold/15 border border-gold/40 text-gold-light px-2.5 py-1 rounded-lg">
                        اختر / أضف
                      </span>
                    )}
                  </div>
                </div>
              </article>
            );
          })
        )}
      </div>
    </section>
  );
}
