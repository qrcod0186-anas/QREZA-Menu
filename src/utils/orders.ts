import type {
  AfterBillPolicy,
  CartItem,
  ExternalItemStatusUpdate,
  ExternalOrderClosePayload,
  LocalNotification,
  Order,
  OrderBatch,
  OrderBatchItem,
  OrderItemStatusKey,
  OrderStatusKey,
  RestaurantSettings,
  TableSessionState,
} from '../types/menu';
import { nowTimeStr, uid } from './id';
import { createBatchPricingSnapshot, recalculateBatchTotals } from './pricing';

export function getOpenOrderForTable(
  orders: Order[],
  tableId: string
): Order | null {
  return (
    orders.find(
      (o) =>
        o.tableId === tableId &&
        o.status !== 'closed' &&
        o.status !== 'cancelled'
    ) || null
  );
}

export function flattenOrderItems(order: Order | null): OrderBatchItem[] {
  if (!order) return [];
  const sortedBatches = [...order.batches].sort(
    (a, b) => a.batchNumber - b.batchNumber
  );
  return sortedBatches.reduce<OrderBatchItem[]>(
    (acc, b) => acc.concat(b.items),
    []
  );
}

export function canAddItemsAfterBill(
  openOrder: Order | null,
  policy: AfterBillPolicy
): boolean {
  if (!openOrder || openOrder.status !== 'bill_requested') {
    return true;
  }
  return policy === 'warn_allow';
}

export function mapBatchStatusToItemStatus(
  batchStatus: OrderStatusKey
): OrderItemStatusKey {
  switch (batchStatus) {
    case 'preparing':
    case 'accepted':
      return 'preparing';
    case 'ready':
      return 'ready';
    case 'served':
      return 'served';
    case 'cancelled':
      return 'unavailable';
    default:
      return 'new';
  }
}

export function deriveBatchStatus(batch: OrderBatch): OrderStatusKey {
  if (!batch.items.length) return batch.status;

  const activeItems = batch.items.filter((i) => i.status !== 'unavailable');
  if (activeItems.length === 0) {
    return 'cancelled';
  }

  if (activeItems.some((i) => i.status === 'new')) return 'new';
  if (activeItems.some((i) => i.status === 'preparing')) return 'preparing';
  if (activeItems.some((i) => i.status === 'ready')) return 'ready';
  if (activeItems.every((i) => i.status === 'served')) return 'served';

  return batch.status;
}

/**
 * احتساب حالة الطلب الكلية بطريقة لا تخفي وجود دفعة جديدة أو صنف غير متوفر
 * ولا تلغي حالة طلب الفاتورة أو الإغلاق.
 */
export function deriveOrderStatus(order: Order): OrderStatusKey {
  if (order.status === 'closed') return 'closed';
  if (order.status === 'cancelled') return 'cancelled';
  if (order.status === 'bill_requested') return 'bill_requested';

  const batches = order.batches;
  if (!batches.length) return 'new';

  const allItems = batches.flatMap((b) => b.items);
  const activeItems = allItems.filter((i) => i.status !== 'unavailable');

  if (batches.some((b) => b.status === 'new') || activeItems.some((i) => i.status === 'new')) {
    return 'new';
  }
  if (activeItems.length === 0) {
    return 'accepted';
  }
  if (activeItems.some((i) => i.status === 'preparing')) return 'preparing';
  if (activeItems.some((i) => i.status === 'ready')) return 'ready';
  if (activeItems.every((i) => i.status === 'served')) return 'served';

  return order.status;
}

export interface OrderSummarySignals {
  hasNewBatch: boolean;
  unavailableCount: number;
  preparingCount: number;
  readyCount: number;
  servedCount: number;
  newItemsCount: number;
}

export function getOrderSummarySignals(order: Order | null): OrderSummarySignals {
  if (!order) {
    return {
      hasNewBatch: false,
      unavailableCount: 0,
      preparingCount: 0,
      readyCount: 0,
      servedCount: 0,
      newItemsCount: 0,
    };
  }
  const allItems = order.batches.flatMap((b) => b.items);
  return {
    hasNewBatch: order.batches.some((b) => b.status === 'new'),
    unavailableCount: allItems.filter((i) => i.status === 'unavailable').length,
    preparingCount: allItems.filter((i) => i.status === 'preparing').length,
    readyCount: allItems.filter((i) => i.status === 'ready').length,
    servedCount: allItems.filter((i) => i.status === 'served').length,
    newItemsCount: allItems.filter((i) => i.status === 'new').length,
  };
}

