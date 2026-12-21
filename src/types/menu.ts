export type OrderStatusKey =
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'served'
  | 'bill_requested'
  | 'closed'
  | 'cancelled';

export interface OrderStatusMeta {
  key: OrderStatusKey;
  label: string;
  color: string;
}

export type AfterBillPolicy = 'block' | 'warn_allow' | 'reopen_required';
export type ServiceFeeType = 'percent' | 'fixed';
export type DiscountType = 'percent' | 'fixed';
export type DiscountScope = 'items' | 'order';

export interface FeatureFlags {
  serviceFeeEnabled: boolean;
  taxEnabled: boolean;
  discountEnabled: boolean;
  couponsEnabled: boolean;
  addonsEnabled: boolean;
  sizesEnabled: boolean;
  notesEnabled: boolean;
  callWaiterEnabled: boolean;
  requestBillEnabled: boolean;
  showOrderStatusToCustomer: boolean;
  showPrepTime: boolean;
  showFeeBreakdownToCustomer: boolean;
  minOrderEnabled: boolean;
  itemAvailabilityTimeEnabled: boolean;
}

export interface PricingConfig {
  serviceFeeType: ServiceFeeType;
  serviceFeeValue: number;
  taxPercent: number;
  taxInclusive: boolean;
  discountType: DiscountType;
  discountValue: number;
  discountScope: DiscountScope;
  minOrderAmount: number;
}

export interface Coupon {
  code: string;
  type: DiscountType;
  value: number;
  active: boolean;
  label: string;
}

export interface RestaurantSettings {
  restaurantName: string;
  restaurantDesc: string;
  bannerUrl: string;
  isOpen: boolean;
  workingHours: string;
  features: FeatureFlags;
  afterBillPolicy: AfterBillPolicy;
  pricing: PricingConfig;
  coupons: Coupon[];
}

export interface ModifierOption {
  id: string;
  name: string;
  price: number;
}

export interface ModifierGroup {
  id: string;
  name: string;
  required: boolean;
  min: number;
  max: number;
  active: boolean;
  options: ModifierOption[];
}

export interface MenuCategory {
  id: string;
  titleAr: string;
  titleEn: string;
  icon: string;
  order: number;
}

export interface MenuSize {
  id: string;
  name: string;
  price: number;
}

export interface MenuItem {
  id: string;
  categoryId: string;
  order: number;
  name: string;
  desc: string;
  price: number;
  prepTime: string;
  available: boolean;
  outOfStock: boolean;
  availableHours: string;
  img: string;
  sizes: MenuSize[];
  modifierGroupIds: string[];
}

export interface RestaurantTable {
  id: string;
  number: string;
  name: string;
  seats: number;
  status: 'available' | 'occupied' | 'reserved';
}

export interface SelectedModifier {
  id?: string;
  groupId?: string;
  name: string;
  price: number;
}

export interface CartItem {
  cartItemId: string;
  itemId: string;
  name: string;
  img: string;
  sizeId?: string | null;
  sizeName: string | null;
  modifiers: SelectedModifier[];
  unitPrice: number;
  qty: number;
  note: string;
}

export interface OrderBatch {
  id: string;
  batchNumber: number;
  sentAt: string;
  status: OrderStatusKey;
  items: CartItem[];
}

export interface Order {
  id: string;
  tableId: string;
  createdAt: string;
  status: OrderStatusKey;
  couponCode: string | null;
  batches: OrderBatch[];
}

export interface WaiterCall {
  id: string;
  tableId: string;
  tableName: string;
  reason: string;
  note: string;
  createdAt: string;
  status: 'pending' | 'resolved';
}

export interface LocalNotification {
  id: string;
  message: string;
  createdAt: string;
  read: boolean;
}

export interface TableSessionState {
  tableId: string;
  activeOrderId: string | null;
  cart: CartItem[];
  activeCouponCode: string | null;
  orders: Order[];
  waiterCalls: WaiterCall[];
  waiterCooldownUntil: number;
  billRequested: boolean;
  unreadNotifications: LocalNotification[];
  lastUpdatedAt: string;
}

export interface TotalsBreakdown {
  subtotal: number;
  discountAmount: number;
  couponDiscount: number;
  serviceFee: number;
  taxAmount: number;
  taxInclusive: boolean;
  grandTotal: number;
  showBreakdown: boolean;
}

export interface ToastMessage {
  message: string;
  icon: string;
  id: number;
}
