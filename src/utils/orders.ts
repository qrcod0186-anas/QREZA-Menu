import type { AfterBillPolicy, CartItem, Order } from '../types/menu';
import { nowTimeStr, uid } from './id';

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

export function flattenOrderItems(order: Order | null): CartItem[] {
  if (!order) return [];
  return order.batches.reduce<CartItem[]>((acc, b) => acc.concat(b.items), []);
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

export function sendCartAsOrderBatch(
  orders: Order[],
  tableId: string,
  cart: CartItem[],
  activeCouponCode: string | null
): { orders: Order[]; order: Order } {
  const batchItems: CartItem[] = JSON.parse(JSON.stringify(cart));
  const existing = getOpenOrderForTable(orders, tableId);

  if (existing) {
    const updatedOrder: Order = {
      ...existing,
      couponCode: activeCouponCode ?? existing.couponCode,
      status:
        existing.status === 'served' || existing.status === 'ready'
          ? 'new'
          : existing.status,
      batches: [
        ...existing.batches,
        {
          id: uid('B'),
          batchNumber: existing.batches.length + 1,
          sentAt: nowTimeStr(),
          status: 'new',
          items: batchItems,
        },
      ],
    };
    return {
      order: updatedOrder,
      orders: orders.map((o) => (o.id === existing.id ? updatedOrder : o)),
    };
  }

  const newOrder: Order = {
    id: `ORD-${Math.floor(1000 + Math.random() * 9000)}`,
    tableId,
    createdAt: nowTimeStr(),
    status: 'new',
    couponCode: activeCouponCode,
    batches: [
      {
        id: uid('B'),
        batchNumber: 1,
        sentAt: nowTimeStr(),
        status: 'new',
        items: batchItems,
      },
    ],
  };

  return {
    order: newOrder,
    orders: [newOrder, ...orders],
  };
}

export function markOrderAsBillRequested(
  orders: Order[],
  orderId: string
): Order[] {
  return orders.map((o) =>
    o.id === orderId ? { ...o, status: 'bill_requested' } : o
  );
}
