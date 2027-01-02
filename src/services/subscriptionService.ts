import type { RpcErrorMetadata } from '../types/supabase';

export const RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE =
  'المطعم متوقف مؤقتًا عن استقبال الطلبات الجديدة حاليًا. يمكنك متابعة تصفح المنيو والاطلاع على طلباتك السابقة.';

export type RestaurantSubscriptionState =
  | 'active'
  | 'inactive'
  | 'expired'
  | 'unknown';

export type RestaurantSubscriptionBlockReason = 'expired' | 'inactive';

export interface RestaurantSubscriptionSnapshot {
  state: RestaurantSubscriptionState;
  acceptingOrders: boolean | null;
  rawStatus?: string;
  source: 'rpc_error' | 'session_payload' | 'lifecycle_payload' | 'none';
}

const EXPIRED_SUBSCRIPTION_STATES = new Set([
  'expired',
  'ended',
  'lapsed',
  'past_due',
]);

const INACTIVE_SUBSCRIPTION_STATES = new Set([
  'inactive',
  'suspended',
  'paused',
  'cancelled',
  'canceled',
  'disabled',
  'blocked',
  'frozen',
  'unpaid',
]);

const ACTIVE_SUBSCRIPTION_STATES = new Set([
  'active',
  'trial',
  'trialing',
  'valid',
  'ok',
]);

const EXPLICIT_SUBSCRIPTION_EXPIRED_CODES = new Set([
  'subscription_expired',
  'restaurant_subscription_expired',
  'plan_expired',
  'err_subscription_expired',
  'qreza_subscription_expired',
]);

const EXPLICIT_SUBSCRIPTION_INACTIVE_CODES = new Set([
  'subscription_inactive',
  'subscription_suspended',
  'subscription_paused',
  'subscription_disabled',
  'subscription_cancelled',
  'subscription_canceled',
  'restaurant_subscription_inactive',
  'restaurant_subscription_suspended',
  'restaurant_subscription_paused',
  'restaurant_paused',
  'restaurant_not_accepting_orders',
  'ordering_paused',
  'err_subscription_inactive',
  'qreza_subscription_inactive',
]);

const EXPLICIT_SUBSCRIPTION_EXPIRED_PATTERNS: RegExp[] = [
  /\b(?:restaurant[\s_-]+)?subscription[\s_-]+(?:is[\s_-]+|has[\s_-]+(?:been[\s_-]+)?)?(?:expired|ended|lapsed|past[\s_-]+due)\b/i,
  /\bsubscription_status\s*[:=]\s*['"]?(?:expired|ended|lapsed|past_due)['"]?\b/i,
  /\bplan[\s_-]+(?:is[\s_-]+|has[\s_-]+)?expired\b/i,
  /انته[ىت]\s+اشتراك\s+المطعم/,
  /اشتراك\s+المطعم\s+منته[يٍ]/,
];

const EXPLICIT_SUBSCRIPTION_INACTIVE_PATTERNS: RegExp[] = [
  /\b(?:restaurant[\s_-]+)?subscription[\s_-]+(?:is[\s_-]+|has[\s_-]+(?:been[\s_-]+)?)?(?:inactive|suspended|paused|disabled|cancelled|canceled|unpaid|frozen|not[\s_-]+active)\b/i,
  /\bsubscription_status\s*[:=]\s*['"]?(?:inactive|suspended|paused|disabled|cancelled|canceled|unpaid|frozen)['"]?\b/i,
  /\b(?:restaurant[\s_-]+)?(?:is[\s_-]+)?not[\s_-]+accepting[\s_-]+orders\b/i,
  /\bordering[\s_-]+(?:is[\s_-]+)?(?:paused|disabled|suspended)\b/i,
  /المطعم\s+متوقف\s+مؤقت[اًا]\s+عن\s+استقبال\s+الطلبات/,
  /اشتراك\s+المطعم\s+غير\s+(?:فعال|نشط)/,
];

// لا نخلط بين أخطاء المصادقة/الشبكة/إغلاق الجلسة وبين حالة اشتراك المطعم
const NON_SUBSCRIPTION_EXCLUSION_PATTERN =
  /\b(?:jwt|auth[\s_-]+session|supabase[\s_-]+auth|anonymous[\s_-]+sign[\s_-]*ins?|websocket|fetch[\s_-]+failed|network|table[\s_-]+session|invoice[\s_-]+closed)\b/i;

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

function readNormalizedString(
  obj: Record<string, unknown> | null,
  keys: string[]
): string {
  if (!obj) return '';
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'string' && val.trim()) {
      return val.trim().toLowerCase();
    }
  }
  return '';
}

function readOptionalBoolean(
  obj: Record<string, unknown> | null,
  keys: string[]
): boolean | null {
  if (!obj) return null;
  for (const key of keys) {
    const val = obj[key];
    if (typeof val === 'boolean') return val;
  }
  return null;
}

/**
 * قراءة حالة اشتراك المطعم الحقيقية من استجابة الخادم إن وُجدت فقط.
 * لا يستخدم أي قيم افتراضية وهمية: عند غياب الحقول يُرجع state: 'unknown' وacceptingOrders: null.
 */