export interface SendBatchResult {
  duplicate: boolean;
  blockedReason?: 'closed' | 'bill_requested' | 'empty';
  order: Order | null;
  batch: OrderBatch | null;
  orders: Order[];
  processedIdempotencyKeys: string[];
}

/**
 * إرسال السلة كدفعة جديدة مستقلة داخل الفاتورة النشطة للطاولة نفسها.
 * - يمنع تكرار الدفعة بنفس مفتاح idempotency.
 * - لا يعدّل الدفعات القديمة ولا يعيد حالات الأصناف القديمة إلى "طلب جديد".
 * - يحفظ لقطة أسعار وكوبون مجمدة تخص هذه الدفعة فقط.
 */
export function sendCartAsOrderBatch(
  session: TableSessionState,
  tableId: string,
  cart: CartItem[],
  activeCouponCode: string | null,
  settings: RestaurantSettings,
  idempotencyKey: string
): SendBatchResult {
  const existingOpen = getOpenOrderForTable(session.orders, tableId);

  // منع تكرار الدفعة عند إعادة تنفيذ الإرسال بالمفتاح نفسه
  if (session.processedIdempotencyKeys.includes(idempotencyKey)) {
    const matchedBatch =
      existingOpen?.batches.find((b) => b.idempotencyKey === idempotencyKey) ??
      null;
    return {
      duplicate: true,
      order: existingOpen,
      batch: matchedBatch,
      orders: session.orders,
      processedIdempotencyKeys: session.processedIdempotencyKeys,
    };
  }

  // التحقق من وجود الدفعة بنفس المفتاح داخل الفاتورة المفتوحة (طبقة حماية إضافية)
  if (existingOpen) {
    const existingBatch = existingOpen.batches.find(
      (b) => b.idempotencyKey === idempotencyKey
    );
    if (existingBatch) {
      return {
        duplicate: true,
        order: existingOpen,
        batch: existingBatch,
        orders: session.orders,
        processedIdempotencyKeys: Array.from(
          new Set([...session.processedIdempotencyKeys, idempotencyKey])
        ),
      };
    }
  }

  if (cart.length === 0) {
    return {
      duplicate: false,
      blockedReason: 'empty',
      order: existingOpen,
      batch: null,
      orders: session.orders,
      processedIdempotencyKeys: session.processedIdempotencyKeys,
    };
  }

  if (existingOpen && existingOpen.status === 'closed') {
    return {
      duplicate: false,
      blockedReason: 'closed',
      order: existingOpen,
      batch: null,
      orders: session.orders,
      processedIdempotencyKeys: session.processedIdempotencyKeys,
    };
  }

  if (!canAddItemsAfterBill(existingOpen, settings.afterBillPolicy)) {
    return {
      duplicate: false,
      blockedReason: 'bill_requested',
      order: existingOpen,
      batch: null,
      orders: session.orders,
      processedIdempotencyKeys: session.processedIdempotencyKeys,
    };
  }

  const nowStr = nowTimeStr();
  const nowIso = new Date().toISOString();

  // نسخة مجمدة من الأصناف وقت الإرسال
  const batchItems: OrderBatchItem[] = cart.map((item) => ({
    ...JSON.parse(JSON.stringify(item)),
    orderItemId: uid('oi'),
    status: 'new',
    statusUpdatedAt: nowStr,
  }));

  const pricingSnapshot = createBatchPricingSnapshot(
    batchItems,
    settings,
    activeCouponCode
  );

  const nextKeys = [...session.processedIdempotencyKeys, idempotencyKey];

  if (existingOpen) {
    const newBatch: OrderBatch = {
      id: uid('B'),
      batchNumber:
        existingOpen.batches.reduce(
          (max, b) => Math.max(max, b.batchNumber),
          0
        ) + 1,
      idempotencyKey,
      sentAt: nowStr,
      sentAtIso: nowIso,
      status: 'new',
      items: batchItems,
      pricingSnapshot,
    };

    // الدفعات السابقة تبقى كما هي دون أي تعديل في بياناتها أو حالات أصنافها
    const updatedOrderCandidate: Order = {
      ...existingOpen,
      batches: [...existingOpen.batches, newBatch],
    };
    const updatedOrder: Order = {
      ...updatedOrderCandidate,
      status: deriveOrderStatus(updatedOrderCandidate),
    };

    return {
      duplicate: false,
      order: updatedOrder,
      batch: newBatch,
      orders: session.orders.map((o) =>
        o.id === existingOpen.id ? updatedOrder : o
      ),
      processedIdempotencyKeys: nextKeys,
    };
  }

  const newBatch: OrderBatch = {
    id: uid('B'),
    batchNumber: 1,
    idempotencyKey,
    sentAt: nowStr,
    sentAtIso: nowIso,
    status: 'new',
    items: batchItems,
    pricingSnapshot,
  };

  const newOrder: Order = {
    id: `ORD-${Math.floor(1000 + Math.random() * 9000)}`,
    cycleId: session.cycleId || uid(`cycle_${tableId}`),
    tableId,
    createdAt: nowStr,
    createdAtIso: nowIso,
    status: 'new',
    couponCode: pricingSnapshot.couponCode,
    batches: [newBatch],
  };

  return {
    duplicate: false,
    order: newOrder,
    batch: newBatch,
    orders: [newOrder, ...session.orders],
    processedIdempotencyKeys: nextKeys,
  };
}

