import { ensureAnonymousAuth, getSupabaseClient, syncRealtimeAuth } from '../lib/supabase';
import type { CartItem } from '../types/menu';
import type { LiveTableSession } from '../types/supabase';
import { isValidUUID } from '../utils/uuid';
import { parseSubscriptionSnapshot } from './subscriptionService';

const SESSION_HINT_PREFIX = 'qreza_menu_session_hint_';
const SESSION_ENDED_PREFIX = 'qreza_menu_session_ended_';
const QR_TRACE_PREFIX = 'qreza_menu_qr_trace_';
const LIVE_CART_PREFIX = 'qreza_menu_live_cart_';

export const TABLE_CLOSED_USER_MESSAGE = 'الطاولة مغلقة حاليًا';
export const SESSION_CLOSED_USER_MESSAGE =
  'انتهت جلسة الطاولة الحالية. امسح رمز QR بالكاميرا لبدء جلسة جديدة.';
export const INVOICE_CLOSED_USER_MESSAGE =
  'تم إغلاق الفاتورة لهذه الجلسة. امسح رمز QR بالكاميرا للتحقق من الطاولة أو بدء جلسة جديدة.';
export const RESTORE_UNCONFIRMED_USER_MESSAGE =
  'تعذر تأكيد حالة جلستك السابقة من الخادم حاليًا. يمكنك إعادة المحاولة أو مسح رمز QR بالكاميرا.';
export const IDENTITY_CHANGED_USER_MESSAGE =
  'يوجد أثر جلسة سابقة على هذا الجهاز لهوية مختلفة. امسح رمز QR بالكاميرا للمتابعة بأمان.';

interface SessionHint {
  sessionId: string;
  qrPayload: string;
  authUid: string;
}

export type EndedSessionReason = 'session_closed' | 'invoice_closed';

export const SESSION_EXIT_COUNTDOWN_MS = 3000;

export interface EndedSessionMarker {
  qrPayload: string;
  authUid: string;
  reason: EndedSessionReason;
  endedAt: number;
  exitDeadlineAt?: number;
}

/**
 * مؤشر محلي خفيف على مستوى الجهاز ورمز QR فقط لاكتشاف تغيّر هوية authUid
 * دون تخزين أي معرف جلسة أو بيانات طلبات أو فواتير.
 */
export interface DeviceQrTrace {
  qrPayload: string;
  lastAuthUid: string;
  state: 'active' | 'ended';
  endedReason?: EndedSessionReason;
  updatedAt: number;
  exitDeadlineAt?: number;
}

/**
 * إشارة داخلية صريحة في الذاكرة فقط تصدر عند نجاح مسح QR بالكاميرا.
 * هي الآلية الوحيدة المسموح بها لتجاوز علامة انتهاء الجلسة المحلية.
 */
export interface FreshQrScanSignal {
  token: string;
  source: 'camera_qr_scan';
  nonce: number;
}

let scanSignalSeq = 0;

export function createCameraScanSignal(token: string): FreshQrScanSignal {
  scanSignalSeq += 1;
  return {
    token,
    source: 'camera_qr_scan',
    nonce: scanSignalSeq,
  };
}

export function isValidFreshQrScanSignal(
  signal: FreshQrScanSignal | null | undefined,
  qrPayload: string
): boolean {
  if (!signal || typeof signal !== 'object') return false;
  return (
    signal.source === 'camera_qr_scan' &&
    typeof signal.token === 'string' &&
    signal.token.length > 0 &&
    signal.token === qrPayload &&
    typeof signal.nonce === 'number' &&
    Number.isFinite(signal.nonce) &&
    signal.nonce > 0
  );
}

export interface LocalLiveCartState {
  items: CartItem[];
  pendingIdempotencyKey: string | null;
}

export type SessionErrorKind =
  | 'table_closed'
  | 'session_closed'
  | 'invoice_closed'
  | 'restore_unconfirmed'
  | 'identity_changed'
  | 'auth'
  | 'network'
  | 'rpc_error'
  | 'invalid_response';

export interface SessionDiagnosticInfo {
  stage: 'auth' | 'restore' | 'join' | 'mapping' | 'realtime';
  code?: string;
  rawMessage?: string;
  details?: string;
  hint?: string;
}

export interface ConnectSessionResult {
  session: LiveTableSession | null;
  error: string | null;
  isClosed: boolean;
  errorKind?: SessionErrorKind;
  diagnostic?: SessionDiagnosticInfo;
  exitDeadlineAt?: number;
}

export interface RpcErrorLike {
  message?: unknown;
  code?: unknown;
  details?: unknown;
  hint?: unknown;
}

export interface SessionStorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

export interface ConnectSessionDependencies {
  ensureAuth: () => Promise<{ authUid: string }>;
  syncRealtime: () => Promise<void>;
  rpc: (
    fn: string,
    args: Record<string, unknown>
  ) => Promise<{ data: unknown; error: RpcErrorLike | null }>;
  storage?: SessionStorageLike;
  now?: () => number;
}

const EXPLICIT_TABLE_CLOSED_CODES = new Set([
  'table_closed',
  'table_service_closed',
  'table_not_open',
  'table_administratively_closed',
  'err_table_closed',
  'qreza_table_closed',
]);

