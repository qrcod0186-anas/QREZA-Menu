import type { ToastMessage } from '../types/menu';

interface ToastProps {
  toast: ToastMessage | null;
}

export function Toast({ toast }: ToastProps) {
  if (!toast) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed top-4 left-1/2 -translate-x-1/2 z-[70] bg-charcoal border border-gold/60 text-white px-5 py-3 rounded-2xl shadow-[0_10px_30px_rgba(0,0,0,0.9)] flex items-center gap-3 text-xs sm:text-sm font-semibold max-w-[92vw] fade-slide-in"
    >
      <i className={`fa-solid ${toast.icon} text-gold text-base shrink-0`} />
      <span>{toast.message}</span>
    </div>
  );
}
