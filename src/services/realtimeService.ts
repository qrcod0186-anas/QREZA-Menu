import type { RealtimeChannel } from '@supabase/supabase-js';
import { getSupabaseClient, syncRealtimeAuth } from '../lib/supabase';

export interface RealtimeSubscriptionsParams {
  sessionId: string;
  restaurantId: string;
  authUid: string;
  onSessionUpdate: (payload: { isClosed?: boolean }) => void;
  onMenuUpdate: () => void;
  onCustomerUpdate: () => void;
}

function isClosedEventPayload(raw: unknown): boolean {
  if (!raw || typeof raw !== 'object') return false;
  const obj = raw as Record<string, unknown>;
  const event = typeof obj.event === 'string' ? obj.event.toLowerCase() : '';
  const nested =
    obj.payload && typeof obj.payload === 'object'
      ? (obj.payload as Record<string, unknown>)
      : obj;
  const status =
    typeof nested.status === 'string' ? nested.status.toLowerCase() : '';
  const record =
    nested.new && typeof nested.new === 'object'
      ? (nested.new as Record<string, unknown>)
      : null;
  const recordStatus =
    record && typeof record.status === 'string'
      ? record.status.toLowerCase()
      : '';

  return (
    event.includes('close') ||
    status === 'closed' ||
    recordStatus === 'closed'
  );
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
      params.onSessionUpdate({ isClosed: isClosedEventPayload(payload) });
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