export interface MarkBillResult {
  orders: Order[];
  alreadyRequested: boolean;
  billRequestedAt: string | null;
}

export function markOrderAsBillRequested(
  orders: Order[],
  orderId: string
): MarkBillResult {
  const target = orders.find((o) => o.id === orderId);
  if (!target) {
    return { orders, alreadyRequested: false, billRequestedAt: null };
  }
  if (target.status === 'bill_requested') {
    return {
      orders,
      alreadyRequested: true,
      billRequestedAt: target.billRequestedAt ?? null,
    };
  }
  if (target.status === 'closed' || target.status === 'cancelled') {
    return { orders, alreadyRequested: false, billRequestedAt: null };
  }
  const billRequestedAt = nowTimeStr();
  return {
    alreadyRequested: false,
    billRequestedAt,
    orders: orders.map((o) =>
      o.id === orderId
        ? { ...o, status: 'bill_requested', billRequestedAt }
        : o
    ),
  };
}

export interface ApplyItemStatusResult {
  session: TableSessionState;
  changed: boolean;
  notificationCreated: LocalNotification | null;
}

/**
 * دالة مستقلة وجاهزة لاستقبال تحديثات حالة الأصناف القادمة مستقبلاً من نظام المطعم.
 * - تحتفظ بالصنف في سجل الدفعة الأصلية بسعره الأصلي دون حذفه.
 * - عند تحوله إلى "unavailable" تُستبعد قيمته مرة واحدة فقط عبر إعادة حساب لقطة الدفعة.
 * - تنشئ إشعاراً مستقلاً غير مشاهد لكل صنف غير متوفر دون تكرار الإشعار لنفس الحالة.
 */
export function applyItemStatusUpdate(
  session: TableSessionState,
  update: ExternalItemStatusUpdate,
  fallbackSettings: RestaurantSettings
): ApplyItemStatusResult {
  const order = session.orders.find((o) => o.id === update.orderId);
  if (!order || order.status === 'closed' || order.status === 'cancelled') {
    return { session, changed: false, notificationCreated: null };
  }

  const batch = order.batches.find((b) => b.id === update.batchId);
  if (!batch) {
    return { session, changed: false, notificationCreated: null };
  }

  const targetItem = batch.items.find((i) => i.orderItemId === update.orderItemId);
  if (!targetItem) {
    return { session, changed: false, notificationCreated: null };
  }

  // منع تكرار التحديث أو خصم القيمة أو تكرار الإشعار لنفس الصنف بنفس الحالة
  if (targetItem.status === update.status) {
    return { session, changed: false, notificationCreated: null };
  }

  const updatedAt = update.updatedAt ?? nowTimeStr();

  const updatedItems: OrderBatchItem[] = batch.items.map((item) => {
    if (item.orderItemId !== update.orderItemId) return item;
    return {
      ...item,
      status: update.status,
      statusUpdatedAt: updatedAt,
      unavailableReason:
        update.status === 'unavailable'
          ? update.reason ?? item.unavailableReason ?? 'نفد من المطبخ'
          : undefined,
    };
  });

  const updatedBatchDraft: OrderBatch = {
    ...batch,
    items: updatedItems,
  };

  const recalculated = recalculateBatchTotals(
    updatedBatchDraft,
    fallbackSettings
  );

  const updatedBatch: OrderBatch = {
    ...updatedBatchDraft,
    status: deriveBatchStatus(updatedBatchDraft),
    pricingSnapshot: {
      ...batch.pricingSnapshot,
      currentTotals: recalculated,
    },
  };

  const updatedOrderDraft: Order = {
    ...order,
    batches: order.batches.map((b) => (b.id === batch.id ? updatedBatch : b)),
  };

  const updatedOrder: Order = {
    ...updatedOrderDraft,
    status: deriveOrderStatus(updatedOrderDraft),
  };

  let notificationCreated: LocalNotification | null = null;
  if (update.status === 'unavailable') {
    const alreadyHasNotif = session.unreadNotifications.some(
      (n) =>
        n.type === 'item_unavailable' &&
        n.orderId === order.id &&
        n.batchId === batch.id &&
        n.orderItemId === targetItem.orderItemId
    );
    if (!alreadyHasNotif) {
      notificationCreated = {
        id: uid('notif'),
        type: 'item_unavailable',
        orderId: order.id,
        batchId: batch.id,
        orderItemId: targetItem.orderItemId,
        itemName: targetItem.name,
        message: `عذراً، الصنف "${targetItem.name}" في الدفعة #${batch.batchNumber} غير متوفر حالياً وتم استبعاد قيمته (${
          targetItem.unitPrice * targetItem.qty
        } ج.م) من الفاتورة. يمكنك اختيار بديل وإرساله كدفعة جديدة.`,
        createdAt: updatedAt,
        read: false,
      };
    }
  }

  const nextSession: TableSessionState = {
    ...session,
    orders: session.orders.map((o) => (o.id === order.id ? updatedOrder : o)),
    unreadNotifications: notificationCreated
      ? [notificationCreated, ...session.unreadNotifications]
      : session.unreadNotifications,
  };

  return {
    session: nextSession,
    changed: true,
    notificationCreated,
  };
}

