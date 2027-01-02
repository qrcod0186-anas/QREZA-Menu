import { getSupabaseClient } from '../lib/supabase';
import { parseSubscriptionSnapshot } from './subscriptionService';

export const LIFECYCLE_POLL_INTERVAL_MS = 3000;
export const LIFECYCLE_VERIFYING_USER_MESSAGE =
  'جارٍ التحقق من حالة الطاولة، يرجى الانتظار';
export const LIFECYCLE_INVOICE_MISSING_USER_MESSAGE =
  'جارٍ التحقق من حالة الفاتورة والطاولة، يرجى الانتظار';

export type LifecycleRpcStatus =
  | 'open'
  | 'session_closed'
  | 'invoice_closed'
  | 'invoice_missing';

export type LifecycleCheckStatus =
  | 'open'
  | 'session_closed'
  | 'invoice_closed'
  | 'table_closed'
  | 'invoice_missing'
  | 'unconfirmed';

export type LifecycleCheckReason =
  | 'poll'
  | 'visibility'
  | 'online'
  | 'realtime'
  | 'menu_empty'
  | 'manual';

export interface CustomerSessionLifecycleResult {
  status: LifecycleCheckStatus;
  lifecycleStatus?: LifecycleRpcStatus;
  sessionStatus?: string;
  invoiceStatus?: string;
  membershipStatus?: string;
  tableServiceStatus?: string;
  errorCode?: string;
  errorMessage?: string;
  subscriptionStatus?: string;
  acceptingOrders?: boolean;
}

export interface LifecycleFreezeState {
  status: 'invoice_missing' | 'unconfirmed';
  message: string;
}

/**
 * حالة التجميد الابتدائية بمجرد نجاح connectTableSession وقبل وصول أول تأكيد
 * موثوق من get_customer_session_lifecycle_v1.
 */
export function createInitialLifecycleFreezeState(): LifecycleFreezeState {
  return {
    status: 'unconfirmed',
    message: LIFECYCLE_VERIFYING_USER_MESSAGE,
  };
}

/**
 * تحديث حالة التجميد وفق نتيجة lifecycle:
 * - لا يُرفع التجميد (null) إلا عند وصول status === 'open'.
 * - invoice_missing يُبقي التجميد برسالة الفاتورة.
 * - unconfirmed يُبقي التجميد برسالة التحقق.
 * - حالات الإغلاق تتولى إخراج الجلسة عبر مسار الإغلاق المخصص.
 */
export function resolveLifecycleFreezeUpdate(
  result: CustomerSessionLifecycleResult
): LifecycleFreezeState | null {
  if (result.status === 'open') {
    return null;
  }
  if (result.status === 'invoice_missing') {
    return {
      status: 'invoice_missing',
      message: LIFECYCLE_INVOICE_MISSING_USER_MESSAGE,
    };
  }
  return {
    status: 'unconfirmed',
    message: LIFECYCLE_VERIFYING_USER_MESSAGE,
  };
}

export interface LifecycleRpcErrorLike {
  code?: unknown;
  message?: unknown;
  status?: unknown;
  details?: unknown;
  hint?: unknown;
}

export type LifecycleRpcCaller = (
  fn: string,
  args: Record<string, unknown>
) => Promise<{ data: unknown; error: LifecycleRpcErrorLike | null }>;

const KNOWN_LIFECYCLE_STATUSES = new Set<LifecycleRpcStatus>([
  'open',
  'session_closed',
  'invoice_closed',
  'invoice_missing',
]);

function normalizeStr(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'object' &&
    value[0] !== null &&
    !Array.isArray(value[0])
  ) {
    return value[0] as Record<string, unknown>;
  }
  return null;
}

const EXPLICIT_CLOSED_STATES = new Set([
  'closed',
  'ended',
  'expired',
  'revoked',
  'paid',
  'settled',
  'finalized',
  'inactive',
]);

/**
 * تحليل والتحقق من استجابة get_customer_session_lifecycle_v1.
 * - "open" لا تُقبل إلا إذا كانت:
 *   session_status = 'open' AND invoice_status = 'open' AND membership_status = 'active'
 *   AND table_service_status = 'open'.
 * - بعد تحقق الحالات الأساسية، إذا كانت table_service_status = 'closed' تُعاد 'table_closed'.
 * - أي حقل مفقود أو null أو فارغ أو غير معروف أو متعارض مع حالات الإغلاق الصريحة ينتج 'unconfirmed'.
 * - "session_closed" و"invoice_closed" تعنيان انتهاء الجلسة.
 * - "invoice_missing" حالة غير محسومة تُجمّد الطلبات دون إغلاق مؤكد.
 */