const EXPLICIT_TABLE_CLOSED_PATTERNS: RegExp[] = [
  /\btable[\s_-]+(?:is[\s_-]+)?(?:administratively[\s_-]+)?closed\b/i,
  /\btable_service_status\s*[:=]\s*['"]?closed['"]?\b/i,
  /\bservice_status\s*[:=]\s*['"]?closed['"]?\b/i,
  /\btable\b[^.\n]{0,40}\bnot[\s_-]+open\b/i,
  /الطاولة\s+(?:مغلقة|مقفولة)(?:\s+حالي[اًا]|\s+إداري[اًا])?/,
];

const EXPLICIT_INVOICE_CLOSED_CODES = new Set([
  'invoice_closed',
  'invoice_already_closed',
  'table_invoice_closed',
  'bill_closed',
  'bill_already_closed',
  'err_invoice_closed',
  'qreza_invoice_closed',
]);

const EXPLICIT_INVOICE_CLOSED_PATTERNS: RegExp[] = [
  /\b(?:table[\s_-]+)?invoice[\s_-]+(?:is[\s_-]+|has[\s_-]+been[\s_-]+)?(?:already[\s_-]+)?(?:closed|settled|paid|finalized|ended)\b/i,
  /\binvoice_status\s*[:=]\s*['"]?(?:closed|settled|paid|finalized)['"]?\b/i,
  /\bbill[\s_-]+(?:is[\s_-]+|has[\s_-]+been[\s_-]+)?(?:already[\s_-]+)?(?:closed|settled|paid|finalized)\b/i,
  /\b(?:table[\s_-]+)?bill\b[^.\n]{0,30}\b(?:already[\s_-]+)?closed\b/i,
  /الفاتورة\s+(?:مغلقة|مقفولة|منتهية|مسددة|مدفوعة)/,
  /تم\s+إغلاق\s+(?:الفاتورة|الحساب|فاتورة\s+الطاولة)/,
  /حساب\s+الطاولة\s+(?:مغلق|مقفل|منتهي)/,
];

const EXPLICIT_SESSION_CLOSED_CODES = new Set([
  'session_closed',
  'session_already_closed',
  'session_ended',
  'session_expired',
  'session_not_open',
  'session_not_active',
  'session_revoked',
  'table_session_closed',
  'table_session_ended',
  'table_session_expired',
  'table_session_not_open',
  'table_session_revoked',
  'err_session_closed',
  'qreza_session_closed',
]);

const EXPLICIT_SESSION_CLOSED_PATTERNS: RegExp[] = [
  /\b(?:table[\s_-]+)?session[\s_-]+(?:is[\s_-]+|has[\s_-]+(?:been[\s_-]+)?)?(?:already[\s_-]+)?(?:closed|ended|expired|terminated|finished|revoked)\b/i,
  /\bsession_status\s*[:=]\s*['"]?(?:closed|ended|expired|revoked)['"]?\b/i,
  /\b(?:table[\s_-]+)?session\b[^.\n]{0,40}\b(?:not[\s_-]+open|not[\s_-]+active|no[\s_-]+longer[\s_-]+(?:open|active))\b/i,
  /\bno[\s_-]+(?:active|open)[\s_-]+(?:table[\s_-]+)?session\b/i,
  /\b(?:table[\s_-]+)?session[\s_-]+(?:customer[\s_-]+)?membership[\s_-]+(?:is[\s_-]+|has[\s_-]+(?:been[\s_-]+)?)?(?:already[\s_-]+)?(?:revoked|closed|ended|inactive|not[\s_-]+active)\b/i,
  /\bnot[\s_-]+an?[\s_-]+active[\s_-]+(?:table[\s_-]+)?session[\s_-]+member\b/i,
  /\bcustomer[\s_-]+is[\s_-]+not[\s_-]+an?[\s_-]+active[\s_-]+member[\s_-]+of[\s_-]+(?:this|the)[\s_-]+(?:table[\s_-]+)?session\b/i,
  /انتهت\s+(?:جلسة\s+الطاولة|الجلسة)/,
  /الجلسة\s+(?:مغلقة|مقفولة|منتهية|ملغاة)/,
  /جلسة\s+الطاولة\s+(?:مغلقة|مقفولة|منتهية|غير\s+نشطة|غير\s+مفتوحة)/,
  /تم\s+إغلاق\s+(?:الجلسة|جلسة\s+الطاولة)/,
];

// استبعاد أخطاء المصادقة/JWT/الشبكة من أن تُصنّف خطأً كإغلاق جلسة طاولة
const AUTH_OR_INFRA_EXCLUSION_PATTERN =
  /\b(?:auth[\s_-]+session|supabase[\s_-]+auth|jwt|refresh[\s_-]+token|access[\s_-]+token|anonymous[\s_-]+sign[\s_-]*ins?|websocket|network|fetch[\s_-]+failed|connection[\s_-]+closed|permission[\s_-]+denied)\b/i;

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'object' &&
    value[0] !== null
  ) {
    return value[0] as Record<string, unknown>;
  }
  return null;
}

function readString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number' && Number.isFinite(val)) return String(val);
  }
  return '';
}

function normalizeStatus(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim().toLowerCase();
}

function readNormalizedStatus(
  obj: Record<string, unknown> | null,
  keys: string[]
): string {
  if (!obj) return '';
  for (const k of keys) {
    const norm = normalizeStatus(obj[k]);
    if (norm) return norm;
  }
  return '';
}

/**
 * تنقية نصوص الأخطاء من أي رموز وصول أو مفاتيح محتملة قبل حفظها للتشخيص أو عرضها.
 */
function sanitizeDiagnosticText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+/g, '[JWT_REDACTED]')
    .slice(0, 400);
}

/**
 * تصنيف صريح لحالة إغلاق الطاولة الإدارية فقط.
 * لا يُصنف أبدًا كلمات عامة مثل disabled أو inactive أو archived أو ended أو closed وحدها،
 * حتى لا تتحول أخطاء Auth أو الشبكة أو البطاقة أو الجلسات القديمة إلى «الطاولة مغلقة حاليًا».
 */
export function isExplicitTableClosedError(error: RpcErrorLike | null | undefined): boolean {
  if (!error || typeof error !== 'object') return false;

  const code = normalizeStatus(error.code);
  if (code && EXPLICIT_TABLE_CLOSED_CODES.has(code)) {
    return true;
  }

  const hint = normalizeStatus(error.hint);
  if (hint && EXPLICIT_TABLE_CLOSED_CODES.has(hint)) {
    return true;
  }

  const details = typeof error.details === 'string' ? error.details.trim() : '';
  const message = typeof error.message === 'string' ? error.message.trim() : '';

  if (details) {
    const normDetails = details.toLowerCase();
    if (EXPLICIT_TABLE_CLOSED_CODES.has(normDetails)) return true;
    try {
      const parsed = JSON.parse(details) as Record<string, unknown>;
      const parsedCode = readNormalizedStatus(parsed, [
        'error_code',
        'code',
        'reason',
      ]);
      const parsedTableStatus = readNormalizedStatus(parsed, [
        'table_service_status',
        'service_status',
      ]);
      if (
        (parsedCode && EXPLICIT_TABLE_CLOSED_CODES.has(parsedCode)) ||
        parsedTableStatus === 'closed'
      ) {
        return true;
      }
    } catch {
      // ليست بنية JSON؛ نتابع فحص الأنماط الصريحة فقط
    }
    if (EXPLICIT_TABLE_CLOSED_PATTERNS.some((re) => re.test(details))) {
      return true;
    }
  }

  if (message) {
    const normMessage = message.toLowerCase();
    if (EXPLICIT_TABLE_CLOSED_CODES.has(normMessage)) return true;
    if (EXPLICIT_TABLE_CLOSED_PATTERNS.some((re) => re.test(message))) {
      return true;
    }
  }

  return false;
}

