import { useEffect, useState } from 'react';
import { CART_THUMB_FALLBACK_URL } from '../../data/restaurantConfig';
import type {
  CartItem,
  RestaurantSettings,
  RestaurantTable,
  TotalsBreakdown,
} from '../../types/menu';
import { PriceBreakdown } from './PriceBreakdown';

interface CartModalProps {
  isOpen: boolean;
  table: RestaurantTable;
  cart: CartItem[];
  settings: RestaurantSettings;
  totals: TotalsBreakdown;
  activeCouponCode: string | null;
  isSubmittingOrder: boolean;
  onClose: () => void;
  onChangeQty: (cartItemId: string, delta: number) => void;
  onRemoveItem: (cartItemId: string) => void;
  onEditItem: (entry: CartItem) => void;
  onApplyCoupon: (code: string) => boolean;
  onRemoveCoupon: () => void;
  onConfirmSendOrder: () => void;
  isLiveMode?: boolean;
  subscriptionBlocked?: boolean;
  subscriptionBlockedMessage?: string;
}

export function CartModal({
  isOpen,
  table,
  cart,
  settings,
  totals,
  activeCouponCode,
  isSubmittingOrder,
  onClose,
  onChangeQty,
  onRemoveItem,
  onEditItem,
  onApplyCoupon,
  onRemoveCoupon,
  onConfirmSendOrder,
  isLiveMode = false,
  subscriptionBlocked = false,
  subscriptionBlockedMessage,
}: CartModalProps) {
  const [couponInput, setCouponInput] = useState(activeCouponCode ?? '');

  useEffect(() => {
    if (!activeCouponCode) {
      setCouponInput('');
    }
  }, [activeCouponCode]);

  if (!isOpen) return null;

  const activeCoupon = activeCouponCode
    ? settings.coupons.find(
        (x) => x.code.toUpperCase() === activeCouponCode.toUpperCase()
      )
    : null;

  const showMinOrderWarning =
    settings.features.minOrderEnabled &&
    totals.subtotal < settings.pricing.minOrderAmount;

  const handleApplyCoupon = () => {
    if (!couponInput.trim()) return;
    onApplyCoupon(couponInput.trim().toUpperCase());
  };

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/80 backdrop-blur-sm p-0 sm:p-4">
      <div className="w-full max-w-[460px] bg-obsidian border-t sm:border border-gold/45 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col max-h-[88vh] overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <div className="flex items-center gap-2">
            <i className="fa-solid fa-bag-shopping text-gold" />
            <h3 className="text-base font-bold text-gold-gradient">مراجعة السلة</h3>
            <span className="text-[11px] bg-gold/15 text-gold-light px-2 py-0.5 rounded-full border border-gold/30 font-bold">
              طاولة {table.number}
            </span>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-full bg-obsidian border border-gold/30 text-neutral-300 hover:text-gold flex items-center justify-center"
          >
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="p-4 space-y-3 overflow-y-auto flex-grow">
          {cart.length === 0 ? (
            <p className="text-center text-neutral-400 text-xs py-8">
              السلة فارغة
            </p>
          ) : (
            cart.map((c) => {
              const modsText = (c.modifiers || []).map((m) => m.name).join('، ');
              return (
                <div
                  key={c.cartItemId}
                  className="p-3 rounded-2xl bg-charcoal border border-gold/25 flex gap-3"
                >
                  <img
                    src={c.img}
                    onError={(e) => {
                      e.currentTarget.src = CART_THUMB_FALLBACK_URL;
                    }}
                    alt={c.name}
                    className="w-14 h-14 rounded-xl object-cover shrink-0 border border-gold/20"
                  />
                  <div className="flex-grow min-w-0">
                    <div className="flex items-start justify-between gap-2">
                      <h4 className="text-xs font-bold text-white truncate">
                        {c.name}{' '}
                        {c.sizeName && (
                          <span className="text-gold/80">({c.sizeName})</span>
                        )}
                      </h4>
                      <button
                        type="button"
                        onClick={() => onRemoveItem(c.cartItemId)}
                        aria-label="حذف الصنف"
                        className="text-neutral-500 hover:text-red-400 text-xs"
                      >
                        <i className="fa-solid fa-trash-can" />
                      </button>
                    </div>
                    {modsText && (
                      <p className="text-[10px] text-neutral-400 mt-0.5">
                        {modsText}
                      </p>
                    )}
                    {c.note && (
                      <p className="text-[10px] text-amber-300 mt-0.5">
                        <i className="fa-regular fa-note-sticky ml-1" />
                        {c.note}
                      </p>
                    )}
                    <div className="flex items-center justify-between mt-2">
                      <div className="text-[11px]">
                        <span className="text-neutral-400">
                          {c.unitPrice} × {c.qty} ={' '}
                        </span>
                        <strong className="text-gold-light">
                          {c.unitPrice * c.qty} ج.م
                        </strong>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => onEditItem(c)}
                          className="text-[10px] text-gold-light bg-gold/10 px-2 py-0.5 rounded-lg border border-gold/30"
                        >
                          تعديل
                        </button>
                        <div className="inline-flex items-center gap-1 bg-obsidian border border-gold/40 rounded-lg px-1 py-0.5">
                          <button
                            type="button"
                            onClick={() => onChangeQty(c.cartItemId, 1)}
                            className="w-5 h-5 rounded bg-gold/20 text-gold-light text-xs font-bold"
                          >
                            +
                          </button>
                          <span className="text-xs font-bold text-white w-4 text-center">
                            {c.qty}
                          </span>
                          <button
                            type="button"
                            onClick={() => onChangeQty(c.cartItemId, -1)}
                            className="w-5 h-5 rounded bg-gold/20 text-gold-light text-xs font-bold"
                          >
                            -
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* إدخال كوبون الخصم في السلة (وضع المعاينة فقط ما لم يتوفر من الخادم) */}
        {!isLiveMode && settings.features.couponsEnabled && (
          <div className="px-4 py-2.5 border-t border-gold/15 bg-obsidian/80">
            <div className="flex gap-2">
              <input
                type="text"
                value={couponInput}
                onChange={(e) => setCouponInput(e.target.value)}
                placeholder="كود الخصم (مثال: QREZA10)"
                className="flex-grow bg-charcoal border border-gold/30 rounded-xl px-3 py-2 text-xs text-white focus:border-gold outline-none uppercase"
              />
              <button
                type="button"
                onClick={handleApplyCoupon}
                className="px-4 py-2 rounded-xl bg-gold/20 border border-gold/40 text-gold-light text-xs font-bold hover:bg-gold/30"
              >
                تطبيق
              </button>
            </div>
            {activeCouponCode && (
              <div className="mt-1.5 flex items-center justify-between text-[11px] text-emerald-300">
                <span>
                  تم تطبيق الكوبون {activeCouponCode} (
                  {activeCoupon?.label || ''})
                </span>
                <button
                  type="button"
                  onClick={onRemoveCoupon}
                  className="text-red-400 hover:underline"
                >
                  إزالة
                </button>
              </div>
            )}
          </div>
        )}

        {/* ملخص الحساب */}
        <div className="p-4 border-t border-gold/25 bg-charcoal/95 space-y-2 text-xs">
          {!isLiveMode ? (
            <div className="space-y-1.5 pb-2 border-b border-white/10">
              <PriceBreakdown
                totals={totals}
                settings={settings}
                couponCode={activeCouponCode}
              />
            </div>
          ) : (
            <p className="text-[11px] text-neutral-400 pb-1.5 border-b border-white/10">
              تُحتسب الأسعار والإجماليات النهائية من الخادم عند تأكيد إرسال الطلب.
            </p>
          )}
          <div className="flex items-center justify-between text-base pt-1">
            <span className="text-white font-bold">الإجمالي التقديري</span>
            <span className="font-extrabold text-gold-gradient">
              <span>{totals.grandTotal}</span> ج.م
            </span>
          </div>
          {!isLiveMode && showMinOrderWarning && (
            <div className="text-[11px] text-red-300 bg-red-500/10 border border-red-500/30 rounded-lg px-2.5 py-1.5">
              الحد الأدنى للطلب هو {settings.pricing.minOrderAmount} ج.م (أضف
              أصنافاً بقيمة {settings.pricing.minOrderAmount - totals.subtotal}{' '}
              ج.م).
            </div>
          )}
          {subscriptionBlocked && (
            <div
              role="alert"
              className="text-[11px] text-amber-200 bg-amber-500/15 border border-amber-500/40 rounded-xl px-3 py-2.5 flex items-start gap-2 leading-relaxed"
            >
              <i className="fa-solid fa-circle-pause text-amber-300 shrink-0 mt-0.5" />
              <span>
                {subscriptionBlockedMessage ||
                  'المطعم متوقف مؤقتًا عن استقبال الطلبات الجديدة حاليًا. تم الاحتفاظ بمحتويات السلة.'}
              </span>
            </div>
          )}
          <button
            type="button"
            disabled={isSubmittingOrder || subscriptionBlocked}
            onClick={onConfirmSendOrder}
            className="w-full mt-2 py-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 disabled:cursor-not-allowed"
          >
            <i className={subscriptionBlocked ? 'fa-solid fa-circle-pause' : 'fa-solid fa-paper-plane'} />
            <span>
              {subscriptionBlocked
                ? 'الطلبات الجديدة متوقفة مؤقتًا'
                : isSubmittingOrder
                  ? 'جاري التسجيل...'
                  : 'إرسال الطلب للمطبخ'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
