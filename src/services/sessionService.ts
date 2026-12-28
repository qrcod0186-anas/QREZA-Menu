import { ensureAnonymousAuth, getSupabaseClient, syncRealtimeAuth } from '../lib/supabase';
import type { CartItem } from '../types/menu';
import type { LiveTableSession } from '../types/supabase';
import { isValidUUID } from '../utils/uuid';

const SESSION_HINT_PREFIX = 'qreza_menu_session_hint_';
const LIVE_CART_PREFIX = 'qreza_menu_live_cart_';

interface SessionHint {
  sessionId: string;
  qrPayload: string;
  authUid: string;
}

export interface LocalLiveCartState {
  items: CartItem[];
  pendingIdempotencyKey: string | null;
}

export interface ConnectSessionResult {
  session: LiveTableSession | null;
  error: string | null;
  isClosed: boolean;
}

function asObject(value: unknown): Record<string, unknown> | null {
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  if (Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null) {
    return value[0] as Record<string, unknown>;
  }
  return null;
}

function readString(obj: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const val = obj[k];
    if (typeof val === 'string' && val.trim()) return val.trim();
    if (typeof val === 'number') return String(val);
  }
  return '';
}

function isTableClosedMessage(msg: string): boolean {
  const lower = msg.toLowerCase();
  return (
    lower.includes('closed') ||
    lower.includes('مغلق') ||
    lower.includes('مقفول') ||
    lower.includes('ended') ||
    lower.includes('archived') ||
    lower.includes('inactive') ||
    lower.includes('disabled')
  );
}

function mapRpcSessionResponse(
  rawData: unknown,
  authUid: string,
  qrPayload: string
): LiveTableSession | null {
  const row = asObject(rawData);
  if (!row) return null;

  const sessionObj = asObject(row.session) ?? row;
  const restaurantObj = asObject(row.restaurant);
  const tableObj = asObject(row.table);
  const invoiceObj = asObject(row.invoice);

  const sessionId =
    readString(sessionObj, ['session_id', 'id']) ||
    readString(row, ['session_id']);
  const invoiceId =
    readString(row, ['invoice_id']) ||
    (invoiceObj ? readString(invoiceObj, ['invoice_id', 'id']) : '') ||
    readString(sessionObj, ['invoice_id']);
  const customerId =
    readString(row, ['customer_id', 'session_customer_id']) ||
    readString(sessionObj, ['customer_id']) ||
    authUid;
  const restaurantId =
    readString(row, ['restaurant_id']) ||
    (restaurantObj ? readString(restaurantObj, ['restaurant_id', 'id']) : '') ||
    readString(sessionObj, ['restaurant_id']);
  const tableId =
    readString(row, ['table_id']) ||
    (tableObj ? readString(tableObj, ['table_id', 'id']) : '') ||
    readString(sessionObj, ['table_id']);

  if (!sessionId || !restaurantId || !tableId) {
    return null;
  }

  const tableNumber =
    readString(row, ['table_number']) ||
    (tableObj ? readString(tableObj, ['table_number', 'number']) : '') ||
    readString(sessionObj, ['table_number']);
  const tableName =
    readString(row, ['table_name', 'label']) ||
    (tableObj ? readString(tableObj, ['name', 'label', 'table_name']) : '') ||
    (tableNumber ? `طاولة رقم ${tableNumber}` : 'طاولة');

  const status =
    readString(row, ['session_status', 'status']) ||
    readString(sessionObj, ['status']) ||
    'open';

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
    (restaurantObj ? readString(restaurantObj, ['banner_url', 'cover_url', 'logo_url']) : '') ||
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
    status,
    restaurantName,
    restaurantDesc,
    bannerUrl,
    workingHours,
    isOpen: rawIsOpen,
  };
}

function getSessionHintKey(qrPayload: string): string {
  return `${SESSION_HINT_PREFIX}${encodeURIComponent(qrPayload)}`;
}

function saveSessionHint(hint: SessionHint): void {
  try {
    localStorage.setItem(getSessionHintKey(hint.qrPayload), JSON.stringify(hint));
  } catch {
    // التخزين المحلي هنا تلميح اختياري فقط وليس مصدر الحقيقة
  }
}

function loadSessionHint(qrPayload: string): SessionHint | null {
  try {
    const raw = localStorage.getItem(getSessionHintKey(qrPayload));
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

export function clearSessionHint(qrPayload: string): void {
  try {
    localStorage.removeItem(getSessionHintKey(qrPayload));
  } catch {
    // تجاهل
  }
}

/**
 * استعادة جلسة عميل موجودة أو الانضمام / إنشاء جلسة للطاولة عبر QR.
 * - لا ينشئ أي جلسة محلية بديلة عند فشل الاتصال.
 * - إذا كانت الطاولة مغلقة إدارياً يعيد isClosed=true مع رسالة «الطاولة مغلقة حاليًا».
 */
export async function connectTableSession(
  qrPayload: string,
  options?: { forceJoin?: boolean }
): Promise<ConnectSessionResult> {
  try {
    const auth = await ensureAnonymousAuth();
    await syncRealtimeAuth();
    const client = getSupabaseClient();

    // عند إعادة فتح الصفحة لنفس الهوية والـ QR نحاول استعادة الجلسة الحالية أولاً
    if (!options?.forceJoin) {
      const hint = loadSessionHint(qrPayload);
      if (hint && hint.authUid === auth.authUid) {
        const { data: restoreData, error: restoreError } = await client.rpc(
          'restore_session_customer_v1',
          {
            p_session_id: hint.sessionId,
          }
        );

        if (!restoreError && restoreData) {
          const restored = mapRpcSessionResponse(
            restoreData,
            auth.authUid,
            qrPayload
          );
          if (restored) {
            if (restored.status === 'closed') {
              clearSessionHint(qrPayload);
              return {
                session: null,
                isClosed: true,
                error: 'الطاولة مغلقة حاليًا',
              };
            }
            return { session: restored, isClosed: false, error: null };
          }
        }
      }
    }

    const { data: joinData, error: joinError } = await client.rpc(
      'join_or_create_table_session_v1',
      {
        p_qr_payload: qrPayload,
      }
    );

    if (joinError) {
      const msg = joinError.message || '';
      if (isTableClosedMessage(msg)) {
        clearSessionHint(qrPayload);
        return {
          session: null,
          isClosed: true,
          error: 'الطاولة مغلقة حاليًا',
        };
      }
      return {
        session: null,
        isClosed: false,
        error: msg || 'تعذر الاتصال بالخادم للانضمام إلى الطاولة.',
      };
    }

    const session = mapRpcSessionResponse(joinData, auth.authUid, qrPayload);
    if (!session) {
      return {
        session: null,
        isClosed: false,
        error: 'استجابة الخادم غير مكتملة عند فتح جلسة الطاولة.',
      };
    }

    if (session.status === 'closed') {
      clearSessionHint(qrPayload);
      return {
        session: null,
        isClosed: true,
        error: 'الطاولة مغلقة حاليًا',
      };
    }

    saveSessionHint({
      sessionId: session.sessionId,
      qrPayload,
      authUid: auth.authUid,
    });

    return { session, isClosed: false, error: null };
  } catch (err) {
    const message =
      err instanceof Error
        ? err.message
        : 'تعذر الاتصال بقاعدة البيانات حالياً.';
    return {
      session: null,
      isClosed: isTableClosedMessage(message),
      error: isTableClosedMessage(message) ? 'الطاولة مغلقة حاليًا' : message,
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
