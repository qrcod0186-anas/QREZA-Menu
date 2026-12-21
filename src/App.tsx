/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BannerHeader } from './components/BannerHeader';
import { CartBar } from './components/CartBar';
import { CategoryItemsView } from './components/CategoryItemsView';
import { HomeCategoriesView } from './components/HomeCategoriesView';
import { InvalidTableScreen } from './components/InvalidTableScreen';
import { SearchBar } from './components/SearchBar';
import { TableActionBar } from './components/TableActionBar';
import { Toast } from './components/Toast';
import { BillModal } from './components/modals/BillModal';
import { CartModal } from './components/modals/CartModal';
import { ItemDetailModal } from './components/modals/ItemDetailModal';
import { OrderStatusModal } from './components/modals/OrderStatusModal';
import { WaiterModal } from './components/modals/WaiterModal';
import { MENU_CATEGORIES, MENU_ITEMS, MODIFIER_GROUPS } from './data/menuData';
import { RESTAURANT_SETTINGS, WAITER_COOLDOWN_MS } from './data/restaurantConfig';
import {
  loadTableSession,
  saveTableSession,
  subscribeToTableStorage,
} from './services/storage';
import type {
  CartItem,
  MenuItem,
  TableSessionState,
  ToastMessage,
} from './types/menu';
import {
  changeCartItemQty,
  getCartItemsCount,
  removeCartItemById,
  upsertCartItem,
} from './utils/cart';
import { nowTimeStr, uid } from './utils/id';
import {
  canAddItemsAfterBill,
  getOpenOrderForTable,
  markOrderAsBillRequested,
  sendCartAsOrderBatch,
} from './utils/orders';
import { calculateTotals } from './utils/pricing';
import { resolveTableFromUrl } from './utils/tableResolver';

