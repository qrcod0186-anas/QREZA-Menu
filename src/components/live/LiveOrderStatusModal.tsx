import { CUSTOMER_STATUS_LABEL } from '../../services/orderRpcService';
import type {
  CustomerNotification,
  LiveTableSession,
  SharedInvoiceData,
  SharedInvoiceItem,
} from '../../types/supabase';

interface LiveOrderStatusModalProps {
  isOpen: boolean;
  session: LiveTableSession;
  invoice: SharedInvoiceData | null;
  notifications: CustomerNotification[];
  onClose: () => void;
  onOpenBill: () => void;
  onMarkNotificationRead: (notificationId: string) => void;
}

function InvoiceItemRow({
  item,
  currency,
  badgeClass,
  badgeLabel,
}: {
  item: SharedInvoiceItem;
  currency: string;
  badgeClass: string;
  badgeLabel: string;
}) {
  const modsText = item.modifiers.join('، ');

  return (
    <div className="flex justify-between gap-2 text-xs pb-2 border-b border-white/5 last:border-b-0 last:pb-0">
      <div className="min-w-0 space-y-0.5">
        <div className="flex items-center flex-wrap gap-1.5">
          <strong className="text-neutral-100">{item.name}</strong>
          {item.sizeName && (
            <span className="text-gold/80 text-[11px]">({item.sizeName})</span>
          )}
          <span className="text-neutral-300 text-[11px]">× {item.quantity}</span>
          <span
            className={`px-1.5 py-0.5 rounded-full border text-[9px] font-bold ${badgeClass}`}
          >
            {badgeLabel}
          </span>
        </div>
        {modsText && (
          <div className="text-[10px] text-neutral-400">الإضافات: {modsText}</div>
        )}
        {item.note && (
          <div className="text-[10px] text-amber-300">ملاحظة: {item.note}</div>
        )}
      </div>
      <div className="text-left shrink-0">
        <span className="font-bold text-gold-light">
          {item.lineTotal} {currency}
        </span>
      </div>
    </div>
  );
}

export function LiveOrderStatusModal({
  isOpen,
  session,
  invoice,
  notifications,
  onClose,
  onOpenBill,
  onMarkNotificationRead,
}: LiveOrderStatusModalProps) {
  if (!isOpen || !invoice) return null;

  const { approvedItems, pendingItems, approvedTotal, pendingTotal, grandTotal, currency } =
    invoice;

  const hasAny = approvedItems.length > 0 || pendingItems.length > 0;
  const overallLabel =
    pendingItems.length > 0
      ? CUSTOMER_STATUS_LABEL.sent
      : CUSTOMER_STATUS_LABEL.accepted;
  const overallColor =
    pendingItems.length > 0
      ? 'bg-blue-500/20 text-blue-300 border-blue-500/40'
      : 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40';

  const rejectedNotifications = notifications.filter((n) => n.isRejectedItem);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-[460px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl flex flex-col max-h-[88vh] overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <div>
            <h3 className="text-base font-bold text-gold-gradient">
              تفاصيل الفاتورة المشتركة
            </h3>
            <p className="text-[11px] text-neutral-400 mt-0.5">
              {session.tableName}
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
          {hasAny && (
            <div
              className={`p-3 rounded-2xl border ${overallColor} flex items-center justify-between text-xs font-bold`}
            >
              <span>حالة الطلب</span>
              <span>{overallLabel}</span>
            </div>
          )}

          {/* الأصناف المعتمدة */}
          {approvedItems.length > 0 && (
            <div className="rounded-2xl bg-charcoal border border-emerald-500/30 p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs border-b border-white/10 pb-2">
                <span className="font-bold text-emerald-300">
                  الأصناف المعتمدة ({approvedItems.length})
                </span>
                <span className="font-bold text-gold-light">
                  {approvedTotal} {currency}
                </span>
              </div>
              <div className="space-y-2">
                {approvedItems.map((it) => (
                  <InvoiceItemRow
                    key={it.id}
                    item={it}
                    currency={currency}
                    badgeClass="bg-emerald-500/20 text-emerald-300 border-emerald-500/40"
                    badgeLabel={CUSTOMER_STATUS_LABEL.accepted}
                  />
                ))}
              </div>
            </div>
          )}

          {/* الأصناف المعلقة للمراجعة */}
          {pendingItems.length > 0 && (
            <div className="rounded-2xl bg-charcoal border border-blue-500/30 p-3 space-y-2.5">
              <div className="flex items-center justify-between text-xs border-b border-white/10 pb-2">
                <span className="font-bold text-blue-300">
                  الأصناف المعلقة للمراجعة ({pendingItems.length})
                </span>
                <span className="font-bold text-gold-light">
                  {pendingTotal} {currency}
                </span>
              </div>
              <div className="space-y-2">
                {pendingItems.map((it) => (
                  <InvoiceItemRow
                    key={it.id}
                    item={it}
                    currency={currency}
                    badgeClass="bg-blue-500/20 text-blue-300 border-blue-500/40"
                    badgeLabel={CUSTOMER_STATUS_LABEL.sent}
                  />
                ))}
              </div>
            </div>
          )}

          {!hasAny && (
            <div className="text-center text-neutral-400 text-xs py-8">
              لا توجد أصناف مرسلة في هذه الجلسة بعد.
            </div>
          )}

          {/* إشعارات الأصناف المرفوضة الخاصة بصاحب الصنف */}
          {rejectedNotifications.length > 0 && (
            <div className="rounded-2xl bg-obsidian/90 border border-red-500/30 p-3 space-y-2">
              <div className="text-[11px] font-bold text-red-300 flex items-center gap-1.5">
                <i className="fa-solid fa-bell" />
                <span>تنبيهات خاصة بك ({rejectedNotifications.length})</span>
              </div>
              {rejectedNotifications.map((n) => (
                <div
                  key={n.id}
                  className="text-[10px] text-neutral-300 bg-charcoal border border-white/10 rounded-xl p-2 flex items-start justify-between gap-2"
                >
                  <div className="space-y-0.5 min-w-0">
                    <div className="leading-relaxed text-red-200">{n.message}</div>
                  </div>
                  {!n.isRead && (
                    <button
                      type="button"
                      onClick={() => onMarkNotificationRead(n.id)}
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

        <div className="p-4 border-t border-gold/25 bg-charcoal/90 space-y-2 text-xs">
          <div className="flex justify-between text-neutral-300">
            <span>إجمالي المعتمد</span>
            <span className="font-bold text-emerald-300">
              {approvedTotal} {currency}
            </span>
          </div>
          <div className="flex justify-between text-neutral-300">
            <span>إجمالي المعلق</span>
            <span className="font-bold text-blue-300">
              {pendingTotal} {currency}
            </span>
          </div>
          <div className="flex items-center justify-between pt-2 border-t border-white/10 gap-2">
            <div>
              <div className="text-neutral-300">الإجمالي الشامل</div>
              <strong className="text-gold-gradient text-base font-extrabold">
                {grandTotal} {currency}
              </strong>
            </div>
            {hasAny && (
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
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