/**
 * تصنيف صريح لأخطاء RPC (بما فيها P0001) التي تؤكد إغلاق جلسة الطاولة أو فاتورتها.
 * - لا يُعتبر P0001 وحده دليلًا على الإغلاق إطلاقًا.
 * - يستبعد أخطاء إغلاق الطاولة الإداري، وأخطاء المصادقة/JWT/الشبكة/الصلاحيات/البطاقة/الأصناف.
 */
export function classifyExplicitSessionClosedError(
  error: RpcErrorLike | null | undefined
): EndedSessionReason | null {
  if (!error || typeof error !== 'object') return null;
  if (isExplicitTableClosedError(error)) return null;

  const code = normalizeStatus(error.code);
  const hint = normalizeStatus(error.hint);
  const details = typeof error.details === 'string' ? error.details.trim() : '';
  const message = typeof error.message === 'string' ? error.message.trim() : '';

  // رفض أكواد الصلاحيات والمصادقة والشبكة القياسية مباشرةً
  if (code === '42501' || code === '28000' || code === '28p01' || code === 'pgrst301') {
    return null;
  }

  // استبعاد نصوص المصادقة أو البنية التحتية قبل فحص الأنماط النصية
  if (
    AUTH_OR_INFRA_EXCLUSION_PATTERN.test(message) ||
    AUTH_OR_INFRA_EXCLUSION_PATTERN.test(details)
  ) {
    return null;
  }

  if (code && EXPLICIT_INVOICE_CLOSED_CODES.has(code)) return 'invoice_closed';
  if (hint && EXPLICIT_INVOICE_CLOSED_CODES.has(hint)) return 'invoice_closed';
  if (code && EXPLICIT_SESSION_CLOSED_CODES.has(code)) return 'session_closed';
  if (hint && EXPLICIT_SESSION_CLOSED_CODES.has(hint)) return 'session_closed';

  if (details) {
    const normDetails = details.toLowerCase();
    if (EXPLICIT_INVOICE_CLOSED_CODES.has(normDetails)) return 'invoice_closed';
    if (EXPLICIT_SESSION_CLOSED_CODES.has(normDetails)) return 'session_closed';
    try {
      const parsed = JSON.parse(details) as Record<string, unknown>;
      const parsedCode = readNormalizedStatus(parsed, [
        'error_code',
        'code',
        'reason',
      ]);
      const parsedInvoiceStatus = readNormalizedStatus(parsed, ['invoice_status']);
      const parsedSessionStatus = readNormalizedStatus(parsed, ['session_status']);
      const parsedTableStatus = readNormalizedStatus(parsed, [
        'table_service_status',
        'service_status',
      ]);

      if (parsedTableStatus === 'closed') return null;
      if (
        (parsedCode && EXPLICIT_INVOICE_CLOSED_CODES.has(parsedCode)) ||
        parsedInvoiceStatus === 'closed' ||
        parsedInvoiceStatus === 'settled' ||
        parsedInvoiceStatus === 'paid'
      ) {
        return 'invoice_closed';
      }
      if (
        (parsedCode && EXPLICIT_SESSION_CLOSED_CODES.has(parsedCode)) ||
        parsedSessionStatus === 'closed' ||
        parsedSessionStatus === 'ended' ||
        parsedSessionStatus === 'expired' ||
        parsedSessionStatus === 'revoked'
      ) {
        return 'session_closed';
      }
    } catch {
      // ليست بنية JSON؛ نتابع فحص الأنماط النصية الصريحة فقط
    }

    if (EXPLICIT_INVOICE_CLOSED_PATTERNS.some((re) => re.test(details))) {
      return 'invoice_closed';
    }
    if (EXPLICIT_SESSION_CLOSED_PATTERNS.some((re) => re.test(details))) {
      return 'session_closed';
    }
  }

  if (message) {
    const normMessage = message.toLowerCase();
    if (EXPLICIT_INVOICE_CLOSED_CODES.has(normMessage)) return 'invoice_closed';
    if (EXPLICIT_SESSION_CLOSED_CODES.has(normMessage)) return 'session_closed';
    if (EXPLICIT_INVOICE_CLOSED_PATTERNS.some((re) => re.test(message))) {
      return 'invoice_closed';
    }
    if (EXPLICIT_SESSION_CLOSED_PATTERNS.some((re) => re.test(message))) {
      return 'session_closed';
    }
  }

  return null;
}

export function isTableAdministrativelyClosed(
  session: Pick<LiveTableSession, 'tableServiceStatus'> | null | undefined
): boolean {
  return normalizeStatus(session?.tableServiceStatus) === 'closed';
}

const CLOSED_SESSION_STATUSES = new Set(['closed', 'ended', 'expired', 'revoked']);
const EXPLICIT_OPEN_SESSION_STATUSES = new Set(['open', 'active', 'bill_requested']);

export function isSessionStatusClosed(
  session: Pick<LiveTableSession, 'sessionStatus'> | null | undefined
): boolean {
  return CLOSED_SESSION_STATUSES.has(normalizeStatus(session?.sessionStatus));
}

