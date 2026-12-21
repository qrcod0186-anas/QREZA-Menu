import type {
  OrderItemStatusKey,
  OrderItemStatusMeta,
  OrderStatusKey,
  OrderStatusMeta,
  RestaurantSettings,
  RestaurantTable,
} from '../types/menu';

export const ORDER_STATUSES: OrderStatusMeta[] = [
  { key: 'new', label: 'جديد', color: 'bg-blue-500/20 text-blue-300 border-blue-500/40' },
  { key: 'accepted', label: 'تم استلام الطلب', color: 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40' },
  { key: 'preparing', label: 'قيد التحضير', color: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  { key: 'ready', label: 'جاهز', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  { key: 'served', label: 'تم تقديمه', color: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
  { key: 'bill_requested', label: 'تم طلب الفاتورة', color: 'bg-gold/20 text-gold-light border-gold/50' },
  { key: 'closed', label: 'تم إغلاق الطلب', color: 'bg-neutral-500/20 text-neutral-300 border-neutral-500/40' },
  { key: 'cancelled', label: 'ملغي', color: 'bg-red-500/20 text-red-300 border-red-500/40' },
];

export const ORDER_ITEM_STATUSES: OrderItemStatusMeta[] = [
  { key: 'new', label: 'طلب جديد', color: 'bg-blue-500/20 text-blue-300 border-blue-500/40' },
  { key: 'preparing', label: 'جاري التجهيز', color: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  { key: 'unavailable', label: 'غير متوفر', color: 'bg-red-500/20 text-red-300 border-red-500/40' },
  { key: 'ready', label: 'جاهز', color: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  { key: 'served', label: 'تم تقديمه', color: 'bg-teal-500/20 text-teal-300 border-teal-500/40' },
];

export function getStatusMeta(key: OrderStatusKey): OrderStatusMeta {
  return ORDER_STATUSES.find((s) => s.key === key) || ORDER_STATUSES[0];
}

export function getOrderItemStatusMeta(key: OrderItemStatusKey): OrderItemStatusMeta {
  return ORDER_ITEM_STATUSES.find((s) => s.key === key) || ORDER_ITEM_STATUSES[0];
}

export const RESTAURANT_SETTINGS: RestaurantSettings = {
  restaurantName: 'كافيه سهرانين',
  restaurantDesc: 'قهوة مختصة، أطباق شهية، وأجواء راقية',
  bannerUrl: 'https://images.unsplash.com/photo-1495474472287-4d71bcdd2085?auto=format&fit=crop&w=900&q=80',
  isOpen: true,
  workingHours: '10:00 ص - 02:00 ص',
  features: {
    serviceFeeEnabled: true,
    taxEnabled: true,
    discountEnabled: true,
    couponsEnabled: true,
    addonsEnabled: true,
    sizesEnabled: true,
    notesEnabled: true,
    callWaiterEnabled: true,
    requestBillEnabled: true,
    showOrderStatusToCustomer: true,
    showPrepTime: true,
    showFeeBreakdownToCustomer: true,
    minOrderEnabled: false,
    itemAvailabilityTimeEnabled: false,
  },
  afterBillPolicy: 'block',
  pricing: {
    serviceFeeType: 'percent',
    serviceFeeValue: 10,
    taxPercent: 14,
    taxInclusive: false,
    discountType: 'percent',
    discountValue: 0,
    discountScope: 'order',
    minOrderAmount: 100,
  },
  coupons: [
    { code: 'QREZA10', type: 'percent', value: 10, active: true, label: 'خصم 10%' },
    { code: 'VIP50', type: 'fixed', value: 50, active: true, label: 'خصم 50 ج.م' },
    { code: 'WELCOME15', type: 'percent', value: 15, active: true, label: 'خصم ترحيبي 15%' },
  ],
};

export const DEFAULT_TABLES: RestaurantTable[] = [
  { id: 't_1', number: '1', name: 'طاولة 1 (صالة داخلية)', seats: 2, status: 'available' },
  { id: 't_3', number: '3', name: 'طاولة 3 (VIP)', seats: 6, status: 'reserved' },
  { id: 't_5', number: '5', name: 'طاولة 5 (الصالة الرئيسية)', seats: 4, status: 'available' },
  { id: 't_7', number: '7', name: 'طاولة 7 (التراس)', seats: 4, status: 'occupied' },
  { id: 't_12', number: '12', name: 'طاولة 12 (الحديقة)', seats: 4, status: 'available' },
];

export const BANNER_FALLBACK_URL = 'https://placehold.co/900x400/121212/D4AF37?text=QREZA+Smart+Menu';
export const ITEM_FALLBACK_URL = 'https://placehold.co/150x150/121212/D4AF37?text=QREZA';
export const CART_THUMB_FALLBACK_URL = 'https://placehold.co/100x100/121212/D4AF37?text=Q';
export const WAITER_COOLDOWN_MS = 20000;
export const WAITER_REASONS = ['أحتاج مساعدة', 'طلب إضافي', 'مشكلة في الطلب', 'أخرى'] as const;
