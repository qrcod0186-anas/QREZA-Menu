import {
  SESSION_EXIT_COUNTDOWN_MS,
  type EndedSessionReason,
  type SessionErrorKind,
} from '../services/sessionService';

export { SESSION_EXIT_COUNTDOWN_MS };

export const QREZA_HOME_PATH = '/q/';
export const SESSION_ENDED_REDIRECT_MESSAGE =
  'تم إغلاق حساب الطاولة. تم إنهاء الجلسة والعودة إلى الصفحة الرئيسية';
export const SESSION_CLOSING_TITLE = 'تم إغلاق جلسة الطاولة';

export function getSessionClosingSubtitle(secondsLeft: number): string {
  const safeSec = Math.min(3, Math.max(1, Math.round(secondsLeft)));
  if (safeSec === 1) {
    return 'سيتم نقلك إلى الصفحة الرئيسية خلال 1 ثانية';
  }
  return `سيتم نقلك إلى الصفحة الرئيسية خلال ${safeSec} ثوانٍ`;
}

export interface ExitCountdownSnapshot {
  remainingMs: number;
  secondsLeft: 0 | 1 | 2 | 3;
  isExpired: boolean;
}

/**
 * حساب الوقت المتبقي للخروج التلقائي بناءً على الموعد النهائي المطلق المحفوظ (exitDeadlineAt).
 */
export function getExitCountdownSnapshot(
  exitDeadlineAt: number,
  now: number = Date.now()
): ExitCountdownSnapshot {
  if (!Number.isFinite(exitDeadlineAt)) {
    return { remainingMs: 0, secondsLeft: 0, isExpired: true };
  }
  const remainingMs = Math.max(0, exitDeadlineAt - now);
  if (remainingMs <= 0) {
    return { remainingMs: 0, secondsLeft: 0, isExpired: true };
  }
  const secondsLeft = Math.min(3, Math.max(1, Math.ceil(remainingMs / 1000))) as
    | 1
    | 2
    | 3;
  return { remainingMs, secondsLeft, isExpired: false };
}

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
  onCountdownTick?: (
    reason: EndedSessionReason,
    secondsLeft: 1 | 2 | 3,
    exitDeadlineAt: number
  ) => void;
  navigateHome: (reason: EndedSessionReason, message: string) => void;
  now?: () => number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

export interface ForcedExitCoordinator {
  trigger: (
    reason: EndedSessionReason,
    message?: string,
    exitDeadlineAt?: number
  ) => boolean;
  hasTriggered: () => boolean;
  cancel: () => void;
  reset: () => void;
}

/**
 * منسق خروج إجباري أحادي التنفيذ:
 * - يفعّل شاشة الإغلاق ويبدأ العدّ التنازلي من exitDeadlineAt المطلق أولًا.
 * - ينفّذ تنظيف Realtime وحالة الجلسة بأمان بعدها دون السماح لأي خطأ تنظيف بإخفاء الشاشة.
 * - ينفّذ التحويل فورًا دون انتظار إذا كان الموعد النهائي قد انتهى بالفعل.
 */
