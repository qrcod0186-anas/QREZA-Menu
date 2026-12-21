import { getOrderItemStatusMeta } from '../../data/restaurantConfig';
import type { Order, RestaurantSettings, RestaurantTable } from '../../types/menu';
import { flattenOrderItems } from '../../utils/orders';
import { calculateOrderTotals } from '../../utils/pricing';
import { PriceBreakdown } from './PriceBreakdown';

interface BillModalProps {
  isOpen: boolean;
  order: Order | null;
  table: RestaurantTable;
  settings: RestaurantSettings;
  onClose: () => void;
  onConfirmBillRequest: () => void;
}

export function BillModal({
  isOpen,
  order,
  table,
  settings,
  onClose,
  onConfirmBillRequest,
}: BillModalProps) {
  if (!isOpen || !order) return null;

  const items = flattenOrderItems(order);
  const totals = calculateOrderTotals(order, settings);
  const alreadyRequested = order.status === 'bill_requested';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-[440px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl flex flex-col max-h-[88vh] overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <div className="flex items-center gap-2">
            <i className="fa-solid fa-file-invoice-dollar text-gold text-lg" />
            <h3 className="text-base font-bold text-gold-gradient">
              ملخص الفاتورة — طاولة {table.number}
            </h3>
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

        <div className="p-4 overflow-y-auto flex-grow">
          <div className="flex justify-between text-[11px] text-gold/80 font-bold pb-2 border-b border-gold/20 mb-2">
            <span>الصنف (الكمية)</span>
            <span>السعر</span>
          </div>
          <div className="space-y-2 text-xs">
            {items.map((it, idx) => {
              const isUnavailable = it.status === 'unavailable';
              const im = getOrderItemStatusMeta(it.status);

              return (
                <div
                  key={it.orderItemId || `${it.cartItemId}_${idx}`}
                  className={`flex justify-between py-1.5 border-b border-white/5 gap-2 ${
                    isUnavailable ? 'opacity-70' : ''
                  }`}
                >
                  <span className="text-neutral-200 flex items-center flex-wrap gap-1.5">
                    <span className={isUnavailable ? 'line-through text-neutral-400' : ''}>
                      {it.name} {it.sizeName ? `(${it.sizeName})` : ''}{' '}
                      <span className="text-gold/80">× {it.qty}</span>
                    </span>
                    {isUnavailable && (
                      <span
                        className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold ${im.color}`}
                      >
                        {im.label}
                      </span>
                    )}
                  </span>
                  <span
                    className={`font-bold shrink-0 ${
                      isUnavailable
                        ? 'line-through text-neutral-500'
                        : 'text-gold-light'
                    }`}
                  >
                    {it.unitPrice * it.qty} ج.م
                  </span>
                </div>
              );
            })}
          </div>
          {totals.excludedUnavailableTotal > 0 && (
            <div className="mt-3 px-2.5 py-1.5 rounded-lg bg-red-500/10 border border-red-500/30 text-[11px] text-red-200">
              تم استبعاد الأصناف غير المتوفرة بقيمة {totals.excludedUnavailableTotal} ج.م من الإجمالي النهائي.
            </div>
          )}
        </div>

        <div className="p-4 border-t border-gold/25 bg-charcoal/90 space-y-2 text-xs">
          <div className="space-y-1.5">
            <PriceBreakdown
              totals={totals}
              settings={settings}
              couponCode={totals.hasCouponApplied ? totals.appliedCouponCodes[0] : null}
              appliedCouponCodes={totals.appliedCouponCodes}
            />
          </div>
          <div className="gold-divider my-2">
            <span className="gold-diamond" />
          </div>
          <div className="flex items-center justify-between text-base pt-1">
            <span className="text-white font-bold">الإجمالي النهائي</span>
            <span className="font-extrabold text-gold-gradient">
              <span>{totals.grandTotal}</span> ج.م
            </span>
          </div>
          <p className="text-[10px] text-neutral-400 text-center">
            الدفع في هذا النموذج تجريبي وحضوري داخل المطعم.
          </p>
          <button
            type="button"
            disabled={alreadyRequested}
            onClick={onConfirmBillRequest}
            className="w-full mt-2 py-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {alreadyRequested ? (
              <span>تم إرسال طلب الفاتورة بالفعل</span>
            ) : (
              <>
                <i className="fa-solid fa-bell" />
                <span>تأكيد طلب الفاتورة</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