export interface ApplyOrderClosedResult {
  session: TableSessionState;
  changed: boolean;
}

/**
 * دالة مستقلة للتعامل مستقبلاً مع إغلاق مؤكد للفاتورة قادم من نظام المطعم.
 * - تحتفظ بالفاتورة داخل السجل التاريخي orderHistory دون حذفها.
 * - لا تُبقي الفاتورة القديمة نشطة ولا تسمح بإضافة دفعات جديدة إليها.
 * - لا تسترجع سلة الدورة القديمة كسلة نشطة للدورة الجديدة.
 */
export function applyOrderClosedUpdate(
  session: TableSessionState,
  payload: ExternalOrderClosePayload
): ApplyOrderClosedResult {
  const target = session.orders.find((o) => o.id === payload.orderId);
  if (!target || target.status === 'closed') {
    return { session, changed: false };
  }

  const closedAt = payload.closedAt ?? nowTimeStr();
  const closedOrder: Order = {
    ...target,
    status: 'closed',
    closedAt,
  };

  const remainingOrders = session.orders.filter((o) => o.id !== target.id);
  const nextActiveOrder = getOpenOrderForTable(remainingOrders, session.tableId);
  const nextHistory = [
    closedOrder,
    ...session.orderHistory.filter((h) => h.id !== closedOrder.id),
  ];

  const closeNotification: LocalNotification = {
    id: uid('notif'),
    type: 'order_closed',
    orderId: closedOrder.id,
    message: `تم إغلاق الفاتورة السابقة (${closedOrder.id}) وحفظها في السجل التاريخي. يمكنك بدء دورة طلب جديدة.`,
    createdAt: closedAt,
    read: false,
  };

  const nextSession: TableSessionState = {
    ...session,
    cycleId: payload.newCycleId ?? uid(`cycle_${session.tableId}`),
    orders: remainingOrders,
    orderHistory: nextHistory,
    activeOrderId: nextActiveOrder ? nextActiveOrder.id : null,
    // لا نُبقي سلة أو كوبون الدورة المغلقة نشطين للدورة الجديدة
    cart: [],
    activeCouponCode: null,
    billRequested: nextActiveOrder?.status === 'bill_requested',
    billRequestedAt: nextActiveOrder?.billRequestedAt ?? null,
    unreadNotifications: [closeNotification, ...session.unreadNotifications],
  };

  return { session: nextSession, changed: true };
}

export function markNotificationsAsRead(
  notifications: LocalNotification[],
  filter?: { type?: LocalNotification['type']; ids?: string[] }
): LocalNotification[] {
  const readAt = nowTimeStr();
  return notifications.map((n) => {
    if (n.read) return n;
    if (filter?.ids && !filter.ids.includes(n.id)) return n;
    if (filter?.type && n.type !== filter.type) return n;
    return { ...n, read: true, readAt };
  });
}
