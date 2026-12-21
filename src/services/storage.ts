import { createInitialDemoOrderForTable } from '../data/menuData';
import { RESTAURANT_SETTINGS } from '../data/restaurantConfig';
import type {
  CartItem,
  LocalNotification,
  Order,
  OrderBatch,
  OrderBatchItem,
  StorageSaveResult,
  TableSessionState,
  WaiterCall,
} from '../types/menu';
import { uid } from '../utils/id';
import {
  deriveBatchStatus,
  deriveOrderStatus,
  getOpenOrderForTable,
  mapBatchStatusToItemStatus,
} from '../utils/orders';
import { createBatchPricingSnapshot, recalculateBatchTotals } from '../utils/pricing';

/**
 * تخزين محلي مستقل لكل طاولة داخل QREZA Menu.
 * ملاحظة هامة:
 * LocalStorage يعمل محلياً داخل متصفح الجهاز نفسه فقط،
 * ولا يقوم بمزامنة البيانات بين أجهزة مختلفة أو مع جهاز الكاشير.
 */
export const CURRENT_SCHEMA_VERSION = 2;
export const TABLE_STORAGE_PREFIX = 'qreza_menu_v2_table_';
export const LEGACY_V1_STORAGE_PREFIX = 'qreza_menu_v1_table_';

export function getTableStorageKey(tableId: string): string {
  return `${TABLE_STORAGE_PREFIX}${tableId}`;
}

export function getLegacyTableStorageKey(tableId: string): string {
  return `${LEGACY_V1_STORAGE_PREFIX}${tableId}`;
}

export function createDefaultTableSession(tableId: string): TableSessionState {
  const initialOrders = createInitialDemoOrderForTable(tableId);
  const openOrder = getOpenOrderForTable(initialOrders, tableId);
  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    tableId,
    cycleId: openOrder?.cycleId ?? uid(`cycle_${tableId}`),
    activeOrderId: openOrder ? openOrder.id : null,
    cart: [],
    activeCouponCode: null,
    orders: initialOrders,
    orderHistory: [],
    waiterCalls: [],
    waiterCooldownUntil: 0,
    billRequested: openOrder?.status === 'bill_requested',
    billRequestedAt: openOrder?.billRequestedAt ?? null,
    processedIdempotencyKeys: openOrder
      ? openOrder.batches.map((b) => b.idempotencyKey).filter(Boolean)
      : [],
    unreadNotifications: [],
    lastUpdatedAt: new Date().toISOString(),
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function normalizeBatchItem(
  raw: unknown,
  fallbackBatchStatus: OrderBatch['status'],
  fallbackIdx: number
): OrderBatchItem | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.itemId !== 'string' || typeof raw.name !== 'string') return null;

  const validItemStatuses = ['new', 'preparing', 'unavailable', 'ready', 'served'];
  const status =
    typeof raw.status === 'string' && validItemStatuses.includes(raw.status)
      ? (raw.status as OrderBatchItem['status'])
      : mapBatchStatusToItemStatus(fallbackBatchStatus);

  return {
    cartItemId:
      typeof raw.cartItemId === 'string'
        ? raw.cartItemId
        : `ci_legacy_${fallbackIdx}`,
    orderItemId:
      typeof raw.orderItemId === 'string'
        ? raw.orderItemId
        : `oi_legacy_${fallbackIdx}_${raw.cartItemId ?? raw.itemId}`,
    itemId: raw.itemId,
    name: raw.name,
    img: typeof raw.img === 'string' ? raw.img : '',
    sizeId: typeof raw.sizeId === 'string' ? raw.sizeId : null,
    sizeName: typeof raw.sizeName === 'string' ? raw.sizeName : null,
    modifiers: Array.isArray(raw.modifiers) ? raw.modifiers : [],
    unitPrice: Number(raw.unitPrice) || 0,
    qty: Math.max(1, Number(raw.qty) || 1),
    note: typeof raw.note === 'string' ? raw.note : '',
    status,
    statusUpdatedAt:
      typeof raw.statusUpdatedAt === 'string' ? raw.statusUpdatedAt : undefined,
    unavailableReason:
      typeof raw.unavailableReason === 'string'
        ? raw.unavailableReason
        : undefined,
  };
}

