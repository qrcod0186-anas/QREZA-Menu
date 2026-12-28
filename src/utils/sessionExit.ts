import type { EndedSessionReason, SessionErrorKind } from '../services/sessionService';

export const QREZA_HOME_PATH = '/';
export const SESSION_ENDED_REDIRECT_MESSAGE =
  'تم إغلاق حساب الطاولة. تم إنهاء الجلسة والعودة إلى الصفحة الرئيسية';

/**
 * تحديد ما إذا كان نوع الخطأ يفرض التحويل التلقائي الإجباري إلى الصفحة الرئيسية.
 * لا يُحوَّل إلا عند التأكيد الصريح لإغلاق الجلسة أو الفاتورة فقط.
 */
export function getForcedRedirectReason(
  errorKind?: SessionErrorKind | string | null
): EndedSessionReason | null {
  if (errorKind === 'session_closed' || errorKind === 'invoice_closed') {
    return errorKind;
  }
  return null;
}

export interface ForcedExitCoordinatorDeps {
  cleanupRealtime?: () => void;
  clearUiState?: () => void;
  navigateHome: (reason: EndedSessionReason, message: string) => void;
}

export interface ForcedExitCoordinator {
  trigger: (reason: EndedSessionReason, message?: string) => boolean;
  hasTriggered: () => boolean;
  reset: () => void;
}

/**
 * منسق تحويل إجباري أحادي التنفيذ يمنع تكرار التحويل أو الدخول في حلقة تنقل،
 * ويضمن إلغاء اشتراكات Realtime وتفريغ واجهة الجلسة فورًا قبل الانتقال للرئيسية.
 */
export function createForcedExitCoordinator(
  deps: ForcedExitCoordinatorDeps
): ForcedExitCoordinator {
  let triggered = false;

  return {
    trigger(reason, message = SESSION_ENDED_REDIRECT_MESSAGE) {
      if (triggered) return false;
      triggered = true;
      deps.cleanupRealtime?.();
      deps.clearUiState?.();
      deps.navigateHome(reason, message);
      return true;
    },
    hasTriggered() {
      return triggered;
    },
    reset() {
      triggered = false;
    },
  };
}
