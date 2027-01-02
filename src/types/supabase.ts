export interface LiveTableSession {
  sessionId: string;
  invoiceId: string;
  customerId: string;
  restaurantId: string;
  tableId: string;
  authUid: string;
  qrPayload: string;
  tableName: string;
  tableNumber: string;
  status: 'open' | 'bill_requested' | 'closed' | string;
  tableServiceStatus?: 'open' | 'closed' | string;
  sessionStatus?: 'open' | 'bill_requested' | 'closed' | string;
  invoiceStatus?: 'open' | 'bill_requested' | 'closed' | string;
  restaurantName?: string;
  restaurantDesc?: string;
  bannerUrl?: string;
  workingHours?: string;
  isOpen?: boolean;
  subscriptionStatus?: string;
  acceptingOrders?: boolean;
}

export type CustomerOrderDisplayStatus = 'sent' | 'accepted';

export interface SharedInvoiceItem {
  id: string;
  batchId?: string;
  menuItemId: string;
  name: string;
  sizeName: string | null;
  modifiers: string[];
  quantity: number;
  unitPrice: number;
  lineTotal: number;
  note: string | null;
  status: 'pending' | 'approved' | 'rejected' | string;
  displayStatus: CustomerOrderDisplayStatus;
  isMine?: boolean;
  createdAt?: string;
  rejectionReason?: string | null;
}

export interface SharedInvoiceData {
  invoiceId: string;
  sessionId: string;
  status: 'open' | 'bill_requested' | 'closed' | string;
  billRequested: boolean;
  approvedItems: SharedInvoiceItem[];
  pendingItems: SharedInvoiceItem[];
  approvedTotal: number;
  pendingTotal: number;
  grandTotal: number;
  currency: string;
}

export interface CustomerNotification {
  id: string;
  type: string;
  title: string;
  message: string;
  itemName?: string | null;
  isRejectedItem: boolean;
  isRead: boolean;
  createdAt: string;
}

export interface SubmitOrderItemPayload {
  menu_item_id: string;
  size_id: string | null;
  modifier_option_ids: string[];
  quantity: number;
  note: string | null;
}

export interface RpcErrorMetadata {
  message?: unknown;
  code?: unknown;
  details?: unknown;
  hint?: unknown;
}

export interface SubmitOrderResult {
  success: boolean;
  batchId?: string;
  invoiceId?: string;
  status?: string;
  duplicate?: boolean;
  blockedBySubscription?: boolean;
  subscriptionState?: 'expired' | 'inactive';
  error?: string;
  rpcError?: RpcErrorMetadata;
}

export interface RpcActionResult {
  success: boolean;
  message?: string;
  cooldownSeconds?: number;
  error?: string;
  rpcError?: RpcErrorMetadata;
}

export interface LiveMenuPayload {
  categories: import('./menu').MenuCategory[];
  items: import('./menu').MenuItem[];
  modifierGroups: import('./menu').ModifierGroup[];
}