function normalizeBatch(
  raw: unknown,
  batchIndex: number,
  orderId: string,
  legacyOrderCoupon: string | null
): OrderBatch | null {
  if (!isPlainObject(raw)) return null;
  const batchId =
    typeof raw.id === 'string' ? raw.id : `B_legacy_${orderId}_${batchIndex + 1}`;
  const batchNumber =
    typeof raw.batchNumber === 'number' && raw.batchNumber > 0
      ? raw.batchNumber
      : batchIndex + 1;
  const rawStatus =
    typeof raw.status === 'string' ? (raw.status as OrderBatch['status']) : 'new';

  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items = rawItems
    .map((it, idx) => normalizeBatchItem(it, rawStatus, idx))
    .filter((it): it is OrderBatchItem => it !== null);

  const sentAt = typeof raw.sentAt === 'string' ? raw.sentAt : '';
  const sentAtIso =
    typeof raw.sentAtIso === 'string' ? raw.sentAtIso : new Date().toISOString();
  const idempotencyKey =
    typeof raw.idempotencyKey === 'string' && raw.idempotencyKey.trim()
      ? raw.idempotencyKey
      : `idem_legacy_${orderId}_${batchId}`;

  const rawSnap = isPlainObject(raw.pricingSnapshot) ? raw.pricingSnapshot : null;
  const pricingSnapshot = rawSnap
    ? (rawSnap as unknown as OrderBatch['pricingSnapshot'])
    : createBatchPricingSnapshot(
        items,
        RESTAURANT_SETTINGS,
        legacyOrderCoupon
      );

  const draft: OrderBatch = {
    id: batchId,
    batchNumber,
    idempotencyKey,
    sentAt,
    sentAtIso,
    status: rawStatus,
    items,
    pricingSnapshot,
  };

  return {
    ...draft,
    status: items.length > 0 ? deriveBatchStatus(draft) : rawStatus,
    pricingSnapshot: {
      ...pricingSnapshot,
      currentTotals: recalculateBatchTotals(draft, RESTAURANT_SETTINGS),
    },
  };
}

function normalizeOrder(raw: unknown, tableId: string): Order | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string') return null;

  const orderId = raw.id;
  const legacyCoupon =
    typeof raw.couponCode === 'string' ? raw.couponCode : null;
  const rawBatches = Array.isArray(raw.batches) ? raw.batches : [];
  const batches = rawBatches
    .map((b, idx) => normalizeBatch(b, idx, orderId, legacyCoupon))
    .filter((b): b is OrderBatch => b !== null);

  const rawStatus =
    typeof raw.status === 'string' ? (raw.status as Order['status']) : 'new';

  const draft: Order = {
    id: orderId,
    cycleId:
      typeof raw.cycleId === 'string' ? raw.cycleId : `cycle_${tableId}_${orderId}`,
    tableId: typeof raw.tableId === 'string' ? raw.tableId : tableId,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    createdAtIso:
      typeof raw.createdAtIso === 'string'
        ? raw.createdAtIso
        : new Date().toISOString(),
    closedAt: typeof raw.closedAt === 'string' ? raw.closedAt : undefined,
    billRequestedAt:
      typeof raw.billRequestedAt === 'string' ? raw.billRequestedAt : undefined,
    status: rawStatus,
    couponCode: legacyCoupon,
    batches,
  };

  return {
    ...draft,
    status: deriveOrderStatus(draft),
  };
}

function normalizeNotification(raw: unknown, idx: number): LocalNotification | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.message !== 'string') return null;

  return {
    id: typeof raw.id === 'string' ? raw.id : `notif_legacy_${idx}`,
    type:
      typeof raw.type === 'string'
        ? (raw.type as LocalNotification['type'])
        : 'info',
    message: raw.message,
    orderId: typeof raw.orderId === 'string' ? raw.orderId : undefined,
    batchId: typeof raw.batchId === 'string' ? raw.batchId : undefined,
    orderItemId:
      typeof raw.orderItemId === 'string' ? raw.orderItemId : undefined,
    itemName: typeof raw.itemName === 'string' ? raw.itemName : undefined,
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    read: typeof raw.read === 'boolean' ? raw.read : false,
    readAt: typeof raw.readAt === 'string' ? raw.readAt : undefined,
  };
}