export function mapRpcSessionResponse(
  rawData: unknown,
  authUid: string,
  qrPayload: string
): LiveTableSession | null {
  const row = asObject(rawData);
  if (!row) return null;

  const sessionObj = asObject(row.session);
  const effectiveSessionObj = sessionObj ?? row;
  const restaurantObj = asObject(row.restaurant);
  const tableObj = asObject(row.table);
  const invoiceObj = asObject(row.invoice);

  const sessionId =
    readString(effectiveSessionObj, ['session_id', 'id']) ||
    readString(row, ['session_id']);
  const invoiceId =
    readString(row, ['invoice_id']) ||
    (invoiceObj ? readString(invoiceObj, ['invoice_id', 'id']) : '') ||
    readString(effectiveSessionObj, ['invoice_id']);
  const customerId =
    readString(row, ['customer_id', 'session_customer_id']) ||
    readString(effectiveSessionObj, ['customer_id']) ||
    authUid;
  const restaurantId =
    readString(row, ['restaurant_id']) ||
    (restaurantObj ? readString(restaurantObj, ['restaurant_id', 'id']) : '') ||
    readString(effectiveSessionObj, ['restaurant_id']);
  const tableId =
    readString(row, ['table_id']) ||
    (tableObj ? readString(tableObj, ['table_id', 'id']) : '') ||
    readString(effectiveSessionObj, ['table_id']);

  if (!sessionId || !restaurantId || !tableId) {
    return null;
  }

  const tableNumber =
    readString(row, ['table_number']) ||
    (tableObj ? readString(tableObj, ['table_number', 'number']) : '') ||
    readString(effectiveSessionObj, ['table_number']);
  const tableName =
    readString(row, ['table_name', 'label']) ||
    (tableObj ? readString(tableObj, ['name', 'label', 'table_name']) : '') ||
    (tableNumber ? `طاولة رقم ${tableNumber}` : 'طاولة');

  // فصل صريح بين:
  // 1) حالة الطاولة الإدارية (tableServiceStatus)
  // 2) حالة جلسة الضيافة (sessionStatus)
  // 3) حالة الفاتورة (invoiceStatus)
  const tableServiceStatus =
    readNormalizedStatus(tableObj, ['service_status', 'table_service_status']) ||
    readNormalizedStatus(row, ['table_service_status', 'service_status']) ||
    undefined;

  const sessionStatus =
    readNormalizedStatus(sessionObj, ['session_status', 'status']) ||
    readNormalizedStatus(row, ['session_status']) ||
    (!sessionObj ? readNormalizedStatus(row, ['status']) : '') ||
    undefined;

  const invoiceStatus =
    readNormalizedStatus(invoiceObj, ['invoice_status', 'status']) ||
    readNormalizedStatus(row, ['invoice_status']) ||
    undefined;

  const restaurantName =
    readString(row, ['restaurant_name']) ||
    (restaurantObj ? readString(restaurantObj, ['name', 'restaurant_name']) : '') ||
    undefined;
  const restaurantDesc =
    readString(row, ['restaurant_desc', 'restaurant_description']) ||
    (restaurantObj ? readString(restaurantObj, ['description', 'tagline']) : '') ||
    undefined;
  const bannerUrl =
    readString(row, ['banner_url', 'cover_url']) ||
    (restaurantObj
      ? readString(restaurantObj, ['banner_url', 'cover_url', 'logo_url'])
      : '') ||
    undefined;
  const workingHours =
    readString(row, ['working_hours']) ||
    (restaurantObj ? readString(restaurantObj, ['working_hours', 'hours_label']) : '') ||
    undefined;
  const rawIsOpen =
    typeof row.restaurant_is_open === 'boolean'
      ? row.restaurant_is_open
      : restaurantObj && typeof restaurantObj.is_open === 'boolean'
        ? restaurantObj.is_open
        : undefined;

  const subscriptionSnapshot = parseSubscriptionSnapshot(row, 'session_payload');

  return {
    sessionId,
    invoiceId,
    customerId,
    restaurantId,
    tableId,
    authUid,
    qrPayload,
    tableName,
    tableNumber,
    status: sessionStatus ?? '',
    tableServiceStatus,
    sessionStatus,
    invoiceStatus,
    restaurantName,
    restaurantDesc,
    bannerUrl,
    workingHours,
    isOpen: rawIsOpen,
    subscriptionStatus: subscriptionSnapshot.rawStatus,
    acceptingOrders:
      subscriptionSnapshot.acceptingOrders === null
        ? undefined
        : subscriptionSnapshot.acceptingOrders,
  };
}

function getDefaultStorage(): SessionStorageLike | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // تجاهل بيئات بلا localStorage
  }
  return null;
}

function getSessionHintKey(qrPayload: string): string {
  return `${SESSION_HINT_PREFIX}${encodeURIComponent(qrPayload)}`;
}

/**
 * مفتاح علامة انتهاء الجلسة معزول تمامًا حسب هوية authUid ورمز QR معًا.
 * لا يُخزَّن أي بيانات طلبات أو فواتير أو جلسات هنا — فقط علامة انتهاء بسيطة.
 */
export function getEndedSessionMarkerKey(qrPayload: string, authUid: string): string {
  return `${SESSION_ENDED_PREFIX}${encodeURIComponent(authUid)}::${encodeURIComponent(qrPayload)}`;
}

export function getDeviceQrTraceKey(qrPayload: string): string {
  return `${QR_TRACE_PREFIX}${encodeURIComponent(qrPayload)}`;
}

export function saveDeviceQrTrace(
  trace: DeviceQrTrace,
  storage: SessionStorageLike | null = getDefaultStorage()
): void {
  if (!storage || !trace.qrPayload || !trace.lastAuthUid) return;
  try {
    storage.setItem(getDeviceQrTraceKey(trace.qrPayload), JSON.stringify(trace));
  } catch {
    // تجاهل أخطاء مساحة التخزين
  }
}

