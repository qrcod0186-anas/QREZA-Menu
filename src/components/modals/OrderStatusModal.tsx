import { getStatusMeta } from '../../data/restaurantConfig';
import type { Order, RestaurantSettings, RestaurantTable } from '../../types/menu';
import { flattenOrderItems } from '../../utils/orders';
import { calculateTotals } from '../../utils/pricing';

interface OrderStatusModalProps {
  isOpen: boolean;
  order: Order | null;
  table: RestaurantTable;
  settings: RestaurantSettings;
  onClose: () => void;
  onOpenBill: () => void;
}

export function OrderStatusModal({
  isOpen,
  order,
  table,
  settings,
  onClose,
  onOpenBill,
}: OrderStatusModalProps) {
  if (!isOpen || !order) return null;

  const meta = getStatusMeta(order.status);
  const totals = calculateTotals(
    flattenOrderItems(order),
    settings,
    order.couponCode
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-[460px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl flex flex-col max-h-[88vh] overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <div>
            <h3 className="text-base font-bold text-gold-gradient">
              تفاصيل الطلب المفتوح
            </h3>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              {order.id} • {table.name} • أُنشئ {order.createdAt}
            </p>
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
          <div
            className={`p-3 rounded-2xl border ${meta.color} flex items-center justify-between text-xs font-bold`}
          >
            <span>حالة الطلب الكلية</span>
            <span>{meta.label}</span>
          </div>

          {order.batches.map((b) => {
            const bm = getStatusMeta(b.status);
            return (
              <div
                key={b.id}
                className="rounded-2xl bg-charcoal border border-gold/25 p-3 space-y-2"
              >
                <div className="flex items-center justify-between text-xs border-b border-white/10 pb-2">
                  <span className="font-bold text-gold-light">
                    الدفعة رقم #{b.batchNumber}{' '}
                    <span className="text-neutral-400 font-normal">
                      ({b.sentAt})
                    </span>
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full border text-[10px] font-bold ${bm.color}`}
                  >
                    {bm.label}
                  </span>
                </div>
                {b.items.map((it) => (
                  <div
                    key={`${b.id}_${it.cartItemId}`}
                    className="flex justify-between text-xs text-neutral-200"
                  >
                    <div>
                      <strong>{it.name}</strong>{' '}
                      {it.sizeName ? `(${it.sizeName})` : ''} × {it.qty}
                      {it.note && (
                        <div className="text-[10px] text-amber-300">
                          ملاحظة: {it.note}
                        </div>
                      )}
                    </div>
                    <span className="text-gold-light font-bold">
                      {it.unitPrice * it.qty} ج.م
                    </span>
                  </div>
                ))}
              </div>
            );
          })}
        </div>

        <div className="p-4 border-t border-gold/25 bg-charcoal/90 flex items-center justify-between">
          <div className="text-xs text-neutral-300">
            الإجمالي الحالي:{' '}
            <strong className="text-gold-light text-sm">
              {totals.grandTotal} ج.م
            </strong>
          </div>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenBill();
            }}
            className="px-4 py-2 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs font-extrabold"
          >
            عرض الفاتورة
          </button>
        </div>
      </div>
    </div>
  );
}