export function parseCustomerSessionLifecycleResponse(
  rawData: unknown
): CustomerSessionLifecycleResult {
  const obj = asObject(rawData);
  if (!obj) {
    return {
      status: 'unconfirmed',
      errorMessage: 'Empty or invalid lifecycle response',
    };
  }

  const rawLifecycle = normalizeStr(obj.lifecycle_status);
  const sessionStatus = normalizeStr(obj.session_status) || undefined;
  const invoiceStatus = normalizeStr(obj.invoice_status) || undefined;
  const membershipStatus = normalizeStr(obj.membership_status) || undefined;
  const tableServiceStatus = normalizeStr(obj.table_service_status) || undefined;

  if (!KNOWN_LIFECYCLE_STATUSES.has(rawLifecycle as LifecycleRpcStatus)) {
    return {
      status: 'unconfirmed',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Unknown or missing lifecycle_status',
    };
  }

  const lifecycleStatus = rawLifecycle as LifecycleRpcStatus;

  if (lifecycleStatus === 'session_closed' || lifecycleStatus === 'invoice_closed') {
    return {
      status: lifecycleStatus,
      lifecycleStatus,
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
    };
  }

  if (lifecycleStatus === 'invoice_missing') {
    return {
      status: 'invoice_missing',
      lifecycleStatus,
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
    };
  }

  // التحقق الصارم من الحالات الأساسية قبل فحص table_service_status أو قبول open
  if (!sessionStatus || !invoiceStatus || !membershipStatus) {
    return {
      status: 'unconfirmed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Missing required lifecycle fields for open status',
    };
  }

  if (
    EXPLICIT_CLOSED_STATES.has(sessionStatus) ||
    EXPLICIT_CLOSED_STATES.has(invoiceStatus) ||
    EXPLICIT_CLOSED_STATES.has(membershipStatus)
  ) {
    return {
      status: 'unconfirmed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Contradictory closed state alongside lifecycle_status=open',
    };
  }

  if (
    sessionStatus !== 'open' ||
    invoiceStatus !== 'open' ||
    membershipStatus !== 'active'
  ) {
    return {
      status: 'unconfirmed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Core lifecycle fields do not confirm an open active session',
    };
  }

  // فحص table_service_status فقط بعد التأكد من أن الجلسة والفاتورة مفتوحتان والعضوية active
  if (!tableServiceStatus) {
    return {
      status: 'unconfirmed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Missing table_service_status for open lifecycle status',
    };
  }

  if (tableServiceStatus === 'closed') {
    return {
      status: 'table_closed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
    };
  }

  if (tableServiceStatus !== 'open') {
    return {
      status: 'unconfirmed',
      lifecycleStatus: 'open',
      sessionStatus,
      invoiceStatus,
      membershipStatus,
      tableServiceStatus,
      errorMessage: 'Unknown table_service_status for open lifecycle status',
    };
  }

  const subscriptionSnapshot = parseSubscriptionSnapshot(obj, 'lifecycle_payload');

  return {
    status: 'open',
    lifecycleStatus: 'open',
    sessionStatus,
    invoiceStatus,
    membershipStatus,
    tableServiceStatus,
    subscriptionStatus: subscriptionSnapshot.rawStatus,
    acceptingOrders:
      subscriptionSnapshot.acceptingOrders === null
        ? undefined
        : subscriptionSnapshot.acceptingOrders,
  };
}

/**
 * استدعاء RPC المخصصة لفحص دورة حياة جلسة العميل فقط دون إرجاع بيانات الفاتورة.
 * أخطاء الشبكة و401 و403 وغياب الدالة وأخطاء الخادم تُرجع دائمًا status: 'unconfirmed'
 * ولا تُحوَّل أبدًا إلى حالة إغلاق.
 */
export async function fetchCustomerSessionLifecycle(
  sessionId: string,
  rpcOverride?: LifecycleRpcCaller
): Promise<CustomerSessionLifecycleResult> {
  if (!sessionId.trim()) {
    return {
      status: 'unconfirmed',
      errorMessage: 'Missing sessionId for lifecycle check',
    };
  }

  const rpcFn: LifecycleRpcCaller =
    rpcOverride ??
    (async (fn, args) => {
      const client = getSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    });

  try {
    const { data, error } = await rpcFn('get_customer_session_lifecycle_v1', {
      p_session_id: sessionId,
    });

    if (error) {
      const code =
        typeof error.code === 'string' && error.code.trim()
          ? error.code.trim()
          : typeof error.status === 'number'
            ? String(error.status)
            : undefined;
      const message =
        typeof error.message === 'string' && error.message.trim()
          ? error.message.trim()
          : 'Lifecycle RPC error';
      return {
        status: 'unconfirmed',
        errorCode: code,
        errorMessage: message,
      };
    }

    return parseCustomerSessionLifecycleResponse(data);
  } catch (err) {
    return {
      status: 'unconfirmed',
      errorMessage: err instanceof Error ? err.message : 'Network error',
    };
  }
}

