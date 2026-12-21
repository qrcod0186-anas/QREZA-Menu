import { useEffect, useState } from 'react';
import { ITEM_FALLBACK_URL } from '../../data/restaurantConfig';
import type {
  CartItem,
  FeatureFlags,
  MenuItem,
  ModifierGroup,
  SelectedModifier,
} from '../../types/menu';
import {
  computeItemUnitPrice,
  validateRequiredModifiers,
} from '../../utils/cart';
import { uid } from '../../utils/id';

interface ItemDetailModalProps {
  item: MenuItem | null;
  editingCartItem: CartItem | null;
  modifierGroups: ModifierGroup[];
  features: FeatureFlags;
  onClose: () => void;
  onSave: (entry: CartItem, isEditing: boolean) => void;
  onToast: (message: string, icon?: string) => void;
}

export function ItemDetailModal({
  item,
  editingCartItem,
  modifierGroups,
  features,
  onClose,
  onSave,
  onToast,
}: ItemDetailModalProps) {
  const [sizeId, setSizeId] = useState<string | null>(null);
  const [selectedMods, setSelectedMods] = useState<Record<string, SelectedModifier>>({});
  const [qty, setQty] = useState(1);
  const [note, setNote] = useState('');

  useEffect(() => {
    if (!item) return;

    setSizeId(
      editingCartItem
        ? editingCartItem.sizeId ?? null
        : features.sizesEnabled && item.sizes?.length
          ? item.sizes[0].id
          : null
    );

    const modsMap: Record<string, SelectedModifier> = {};
    if (editingCartItem?.modifiers) {
      editingCartItem.modifiers.forEach((m) => {
        if (m.groupId && m.id) {
          modsMap[`${m.groupId}::${m.id}`] = m;
        }
      });
    }
    setSelectedMods(modsMap);
    setQty(editingCartItem ? editingCartItem.qty : 1);
    setNote(editingCartItem ? editingCartItem.note || '' : '');
  }, [item, editingCartItem, features.sizesEnabled]);

  if (!item) return null;

  const activeGroups =
    features.addonsEnabled && item.modifierGroupIds?.length
      ? item.modifierGroupIds
          .map((id) => modifierGroups.find((g) => g.id === id && g.active))
          .filter((g): g is ModifierGroup => Boolean(g))
      : [];

  const unitPrice = computeItemUnitPrice(
    item,
    sizeId,
    selectedMods,
    features.sizesEnabled
  );
  const totalPrice = unitPrice * qty;

  const handleToggleModifier = (group: ModifierGroup, optId: string) => {
    const opt = group.options.find((x) => x.id === optId);
    if (!opt) return;
    const key = `${group.id}::${opt.id}`;

    if (group.max === 1) {
      setSelectedMods((prev) => {
        const next: Record<string, SelectedModifier> = {};
        Object.entries(prev).forEach(([k, v]) => {
          if (!k.startsWith(`${group.id}::`)) {
            next[k] = v;
          }
        });
        next[key] = {
          id: opt.id,
          groupId: group.id,
          name: opt.name,
          price: opt.price,
        };
        return next;
      });
      return;
    }

    setSelectedMods((prev) => {
      if (prev[key]) {
        const next = { ...prev };
        delete next[key];
        return next;
      }
      const currentCount = Object.keys(prev).filter((k) =>
        k.startsWith(`${group.id}::`)
      ).length;
      if (currentCount >= group.max) {
        onToast(`الحد الأقصى لهذه المجموعة هو ${group.max}`, 'fa-circle-info');
        return prev;
      }
      return {
        ...prev,
        [key]: {
          id: opt.id,
          groupId: group.id,
          name: opt.name,
          price: opt.price,
        },
      };
    });
  };

  const handleSave = () => {
    const validationError = validateRequiredModifiers(
      item,
      modifierGroups,
      selectedMods,
      features
    );
    if (validationError) {
      onToast(validationError, 'fa-circle-exclamation');
      return;
    }

    const sz = item.sizes?.find((s) => s.id === sizeId);
    const entry: CartItem = {
      cartItemId: editingCartItem ? editingCartItem.cartItemId : uid('ci'),
      itemId: item.id,
      name: item.name,
      img: item.img,
      sizeId: sz ? sz.id : null,
      sizeName: sz ? sz.name : null,
      modifiers: Object.values(selectedMods),
      unitPrice,
      qty,
      note: features.notesEnabled ? note.trim() : '',
    };

    onSave(entry, Boolean(editingCartItem));
  };

  return (
    <div className="fixed inset-0 z-[55] flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full max-w-[460px] bg-obsidian border-t sm:border border-gold/45 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[90vh] overflow-hidden fade-slide-in">
        <div className="relative h-44 shrink-0">
          <img
            src={item.img}
            onError={(e) => {
              e.currentTarget.src = ITEM_FALLBACK_URL;
            }}
            alt={item.name}
            className="w-full h-full object-cover"
          />
          <div className="absolute inset-0 bg-gradient-to-t from-obsidian via-obsidian/30 to-transparent" />
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="absolute top-3 left-3 w-9 h-9 rounded-full bg-black/70 border border-gold/40 text-white hover:text-gold flex items-center justify-center"
          >
            <i className="fa-solid fa-xmark" />
          </button>
          {features.showPrepTime && item.prepTime && (
            <div className="absolute top-3 right-3 px-2.5 py-1 rounded-full bg-black/70 border border-gold/30 text-gold-light text-[11px] font-bold">
              التحضير: {item.prepTime}
            </div>
          )}
        </div>

        <div className="p-4 overflow-y-auto flex-grow space-y-4">
          <div>
            <div className="flex items-start justify-between gap-2">
              <h3 className="text-lg font-bold text-white">{item.name}</h3>
              <span className="text-base font-extrabold text-gold-light shrink-0">
                {item.price} ج.م
              </span>
            </div>
            <p className="text-xs text-neutral-400 mt-1 leading-relaxed">
              {item.desc}
            </p>
          </div>

          {/* منطقة الأحجام */}
          {features.sizesEnabled && item.sizes && item.sizes.length > 0 && (
            <div className="space-y-2">
              <div className="text-xs font-bold text-gold-light">
                اختر الحجم <span className="text-red-400">*</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                {item.sizes.map((sz) => {
                  const active = sizeId === sz.id;
                  return (
                    <button
                      key={sz.id}
                      type="button"
                      onClick={() => setSizeId(sz.id)}
                      className={`p-2.5 rounded-xl border text-xs font-bold transition-all ${
                        active
                          ? 'border-gold bg-gold/20 text-gold-light'
                          : 'border-gold/25 bg-charcoal text-neutral-300'
                      }`}
                    >
                      <div>{sz.name}</div>
                      <div className="text-[11px] opacity-85 mt-0.5">
                        {sz.price} ج.م
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* منطقة مجموعات الاختيارات والإضافات */}
          {activeGroups.length > 0 && (
            <div className="space-y-4">
              {activeGroups.map((group) => {
                const hint = group.required
                  ? `إجباري (اختر ${group.min}${
                      group.max > group.min ? `-${group.max}` : ''
                    })`
                  : `اختياري (حتى ${group.max})`;

                return (
                  <div
                    key={group.id}
                    className="space-y-2 border-t border-gold/15 pt-3"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold text-gold-light">
                        {group.name}{' '}
                        {group.required && <span className="text-red-400">*</span>}
                      </span>
                      <span className="text-[10px] text-neutral-400">{hint}</span>
                    </div>
                    <div className="space-y-1.5">
                      {group.options.map((opt) => {
                        const key = `${group.id}::${opt.id}`;
                        const checked = Boolean(selectedMods[key]);
                        const iconClass =
                          group.max === 1
                            ? checked
                              ? 'fa-solid fa-circle-dot text-gold'
                              : 'fa-regular fa-circle'
                            : checked
                              ? 'fa-solid fa-square-check text-gold'
                              : 'fa-regular fa-square';

                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={() => handleToggleModifier(group, opt.id)}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs transition-all ${
                              checked
                                ? 'border-gold bg-gold/15 text-white'
                                : 'border-gold/20 bg-charcoal text-neutral-300'
                            }`}
                          >
                            <span className="flex items-center gap-2">
                              <i className={iconClass} />
                              {opt.name}
                            </span>
                            <span className="text-gold-light font-bold">
                              {opt.price > 0 ? `+${opt.price} ج.م` : 'مجاني'}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* ملاحظات خاصة */}
          {features.notesEnabled && (
            <div className="space-y-1.5">
              <label className="text-xs font-bold text-gold-light flex items-center gap-1.5">
                <i className="fa-regular fa-note-sticky" />
                ملاحظات خاصة (اختياري)
              </label>
              <textarea
                rows={2}
                value={note}
                onChange={(e) => setNote(e.target.value)}
                placeholder="مثال: بدون بصل، قليل الملح..."
                className="w-full bg-charcoal border border-gold/30 rounded-xl p-2.5 text-xs text-white focus:border-gold outline-none resize-none"
              />
            </div>
          )}
        </div>

        {/* شريط الكمية وزر الإضافة */}
        <div className="p-4 border-t border-gold/25 bg-charcoal/95 flex items-center gap-3">
          <div className="inline-flex items-center gap-2 bg-obsidian border border-gold/45 rounded-xl px-2 py-1.5">
            <button
              type="button"
              onClick={() => setQty((prev) => prev + 1)}
              className="w-7 h-7 rounded-lg bg-gold/20 text-gold-light font-bold hover:bg-gold/35"
            >
              +
            </button>
            <span className="text-sm font-bold text-white w-5 text-center">
              {qty}
            </span>
            <button
              type="button"
              onClick={() => setQty((prev) => Math.max(1, prev - 1))}
              className="w-7 h-7 rounded-lg bg-gold/20 text-gold-light font-bold hover:bg-gold/35"
            >
              -
            </button>
          </div>
          <button
            type="button"
            onClick={handleSave}
            className="flex-grow py-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs sm:text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg"
          >
            <span>{editingCartItem ? 'حفظ التعديلات' : 'إضافة للسلة'}</span>
            <span className="bg-obsidian/20 px-2 py-0.5 rounded-lg text-xs">
              {totalPrice} ج.م
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
