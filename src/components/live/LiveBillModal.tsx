import { CUSTOMER_STATUS_LABEL } from '../../services/orderRpcService';
import type { LiveTableSession, SharedInvoiceData } from '../../types/supabase';

interface LiveBillModalProps {
  isOpen: boolean;
  session: LiveTableSession;
  invoice: SharedInvoiceData | null;
  isSubmitting: boolean;
  onClose: () => void;
  onConfirmBillRequest: () => void;
}

export function LiveBillModal({
  isOpen,
  session,
  invoice,
  isSubmitting,
  onClose,
  onConfirmBillRequest,
}: LiveBillModalProps) {
  if (!isOpen || !invoice) return null;

  const {
    approvedItems,
    pendingItems,
    approvedTotal,
    pendingTotal,
    grandTotal,
    currency,
    billRequested,
  } = invoice;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-[440px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl flex flex-col max-h-[88vh] overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <div className="flex items-center gap-2">
            <i className="fa-solid fa-file-invoice-dollar text-gold text-lg" />
            <h3 className="text-base font-bold text-gold-gradient">
              ملخص الفاتورة — {session.tableName}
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

        <div className="p-4 overflow-y-auto flex-grow space-y-4">
          {approvedItems.length > 0 && (
            <div>
              <div className="flex justify-between text-[11px] text-emerald-300 font-bold pb-1.5 border-b border-emerald-500/20 mb-2">
                <span>الأصناف المعتمدة ({CUSTOMER_STATUS_LABEL.accepted})</span>
                <span>السعر</span>
              </div>
              <div className="space-y-2 text-xs">
                {approvedItems.map((it) => (
                  <div
                    key={it.id}
                    className="flex justify-between py-1 border-b border-white/5 gap-2"
                  >
                    <span className="text-neutral-200">
                      {it.name} {it.sizeName ? `(${it.sizeName})` : ''}{' '}
                      <span className="text-gold/80">× {it.quantity}</span>
                    </span>
                    <span className="font-bold text-gold-light shrink-0">
                      {it.lineTotal} {currency}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {pendingItems.length > 0 && (
            <div>
              <div className="flex justify-between text-[11px] text-blue-300 font-bold pb-1.5 border-b border-blue-500/20 mb-2">
                <span>الأصناف المعلقة للمراجعة ({CUSTOMER_STATUS_LABEL.sent})</span>
                <span>السعر</span>
              </div>
              <div className="space-y-2 text-xs">
                {pendingItems.map((it) => (
                  <div
                    key={it.id}
                    className="flex justify-between py-1 border-b border-white/5 gap-2"
                  >
                    <span className="text-neutral-200">
                      {it.name} {it.sizeName ? `(${it.sizeName})` : ''}{' '}
                      <span className="text-gold/80">× {it.quantity}</span>
                    </span>
                    <span className="font-bold text-gold-light shrink-0">
                      {it.lineTotal} {currency}
                    </span>
                  </div>
                ))}
              </div>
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
          <div className="gold-divider my-2">
            <span className="gold-diamond" />
          </div>
          <div className="flex items-center justify-between text-base pt-1">
            <span className="text-white font-bold">الإجمالي الشامل</span>
            <span className="font-extrabold text-gold-gradient">
              <span>{grandTotal}</span> {currency}
            </span>
          </div>
          <p className="text-[10px] text-neutral-400 text-center">
            تظهر الإجماليات المعتمدة مباشرة من الخادم؛ الدفع حضوري داخل المطعم.
          </p>
          <button
            type="button"
            disabled={billRequested || isSubmitting}
            onClick={onConfirmBillRequest}
            className="w-full mt-2 py-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {billRequested ? (
              <span>تم إرسال طلب الفاتورة بالفعل</span>
            ) : isSubmitting ? (
              <span>جاري الإرسال...</span>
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
