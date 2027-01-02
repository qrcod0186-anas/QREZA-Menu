import { getSupabaseClient } from '../lib/supabase';
import type { CartItem } from '../types/menu';
import type {
  CustomerNotification,
  CustomerOrderDisplayStatus,
  RpcActionResult,
  RpcErrorMetadata,
  SharedInvoiceData,
  SharedInvoiceItem,
  SubmitOrderItemPayload,
  SubmitOrderResult,
} from '../types/supabase';
import { isValidUUID } from '../utils/uuid';
import {
  classifySubscriptionBlockedError,
  RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE,
} from './subscriptionService';

export const CUSTOMER_STATUS_LABEL: Record<CustomerOrderDisplayStatus, string> = {
  sent: 'تم إرسال الطلب',
  accepted: 'تم قبول الطلب',
};

export const REJECTED_ITEM_CUSTOMER_MESSAGE = 'عذرًا، الصنف غير متوفر';

/**
 * خطأ RPC يحافظ على code/message/details/hint الأصلية لتمكين التمييز الصريح
 * بين إغلاق الجلسة/الفاتورة وأخطاء الشبكة أو المصادقة أو الصلاحيات.
 */
export class RpcCallError extends Error {
  readonly rpcError: RpcErrorMetadata;

  constructor(message: string, rpcError: RpcErrorMetadata) {
    super(message);
    this.name = 'RpcCallError';
    this.rpcError = rpcError;
  }
}

export function extractRpcErrorFromUnknown(err: unknown): RpcErrorMetadata | null {
  if (err instanceof RpcCallError) {
    return err.rpcError;
  }
  if (err && typeof err === 'object' && 'rpcError' in err) {
    const candidate = (err as { rpcError?: unknown }).rpcError;
    if (candidate && typeof candidate === 'object') {
      return candidate as RpcErrorMetadata;
    }
  }
  return null;
}