export function loadDeviceQrTrace(
  qrPayload: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): DeviceQrTrace | null {
  if (!storage || !qrPayload) return null;
  try {
    const raw = storage.getItem(getDeviceQrTraceKey(qrPayload));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<DeviceQrTrace>;
    if (
      parsed.qrPayload === qrPayload &&
      typeof parsed.lastAuthUid === 'string' &&
      parsed.lastAuthUid.trim().length > 0 &&
      (parsed.state === 'active' || parsed.state === 'ended')
    ) {
      return {
        qrPayload: parsed.qrPayload,
        lastAuthUid: parsed.lastAuthUid,
        state: parsed.state,
        endedReason:
          parsed.endedReason === 'session_closed' ||
          parsed.endedReason === 'invoice_closed'
            ? parsed.endedReason
            : undefined,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
        exitDeadlineAt:
          typeof parsed.exitDeadlineAt === 'number' &&
          Number.isFinite(parsed.exitDeadlineAt)
            ? parsed.exitDeadlineAt
            : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearDeviceQrTrace(
  qrPayload: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): void {
  if (!storage || !qrPayload) return;
  try {
    storage.removeItem(getDeviceQrTraceKey(qrPayload));
  } catch {
    // تجاهل
  }
}

export function markSessionEnded(
  qrPayload: string,
  authUid: string,
  reason: EndedSessionReason,
  storage: SessionStorageLike | null = getDefaultStorage(),
  options?: { now?: number; exitDeadlineAt?: number }
): EndedSessionMarker | null {
  if (!storage || !qrPayload || !authUid) return null;

  // لا نعيد ضبط موعد الخروج النهائي (exitDeadlineAt) إذا كان محفوظًا بالفعل لنفس الإغلاق
  const existingMarker = loadEndedSessionMarker(qrPayload, authUid, storage);
  if (existingMarker) {
    const preservedDeadline =
      typeof existingMarker.exitDeadlineAt === 'number' &&
      Number.isFinite(existingMarker.exitDeadlineAt)
        ? existingMarker.exitDeadlineAt
        : existingMarker.endedAt;
    const preservedMarker: EndedSessionMarker = {
      ...existingMarker,
      exitDeadlineAt: preservedDeadline,
    };
    if (existingMarker.exitDeadlineAt === undefined) {
      try {
        storage.setItem(
          getEndedSessionMarkerKey(qrPayload, authUid),
          JSON.stringify(preservedMarker)
        );
      } catch {
        // تجاهل أخطاء مساحة التخزين
      }
    }
    const existingTrace = loadDeviceQrTrace(qrPayload, storage);
    if (
      !existingTrace ||
      existingTrace.state !== 'ended' ||
      existingTrace.lastAuthUid !== authUid ||
      existingTrace.exitDeadlineAt !== preservedDeadline
    ) {
      saveDeviceQrTrace(
        {
          qrPayload,
          lastAuthUid: authUid,
          state: 'ended',
          endedReason: existingMarker.reason,
          updatedAt: existingMarker.endedAt,
          exitDeadlineAt: preservedDeadline,
        },
        storage
      );
    }
    return preservedMarker;
  }

  const now =
    typeof options?.now === 'number' && Number.isFinite(options.now)
      ? options.now
      : Date.now();
  const existingTrace = loadDeviceQrTrace(qrPayload, storage);
  const existingTraceDeadline =
    existingTrace &&
    existingTrace.state === 'ended' &&
    existingTrace.lastAuthUid === authUid &&
    typeof existingTrace.exitDeadlineAt === 'number' &&
    Number.isFinite(existingTrace.exitDeadlineAt)
      ? existingTrace.exitDeadlineAt
      : undefined;

  const exitDeadlineAt =
    existingTraceDeadline !== undefined
      ? existingTraceDeadline
      : typeof options?.exitDeadlineAt === 'number' &&
          Number.isFinite(options.exitDeadlineAt)
        ? options.exitDeadlineAt
        : now + SESSION_EXIT_COUNTDOWN_MS;

  const marker: EndedSessionMarker = {
    qrPayload,
    authUid,
    reason,
    endedAt:
      existingTrace &&
      existingTrace.state === 'ended' &&
      existingTrace.lastAuthUid === authUid &&
      existingTrace.updatedAt > 0
        ? existingTrace.updatedAt
        : now,
    exitDeadlineAt,
  };

  try {
    storage.setItem(getEndedSessionMarkerKey(qrPayload, authUid), JSON.stringify(marker));
  } catch {
    // تجاهل أخطاء مساحة التخزين دون التأثير على شاشة الإغلاق
  }
  saveDeviceQrTrace(
    {
      qrPayload,
      lastAuthUid: authUid,
      state: 'ended',
      endedReason: reason,
      updatedAt: marker.endedAt,
      exitDeadlineAt,
    },
    storage
  );
  return marker;
}

export function loadEndedSessionMarker(
  qrPayload: string,
  authUid: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): EndedSessionMarker | null {
  if (!storage || !qrPayload || !authUid) return null;
  try {
    const raw = storage.getItem(getEndedSessionMarkerKey(qrPayload, authUid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<EndedSessionMarker>;
    if (
      parsed.qrPayload === qrPayload &&
      parsed.authUid === authUid &&
      (parsed.reason === 'session_closed' || parsed.reason === 'invoice_closed')
    ) {
      return {
        qrPayload: parsed.qrPayload,
        authUid: parsed.authUid,
        reason: parsed.reason,
        endedAt: typeof parsed.endedAt === 'number' ? parsed.endedAt : 0,
        exitDeadlineAt:
          typeof parsed.exitDeadlineAt === 'number' &&
          Number.isFinite(parsed.exitDeadlineAt)
            ? parsed.exitDeadlineAt
            : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearEndedSessionMarker(
  qrPayload: string,
  authUid: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): void {
  if (!storage || !qrPayload || !authUid) return;
  try {
    storage.removeItem(getEndedSessionMarkerKey(qrPayload, authUid));
  } catch {
    // تجاهل
  }
}

function saveSessionHint(
  hint: SessionHint,
  storage: SessionStorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.setItem(getSessionHintKey(hint.qrPayload), JSON.stringify(hint));
  } catch {
    // التخزين المحلي هنا تلميح اختياري فقط وليس مصدر الحقيقة
  }
  saveDeviceQrTrace(
    {
      qrPayload: hint.qrPayload,
      lastAuthUid: hint.authUid,
      state: 'active',
      updatedAt: Date.now(),
    },
    storage
  );
}

function loadSessionHint(
  qrPayload: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): SessionHint | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(getSessionHintKey(qrPayload));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionHint>;
    if (
      typeof parsed.sessionId === 'string' &&
      typeof parsed.qrPayload === 'string' &&
      typeof parsed.authUid === 'string' &&
      parsed.qrPayload === qrPayload
    ) {
      return {
        sessionId: parsed.sessionId,
        qrPayload: parsed.qrPayload,
        authUid: parsed.authUid,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function clearSessionHint(
  qrPayload: string,
  storage: SessionStorageLike | null = getDefaultStorage()
): void {
  if (!storage) return;
  try {
    storage.removeItem(getSessionHintKey(qrPayload));
  } catch {
    // تجاهل
  }
}

function createDiagnostic(
  stage: SessionDiagnosticInfo['stage'],
  error: RpcErrorLike | Error | unknown
): SessionDiagnosticInfo {
  if (error instanceof Error) {
    return {
      stage,
      rawMessage: sanitizeDiagnosticText(error.message),
    };
  }
  if (error && typeof error === 'object') {
    const errObj = error as RpcErrorLike;
    return {
      stage,
      code: sanitizeDiagnosticText(errObj.code),
      rawMessage: sanitizeDiagnosticText(errObj.message),
      details: sanitizeDiagnosticText(errObj.details),
      hint: sanitizeDiagnosticText(errObj.hint),
    };
  }
  return {
    stage,
    rawMessage: sanitizeDiagnosticText(error),
  };
}

function toSafeAuthUserMessage(rawMessage?: string): string {
  const lower = (rawMessage ?? '').toLowerCase();
  if (lower.includes('anonymous') && lower.includes('disabled')) {
    return 'تعذر إنشاء جلسة زائر لأن الدخول المجهول غير مفعّل في إعدادات المصادقة.';
  }
  if (lower.includes('network') || lower.includes('fetch')) {
    return 'تعذر الاتصال بخدمة المصادقة. يرجى التحقق من الإنترنت والمحاولة مجدداً.';
  }
  return 'تعذر تأمين جلسة الزائر حالياً. يرجى المحاولة مجدداً.';
}

function toSafeRpcUserMessage(diagnostic: SessionDiagnosticInfo): string {
  const lower = (diagnostic.rawMessage ?? '').toLowerCase();
  if (lower.includes('network') || lower.includes('fetch') || lower.includes('connection')) {
    return 'تعذر الاتصال بخادم الطاولات. يرجى التحقق من الاتصال والمحاولة مجدداً.';
  }
  if (lower.includes('permission') || lower.includes('unauthorized') || lower.includes('jwt')) {
    return 'تعذر التحقق من صلاحية الجلسة. يرجى إعادة المحاولة.';
  }
  if (diagnostic.code) {
    return `تعذر فتح جلسة الطاولة حالياً (رمز: ${diagnostic.code}). يرجى المحاولة مجدداً.`;
  }
  return 'تعذر فتح جلسة الطاولة من الخادم حالياً. يرجى المحاولة مجدداً.';
}

function getDefaultDependencies(): ConnectSessionDependencies {
  return {
    ensureAuth: async () => {
      const res = await ensureAnonymousAuth();
      return { authUid: res.authUid };
    },
    syncRealtime: async () => {
      await syncRealtimeAuth();
    },
    rpc: async (fn, args) => {
      const client = getSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    },
    storage: getDefaultStorage() ?? undefined,
  };
}

function endedReasonToMessage(reason: EndedSessionReason): string {
  return reason === 'invoice_closed'
    ? INVOICE_CLOSED_USER_MESSAGE
    : SESSION_CLOSED_USER_MESSAGE;
}

/**
 * إدارة اتصال جلسة الطاولة مع التمييز الصارم بين:
 * 1) أول زيارة (لا توجد علامة انتهاء ولا تلميح جلسة) ← يسمح بـ join_or_create_table_session_v1
 * 2) استعادة جلسة مفتوحة (تلميح جلسة مفتوحة) ← يستعيد عبر restore_session_customer_v1
 * 3) جلسة منتهية/فاتورة مغلقة (علامة انتهاء محلية مرتبطة بـ authUid + qrPayload)
 *    ← يمنع join_or_create_table_session_v1 في Refresh وRetry
 * 4) مسح QR فعلي جديد بالكاميرا (freshScanSignal داخلي في الذاكرة فقط)
 *    ← الوحيد المسموح له بتجاوز علامة الانتهاء واستدعاء join_or_create_table_session_v1
 */
export async function connectTableSession(
  qrPayload: string,
  options?: {
    freshScanSignal?: FreshQrScanSignal | null;
    deps?: ConnectSessionDependencies;
  }
): Promise<ConnectSessionResult> {
  const deps = options?.deps ?? getDefaultDependencies();
  const storage = deps.storage ?? getDefaultStorage();
  const nowFn = deps.now ?? (() => Date.now());
  const isFreshQrScan = isValidFreshQrScanSignal(options?.freshScanSignal, qrPayload);

  // 1) المصادقة المجهولة — أي خطأ هنا لا يُعد إغلاقًا للطاولة ولا يكتب علامة انتهاء
  let authUid: string;
  try {
    const auth = await deps.ensureAuth();
    authUid = auth.authUid;
  } catch (err) {
    const diagnostic = createDiagnostic('auth', err);
    return {
      session: null,
      isClosed: false,
      errorKind: 'auth',
      error: toSafeAuthUserMessage(diagnostic.rawMessage),
      diagnostic,
    };
  }

  // 2) مزامنة جلسة Realtime — غير معطِّلة ولا تنشئ علامة انتهاء
  try {
    await deps.syncRealtime();
  } catch (err) {
    const diagnostic = createDiagnostic('realtime', err);
    if (typeof console !== 'undefined' && console.warn) {
      console.warn(
        '[QREZA Menu] Realtime auth sync warning:',
        diagnostic.rawMessage ?? diagnostic.code ?? 'unknown'
      );
    }
  }

  // 3) في حال عدم وجود مسح QR فعلي جديد بالكاميرا (مثل Refresh أو Retry أو تعديل URL):
  if (!isFreshQrScan) {
    // 3أ) منع إنشاء جلسة جديدة تلقائيًا إذا وُجدت علامة انتهاء مؤكدة لهذه الهوية ورمز QR
    const endedMarker = loadEndedSessionMarker(qrPayload, authUid, storage);
    if (endedMarker) {
      return {
        session: null,
        isClosed: false,
        errorKind: endedMarker.reason,
        error: endedReasonToMessage(endedMarker.reason),
        exitDeadlineAt: endedMarker.exitDeadlineAt ?? endedMarker.endedAt,
      };
    }

    // 3ب) فحص أثر الجلسة السابق لهذا الرمز على نفس الجهاز
    const hint = loadSessionHint(qrPayload, storage);
    const deviceTrace = loadDeviceQrTrace(qrPayload, storage);

    // منع تجاوز أثر جلسة سابقة بمجرد تغيّر هوية Anonymous Auth دون مسح QR فعلي جديد
    if (hint && hint.authUid !== authUid) {
      return {
        session: null,
        isClosed: false,
        errorKind: 'identity_changed',
        error: IDENTITY_CHANGED_USER_MESSAGE,
        diagnostic: {
          stage: 'restore',
          rawMessage: 'Prior session hint belongs to a different authUid',
        },
      };
    }

    if (deviceTrace && deviceTrace.lastAuthUid !== authUid) {
      return {
        session: null,
        isClosed: false,
        errorKind: 'identity_changed',
        error: IDENTITY_CHANGED_USER_MESSAGE,
        diagnostic: {
          stage: 'restore',
          rawMessage: 'Prior device QR trace belongs to a different authUid',
        },
      };
    }

    // منع الإنشاء التلقائي إذا أشار deviceQrTrace لنفس الهوية إلى انتهاء الجلسة
    // حتى لو غابت علامة endedMarker المحلية
    if (deviceTrace && deviceTrace.state === 'ended') {
      const reason: EndedSessionReason = deviceTrace.endedReason ?? 'session_closed';
      return {
        session: null,
        isClosed: false,
        errorKind: reason,
        error: endedReasonToMessage(reason),
        exitDeadlineAt: deviceTrace.exitDeadlineAt ?? 0,
        diagnostic: {
          stage: 'restore',
          rawMessage: 'Prior device QR trace indicates ended session',
        },
      };
    }

    // 3ج) محاولة استعادة جلسة سابقة لنفس الهوية والـ QR إن وُجد تلميح محلي — Fail Closed على أي نتيجة غير مؤكدة
    if (hint && hint.authUid === authUid) {
      try {
        const { data: restoreData, error: restoreError } = await deps.rpc(
          'restore_session_customer_v1',
          {
            p_session_id: hint.sessionId,
          }
        );

        if (restoreError) {
          const diagnostic = createDiagnostic('restore', restoreError);
          if (isExplicitTableClosedError(restoreError)) {
            clearSessionHint(qrPayload, storage);
            return {
              session: null,
              isClosed: true,
              errorKind: 'table_closed',
              error: TABLE_CLOSED_USER_MESSAGE,
              diagnostic,
            };
          }
          const explicitClosedReason = classifyExplicitSessionClosedError(restoreError);
          if (explicitClosedReason) {
            clearSessionHint(qrPayload, storage);
            const marker = markSessionEnded(qrPayload, authUid, explicitClosedReason, storage, {
              now: nowFn(),
            });
            return {
              session: null,
              isClosed: false,
              errorKind: explicitClosedReason,
              error: endedReasonToMessage(explicitClosedReason),
              exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
              diagnostic,
            };
          }
          // خطأ غير مؤكد / شبكة / صلاحيات / P0001 غير صريح أثناء الاستعادة:
          // لا نحفظ علامة انتهاء خاطئة ولا ننشئ جلسة جديدة تلقائيًا
          return {
            session: null,
            isClosed: false,
            errorKind: 'rpc_error',
            error: toSafeRpcUserMessage(diagnostic),
            diagnostic,
          };
        }

        if (restoreData === null || restoreData === undefined || !restoreData) {
          // Fail Closed: لا نستدعي join_or_create ولا نحفظ علامة انتهاء لأن الإغلاق غير مؤكد
          return {
            session: null,
            isClosed: false,
            errorKind: 'restore_unconfirmed',
            error: RESTORE_UNCONFIRMED_USER_MESSAGE,
            diagnostic: {
              stage: 'restore',
              rawMessage: 'restore_session_customer_v1 returned empty response without error',
            },
          };
        }

        const restored = mapRpcSessionResponse(restoreData, authUid, qrPayload);
        if (!restored) {
          return {
            session: null,
            isClosed: false,
            errorKind: 'invalid_response',
            error: 'استجابة الخادم غير مكتملة عند استعادة جلسة الطاولة.',
            diagnostic: {
              stage: 'mapping',
              rawMessage: 'Missing required session identifiers during restore',
            },
          };
        }

        if (isTableAdministrativelyClosed(restored)) {
          // إغلاق الطاولة إداريًا منفصل عن انتهاء الجلسة
          clearSessionHint(qrPayload, storage);
          return {
            session: null,
            isClosed: true,
            errorKind: 'table_closed',
            error: TABLE_CLOSED_USER_MESSAGE,
          };
        }

        if (isSessionStatusClosed(restored)) {
          // تأكيد من الخادم بانتهاء الجلسة: نحفظ علامة الانتهاء ونمنع join_or_create تلقائيًا
          clearSessionHint(qrPayload, storage);
          const marker = markSessionEnded(qrPayload, authUid, 'session_closed', storage, {
            now: nowFn(),
          });
          return {
            session: null,
            isClosed: false,
            errorKind: 'session_closed',
            error: SESSION_CLOSED_USER_MESSAGE,
            exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
          };
        }

        if (normalizeStatus(restored.invoiceStatus) === 'closed') {
          // تأكيد من الخادم بإغلاق الفاتورة: نحفظ علامة الانتهاء ونمنع join_or_create تلقائيًا
          clearSessionHint(qrPayload, storage);
          const marker = markSessionEnded(qrPayload, authUid, 'invoice_closed', storage, {
            now: nowFn(),
          });
          return {
            session: null,
            isClosed: false,
            errorKind: 'invoice_closed',
            error: INVOICE_CLOSED_USER_MESSAGE,
            exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
          };
        }

        return { session: restored, isClosed: false, error: null };
      } catch (err) {
        // خطأ شبكة غير مؤكد: لا نكتب علامة انتهاء ولا ننشئ جلسة جديدة تلقائيًا
        const diagnostic = createDiagnostic('restore', err);
        return {
          session: null,
          isClosed: false,
          errorKind: 'network',
          error: toSafeRpcUserMessage(diagnostic),
          diagnostic,
        };
      }
    }

    // 3د) إذا وُجد deviceQrTrace بحالة active لنفس الهوية ولكن session_hint مفقود:
    //     لا نعتبر الزيارة أول زيارة ولا نستدعي join_or_create_table_session_v1 تلقائيًا
    if (deviceTrace && deviceTrace.state === 'active') {
      return {
        session: null,
        isClosed: false,
        errorKind: 'restore_unconfirmed',
        error: RESTORE_UNCONFIRMED_USER_MESSAGE,
        diagnostic: {
          stage: 'restore',
          rawMessage: 'Prior active device QR trace exists without session_hint',
        },
      };
    }
  }

  // 4) أول زيارة مؤكدة (لا يوجد أي أثر جلسة أو انتهاء سابق لهذا الرمز على الجهاز)
  //    OR مسح QR فعلي جديد بالكاميرا (freshScanSignal داخلي في الذاكرة فقط):
  //    الخادم عبر RPC ينضم للجلسة المفتوحة إن وجدت، أو ينشئ جديدة إذا كانت الطاولة مفتوحة.
  try {
    const { data: joinData, error: joinError } = await deps.rpc(
      'join_or_create_table_session_v1',
      {
        p_qr_payload: qrPayload,
      }
    );

    if (joinError) {
      const diagnostic = createDiagnostic('join', joinError);
      if (isExplicitTableClosedError(joinError)) {
        clearSessionHint(qrPayload, storage);
        return {
          session: null,
          isClosed: true,
          errorKind: 'table_closed',
          error: TABLE_CLOSED_USER_MESSAGE,
          diagnostic,
        };
      }
      const explicitClosedReason = classifyExplicitSessionClosedError(joinError);
      if (explicitClosedReason) {
        clearSessionHint(qrPayload, storage);
        const marker = markSessionEnded(qrPayload, authUid, explicitClosedReason, storage, {
          now: nowFn(),
        });
        return {
          session: null,
          isClosed: false,
          errorKind: explicitClosedReason,
          error: endedReasonToMessage(explicitClosedReason),
          exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
          diagnostic,
        };
      }
      // أخطاء الشبكة/المصادقة/الصلاحيات/P0001 غير الصريحة لا تنشئ علامة انتهاء خاطئة
      return {
        session: null,
        isClosed: false,
        errorKind: 'rpc_error',
        error: toSafeRpcUserMessage(diagnostic),
        diagnostic,
      };
    }

    const session = mapRpcSessionResponse(joinData, authUid, qrPayload);
    if (!session) {
      return {
        session: null,
        isClosed: false,
        errorKind: 'invalid_response',
        error: 'استجابة الخادم غير مكتملة عند فتح جلسة الطاولة.',
        diagnostic: { stage: 'mapping', rawMessage: 'Missing required session identifiers' },
      };
    }

    if (isTableAdministrativelyClosed(session)) {
      clearSessionHint(qrPayload, storage);
      return {
        session: null,
        isClosed: true,
        errorKind: 'table_closed',
        error: TABLE_CLOSED_USER_MESSAGE,
      };
    }

    if (isSessionStatusClosed(session)) {
      clearSessionHint(qrPayload, storage);
      const marker = markSessionEnded(qrPayload, authUid, 'session_closed', storage, {
        now: nowFn(),
      });
      return {
        session: null,
        isClosed: false,
        errorKind: 'session_closed',
        error: SESSION_CLOSED_USER_MESSAGE,
        exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
      };
    }

    if (normalizeStatus(session.invoiceStatus) === 'closed') {
      clearSessionHint(qrPayload, storage);
      const marker = markSessionEnded(qrPayload, authUid, 'invoice_closed', storage, {
        now: nowFn(),
      });
      return {
        session: null,
        isClosed: false,
        errorKind: 'invoice_closed',
        error: INVOICE_CLOSED_USER_MESSAGE,
        exitDeadlineAt: marker?.exitDeadlineAt ?? nowFn() + SESSION_EXIT_COUNTDOWN_MS,
      };
    }

    // نجح الانضمام/الإنشاء لجلسة مفتوحة: نمسح أي علامة انتهاء سابقة (فقط عند نجاح الخادم بعد مسح جديد)
    if (isFreshQrScan) {
      clearEndedSessionMarker(qrPayload, authUid, storage);
    }

    saveSessionHint(
      {
        sessionId: session.sessionId,
        qrPayload,
        authUid,
      },
      storage
    );

    return { session, isClosed: false, error: null };
  } catch (err) {
    // أي استثناء اتصال/شبكة/تشغيل لا يُصنف كإغلاق ولا ينشئ علامة انتهاء
    const diagnostic = createDiagnostic('join', err);
    return {
      session: null,
      isClosed: false,
      errorKind: 'network',
      error: toSafeRpcUserMessage(diagnostic),
      diagnostic,
    };
  }
}

export type ActiveSessionClosureOutcome =
  | 'session_closed'
  | 'invoice_closed'
  | 'table_closed'
  | 'open'
  | 'unconfirmed';

/**
 * فحص قراءة فقط لحالة الجلسة النشطة عبر restore_session_customer_v1 عند الحاجة (مثل اختفاء المنيو فجأة).
 * لا يستدعي join_or_create_table_session_v1 مطلقًا ولا يصنف أخطاء الشبكة أو الصلاحيات كإغلاق.
 */
export async function checkActiveSessionClosure(
  sessionId: string,
  qrPayload: string,
  authUid: string,
  deps?: Pick<ConnectSessionDependencies, 'rpc'>
): Promise<ActiveSessionClosureOutcome> {
  if (!sessionId.trim()) return 'unconfirmed';

  const rpcFn =
    deps?.rpc ??
    (async (fn: string, args: Record<string, unknown>) => {
      const client = getSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    });

  try {
    const { data, error } = await rpcFn('restore_session_customer_v1', {
      p_session_id: sessionId,
    });

    if (error) {
      if (isExplicitTableClosedError(error)) return 'table_closed';
      const closedReason = classifyExplicitSessionClosedError(error);
      return closedReason ?? 'unconfirmed';
    }

    if (!data) return 'unconfirmed';

    const restored = mapRpcSessionResponse(data, authUid, qrPayload);
    if (!restored) return 'unconfirmed';
    if (isTableAdministrativelyClosed(restored)) return 'table_closed';
    if (isSessionStatusClosed(restored)) return 'session_closed';

    const invStatus = normalizeStatus(restored.invoiceStatus);
    if (invStatus === 'closed' || invStatus === 'settled' || invStatus === 'paid') {
      return 'invoice_closed';
    }

    const sessionStatus = normalizeStatus(restored.sessionStatus);
    if (!sessionStatus || !EXPLICIT_OPEN_SESSION_STATUSES.has(sessionStatus)) {
      return 'unconfirmed';
    }

    return 'open';
  } catch {
    return 'unconfirmed';
  }
}

/**
 * حفظ السلة المؤقتة محلياً فقط قبل الإرسال (مع مفتاح idempotency الثابت لنفس المحاولة).
 * لا يُستخدم localStorage كمصدر للطلبات أو الفواتير.
 */
function getLiveCartKey(sessionId: string): string {
  return `${LIVE_CART_PREFIX}${sessionId}`;
}

export function loadLocalLiveCart(sessionId: string): LocalLiveCartState {
  try {
    const raw = localStorage.getItem(getLiveCartKey(sessionId));
    if (!raw) return { items: [], pendingIdempotencyKey: null };
    const parsed = JSON.parse(raw) as Partial<LocalLiveCartState>;
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    const key =
      typeof parsed.pendingIdempotencyKey === 'string' &&
      isValidUUID(parsed.pendingIdempotencyKey)
        ? parsed.pendingIdempotencyKey
        : null;
    return { items, pendingIdempotencyKey: key };
  } catch {
    return { items: [], pendingIdempotencyKey: null };
  }
}

export function saveLocalLiveCart(
  sessionId: string,
  state: LocalLiveCartState
): boolean {
  try {
    localStorage.setItem(getLiveCartKey(sessionId), JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

export function clearLocalLiveCart(sessionId: string): void {
  try {
    localStorage.removeItem(getLiveCartKey(sessionId));
  } catch {
    // تجاهل
  }
}
