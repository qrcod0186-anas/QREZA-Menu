import { CUSTOMER_STATUS_LABEL } from '../../services/orderRpcService';
import type {
  CustomerNotification,
  LiveTableSession,
  SharedInvoiceData,
} from '../../types/supabase';

interface LiveTableActionBarProps {
  session: LiveTableSession;
  invoice: SharedInvoiceData | null;
  notifications: CustomerNotification[];
  onOpenOrderStatus: () => void;
  onOpenWaiter: () => void;
  onOpenBill: () => void;
  onMarkNotificationRead: (notificationId: string) => void;
}

export function LiveTableActionBar({
  session,
  invoice,
  notifications,
  onOpenOrderStatus,
  onOpenWaiter,
  onOpenBill,
  onMarkNotificationRead,
}: LiveTableActionBarProps) {
  const approvedCount = invoice?.approvedItems.length ?? 0;
  const pendingCount = invoice?.pendingItems.length ?? 0;
  const hasAnyItems = approvedCount > 0 || pendingCount > 0;
  const billRequested = Boolean(
    invoice?.billRequested || session.status === 'bill_requested'
  );

  // الحالة المعروضة للعميل: حالتان فقط (تم إرسال الطلب / تم قبول الطلب)
  const statusLabel =
    pendingCount > 0
      ? CUSTOMER_STATUS_LABEL.sent
      : CUSTOMER_STATUS_LABEL.accepted;

  const unreadRejected = notifications.filter(
    (n) => !n.isRead && n.isRejectedItem
  );
  const unreadOther = notifications.filter(
    (n) => !n.isRead && !n.isRejectedItem
  );

  return (
    <div className="px-4 pt-2 pb-3 border-b border-gold/15">
      <div className="flex items-center justify-between gap-2 mb-3">
        <div className="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-gold/10 border border-gold/40 text-gold-light text-xs font-bold">
          <i className="fa-solid fa-chair text-gold" />
          <span>{session.tableName}</span>
        </div>

        {hasAnyItems && (
          <button
            type="button"
            onClick={onOpenOrderStatus}
            className="relative inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-charcoal border border-gold/45 text-gold-light text-[11px] font-bold hover:bg-gold/15 transition-all"
          >
            <i className="fa-solid fa-clock-rotate-left text-gold" />
            <span>{statusLabel}</span>
            {unreadRejected.length > 0 && (
              <span
                className="w-2 h-2 rounded-full bg-red-400 shrink-0"
                title="عذرًا، الصنف غير متوفر"
              />
            )}
          </button>
        )}
      </div>

      {/* أزرار الخدمات: طلب النادل وطلب الفاتورة */}
      <div className="flex gap-2">
        <button
          type="button"
          onClick={onOpenWaiter}
          className="flex-1 flex items-center justify-center gap-1.5 py-2 px-3 rounded-xl bg-charcoal border border-gold/40 text-gold-light text-xs font-bold hover:bg-gold/15 active:scale-95 transition-all"
        >
          <i className="fa-solid fa-bell-concierge" />
          <span>طلب النادل</span>
        </button>
        {hasAnyItems && (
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

      {billRequested && (
        <div className="mt-2.5 px-3 py-2 rounded-xl bg-amber-500/15 border border-amber-500/40 text-amber-200 text-[11px] flex items-center gap-2">
          <i className="fa-solid fa-circle-info shrink-0" />
          <span>تم إرسال طلب الفاتورة لهذه الطاولة وجارٍ المتابعة من المطعم.</span>
        </div>
      )}

      {/* إشعارات رفض الصنف الخاصة بالعميل صاحب الصنف فقط */}
      {unreadRejected.length > 0 && (
        <div className="mt-2.5 space-y-2">
          {unreadRejected.map((notif) => (
            <div
              key={notif.id}
              className="px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-[11px] flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <i className="fa-solid fa-circle-exclamation shrink-0 mt-0.5 text-red-300" />
                <span className="leading-relaxed">{notif.message}</span>
              </div>
              <button
                type="button"
                onClick={() => onMarkNotificationRead(notif.id)}
                className="shrink-0 px-2 py-1 rounded-lg bg-red-500/25 border border-red-400/40 text-red-100 text-[10px] font-bold hover:bg-red-500/35"
              >
                تمت المشاهدة
              </button>
            </div>
          ))}
        </div>
      )}

      {unreadOther.length > 0 && (
        <div className="mt-2.5 space-y-2">
          {unreadOther.map((notif) => (
            <div
              key={notif.id}
              className="px-3 py-2 rounded-xl bg-charcoal border border-gold/30 text-neutral-200 text-[11px] flex items-start justify-between gap-2"
            >
              <div className="flex items-start gap-2 min-w-0">
                <i className="fa-solid fa-bell shrink-0 mt-0.5 text-gold" />
                <span className="leading-relaxed">{notif.message}</span>
              </div>
              <button
                type="button"
                onClick={() => onMarkNotificationRead(notif.id)}
                className="shrink-0 px-2 py-1 rounded-lg bg-gold/15 border border-gold/40 text-gold-light text-[10px] font-bold hover:bg-gold/25"
              >
                حسناً
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
