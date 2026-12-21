import {
  getOrderItemStatusMeta,
  getStatusMeta,
} from '../../data/restaurantConfig';
import type {
  LocalNotification,
  Order,
  RestaurantSettings,
  RestaurantTable,
} from '../../types/menu';
import { getOrderSummarySignals } from '../../utils/orders';
import {
  calculateOrderTotals,
  recalculateBatchTotals,
} from '../../utils/pricing';

interface OrderStatusModalProps {
  isOpen: boolean;
  order: Order | null;
  table: RestaurantTable;
  settings: RestaurantSettings;
  notifications: LocalNotification[];
  onClose: () => void;
  onOpenBill: () => void;
  onAcknowledgeNotification: (id: string) => void;
}

export function OrderStatusModal({
  isOpen,
  order,
  table,
  settings,
  notifications,
  onClose,
  onOpenBill,
  onAcknowledgeNotification,
}: OrderStatusModalProps) {
  if (!isOpen || !order) return null;

  const meta = getStatusMeta(order.status);
  const totals = calculateOrderTotals(order, settings);
  const signals = getOrderSummarySignals(order);
  const sortedBatches = [...order.batches].sort(
    (a, b) => a.batchNumber - b.batchNumber
  );

  const relevantNotifications = notifications.filter(
    (n) =>
      n.type === 'item_unavailable' &&
      (!n.orderId || n.orderId === order.id)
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
          {/* حالة الطلب الكلية مع مؤشرات لا تخفي الدفعة الجديدة أو الأصناف غير المتوفرة */}
          <div
            className={`p-3 rounded-2xl border ${meta.color} space-y-2 text-xs font-bold`}
          >
            <div className="flex items-center justify-between">
              <span>حالة الطلب الكلية</span>
              <span>{meta.label}</span>
            </div>
            {(signals.hasNewBatch || signals.unavailableCount > 0) && (
              <div className="flex flex-wrap gap-1.5 text-[10px] pt-1 border-t border-white/10">
                {signals.hasNewBatch && (
                  <span className="px-2 py-0.5 rounded-full bg-blue-500/20 border border-blue-400/40 text-blue-200">
                    توجد دفعة جديدة
                  </span>
                )}
                {signals.unavailableCount > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-red-500/20 border border-red-400/40 text-red-200">
                    غير متوفر ({signals.unavailableCount})
                  </span>
                )}
              </div>
            )}
          </div>

          {/* عرض الدفعات بترتيب زمني واضح */}
          {sortedBatches.map((b) => {
            const bm = getStatusMeta(b.status);
            const batchTotals = recalculateBatchTotals(b, settings);
            const batchCoupon = b.pricingSnapshot?.couponCode;

            return (
              <div
                key={b.id}
                className="rounded-2xl bg-charcoal border border-gold/25 p-3 space-y-2.5"
              >
                <div className="flex items-center justify-between text-xs border-b border-white/10 pb-2 gap-2">
                  <span className="font-bold text-gold-light">
                    الدفعة رقم #{b.batchNumber}{' '}
                    <span className="text-neutral-400 font-normal">
                      ({b.sentAt})
                    </span>
                  </span>
                  <span
                    className={`shrink-0 px-2 py-0.5 rounded-full border text-[10px] font-bold ${bm.color}`}
                  >
                    {bm.label}
                  </span>
                </div>

                <div className="space-y-2">
                  {b.items.map((it) => {
                    const im = getOrderItemStatusMeta(it.status);
                    const isUnavailable = it.status === 'unavailable';
                    const modsText = (it.modifiers || [])
                      .map((m) => m.name)
                      .join('، ');
                    const lineTotal = it.unitPrice * it.qty;

                    return (
                      <div
                        key={it.orderItemId || `${b.id}_${it.cartItemId}`}
                        className={`flex justify-between gap-2 text-xs pb-2 border-b border-white/5 last:border-b-0 last:pb-0 ${
                          isUnavailable ? 'opacity-75' : ''
                        }`}
                      >
                        <div className="min-w-0 space-y-0.5">
                          <div className="flex items-center flex-wrap gap-1.5">
                            <strong
                              className={
                                isUnavailable
                                  ? 'line-through text-neutral-400'
                                  : 'text-neutral-100'
                              }
                            >
                              {it.name}
                            </strong>
                            {it.sizeName && (
                              <span className="text-gold/80 text-[11px]">
                                ({it.sizeName})
                              </span>
                            )}
                            <span className="text-neutral-300 text-[11px]">
                              × {it.qty}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold ${im.color}`}
                            >
                              {im.label}
                            </span>
                          </div>

                          {modsText && (
                            <div className="text-[10px] text-neutral-400">
                              الإضافات: {modsText}
                            </div>
                          )}

                          {it.note && (
                            <div className="text-[10px] text-amber-300">
                              ملاحظة: {it.note}
                            </div>
                          )}

                          {isUnavailable && (
                            <div className="text-[10px] text-red-300">
                              {it.unavailableReason
                                ? `غير متوفر: ${it.unavailableReason} — مستبعد من الإجمالي`
                                : 'مستبعد من إجمالي الفاتورة'}
                            </div>
                          )}
                        </div>

                        <div className="text-left shrink-0">
                          <span
                            className={`font-bold ${
                              isUnavailable
                                ? 'line-through text-neutral-500'
                                : 'text-gold-light'
                            }`}
                          >
                            {lineTotal} ج.م
                          </span>
                          {isUnavailable && (
                            <div className="text-[9px] text-red-300">
                              مستبعد
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* ملخص الدفعة والكوبون المجمد الخاص بها */}
                <div className="flex items-center justify-between text-[10px] text-neutral-400 pt-1.5 border-t border-white/10">
                  <span>
                    {batchCoupon
                      ? `كوبون الدفعة: ${batchCoupon}`
                      : `عدد الأصناف: ${b.items.length}`}
                  </span>
                  <span>
                    إجمالي الدفعة:{' '}
                    <strong className="text-gold-light">
                      {batchTotals.grandTotal} ج.م
                    </strong>
                  </span>
                </div>
              </div>
            );
          })}

          {/* سجل إشعارات الأصناف غير المتوفرة (يحتفظ بحالة المشاهدة) */}
          {relevantNotifications.length > 0 && (
            <div className="rounded-2xl bg-obsidian/90 border border-red-500/30 p-3 space-y-2">
              <div className="text-[11px] font-bold text-red-300 flex items-center gap-1.5">
                <i className="fa-solid fa-bell" />
                <span>إشعارات الأصناف غير المتوفرة ({relevantNotifications.length})</span>
              </div>
              {relevantNotifications.map((n) => (
                <div
                  key={n.id}
                  className="text-[10px] text-neutral-300 bg-charcoal border border-white/10 rounded-xl p-2 flex items-start justify-between gap-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="leading-relaxed">{n.message}</div>
                    <div className="text-[9px] text-neutral-500">
                      {n.createdAt}
                      {n.read ? ` • تمت المشاهدة ${n.readAt ?? ''}` : ' • غير مشاهد'}
                    </div>
                  </div>
                  {!n.read && (
                    <button
                      type="button"
                      onClick={() => onAcknowledgeNotification(n.id)}
                      className="shrink-0 px-2 py-0.5 rounded-lg bg-gold/15 border border-gold/40 text-gold-light font-bold"
                    >
                      تأكيد
                    </button>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="p-4 border-t border-gold/25 bg-charcoal/90 flex items-center justify-between gap-2">
          <div>
            <div className="text-xs text-neutral-300">
              الإجمالي الحالي:{' '}
              <strong className="text-gold-light text-sm">
                {totals.grandTotal} ج.م
              </strong>
            </div>
            {totals.excludedUnavailableTotal > 0 && (
              <div className="text-[10px] text-red-300">
                مستبعد (غير متوفر): {totals.excludedUnavailableTotal} ج.م
              </div>
            )}
          </div>
          <button
            type="button"
            onClick={() => {
              onClose();
              onOpenBill();
            }}
            className="px-4 py-2 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs font-extrabold shrink-0"
          >
            عرض الفاتورة
          </button>
        </div>
      </div>
    </div>
  );
}