function toRpcErrorMetadata(error: RpcErrorMetadata): RpcErrorMetadata {
  return {
    code: error.code,
    message: error.message,
    details: error.details,
    hint: error.hint,
  };
}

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
    const v = obj[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

function readNumber(obj: Record<string, unknown>, keys: string[], fallback = 0): number {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * تحويل حالة الصنف القادمة من الخادم إلى حالتين فقط للعميل:
 * - sent: «تم إرسال الطلب»
 * - accepted: «تم قبول الطلب»
 */
export function mapCustomerOrderDisplayStatus(
  rawStatus: string
): CustomerOrderDisplayStatus {
  const s = rawStatus.trim().toLowerCase();
  if (
    s === 'approved' ||
    s === 'accepted' ||
    s === 'confirmed' ||
    s === 'preparing' ||
    s === 'in_progress' ||
    s === 'ready' ||
    s === 'served' ||
    s === 'completed'
  ) {
    return 'accepted';
  }
  return 'sent';
}

export function isRejectedServerStatus(rawStatus: string): boolean {
  const s = rawStatus.trim().toLowerCase();
  return (
    s === 'rejected' ||
    s === 'unavailable' ||
    s === 'cancelled' ||
    s === 'canceled' ||
    s === 'declined'
  );
}

/**
 * بناء حمولة أصناف الطلب لإرسالها إلى RPC submit_customer_order_batch_v1.
 * صارم: لا يُرسل أي سعر أو إجمالي أو خصم من جهة العميل.
 */
export function buildSubmitOrderItemsPayload(
  cart: CartItem[]
): SubmitOrderItemPayload[] {
  return cart.map((entry) => {
    const modifierOptionIds = (entry.modifiers ?? [])
      .map((m) => (typeof m.id === 'string' ? m.id.trim() : ''))
      .filter((id) => id.length > 0);

    return {
      menu_item_id: entry.itemId,
      size_id: entry.sizeId ? entry.sizeId : null,
      modifier_option_ids: Array.from(new Set(modifierOptionIds)),
      quantity: Math.max(1, Math.floor(Number(entry.qty) || 1)),
      note: entry.note.trim() ? entry.note.trim().slice(0, 500) : null,
    };
  });
}

function mapInvoiceItem(
  raw: Record<string, unknown>,
  fallbackStatus: 'pending' | 'approved' | 'rejected'
): SharedInvoiceItem {
  const status = readString(raw, ['status', 'item_status', 'approval_status']) || fallbackStatus;
  const quantity = Math.max(1, readNumber(raw, ['quantity', 'qty'], 1));
  const unitPrice = readNumber(
    raw,
    ['unit_price', 'final_unit_price', 'price', 'item_price'],
    0
  );
  const lineTotalRaw = readNumber(
    raw,
    ['line_total', 'total_price', 'total', 'subtotal'],
    unitPrice * quantity
  );

  const modifiersRaw = raw.modifiers ?? raw.modifier_options ?? raw.selected_modifiers ?? raw.addons;
  const modifiers: string[] = [];
  if (Array.isArray(modifiersRaw)) {
    for (const m of modifiersRaw) {
      if (typeof m === 'string' && m.trim()) {
        modifiers.push(m.trim());
      } else if (m && typeof m === 'object') {
        const name = readString(m as Record<string, unknown>, [
          'name_ar',
          'name',
          'option_name',
          'label',
        ]);
        if (name) modifiers.push(name);
      }
    }
  }

  return {
    id:
      readString(raw, ['order_item_id', 'item_id', 'id']) ||
      `${readString(raw, ['menu_item_id'])}_${Math.random().toString(36).slice(2, 8)}`,
    batchId: readString(raw, ['batch_id', 'order_batch_id']) || undefined,
    menuItemId: readString(raw, ['menu_item_id']),
    name: readString(raw, ['name_ar', 'item_name', 'name', 'title']) || 'صنف',
    sizeName:
      readString(raw, ['size_name', 'size_label', 'size']) || null,
    modifiers,
    quantity,
    unitPrice: roundMoney(unitPrice),
    lineTotal: roundMoney(lineTotalRaw),
    note: readString(raw, ['note', 'notes', 'customer_note']) || null,
    status,
    displayStatus: mapCustomerOrderDisplayStatus(status),
    isMine:
      typeof raw.is_mine === 'boolean'
        ? raw.is_mine
        : typeof raw.is_owner === 'boolean'
          ? raw.is_owner
          : undefined,
    createdAt: readString(raw, ['created_at', 'sent_at']) || undefined,
    rejectionReason: readString(raw, ['rejection_reason', 'unavailable_reason', 'reason']) || null,
  };
}

/**
 * تحويل استجابة get_shared_invoice_v1 إلى بنية الفاتورة المشتركة للعميل.
 * - يستبعد الأصناف المرفوضة/غير المتوفرة من الأصناف النشطة والإجماليات.
 * - الإجمالي الشامل = المعتمد + المعلق (اعتماداً على قيم الخادم فقط).
 */
export function mapSharedInvoiceResponse(
  rawData: unknown,
  fallbackSessionId: string
): SharedInvoiceData {
  const root = asObject(rawData) ?? {};
  const invoiceObj = asObject(root.invoice) ?? root;
  const totalsObj = asObject(root.totals) ?? asObject(invoiceObj.totals) ?? root;

  const approvedItems: SharedInvoiceItem[] = [];
  const pendingItems: SharedInvoiceItem[] = [];

  const rawApproved = root.approved_items ?? invoiceObj.approved_items;
  const rawPending = root.pending_items ?? invoiceObj.pending_items;
  const rawAllItems = root.items ?? invoiceObj.items ?? root.order_items;

  if (Array.isArray(rawApproved)) {
    for (const entry of rawApproved) {
      if (!entry || typeof entry !== 'object') continue;
      const mapped = mapInvoiceItem(entry as Record<string, unknown>, 'approved');
      if (isRejectedServerStatus(mapped.status)) continue;
      approvedItems.push({ ...mapped, displayStatus: 'accepted' });
    }
  }

  if (Array.isArray(rawPending)) {
    for (const entry of rawPending) {
      if (!entry || typeof entry !== 'object') continue;
      const mapped = mapInvoiceItem(entry as Record<string, unknown>, 'pending');
      if (isRejectedServerStatus(mapped.status)) continue;
      pendingItems.push({ ...mapped, displayStatus: 'sent' });
    }
  }

  if (
    !Array.isArray(rawApproved) &&
    !Array.isArray(rawPending) &&
    Array.isArray(rawAllItems)
  ) {
    for (const entry of rawAllItems) {
      if (!entry || typeof entry !== 'object') continue;
      const mapped = mapInvoiceItem(entry as Record<string, unknown>, 'pending');
      if (isRejectedServerStatus(mapped.status)) continue;
      if (mapped.displayStatus === 'accepted') {
        approvedItems.push(mapped);
      } else {
        pendingItems.push(mapped);
      }
    }
  }

  const computedApprovedSum = roundMoney(
    approvedItems.reduce((sum, item) => sum + item.lineTotal, 0)
  );
  const computedPendingSum = roundMoney(
    pendingItems.reduce((sum, item) => sum + item.lineTotal, 0)
  );

  const hasApprovedTotal =
    totalsObj.approved_total !== undefined || root.approved_total !== undefined;
  const hasPendingTotal =
    totalsObj.pending_total !== undefined || root.pending_total !== undefined;

  const approvedTotal = hasApprovedTotal
    ? roundMoney(readNumber(totalsObj, ['approved_total'], computedApprovedSum))
    : computedApprovedSum;
  const pendingTotal = hasPendingTotal
    ? roundMoney(readNumber(totalsObj, ['pending_total'], computedPendingSum))
    : computedPendingSum;

  const serverGrand = readNumber(
    totalsObj,
    ['grand_total', 'combined_total', 'total_due'],
    NaN
  );
  // الإجمالي الشامل يجب أن يعكس المعتمد + المعلق فقط دون حساب ضريبة أو خدمة محلية
  const grandTotal =
    Number.isFinite(serverGrand) && serverGrand >= 0
      ? roundMoney(serverGrand)
      : roundMoney(approvedTotal + pendingTotal);

  const status = (
    readString(invoiceObj, ['invoice_status', 'status']) ||
    readString(root, ['invoice_status', 'status']) ||
    'open'
  ).toLowerCase();

  const billRequested =
    Boolean(invoiceObj.bill_requested ?? root.bill_requested) ||
    status === 'bill_requested';

  return {
    invoiceId:
      readString(invoiceObj, ['invoice_id', 'id']) ||
      readString(root, ['invoice_id']),
    sessionId:
      readString(root, ['session_id']) ||
      readString(invoiceObj, ['session_id']) ||
      fallbackSessionId,
    status,
    billRequested,
    approvedItems,
    pendingItems,
    approvedTotal,
    pendingTotal,
    grandTotal,
    currency:
      readString(invoiceObj, ['currency', 'currency_label']) ||
      readString(root, ['currency']) ||
      'ج.م',
  };
}

/**
 * تحويل إشعارات العميل الخاصة القادمة من get_customer_notifications_v1
 * مع فرض النص المعتمد «عذرًا، الصنف غير متوفر» عند رفض صنف.
 */
export function mapCustomerNotificationsResponse(
  rawData: unknown
): CustomerNotification[] {
  let rows: unknown[] = [];
  if (Array.isArray(rawData)) {
    rows = rawData;
  } else if (rawData && typeof rawData === 'object') {
    const obj = rawData as Record<string, unknown>;
    if (Array.isArray(obj.notifications)) rows = obj.notifications;
    else if (Array.isArray(obj.items)) rows = obj.items;
    else if (Array.isArray(obj.data)) rows = obj.data;
  }

  return rows
    .filter((r): r is Record<string, unknown> => Boolean(r && typeof r === 'object'))
    .map((row) => {
      const type = readString(row, ['type', 'event_type', 'kind']).toLowerCase();
      const rawMessage = readString(row, ['message', 'body', 'content', 'text']);
      const itemName =
        readString(row, ['item_name', 'menu_item_name', 'product_name']) || null;
      const isRejectedItem =
        type.includes('reject') ||
        type.includes('unavailable') ||
        type.includes('decline') ||
        rawMessage.includes('غير متوفر') ||
        rawMessage.toLowerCase().includes('rejected') ||
        rawMessage.toLowerCase().includes('unavailable');

      const message = isRejectedItem
        ? itemName
          ? `${REJECTED_ITEM_CUSTOMER_MESSAGE}: ${itemName}`
          : REJECTED_ITEM_CUSTOMER_MESSAGE
        : rawMessage || 'تحديث جديد على طلبك';

      const isRead =
        row.is_read === true ||
        row.read === true ||
        (typeof row.read_at === 'string' && row.read_at.trim() !== '');

      return {
        id: readString(row, ['id', 'notification_id']),
        type: type || 'info',
        title:
          readString(row, ['title']) ||
          (isRejectedItem ? REJECTED_ITEM_CUSTOMER_MESSAGE : 'إشعار'),
        message,
        itemName,
        isRejectedItem,
        isRead,
        createdAt: readString(row, ['created_at', 'sent_at']),
      };
    })
    .filter((n) => Boolean(n.id));
}

function extractCooldownSeconds(message: string): number | undefined {
  const match = /(\d+)\s*(?:s|sec|second|ثانية|ثوان)/i.exec(message);
  if (!match) return undefined;
  const num = Number(match[1]);
  return Number.isFinite(num) && num > 0 ? num : undefined;
}

export async function submitOrderBatch(
  sessionId: string,
  idempotencyKey: string,
  cart: CartItem[],
  rpcOverride?: RpcCaller
): Promise<SubmitOrderResult> {
  if (!sessionId.trim()) {
    return { success: false, error: 'جلسة الطاولة غير نشطة.' };
  }
  if (!isValidUUID(idempotencyKey)) {
    return { success: false, error: 'مفتاح منع التكرار غير صالح.' };
  }
  if (cart.length === 0) {
    return { success: false, error: 'لا يمكن إرسال طلب فارغ.' };
  }

  const rpcFn: RpcCaller =
    rpcOverride ??
    (async (fn, args) => {
      const client = getSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    });
  const payloadItems = buildSubmitOrderItemsPayload(cart);

  const { data, error } = await rpcFn('submit_customer_order_batch_v1', {
    p_session_id: sessionId,
    p_idempotency_key: idempotencyKey,
    p_items: payloadItems,
  });

  if (error) {
    const metadata = toRpcErrorMetadata(error);
    const subscriptionState = classifySubscriptionBlockedError(metadata);
    if (subscriptionState) {
      return {
        success: false,
        blockedBySubscription: true,
        subscriptionState,
        error: RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE,
        rpcError: metadata,
      };
    }
    return {
      success: false,
      error: String(error.message || 'تعذر إرسال الطلب إلى الخادم. حاول مجدداً.'),
      rpcError: metadata,
    };
  }

  const obj = asObject(data) ?? {};
  const batchId = readString(obj, ['batch_id', 'order_batch_id', 'id']) || undefined;
  const invoiceId = readString(obj, ['invoice_id']) || undefined;
  const status = readString(obj, ['status']) || 'sent';
  const duplicate = Boolean(obj.duplicate ?? obj.is_duplicate ?? obj.replayed);

  return {
    success: true,
    batchId,
    invoiceId,
    status,
    duplicate,
  };
}

const CLOSED_INVOICE_RPC_STATUSES = new Set(['closed', 'settled', 'paid']);
const CLOSED_SESSION_RPC_STATUSES = new Set(['closed', 'ended', 'expired', 'revoked']);
const OPEN_INVOICE_RPC_STATUSES = new Set(['open', 'active', 'bill_requested']);

export interface SharedInvoiceCheckResult {
  invoice: SharedInvoiceData | null;
  closureReason: 'invoice_closed' | 'session_closed' | 'table_closed' | null;
  confirmedOpen: boolean;
}

/**
 * تصنيف حالة الفاتورة/الجلسة القادمة من get_shared_invoice_v1 دون افتراض أن الاستجابة الفارغة أو null مفتوحة.
 */
export function classifySharedInvoiceClosure(rawData: unknown): {
  closureReason: 'invoice_closed' | 'session_closed' | 'table_closed' | null;
  confirmedOpen: boolean;
} {
  const root = asObject(rawData);
  if (!root) {
    return { closureReason: null, confirmedOpen: false };
  }
  const invoiceObj = asObject(root.invoice) ?? root;
  const sessionObj = asObject(root.session);

  const tableServiceStatus = (
    readString(root, ['table_service_status', 'service_status']) ||
    readString(invoiceObj, ['table_service_status', 'service_status'])
  ).toLowerCase();
  if (tableServiceStatus === 'closed') {
    return { closureReason: 'table_closed', confirmedOpen: false };
  }

  const sessionStatus = (
    readString(root, ['session_status']) ||
    readString(invoiceObj, ['session_status']) ||
    (sessionObj ? readString(sessionObj, ['session_status', 'status']) : '')
  ).toLowerCase();
  if (CLOSED_SESSION_RPC_STATUSES.has(sessionStatus)) {
    return { closureReason: 'session_closed', confirmedOpen: false };
  }

  const explicitInvoiceStatus = (
    readString(invoiceObj, ['invoice_status', 'status']) ||
    readString(root, ['invoice_status', 'status'])
  ).toLowerCase();
  if (CLOSED_INVOICE_RPC_STATUSES.has(explicitInvoiceStatus)) {
    return { closureReason: 'invoice_closed', confirmedOpen: false };
  }
  if (OPEN_INVOICE_RPC_STATUSES.has(explicitInvoiceStatus)) {
    return { closureReason: null, confirmedOpen: true };
  }

  // وجود invoice_id وحده دون حالة صريحة لا يكفي لتأكيد أن الفاتورة مفتوحة
  return { closureReason: null, confirmedOpen: false };
}

type RpcCaller = (
  fn: string,
  args: Record<string, unknown>
) => Promise<{ data: unknown; error: RpcErrorMetadata | null }>;

export async function fetchSharedInvoiceResult(
  sessionId: string,
  rpcOverride?: RpcCaller
): Promise<SharedInvoiceCheckResult> {
  const rpcFn: RpcCaller =
    rpcOverride ??
    (async (fn, args) => {
      const client = getSupabaseClient();
      const { data, error } = await client.rpc(fn, args);
      return { data, error };
    });
  const { data, error } = await rpcFn('get_shared_invoice_v1', {
    p_session_id: sessionId,
  });

  if (error) {
    throw new RpcCallError(
      String(error.message || 'تعذر جلب الفاتورة المشتركة من الخادم.'),
      toRpcErrorMetadata(error)
    );
  }

  const classification = classifySharedInvoiceClosure(data);
  if (classification.closureReason || !classification.confirmedOpen) {
    return {
      invoice: null,
      closureReason: classification.closureReason,
      confirmedOpen: false,
    };
  }

  return {
    invoice: mapSharedInvoiceResponse(data, sessionId),
    closureReason: null,
    confirmedOpen: true,
  };
}

/**
 * جلب بيانات الفاتورة المشتركة عند وجود تأكيد صريح لحالة مفتوحة فقط.
 * يُرجع null عند أي استجابة فارغة أو ناقصة أو غير مؤكدة دون اختلاق حالة open.
 */
export async function fetchSharedInvoice(
  sessionId: string,
  rpcOverride?: RpcCaller
): Promise<SharedInvoiceData | null> {
  const result = await fetchSharedInvoiceResult(sessionId, rpcOverride);
  return result.confirmedOpen ? result.invoice : null;
}

export async function requestTableBill(
  sessionId: string
): Promise<RpcActionResult> {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc('request_table_bill_v1', {
    p_session_id: sessionId,
  });

  if (error) {
    return {
      success: false,
      error: error.message || 'تعذر إرسال طلب الفاتورة حالياً.',
      rpcError: toRpcErrorMetadata(error),
    };
  }

  const obj = asObject(data);
  return {
    success: true,
    message: obj ? readString(obj, ['message']) || undefined : undefined,
  };
}

export async function callWaiter(
  sessionId: string,
  reason: string,
  note: string
): Promise<RpcActionResult> {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc('call_waiter_v1', {
    p_session_id: sessionId,
    p_reason: reason.trim(),
    p_note: note.trim() ? note.trim().slice(0, 500) : null,
  });

  if (error) {
    const msg = error.message || 'تعذر إرسال استدعاء النادل حالياً.';
    return {
      success: false,
      error: msg,
      cooldownSeconds: extractCooldownSeconds(msg),
      rpcError: toRpcErrorMetadata(error),
    };
  }

  const obj = asObject(data);
  return {
    success: true,
    message: obj ? readString(obj, ['message']) || undefined : undefined,
    cooldownSeconds: obj
      ? readNumber(obj, ['cooldown_seconds', 'retry_after_seconds'], 0) || undefined
      : undefined,
  };
}

export async function fetchCustomerNotifications(
  sessionId: string
): Promise<CustomerNotification[]> {
  const client = getSupabaseClient();
  const { data, error } = await client.rpc('get_customer_notifications_v1', {
    p_session_id: sessionId,
  });

  if (error) {
    throw new RpcCallError(
      error.message || 'تعذر جلب الإشعارات.',
      toRpcErrorMetadata(error)
    );
  }

  return mapCustomerNotificationsResponse(data);
}

export async function markCustomerNotificationRead(
  notificationId: string
): Promise<RpcActionResult> {
  const client = getSupabaseClient();
  const { error } = await client.rpc('mark_customer_notification_read_v1', {
    p_notification_id: notificationId,
  });

  if (error) {
    return {
      success: false,
      error: error.message || 'تعذر تحديث حالة الإشعار.',
      rpcError: toRpcErrorMetadata(error),
    };
  }

  return { success: true };
}
