import { createInitialDemoOrderForTable } from '../data/menuData';
import type { TableSessionState } from '../types/menu';
import { getOpenOrderForTable } from '../utils/orders';

/**
 * تخزين محلي مستقل لكل طاولة داخل QREZA Menu.
 * ملاحظة: LocalStorage يعمل محلياً على جهاز المتصفح نفسه فقط،
 * ولا يقوم بمزامنة البيانات بين أجهزة الزوار أو مع جهاز الكاشير.
 */
export const TABLE_STORAGE_PREFIX = 'qreza_menu_v1_table_';

export function getTableStorageKey(tableId: string): string {
  return `${TABLE_STORAGE_PREFIX}${tableId}`;
}

export function createDefaultTableSession(tableId: string): TableSessionState {
  const initialOrders = createInitialDemoOrderForTable(tableId);
  const openOrder = getOpenOrderForTable(initialOrders, tableId);
  return {
    tableId,
    activeOrderId: openOrder ? openOrder.id : null,
    cart: [],
    activeCouponCode: null,
    orders: initialOrders,
    waiterCalls: [],
    waiterCooldownUntil: 0,
    billRequested: openOrder?.status === 'bill_requested',
    unreadNotifications: [],
    lastUpdatedAt: new Date().toISOString(),
  };
}

export function loadTableSession(tableId: string): TableSessionState {
  const fallback = createDefaultTableSession(tableId);
  try {
    const raw = localStorage.getItem(getTableStorageKey(tableId));
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<TableSessionState>;
    const orders = Array.isArray(parsed.orders) ? parsed.orders : fallback.orders;
    const openOrder = getOpenOrderForTable(orders, tableId);
    return {
      ...fallback,
      ...parsed,
      tableId,
      orders,
      cart: Array.isArray(parsed.cart) ? parsed.cart : [],
      waiterCalls: Array.isArray(parsed.waiterCalls) ? parsed.waiterCalls : [],
      unreadNotifications: Array.isArray(parsed.unreadNotifications)
        ? parsed.unreadNotifications
        : [],
      activeOrderId: openOrder ? openOrder.id : null,
      billRequested:
        typeof parsed.billRequested === 'boolean'
          ? parsed.billRequested || openOrder?.status === 'bill_requested'
          : openOrder?.status === 'bill_requested',
      waiterCooldownUntil:
        typeof parsed.waiterCooldownUntil === 'number'
          ? parsed.waiterCooldownUntil
          : 0,
    };
  } catch {
    return fallback;
  }
}

export function saveTableSession(session: TableSessionState): boolean {
  try {
    const payload: TableSessionState = {
      ...session,
      lastUpdatedAt: new Date().toISOString(),
    };
    localStorage.setItem(
      getTableStorageKey(session.tableId),
      JSON.stringify(payload)
    );
    return true;
  } catch {
    return false;
  }
}

export function subscribeToTableStorage(
  tableId: string,
  onSync: (nextSession: TableSessionState) => void
): () => void {
  const key = getTableStorageKey(tableId);
  const handler = (event: StorageEvent) => {
    if (event.key === key) {
      onSync(loadTableSession(tableId));
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
