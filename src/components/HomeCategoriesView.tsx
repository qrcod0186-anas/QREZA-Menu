import type { MenuCategory, MenuItem } from '../types/menu';

interface HomeCategoriesViewProps {
  categories: MenuCategory[];
  items: MenuItem[];
  onSelectCategory: (categoryId: string) => void;
}

export function HomeCategoriesView({
  categories,
  items,
  onSelectCategory,
}: HomeCategoriesViewProps) {
  const sortedCategories = [...categories].sort((a, b) => a.order - b.order);

  return (
    <section className="flex-grow flex flex-col fade-slide-in">
      <div className="text-center mb-4">
        <h1
          className="font-playfair text-3xl tracking-[0.14em] text-gold-gradient font-medium"
          dir="ltr"
        >
          MENU
        </h1>
        <div className="gold-divider my-1.5">
          <span className="gold-diamond" />
        </div>
        <p className="text-neutral-200 text-xs font-semibold">
          مرحباً بكم في سهرانين ونتمنى لكم قضاء وقت سعيد
        </p>
      </div>

      <div className="space-y-3">
        {sortedCategories.map((cat) => {
          const count = items.filter((i) => i.categoryId === cat.id).length;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => onSelectCategory(cat.id)}
              className="menu-category-btn w-full rounded-2xl px-4 py-3.5 flex items-center justify-between group text-right"
            >
              <div className="flex items-center gap-3.5">
                <div className="w-10 h-10 flex items-center justify-center rounded-xl bg-gold/10 text-gold text-xl transition-transform group-hover:scale-110">
                  <i className={`fa-solid ${cat.icon || 'fa-utensils'}`} />
                </div>
                <div>
                  <h2 className="text-sm sm:text-base font-bold text-white group-hover:text-gold-light">
                    {cat.titleAr}
                  </h2>
                  <p className="text-[11px] text-neutral-400 font-playfair" dir="ltr">
                    {cat.titleEn} • {count} أصناف
                  </p>
                </div>
              </div>
              <i className="fa-solid fa-chevron-left text-gold/70 text-sm transition-transform group-hover:-translate-x-1" />
            </button>
          );
        })}
      </div>
    </section>
  );
}