export function parseSubscriptionSnapshot(
  rawData: unknown,
  source: 'session_payload' | 'lifecycle_payload'
): RestaurantSubscriptionSnapshot {
  const root = asObject(rawData);
  if (!root) {
    return { state: 'unknown', acceptingOrders: null, source: 'none' };
  }

  const restaurantObj = asObject(root.restaurant);
  const subscriptionObj =
    asObject(root.subscription) ??
    asObject(restaurantObj?.subscription ?? null);

  const rawStatus =
    readNormalizedString(root, [
      'restaurant_subscription_status',
      'subscription_status',
    ]) ||
    readNormalizedString(subscriptionObj, ['status', 'subscription_status']) ||
    readNormalizedString(restaurantObj, [
      'subscription_status',
      'restaurant_subscription_status',
    ]);

  const rawAccepting =
    readOptionalBoolean(root, [
      'accepting_orders',
      'restaurant_accepting_orders',
      'can_accept_orders',
      'subscription_active',
    ]) ??
    readOptionalBoolean(subscriptionObj, ['is_active', 'active', 'accepting_orders']) ??
    readOptionalBoolean(restaurantObj, [
      'accepting_orders',
      'can_accept_orders',
      'subscription_active',
    ]);

  if (rawStatus) {
    if (EXPIRED_SUBSCRIPTION_STATES.has(rawStatus)) {
      return {
        state: 'expired',
        acceptingOrders: false,
        rawStatus,
        source,
      };
    }
    if (INACTIVE_SUBSCRIPTION_STATES.has(rawStatus)) {
      return {
        state: 'inactive',
        acceptingOrders: false,
        rawStatus,
        source,
      };
    }
    if (ACTIVE_SUBSCRIPTION_STATES.has(rawStatus)) {
      if (rawAccepting === false) {
        return {
          state: 'inactive',
          acceptingOrders: false,
          rawStatus,
          source,
        };
      }
      return {
        state: 'active',
        acceptingOrders: true,
        rawStatus,
        source,
      };
    }
  }

  if (rawAccepting === false) {
    return {
      state: 'inactive',
      acceptingOrders: false,
      rawStatus: rawStatus || undefined,
      source,
    };
  }

  if (rawAccepting === true) {
    return {
      state: 'active',
      acceptingOrders: true,
      rawStatus: rawStatus || undefined,
      source,
    };
  }

  return {
    state: 'unknown',
    acceptingOrders: null,
    rawStatus: rawStatus || undefined,
    source: 'none',
  };
}

/**
 * تحديد ما إذا كان خطأ RPC من submit_customer_order_batch_v1 يعني صراحةً
 * منع الطلب الجديد بسبب انتهاء أو عدم فعالية اشتراك المطعم.
 * لا يصنّف P0001 العام أو أخطاء الشبكة/المصادقة/إغلاق الجلسة كحالة اشتراك.
 */
export function classifySubscriptionBlockedError(
  rpcError: RpcErrorMetadata | null | undefined
): RestaurantSubscriptionBlockReason | null {
  if (!rpcError || typeof rpcError !== 'object') return null;

  const code =
    typeof rpcError.code === 'string' ? rpcError.code.trim().toLowerCase() : '';
  if (EXPLICIT_SUBSCRIPTION_EXPIRED_CODES.has(code)) return 'expired';
  if (EXPLICIT_SUBSCRIPTION_INACTIVE_CODES.has(code)) return 'inactive';

  const parts = [rpcError.message, rpcError.details, rpcError.hint]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
    .map((v) => v.trim());
  const combined = parts.join(' | ');
  if (!combined) return null;

  if (EXPLICIT_SUBSCRIPTION_EXPIRED_PATTERNS.some((re) => re.test(combined))) {
    return 'expired';
  }
  if (EXPLICIT_SUBSCRIPTION_INACTIVE_PATTERNS.some((re) => re.test(combined))) {
    return 'inactive';
  }

  if (NON_SUBSCRIPTION_EXCLUSION_PATTERN.test(combined)) {
    return null;
  }

  // لا نعتمد على P0001 وحده أو أي خطأ عام غير صريح
  return null;
}

/**
 * دمج التحديث القادم من الخادم مع حالة الحظر الحالية دون استخدام بيانات افتراضية:
 * - إذا أكد الخادم صراحةً expired أو inactive نُثبّت الحظر.
 * - إذا أكد الخادم صراحةً active وacceptingOrders = true نرفع الحظر.
 * - إذا كانت الاستجابة غير مؤكدة / بدون حقول اشتراك نحتفظ بالحالة الحالية كما هي.
 */
export function resolveSubscriptionBlockState(
  current: RestaurantSubscriptionBlockReason | null,
  incoming: Pick<RestaurantSubscriptionSnapshot, 'state' | 'acceptingOrders'>
): RestaurantSubscriptionBlockReason | null {
  if (incoming.state === 'expired') return 'expired';
  if (incoming.state === 'inactive' || incoming.acceptingOrders === false) {
    return 'inactive';
  }
  if (incoming.state === 'active' && incoming.acceptingOrders === true) {
    return null;
  }
  return current;
}

export function isOrderSubmissionBlockedBySubscription(
  blockReason: RestaurantSubscriptionBlockReason | null | undefined
): boolean {
  return blockReason === 'expired' || blockReason === 'inactive';
}
