import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient, syncRealtimeAuth } from '../lib/supabase';

export type RealtimeCloseReason = 'table_closed' | 'session_closed' | 'invoice_closed';

export interface RealtimeSessionUpdatePayload {
  isClosed?: boolean;
  closeReason?: RealtimeCloseReason;
}

export interface RealtimeSubscriptionsParams {
  sessionId: string;
  restaurantId: string;
  authUid: string;
  onSessionUpdate: (payload: RealtimeSessionUpdatePayload) => void;
  onMenuUpdate: () => void;
  onCustomerUpdate: () => void;
}

function normalizeStr(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

const EXPLICIT_TABLE_CLOSED_EVENTS = new Set([
  'table_closed',
  'table.closed',
  'table_service_closed',
]);

const EXPLICIT_SESSION_CLOSED_EVENTS = new Set([
  'session_closed',
  'session.closed',
  'table_session_closed',
  'session_ended',
  'session.ended',
]);

const EXPLICIT_INVOICE_CLOSED_EVENTS = new Set([
  'invoice_closed',
  'invoice.closed',
  'invoice_settled',
  'invoice.settled',
  'invoice_paid',
  'invoice.paid',
]);

const CLOSED_SESSION_STATUSES = new Set(['closed', 'ended', 'expired', 'revoked']);
const CLOSED_INVOICE_STATUSES = new Set(['closed', 'settled', 'paid']);

/**
 * تمييز سبب إغلاق Realtime بشكل صريح دون الاعتماد على وجود كلمة "close" في اسم الحدث.
 * يُرجع null لأي حدث تحديث عادي أو انقطاع اتصال أو حالة غير صريحة.
 */
export function classifyRealtimeSessionEvent(raw: unknown): RealtimeCloseReason | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const topEvent = normalizeStr(obj.event);
  if (topEvent === 'system') return null;

  const nested = asRecord(obj.payload) ?? obj;
  const eventCandidates = [
    topEvent,
    normalizeStr(nested.event),
    normalizeStr(nested.type),
    normalizeStr(nested.action),
    normalizeStr(nested.event_type),
  ].filter(Boolean);

  const record =
    asRecord(nested.new) ??
    asRecord(nested.record) ??
    asRecord(nested.data);
  const tableObj = asRecord(nested.table) ?? asRecord(record?.table);
  const sessionObj = asRecord(nested.session) ?? asRecord(record?.session);
  const invoiceObj = asRecord(nested.invoice) ?? asRecord(record?.invoice);

  const entity =
    normalizeStr(nested.entity) ||
    normalizeStr(nested.resource) ||
    normalizeStr(nested.table_name) ||
    (typeof nested.table === 'string' ? normalizeStr(nested.table) : '');

  const tableServiceStatus =
    normalizeStr(nested.table_service_status) ||
    normalizeStr(nested.service_status) ||
    normalizeStr(tableObj?.service_status) ||
    normalizeStr(tableObj?.table_service_status) ||
    normalizeStr(record?.service_status) ||
    normalizeStr(record?.table_service_status);

  if (
    eventCandidates.some((ev) => EXPLICIT_TABLE_CLOSED_EVENTS.has(ev)) ||
    tableServiceStatus === 'closed' ||
    ((entity === 'table' || entity === 'restaurant_tables') &&
      normalizeStr(nested.status) === 'closed')
  ) {
    return 'table_closed';
  }

  const sessionStatus =
    normalizeStr(nested.session_status) ||
    normalizeStr(sessionObj?.session_status) ||
    normalizeStr(sessionObj?.status) ||
    normalizeStr(record?.session_status);

  if (
    eventCandidates.some((ev) => EXPLICIT_SESSION_CLOSED_EVENTS.has(ev)) ||
    CLOSED_SESSION_STATUSES.has(sessionStatus) ||
    ((entity === 'session' || entity === 'table_session' || entity === 'table_sessions') &&
      CLOSED_SESSION_STATUSES.has(normalizeStr(nested.status) || normalizeStr(record?.status)))
  ) {
    return 'session_closed';
  }

  const invoiceStatus =
    normalizeStr(nested.invoice_status) ||
    normalizeStr(invoiceObj?.invoice_status) ||
    normalizeStr(invoiceObj?.status) ||
    normalizeStr(record?.invoice_status);

  if (
    eventCandidates.some((ev) => EXPLICIT_INVOICE_CLOSED_EVENTS.has(ev)) ||
    CLOSED_INVOICE_STATUSES.has(invoiceStatus) ||
    ((entity === 'invoice' || entity === 'invoices') &&
      CLOSED_INVOICE_STATUSES.has(normalizeStr(nested.status) || normalizeStr(record?.status)))
  ) {
    return 'invoice_closed';
  }

  return null;
}

/**
 * الاشتراك في قنوات Supabase Realtime الخاصة المطلوبة:
 * - restaurant-session:{session_id}
 * - restaurant-menu:{restaurant_id}
 * - restaurant-customer:{auth.uid}
 */
export async function subscribeToLiveChannels(
  params: RealtimeSubscriptionsParams
): Promise<() => void> {
  const client = getSupabaseClient();
  await syncRealtimeAuth();

  const channels: RealtimeChannel[] = [];

  const sessionChannel = client
    .channel(`restaurant-session:${params.sessionId}`, {
      config: { private: true },
    })
    .on('broadcast', { event: '*' }, (payload) => {
      const closeReason = classifyRealtimeSessionEvent(payload);
      params.onSessionUpdate({
        isClosed: closeReason === 'table_closed',
        closeReason: closeReason ?? undefined,
      });
    })
    .subscribe();
  channels.push(sessionChannel);

  const menuChannel = client
    .channel(`restaurant-menu:${params.restaurantId}`, {
      config: { private: true },
    })
    .on('broadcast', { event: '*' }, () => {
      params.onMenuUpdate();
    })
    .subscribe();
  channels.push(menuChannel);

  const customerChannel = client
    .channel(`restaurant-customer:${params.authUid}`, {
      config: { private: true },
    })
    .on('broadcast', { event: '*' }, () => {
      params.onCustomerUpdate();
    })
    .subscribe();
  channels.push(customerChannel);

  return () => {
    for (const ch of channels) {
      void client.removeChannel(ch);
    }
  };
}