export default function App() {
  const tableResolution = useMemo(() => resolveTableFromUrl(), []);
  const table = tableResolution.table;

  const [session, setSession] = useState<TableSessionState | null>(() =>
    table ? loadTableSession(table.id) : null
  );

  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [detailItem, setDetailItem] = useState<MenuItem | null>(null);
  const [editingCartItem, setEditingCartItem] = useState<CartItem | null>(null);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isOrderStatusOpen, setIsOrderStatusOpen] = useState(false);
  const [isBillOpen, setIsBillOpen] = useState(false);
  const [isWaiterOpen, setIsWaiterOpen] = useState(false);
  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const submitTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string, icon = 'fa-circle-check') => {
    setToast({ message, icon, id: Date.now() });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
      if (submitTimerRef.current !== null) {
        window.clearTimeout(submitTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (!table) return;
    return subscribeToTableStorage(table.id, (nextSession) => {
      setSession(nextSession);
      showToast('تم تحديث بيانات الطاولة من جلسة محلية أخرى', 'fa-rotate');
    });
  }, [table, showToast]);

  const commitSession = useCallback(
    (updater: (prev: TableSessionState) => TableSessionState) => {
      setSession((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        const saved = saveTableSession(next);
        if (!saved) {
          showToast('تعذر حفظ البيانات محلياً', 'fa-triangle-exclamation');
        }
        return next;
      });
    },
    [showToast]
  );

  const pushLocalNotification = useCallback(
    (prev: TableSessionState, message: string) => ({
      id: uid('notif'),
      message,
      createdAt: nowTimeStr(),
      read: false,
    }),
    []
  );

  if (!table || !session) {
    return (
      <InvalidTableScreen
        settings={RESTAURANT_SETTINGS}
        reason={tableResolution.reason ?? 'missing'}
        rawParam={tableResolution.rawParam}
      />
    );
  }

  const openOrder = getOpenOrderForTable(session.orders, table.id);
  const cartCount = getCartItemsCount(session.cart);
  const cartTotals = calculateTotals(
    session.cart,
    RESTAURANT_SETTINGS,
    session.activeCouponCode
  );

  const handleOpenCategory = (categoryId: string) => {
    setActiveCategoryId(categoryId);
    setSearchQuery('');
  };

  const handleGoHome = () => {
    setActiveCategoryId(null);
    setSearchQuery('');
  };

  const handleSearchChange = (value: string) => {
    setSearchQuery(value);
  };

  const handleClearSearch = () => {
    setSearchQuery('');
  };

  const handleOpenItem = (item: MenuItem) => {
    setEditingCartItem(null);
    setDetailItem(item);
  };

  const handleEditCartItem = (entry: CartItem) => {
    const found = MENU_ITEMS.find((i) => i.id === entry.itemId);
    if (!found) return;
    setEditingCartItem(entry);
    setDetailItem(found);
  };

  const handleCloseItemDetail = () => {
    setDetailItem(null);
    setEditingCartItem(null);
  };

  const handleSaveItemToCart = (entry: CartItem, isEditing: boolean) => {
    commitSession((prev) => ({
      ...prev,
      cart: upsertCartItem(
        prev.cart,
        entry,
        isEditing ? entry.cartItemId : null
      ),
    }));
    handleCloseItemDetail();
    showToast(
      isEditing
        ? 'تم تحديث الصنف في السلة'
        : `تمت إضافة "${entry.name}" إلى السلة`
    );
  };

  const handleOpenCart = () => {
    if (session.cart.length === 0) {
      showToast('السلة فارغة، أضف أصنافاً أولاً', 'fa-circle-info');
      return;
    }
    setIsCartOpen(true);
  };

  const handleChangeCartQty = (cartItemId: string, delta: number) => {
    commitSession((prev) => {
      const nextCart = changeCartItemQty(prev.cart, cartItemId, delta);
      if (nextCart.length === 0) {
        setIsCartOpen(false);
      }
      return { ...prev, cart: nextCart };
    });
  };

  const handleRemoveCartItem = (cartItemId: string) => {
    commitSession((prev) => {
      const nextCart = removeCartItemById(prev.cart, cartItemId);
      if (nextCart.length === 0) {
        setIsCartOpen(false);
      }
      return { ...prev, cart: nextCart };
    });
  };

  const handleApplyCoupon = (code: string): boolean => {
    const found = RESTAURANT_SETTINGS.coupons.find(
      (c) => c.code.toUpperCase() === code.toUpperCase() && c.active
    );
    if (!found) {
      showToast('كود الخصم غير صالح أو منتهي', 'fa-circle-xmark');
      return false;
    }
    commitSession((prev) => ({
      ...prev,
      activeCouponCode: found.code,
    }));
    showToast(`تم تطبيق كود الخصم: ${found.code}`);
    return true;
  };

  const handleRemoveCoupon = () => {
    commitSession((prev) => ({
      ...prev,
      activeCouponCode: null,
    }));
  };

  const handleConfirmSendOrder = () => {
    if (isSubmittingOrder) return;
    if (session.cart.length === 0) {
      showToast('لا يمكن إرسال طلب فارغ', 'fa-circle-exclamation');
      return;
    }
    if (!RESTAURANT_SETTINGS.isOpen) {
      showToast('المطعم مغلق حالياً، لا يمكن إرسال الطلب', 'fa-door-closed');
      return;
    }
    if (
      RESTAURANT_SETTINGS.features.minOrderEnabled &&
      cartTotals.subtotal < RESTAURANT_SETTINGS.pricing.minOrderAmount
    ) {
      showToast(
        `الحد الأدنى للطلب هو ${RESTAURANT_SETTINGS.pricing.minOrderAmount} ج.م`,
        'fa-circle-exclamation'
      );
      return;
    }
    if (!canAddItemsAfterBill(openOrder, RESTAURANT_SETTINGS.afterBillPolicy)) {
      showToast(
        'لا يمكن الإضافة بعد طلب الفاتورة لحين إعادة فتح الطلب من المطعم',
        'fa-lock'
      );
      return;
    }

    setIsSubmittingOrder(true);
    submitTimerRef.current = window.setTimeout(() => {
      let sentOrderId = '';
      let sentBatchNumber = 1;

      commitSession((prev) => {
        const result = sendCartAsOrderBatch(
          prev.orders,
          table.id,
          prev.cart,
          prev.activeCouponCode
        );
        sentOrderId = result.order.id;
        sentBatchNumber = result.order.batches.length;
        return {
          ...prev,
          orders: result.orders,
          activeOrderId: result.order.id,
          cart: [],
          billRequested: result.order.status === 'bill_requested',
          unreadNotifications: [
            pushLocalNotification(
              prev,
              `تم تسجيل الدفعة #${sentBatchNumber} ضمن الطلب ${sentOrderId} محلياً.`
            ),
            ...prev.unreadNotifications,
          ],
        };
      });

      setIsSubmittingOrder(false);
      setIsCartOpen(false);
      showToast(
        `تم تسجيل الدفعة #${sentBatchNumber} في الطلب المفتوح ${sentOrderId} (محاكاة محلية)`,
        'fa-circle-check'
      );
    }, 350);
  };

  const handleOpenOrderStatus = () => {
    if (!openOrder) return;
    setIsOrderStatusOpen(true);
    if (session.unreadNotifications.some((n) => !n.read)) {
      commitSession((prev) => ({
        ...prev,
        unreadNotifications: prev.unreadNotifications.map((n) => ({
          ...n,
          read: true,
        })),
      }));
    }
  };

  const handleOpenBill = () => {
    if (!openOrder) {
      showToast('لا توجد طلبات مرسلة لهذه الطاولة بعد', 'fa-circle-info');
      return;
    }
    setIsBillOpen(true);
  };

  const handleConfirmBillRequest = () => {
    if (!openOrder) return;
    commitSession((prev) => ({
      ...prev,
      orders: markOrderAsBillRequested(prev.orders, openOrder.id),
      billRequested: true,
      unreadNotifications: [
        pushLocalNotification(
          prev,
          `تم تسجيل طلب الفاتورة للطلب ${openOrder.id} محلياً.`
        ),
        ...prev.unreadNotifications,
      ],
    }));
    setIsBillOpen(false);
    showToast('تم تسجيل طلب الفاتورة محلياً (محاكاة تجريبية)', 'fa-receipt');
  };

  const handleOpenWaiter = () => {
    if (Date.now() < session.waiterCooldownUntil) {
      showToast('تم إرسال استدعاء قبل قليل، يرجى الانتظار قليلاً', 'fa-clock');
      return;
    }
    setIsWaiterOpen(true);
  };

  const handleConfirmWaiterCall = (reason: string, note: string) => {
    commitSession((prev) => ({
      ...prev,
      waiterCooldownUntil: Date.now() + WAITER_COOLDOWN_MS,
      waiterCalls: [
        {
          id: uid('wc'),
          tableId: table.id,
          tableName: table.name,
          reason,
          note,
          createdAt: nowTimeStr(),
          status: 'pending',
        },
        ...prev.waiterCalls,
      ],
      unreadNotifications: [
        pushLocalNotification(
          prev,
          `تم تسجيل استدعاء النادل (${reason}) محلياً.`
        ),
        ...prev.unreadNotifications,
      ],
    }));
    setIsWaiterOpen(false);
    showToast(
      `تم تسجيل استدعاء النادل محلياً (${reason})`,
      'fa-bell-concierge'
    );
  };

  const showCategoryView =
    searchQuery.trim() !== '' || activeCategoryId !== null;

  return (
    <>
      <div className="w-full flex justify-center items-start py-0 sm:py-6 px-0 sm:px-4 flex-grow">
        <div className="w-full max-w-[480px] min-h-[820px] bg-obsidian sm:rounded-[34px] border-0 sm:border sm:border-gold/30 shadow-[0_25px_80px_rgba(0,0,0,0.95)] overflow-hidden flex flex-col relative pb-28">
          <BannerHeader settings={RESTAURANT_SETTINGS} />

          <TableActionBar
            table={table}
            openOrder={openOrder}
            settings={RESTAURANT_SETTINGS}
            onOpenOrderStatus={handleOpenOrderStatus}
            onOpenWaiter={handleOpenWaiter}
            onOpenBill={handleOpenBill}
          />

          <SearchBar
            value={searchQuery}
            onChange={handleSearchChange}
            onClear={handleClearSearch}
          />

          <main className="flex-grow flex flex-col px-4 pb-6 pt-3">
            {showCategoryView ? (
              <CategoryItemsView
                categories={MENU_CATEGORIES}
                items={MENU_ITEMS}
                activeCategoryId={activeCategoryId}
                searchQuery={searchQuery}
                features={RESTAURANT_SETTINGS.features}
                onGoHome={handleGoHome}
                onSelectCategory={handleOpenCategory}
                onOpenItem={handleOpenItem}
              />
            ) : (
              <HomeCategoriesView
                categories={MENU_CATEGORIES}
                items={MENU_ITEMS}
                onSelectCategory={handleOpenCategory}
              />
            )}
          </main>

          <CartBar
            count={cartCount}
            grandTotal={cartTotals.grandTotal}
            onOpenCart={handleOpenCart}
          />
        </div>
      </div>

      {/* النوافذ المنبثقة */}
      <ItemDetailModal
        item={detailItem}
        editingCartItem={editingCartItem}
        modifierGroups={MODIFIER_GROUPS}
        features={RESTAURANT_SETTINGS.features}
        onClose={handleCloseItemDetail}
        onSave={handleSaveItemToCart}
        onToast={showToast}
      />

      <CartModal
        isOpen={isCartOpen}
        table={table}
        cart={session.cart}
        settings={RESTAURANT_SETTINGS}
        totals={cartTotals}
        activeCouponCode={session.activeCouponCode}
        isSubmittingOrder={isSubmittingOrder}
        onClose={() => setIsCartOpen(false)}
        onChangeQty={handleChangeCartQty}
        onRemoveItem={handleRemoveCartItem}
        onEditItem={handleEditCartItem}
        onApplyCoupon={handleApplyCoupon}
        onRemoveCoupon={handleRemoveCoupon}
        onConfirmSendOrder={handleConfirmSendOrder}
      />

      <OrderStatusModal
        isOpen={isOrderStatusOpen}
        order={openOrder}
        table={table}
        settings={RESTAURANT_SETTINGS}
        onClose={() => setIsOrderStatusOpen(false)}
        onOpenBill={handleOpenBill}
      />

      <BillModal
        isOpen={isBillOpen}
        order={openOrder}
        table={table}
        settings={RESTAURANT_SETTINGS}
        onClose={() => setIsBillOpen(false)}
        onConfirmBillRequest={handleConfirmBillRequest}
      />

      <WaiterModal
        isOpen={isWaiterOpen}
        onClose={() => setIsWaiterOpen(false)}
        onConfirm={handleConfirmWaiterCall}
      />

      <Toast toast={toast} />
    </>
  );
}
