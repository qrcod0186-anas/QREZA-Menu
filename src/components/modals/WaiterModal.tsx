import { useState } from 'react';
import { WAITER_REASONS } from '../../data/restaurantConfig';

interface WaiterModalProps {
  isOpen: boolean;
  onClose: () => void;
  onConfirm: (reason: string, note: string) => void;
}

export function WaiterModal({ isOpen, onClose, onConfirm }: WaiterModalProps) {
  const [selectedReason, setSelectedReason] = useState<string>(WAITER_REASONS[0]);
  const [note, setNote] = useState('');

  if (!isOpen) return null;

  const handleSubmit = () => {
    onConfirm(selectedReason, note.trim());
    setNote('');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 backdrop-blur-sm p-4">
      <div className="w-full max-w-[380px] bg-obsidian border border-gold/45 rounded-3xl shadow-2xl overflow-hidden fade-slide-in">
        <div className="flex items-center justify-between px-5 py-4 border-b border-gold/25 bg-charcoal/80">
          <h3 className="text-base font-bold text-gold-gradient flex items-center gap-2">
            <i className="fa-solid fa-bell-concierge text-gold" />
            استدعاء النادل
          </h3>
          <button
            type="button"
            onClick={onClose}
            aria-label="إغلاق"
            className="w-8 h-8 rounded-full bg-obsidian border border-gold/30 text-neutral-300 hover:text-gold flex items-center justify-center"
          >
            <i className="fa-solid fa-xmark" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <p className="text-xs text-neutral-300">
            اختر سبب الاستدعاء (اختياري) ليتمكن النادل من خدمتك بسرعة:
          </p>
          <div className="grid grid-cols-2 gap-2">
            {WAITER_REASONS.map((reason) => {
              const active = selectedReason === reason;
              return (
                <button
                  key={reason}
                  type="button"
                  onClick={() => setSelectedReason(reason)}
                  className={
                    active
                      ? 'p-2.5 rounded-xl border border-gold bg-gold/15 text-gold-light text-xs font-bold'
                      : 'p-2.5 rounded-xl border border-gold/25 bg-charcoal text-neutral-300 text-xs font-bold'
                  }
                >
                  {reason}
                </button>
              );
            })}
          </div>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="تفاصيل إضافية (اختياري)..."
            className="w-full bg-charcoal border border-gold/30 rounded-xl px-3 py-2 text-xs text-white focus:border-gold outline-none"
          />
          <button
            type="button"
            onClick={handleSubmit}
            className="w-full py-3 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-sm font-extrabold hover:brightness-110"
          >
            إرسال الاستدعاء
          </button>
        </div>
      </div>
    </div>
  );
}