function normalizeCartItem(raw: unknown): CartItem | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.cartItemId !== 'string' ||
    typeof raw.itemId !== 'string' ||
    typeof raw.name !== 'string'
  ) {
    return null;
  }
  return {
    cartItemId: raw.cartItemId,
    itemId: raw.itemId,
    name: raw.name,
    img: typeof raw.img === 'string' ? raw.img : '',
    sizeId: typeof raw.sizeId === 'string' ? raw.sizeId : null,
    sizeName: typeof raw.sizeName === 'string' ? raw.sizeName : null,
    modifiers: Array.isArray(raw.modifiers) ? raw.modifiers : [],
    unitPrice: Number(raw.unitPrice) || 0,
    qty: Math.max(1, Number(raw.qty) || 1),
    note: typeof raw.note === 'string' ? raw.note : '',
  };
}

function normalizeWaiterCall(raw: unknown): WaiterCall | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.id !== 'string' || typeof raw.reason !== 'string') return null;
  return {
    id: raw.id,
    tableId: typeof raw.tableId === 'string' ? raw.tableId : '',
    tableName: typeof raw.tableName === 'string' ? raw.tableName : '',
    reason: raw.reason,
    note: typeof raw.note === 'string' ? raw.note : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    status: raw.status === 'resolved' ? 'resolved' : 'pending',
  };
}

/**
 * ترقية وتطبيع بيانات جلسة الطاولة من الإصدارات القديمة (v1 أو بيانات ناقصة)
 * دون فقدان البيانات الصالحة.
 */
export function migrateAndNormalizeSession(
  parsed: Record<string, unknown>,
  tableId: string
): TableSessionState {
  const rawOrders = Array.isArray(parsed.orders) ? parsed.orders : [];
  const normalizedOrders = rawOrders
    .map((o) => normalizeOrder(o, tableId))
    .filter((o): o is Order => o !== null);

  const rawHistory = Array.isArray(parsed.orderHistory)
    ? parsed.orderHistory
    : [];
  const normalizedHistory = rawHistory
    .map((o) => normalizeOrder(o, tableId))
    .filter((o): o is Order => o !== null);

  // نقل الطلبات المغلقة القديمة تلقائياً إلى السجل التاريخي دون حذفها
  const activeCandidates: Order[] = [];
  const migratedClosed: Order[] = [...normalizedHistory];

  for (const ord of normalizedOrders) {
    if (ord.status === 'closed') {
      if (!migratedClosed.some((h) => h.id === ord.id)) {
        migratedClosed.push(ord);
      }
    } else {
      activeCandidates.push(ord);
    }
  }

  const openOrder = getOpenOrderForTable(activeCandidates, tableId);
  const cart = Array.isArray(parsed.cart)
    ? parsed.cart
        .map((c) => normalizeCartItem(c))
        .filter((c): c is CartItem => c !== null)
    : [];

  const waiterCalls = Array.isArray(parsed.waiterCalls)
    ? parsed.waiterCalls
        .map((w) => normalizeWaiterCall(w))
        .filter((w): w is WaiterCall => w !== null)
    : [];

  const unreadNotifications = Array.isArray(parsed.unreadNotifications)
    ? parsed.unreadNotifications
        .map((n, idx) => normalizeNotification(n, idx))
        .filter((n): n is LocalNotification => n !== null)
    : [];

  const existingKeys = Array.isArray(parsed.processedIdempotencyKeys)
    ? parsed.processedIdempotencyKeys.filter(
        (k): k is string => typeof k === 'string' && k.length > 0
      )
    : [];
  const derivedKeys = [...activeCandidates, ...migratedClosed].flatMap((o) =>
    o.batches.map((b) => b.idempotencyKey)
  );
  const processedIdempotencyKeys = Array.from(
    new Set([...existingKeys, ...derivedKeys])
  );

  return {
    schemaVersion: CURRENT_SCHEMA_VERSION,
    tableId,
    cycleId:
      typeof parsed.cycleId === 'string' && parsed.cycleId.trim()
        ? parsed.cycleId
        : openOrder?.cycleId ?? uid(`cycle_${tableId}`),
    activeOrderId: openOrder ? openOrder.id : null,
    cart,
    activeCouponCode:
      typeof parsed.activeCouponCode === 'string'
        ? parsed.activeCouponCode
        : null,
    orders: activeCandidates,
    orderHistory: migratedClosed,
    waiterCalls,
    waiterCooldownUntil:
      typeof parsed.waiterCooldownUntil === 'number'
        ? parsed.waiterCooldownUntil
        : 0,
    billRequested:
      typeof parsed.billRequested === 'boolean'
        ? parsed.billRequested || openOrder?.status === 'bill_requested'
        : openOrder?.status === 'bill_requested',
    billRequestedAt:
      typeof parsed.billRequestedAt === 'string'
        ? parsed.billRequestedAt
        : openOrder?.billRequestedAt ?? null,
    processedIdempotencyKeys,
    unreadNotifications,
    lastUpdatedAt:
      typeof parsed.lastUpdatedAt === 'string'
        ? parsed.lastUpdatedAt
        : new Date().toISOString(),
  };
}

