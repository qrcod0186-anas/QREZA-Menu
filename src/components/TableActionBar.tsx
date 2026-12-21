import { getStatusMeta } from '../data/restaurantConfig';
import type { Order, RestaurantSettings, RestaurantTable } from '../types/menu';

interface TableActionBarProps {
  table: RestaurantTable;
  openOrder: Order | null;
  settings: RestaurantSettings;
  onOpenOrderStatus: () => void;
  onOpenWaiter: () => void;
  onOpenBill: () => void;
}

const BILL_NOTICE_MAP = {
  block: 'تم طلب الفاتورة لهذه الطاولة — تم إيقاف إضافة أصناف جديدة لحين إعادة فتح الطلب من المطعم.',
  warn_allow: 'تم طلب الفاتورة، يمكنك إضافة أصناف جديدة مع إرسال دفعة إضافية للمطبخ.',
  reopen_required: 'تم طلب الفاتورة — يتطلب الأمر موافقة المطعم لإعادة فتح الطلب.',
};

export function TableActionBar({
  table,
  openOrder,
  settings,
  onOpenOrderStatus,
  onOpenWaiter,
  onOpenBill,
}: TableActionBarProps) {
  const { features } = settings;
  const openOrderMeta = openOrder ? getStatusMeta(openOrder.status) : null;

  return (
    <div className="px-4 pt-2 pb-3 border-b border-gold/15">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-gold/10 border border-gold/40 text-gold-light text-xs font-bold">
          <i className="fa-solid fa-chair text-gold" />
          <span>{table.name}</span>
        </div>

        {openOrder && openOrderMeta && features.showOrderStatusToCustomer && (
          <button
            type="button"
            onClick={onOpenOrderStatus}
            className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-charcoal border border-gold/45 text-gold-light text-[11px] font-bold hover:bg-gold/15 transition-all"
          >
            <i className="fa-solid fa-clock-rotate-left text-gold" />
            <span>
              {openOrder.id} • {openOrderMeta.label}
            </span>
          </button>
        )}
      </div>

      {/* أزرار الخدمات: استدعاء النادل، طلب الفاتورة */}
      {(features.callWaiterEnabled || (openOrder && features.requestBillEnabled)) && (
        <div className="flex gap-2">
          {features.callWaiterEnabled && (
            <button
              type="button"
              onClick={onOpenWaiter}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-charcoal border border-gold/40 text-gold-light text-xs font-bold hover:bg-gold/15 active:scale-95 transition-all"
            >
              <i className="fa-solid fa-bell-concierge" />
              <span>طلب النادل</span>
            </button>
          )}
          {openOrder && features.requestBillEnabled && (
            <button
              type="button"
              onClick={onOpenBill}
              className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs font-extrabold hover:brightness-110 active:scale-95 transition-all shadow"
            >
              <i className="fa-solid fa-receipt" />
              <span>طلب الفاتورة</span>
            </button>
          )}
        </div>
      )}

      {/* تنبيه حالة الطلب المفتوح إذا تم طلب الفاتورة */}
      {openOrder && openOrder.status === 'bill_requested' && (
        <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] flex items-center gap-2">
          <i className="fa-solid fa-circle-info shrink-0" />
          <span>{BILL_NOTICE_MAP[settings.afterBillPolicy] || BILL_NOTICE_MAP.block}</span>
        </div>
      )}
    </div>
  );
}
