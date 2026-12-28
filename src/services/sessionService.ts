import { ensureAnonymousAuth, getSupabaseClient, syncRealtimeAuth } from '../lib/supabase';
import type { CartItem } from '../types/menu';
import type { LiveTableSession } from '../types/supabase';
import { isValidUUID } from '../utils/uuid';

const SESSION_HINT_PREFIX = 'qreza_menu_session_hint_';
const LIVE_CART_PREFIX = 'qreza_menu_live_cart_';

export const TABLE_CLOSED_USER_MESSAGE = 'الطاولة مغلقة حاليًا';
export const SESSION_CLOSED_USER_MESSAGE =
  'انتهت جلسة الطاولة الحالية. يمكنك إعادة المحاولة لفتح جلسة جديدة.';

interface SessionHint {
  sessionId: string;
  qrPayload: string;
  authUid: string;
}

export interface LocalLiveCartState {
  items: CartItem[];
  pendingIdempotencyKey: string | null;
}

export type SessionErrorKind =
  | 'table_closed'
  | 'session_closed'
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

export function isTableAdministrativelyClosed(
  session: Pick<LiveTableSession, 'tableServiceStatus'> | null | undefined
): boolean {
  return normalizeStatus(session?.tableServiceStatus) === 'closed';
}

export function isSessionStatusClosed(
  session: Pick<LiveTableSession, 'sessionStatus'> | null | undefined
): boolean {
  return normalizeStatus(session?.sessionStatus) === 'closed';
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
    'open';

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
    status: sessionStatus,
    tableServiceStatus,
    sessionStatus,
    invoiceStatus,
    restaurantName,
    restaurantDesc,
    bannerUrl,
    workingHours,
    isOpen: rawIsOpen,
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

/**
 * استعادة جلسة عميل موجودة أو الانضمام / إنشاء جلسة للطاولة عبر QR.
 * - لا ينشئ أي جلسة محلية بديلة عند فشل الاتصال أو المصادقة أو RPC.
 * - لا يُعيد isClosed=true إلا عند دليل صريح من الخادم على إغلاق الطاولة إداريًا.
 * - عند وجود جلسة قديمة مغلقة في restore_session_customer_v1، يمسح التلميح المحلي
 *   ويستكمل نحو join_or_create_table_session_v1 للتحقق من حالة الطاولة الحالية.
 */
export async function connectTableSession(
  qrPayload: string,
  options?: { forceJoin?: boolean; deps?: ConnectSessionDependencies }
): Promise<ConnectSessionResult> {
  const deps = options?.deps ?? getDefaultDependencies();
  const storage = deps.storage ?? getDefaultStorage();

  // 1) المصادقة المجهولة — أي خطأ هنا يُصنف auth وليس table_closed أبدًا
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

  // 2) مزامنة جلسة Realtime — لا تُعد أبدًا إغلاقًا للطاولة
  try {
    await deps.syncRealtime();
  } catch (err) {
    const diagnostic = createDiagnostic('realtime', err);
    if (typeof console !== 'undefined' && console.warn) {
      console.warn('[QREZA Menu] Realtime auth sync warning:', diagnostic.rawMessage ?? diagnostic.code ?? 'unknown');
    }
  }

  // 3) محاولة استعادة جلسة سابقة لنفس الهوية والـ QR إن وُجد تلميح محلي
  if (!options?.forceJoin) {
    const hint = loadSessionHint(qrPayload, storage);
    if (hint && hint.authUid === authUid) {
      try {
        const { data: restoreData, error: restoreError } = await deps.rpc(
          'restore_session_customer_v1',
          {
            p_session_id: hint.sessionId,
          }
        );

        if (restoreError) {
          // تعذرت استعادة التلميح القديم — نمسحه ونستكمل نحو join للتحقق من الحالة الحالية للطاولة
          clearSessionHint(qrPayload, storage);
        } else if (restoreData) {
          const restored = mapRpcSessionResponse(restoreData, authUid, qrPayload);
          if (!restored) {
            clearSessionHint(qrPayload, storage);
          } else if (isTableAdministrativelyClosed(restored)) {
            // الطاولة نفسها مغلقة إداريًا بشكل صريح من الخادم
            clearSessionHint(qrPayload, storage);
            return {
              session: null,
              isClosed: true,
              errorKind: 'table_closed',
              error: TABLE_CLOSED_USER_MESSAGE,
            };
          } else if (
            isSessionStatusClosed(restored) ||
            normalizeStatus(restored.invoiceStatus) === 'closed'
          ) {
            // جلسة/فاتورة قديمة مغلقة فقط: نمسح التلميح ونتابع لـ join لمعرفة حالة الطاولة الحالية
            clearSessionHint(qrPayload, storage);
          } else {
            return { session: restored, isClosed: false, error: null };
          }
        } else {
          clearSessionHint(qrPayload, storage);
        }
      } catch {
        // فشل استعادة التلميح لا يمنع التحقق عبر join_or_create_table_session_v1
        clearSessionHint(qrPayload, storage);
      }
    }
  }

  // 4) الانضمام إلى جلسة مفتوحة أو إنشاء جلسة جديدة عبر RPC الخادم المعتمدة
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
      return {
        session: null,
        isClosed: false,
        errorKind: 'session_closed',
        error: SESSION_CLOSED_USER_MESSAGE,
      };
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
    // أي استثناء اتصال/شبكة/تشغيل هنا لا يُصنف كإغلاق للطاولة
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