export interface LoadTableSessionResult {
  session: TableSessionState;
  migratedFromLegacy: boolean;
  loadError: string | null;
}

export function loadTableSessionDetailed(tableId: string): LoadTableSessionResult {
  const v2Key = getTableStorageKey(tableId);
  const v1Key = getLegacyTableStorageKey(tableId);

  try {
    const rawV2 = localStorage.getItem(v2Key);
    if (rawV2 !== null) {
      const parsed = JSON.parse(rawV2);
      if (isPlainObject(parsed)) {
        const session = migrateAndNormalizeSession(parsed, tableId);
        // لا نمسح ولا نستبدل بيانات صحيحة؛ نحدّث فقط إذا تغير رقم الإصدار
        if (parsed.schemaVersion !== CURRENT_SCHEMA_VERSION) {
          saveTableSession(session);
        }
        return { session, migratedFromLegacy: false, loadError: null };
      }
      return {
        session: createDefaultTableSession(tableId),
        migratedFromLegacy: false,
        loadError: 'تعذر قراءة تنسيق بيانات الطاولة المحفوظة.',
      };
    }

    // ترقية تلقائية من الإصدار v1 إن وجد
    const rawV1 = localStorage.getItem(v1Key);
    if (rawV1 !== null) {
      const parsedV1 = JSON.parse(rawV1);
      if (isPlainObject(parsedV1)) {
        const migrated = migrateAndNormalizeSession(parsedV1, tableId);
        saveTableSession(migrated);
        return { session: migrated, migratedFromLegacy: true, loadError: null };
      }
    }

    return {
      session: createDefaultTableSession(tableId),
      migratedFromLegacy: false,
      loadError: null,
    };
  } catch {
    // لا نمسح البيانات الخام التالفة تلقائياً حفاظاً عليها
    return {
      session: createDefaultTableSession(tableId),
      migratedFromLegacy: false,
      loadError: 'تعذر قراءة بيانات الجلسة المحفوظة محلياً.',
    };
  }
}

export function loadTableSession(tableId: string): TableSessionState {
  return loadTableSessionDetailed(tableId).session;
}

export function saveTableSession(session: TableSessionState): StorageSaveResult {
  try {
    const payload: TableSessionState = {
      ...session,
      schemaVersion: CURRENT_SCHEMA_VERSION,
      lastUpdatedAt: new Date().toISOString(),
    };
    localStorage.setItem(
      getTableStorageKey(session.tableId),
      JSON.stringify(payload)
    );
    return { ok: true };
  } catch (err) {
    const isQuota =
      err instanceof Error &&
      (err.name === 'QuotaExceededError' || err.message.toLowerCase().includes('quota'));
    return {
      ok: false,
      error: isQuota
        ? 'امتلأت مساحة التخزين المحلي بالمتصفح. تعذر حفظ أحدث تعديل.'
        : 'تعذر حفظ بيانات الزائر محلياً في المتصفح.',
    };
  }
}

export function subscribeToTableStorage(
  tableId: string,
  onSync: (nextSession: TableSessionState) => void
): () => void {
  const key = getTableStorageKey(tableId);
  const handler = (event: StorageEvent) => {
    if (event.key === key && event.newValue !== null) {
      const result = loadTableSessionDetailed(tableId);
      if (!result.loadError) {
        onSync(result.session);
      }
    }
  };
  window.addEventListener('storage', handler);
  return () => window.removeEventListener('storage', handler);
}