export function createForcedExitCoordinator(
  deps: ForcedExitCoordinatorDeps
): ForcedExitCoordinator {
  let triggered = false;
  let completed = false;
  let timerHandle: unknown = null;

  const nowFn = deps.now ?? (() => Date.now());
  const setIntervalFn =
    deps.setInterval ??
    ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIntervalFn =
    deps.clearInterval ??
    ((id: unknown) => clearInterval(id as ReturnType<typeof setInterval>));

  const stopTimer = () => {
    if (timerHandle !== null) {
      clearIntervalFn(timerHandle);
      timerHandle = null;
    }
  };

  const runCleanupSafely = () => {
    try {
      deps.cleanupRealtime?.();
    } catch {
      // لا نسمح لفشل إلغاء الاشتراكات بإخفاء شاشة الإغلاق أو إيقاف العدّ التنازلي
    }
    try {
      deps.clearUiState?.();
    } catch {
      // لا نسمح لفشل تفريغ الواجهة بإخفاء شاشة الإغلاق أو إيقاف العدّ التنازلي
    }
  };

  return {
    trigger(
      reason,
      message = SESSION_ENDED_REDIRECT_MESSAGE,
      exitDeadlineAt
    ) {
      if (triggered) return false;
      triggered = true;

      const currentNow = nowFn();
      const rawDeadline =
        typeof exitDeadlineAt === 'number' && Number.isFinite(exitDeadlineAt)
          ? exitDeadlineAt
          : currentNow + SESSION_EXIT_COUNTDOWN_MS;
      // حماية من أي قيمة تاريخ بعيدة غير منطقية مع الحفاظ الكامل على المواعيد الصحيحة المتبقية
      const effectiveDeadline = Math.min(
        rawDeadline,
        currentNow + SESSION_EXIT_COUNTDOWN_MS
      );

      const finish = () => {
        if (completed) return;
        completed = true;
        stopTimer();
        deps.navigateHome(reason, message);
      };

      const initialSnapshot = getExitCountdownSnapshot(
        effectiveDeadline,
        currentNow
      );
      if (initialSnapshot.isExpired) {
        runCleanupSafely();
        finish();
        return true;
      }

      // 1) تفعيل شاشة الإغلاق فورًا قبل أي عملية تنظيف
      let lastSeconds = initialSnapshot.secondsLeft as 1 | 2 | 3;
      deps.onCountdownTick?.(reason, lastSeconds, effectiveDeadline);

      // 2) بدء مؤقت عدّ تنازلي واحد اعتمادًا على الموعد المطلق المحفوظ
      timerHandle = setIntervalFn(() => {
        const snapshot = getExitCountdownSnapshot(effectiveDeadline, nowFn());
        if (snapshot.isExpired) {
          finish();
          return;
        }
        if (snapshot.secondsLeft !== lastSeconds) {
          lastSeconds = snapshot.secondsLeft as 1 | 2 | 3;
          deps.onCountdownTick?.(reason, lastSeconds, effectiveDeadline);
        }
      }, 100);

      // 3) تنظيف الاشتراكات وبيانات الواجهة بأمان بعد تفعيل شاشة الإغلاق والمؤقت
      runCleanupSafely();

      return true;
    },
    hasTriggered() {
      return triggered;
    },
    cancel() {
      stopTimer();
    },
    reset() {
      stopTimer();
      triggered = false;
      completed = false;
    },
  };
}

export type ServerClosureCheckOutcome =
  | 'session_closed'
  | 'invoice_closed'
  | 'table_closed'
  | 'open'
  | 'unconfirmed';

export type MenuRefreshDecisionResult =
  | 'applied'
  | 'applied_empty_open'
  | 'closed'
  | 'kept_unconfirmed'
  | 'deferred_in_flight'
  | 'ignored';

export interface MenuRefreshDecisionParams<TMenu extends { categories: unknown[] }> {
  previousCategoryCount: number;
  nextMenu: TMenu;
  hasActiveSession: boolean;
  isVerificationInFlight: boolean;
  isExitTriggered: () => boolean;
  verifyServerClosure: () => Promise<ServerClosureCheckOutcome>;
  onApplyMenu: (menu: TMenu) => void;
  onConfirmClose: (reason: 'table_closed' | 'session_closed' | 'invoice_closed') => void;
  setVerificationInFlight?: (inFlight: boolean) => void;
}

/**
 * يمنع مسح المنيو فور وصول قائمة فارغة إذا كان المنيو السابق يحتوي أقسامًا:
 * - يتحقق أولًا من حالة الفاتورة والجلسة من الخادم بطلب واحد غير متداخل.
 * - إذا أكد الخادم الإغلاق يشغّل مسار الإغلاق فورًا دون مسح المنيو أولًا.
 * - إذا أكد الخادم أن الفاتورة والجلسة مفتوحتان يُطبّق التحديث.
 * - إذا كان التحقق غير حاسم (شبكة/صلاحيات/استجابة فارغة) يُبقي المنيو الحالي ولا يُغلق الجلسة.
 */
export async function processMenuRefreshDecision<
  TMenu extends { categories: unknown[] },
>(params: MenuRefreshDecisionParams<TMenu>): Promise<MenuRefreshDecisionResult> {
  if (params.isExitTriggered()) return 'ignored';

  if (params.nextMenu.categories.length > 0 || params.previousCategoryCount === 0) {
    params.onApplyMenu(params.nextMenu);
    return 'applied';
  }

  if (!params.hasActiveSession) return 'ignored';
  if (params.isVerificationInFlight) return 'deferred_in_flight';

  params.setVerificationInFlight?.(true);
  let outcome: ServerClosureCheckOutcome = 'unconfirmed';
  try {
    outcome = await params.verifyServerClosure();
  } catch {
    outcome = 'unconfirmed';
  } finally {
    params.setVerificationInFlight?.(false);
  }

  if (params.isExitTriggered()) return 'ignored';

  if (
    outcome === 'session_closed' ||
    outcome === 'invoice_closed' ||
    outcome === 'table_closed'
  ) {
    params.onConfirmClose(outcome);
    return 'closed';
  }

  if (outcome === 'open') {
    params.onApplyMenu(params.nextMenu);
    return 'applied_empty_open';
  }

  return 'kept_unconfirmed';
}