export interface SessionEpochToken {
  sessionId: string;
  epoch: number;
}

export interface SessionEpochController {
  beginSession: (sessionId: string) => SessionEpochToken;
  capture: () => SessionEpochToken | null;
  isCurrent: (token: SessionEpochToken | null | undefined) => boolean;
  lock: () => void;
  isLocked: () => boolean;
  reset: () => void;
}

/**
 * وحدة تحكم في جيل الجلسة (epoch) لضمان تجاهل أي استجابة قديمة وصلت
 * بعد تغيّر الجلسة أو تأكيد إغلاقها.
 */
export function createSessionEpochController(): SessionEpochController {
  let currentSessionId: string | null = null;
  let currentEpoch = 0;
  let locked = false;

  return {
    beginSession(sessionId: string) {
      currentEpoch += 1;
      currentSessionId = sessionId;
      locked = false;
      return { sessionId, epoch: currentEpoch };
    },
    capture() {
      if (locked || !currentSessionId) return null;
      return { sessionId: currentSessionId, epoch: currentEpoch };
    },
    isCurrent(token) {
      if (locked || !token || !currentSessionId) return false;
      return (
        token.sessionId === currentSessionId && token.epoch === currentEpoch
      );
    },
    lock() {
      locked = true;
      currentEpoch += 1;
    },
    isLocked() {
      return locked;
    },
    reset() {
      currentSessionId = null;
      locked = false;
      currentEpoch += 1;
    },
  };
}

export interface LifecycleMonitorDeps {
  epoch: SessionEpochController;
  fetchLifecycle: (sessionId: string) => Promise<CustomerSessionLifecycleResult>;
  onResult: (
    result: CustomerSessionLifecycleResult,
    reason: LifecycleCheckReason
  ) => void;
  intervalMs?: number;
  setInterval?: (fn: () => void, ms: number) => unknown;
  clearInterval?: (id: unknown) => void;
}

export interface LifecycleMonitor {
  start: () => void;
  stop: () => void;
  triggerCheck: (
    reason: LifecycleCheckReason
  ) => Promise<'checked' | 'in_flight' | 'stale' | 'locked'>;
  isRunning: () => boolean;
  isInFlight: () => boolean;
}

/**
 * مراقب دورة حياة الجلسة:
 * - يفحص كل 3 ثوانٍ (LIFECYCLE_POLL_INTERVAL_MS).
 * - يسمح بالفحص الفوري عند visibilitychange / online / realtime / menu_empty.
 * - يمنع تداخل أكثر من طلب واحد في الوقت نفسه.
 * - يتجاهل تمامًا أي نتيجة قديمة وصلت بعد تغيّر الجيل أو قفل الجلسة.
 */
export function createLifecycleMonitor(
  deps: LifecycleMonitorDeps
): LifecycleMonitor {
  const intervalMs = deps.intervalMs ?? LIFECYCLE_POLL_INTERVAL_MS;
  const setIntervalFn =
    deps.setInterval ??
    ((fn: () => void, ms: number) => setInterval(fn, ms));
  const clearIntervalFn =
    deps.clearInterval ??
    ((id: unknown) => clearInterval(id as ReturnType<typeof setInterval>));

  let timerHandle: unknown = null;
  let inFlight = false;

  const triggerCheck = async (
    reason: LifecycleCheckReason
  ): Promise<'checked' | 'in_flight' | 'stale' | 'locked'> => {
    const token = deps.epoch.capture();
    if (!token) return 'locked';
    if (inFlight) return 'in_flight';

    inFlight = true;
    try {
      const result = await deps.fetchLifecycle(token.sessionId);
      if (!deps.epoch.isCurrent(token)) {
        return 'stale';
      }
      deps.onResult(result, reason);
      return 'checked';
    } catch {
      if (!deps.epoch.isCurrent(token)) {
        return 'stale';
      }
      deps.onResult({ status: 'unconfirmed', errorMessage: 'Lifecycle check failed' }, reason);
      return 'checked';
    } finally {
      inFlight = false;
    }
  };

  return {
    start() {
      if (timerHandle !== null) return;
      timerHandle = setIntervalFn(() => {
        void triggerCheck('poll');
      }, intervalMs);
    },
    stop() {
      if (timerHandle !== null) {
        clearIntervalFn(timerHandle);
        timerHandle = null;
      }
    },
    triggerCheck,
    isRunning() {
      return timerHandle !== null;
    },
    isInFlight() {
      return inFlight;
    },
  };
}
