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
]);

const EXPLICIT_INVOICE_CLOSED_EVENTS = new Set([
  'invoice_closed',
  'invoice.closed',
]);

/**
 * تمييز سبب إغلاق Realtime بشكل صريح دون الاعتماد على وجود كلمة "close" في اسم الحدث.
 * يُرجع null لأي حدث تحديث عادي أو غير صريح.
 */
export function classifyRealtimeSessionEvent(raw: unknown): RealtimeCloseReason | null {
  const obj = asRecord(raw);
  if (!obj) return null;

  const event = normalizeStr(obj.event);
  const nested = asRecord(obj.payload) ?? obj;
  const record = asRecord(nested.new) ?? asRecord(nested.record);
  const tableObj = asRecord(nested.table) ?? asRecord(record?.table);
  const sessionObj = asRecord(nested.session) ?? asRecord(record?.session);
  const invoiceObj = asRecord(nested.invoice) ?? asRecord(record?.invoice);

  const entity = normalizeStr(nested.entity) || normalizeStr(nested.resource);

  const tableServiceStatus =
    normalizeStr(nested.table_service_status) ||
    normalizeStr(nested.service_status) ||
    normalizeStr(tableObj?.service_status) ||
    normalizeStr(tableObj?.table_service_status) ||
    normalizeStr(record?.service_status) ||
    normalizeStr(record?.table_service_status);

  if (
    EXPLICIT_TABLE_CLOSED_EVENTS.has(event) ||
    tableServiceStatus === 'closed' ||
    (entity === 'table' && normalizeStr(nested.status) === 'closed')
  ) {
    return 'table_closed';
  }

  const sessionStatus =
    normalizeStr(nested.session_status) ||
    normalizeStr(sessionObj?.session_status) ||
    normalizeStr(sessionObj?.status) ||
    normalizeStr(record?.session_status);

  if (
    EXPLICIT_SESSION_CLOSED_EVENTS.has(event) ||
    sessionStatus === 'closed' ||
    (entity === 'session' && normalizeStr(nested.status) === 'closed')
  ) {
    return 'session_closed';
  }

  const invoiceStatus =
    normalizeStr(nested.invoice_status) ||
    normalizeStr(invoiceObj?.invoice_status) ||
    normalizeStr(invoiceObj?.status) ||
    normalizeStr(record?.invoice_status);

  if (
    EXPLICIT_INVOICE_CLOSED_EVENTS.has(event) ||
    invoiceStatus === 'closed' ||
    (entity === 'invoice' && normalizeStr(nested.status) === 'closed')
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
