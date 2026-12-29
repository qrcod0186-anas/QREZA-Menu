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
import { registerLocalTestBridge } from './services/externalUpdates';
import {
  loadTableSessionDetailed,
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
  markNotificationsAsRead,
  markOrderAsBillRequested,
  sendCartAsOrderBatch,
} from './utils/orders';
import { LiveCustomerApp } from './components/live/LiveCustomerApp';
import type {
  EndedSessionReason,
  FreshQrScanSignal,
} from './services/sessionService';
import type { RestaurantSettings } from './types/menu';
import { calculateTotals } from './utils/pricing';
import { QREZA_HOME_PATH } from './utils/sessionExit';
import {
  buildInternalQrPath,
  resolveQrFromLocation,
} from './utils/tableResolver';
import { sanitizeImageUrl } from './utils/url';

const START_SCREEN_SETTINGS: RestaurantSettings = {
  restaurantName: 'QREZA Menu',
  restaurantDesc: 'اطلب مباشرة من طاولتك بسهولة',
  bannerUrl: sanitizeImageUrl(undefined),
  isOpen: true,
  workingHours: '',
  features: {
    serviceFeeEnabled: false,
    taxEnabled: false,
    discountEnabled: false,
    couponsEnabled: false,
    addonsEnabled: true,
    sizesEnabled: true,
    notesEnabled: true,
    callWaiterEnabled: true,
    requestBillEnabled: true,
    showOrderStatusToCustomer: true,
    showPrepTime: true,
    showFeeBreakdownToCustomer: false,
    minOrderEnabled: false,
    itemAvailabilityTimeEnabled: false,
  },
  afterBillPolicy: 'warn_allow',
  pricing: {
    serviceFeeType: 'percent',
    serviceFeeValue: 0,
    taxPercent: 0,
    taxInclusive: true,
    discountType: 'fixed',
    discountValue: 0,
    discountScope: 'items',
    minOrderAmount: 0,
  },
  coupons: [],
};

export default function App() {
  const [locationState, setLocationState] = useState(() => ({
    pathname: typeof window !== 'undefined' ? window.location.pathname : '/',
    search: typeof window !== 'undefined' ? window.location.search : '',
  }));
  // إشارة المسح الفعلي بالكاميرا محفوظة في الذاكرة فقط وتُمسح عند أي تنقل أو Refresh
  const [freshScanSignal, setFreshScanSignal] = useState<FreshQrScanSignal | null>(
    null
  );
  const [homeNotice, setHomeNotice] = useState<ToastMessage | null>(null);
  const homeNoticeTimerRef = useRef<number | null>(null);

  const showHomeNotice = useCallback((message: string, icon = 'fa-receipt') => {
    setHomeNotice({ message, icon, id: Date.now() });
    if (homeNoticeTimerRef.current !== null) {
      window.clearTimeout(homeNoticeTimerRef.current);
    }
    homeNoticeTimerRef.current = window.setTimeout(() => {
      setHomeNotice(null);
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (homeNoticeTimerRef.current !== null) {
        window.clearTimeout(homeNoticeTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    const handlePopState = () => {
      setFreshScanSignal(null);
      setLocationState({
        pathname: window.location.pathname,
        search: window.location.search,
      });
    };
    window.addEventListener('popstate', handlePopState);
    return () => {
      window.removeEventListener('popstate', handlePopState);
    };
  }, []);

  const resolution = useMemo(
    () => resolveQrFromLocation(locationState.pathname, locationState.search),
    [locationState.pathname, locationState.search]
  );

  const handleNavigateToQr = useCallback(
    (token: string, scanSignal: FreshQrScanSignal) => {
      if (homeNoticeTimerRef.current !== null) {
        window.clearTimeout(homeNoticeTimerRef.current);
        homeNoticeTimerRef.current = null;
      }
      setHomeNotice(null);
      const nextPath = buildInternalQrPath(token);
      if (typeof window !== 'undefined') {
        window.history.pushState({}, '', nextPath);
      }
      setFreshScanSignal(scanSignal);
      setLocationState({ pathname: nextPath, search: '' });
    },
    []
  );

  // تحويل إجباري إلى الصفحة الرئيسية عند تأكيد إغلاق الجلسة أو الفاتورة من الخادم
  // يستخدم replaceState لتجنب حلقة العودة بالزر الخلفي، دون window.location.reload().
  const handleForceExitToHome = useCallback(
    (_reason: EndedSessionReason, message: string) => {
      const currentPathname =
        typeof window !== 'undefined' ? window.location.pathname : locationState.pathname;
      const currentSearch =
        typeof window !== 'undefined' ? window.location.search : locationState.search;

      if (
        currentPathname === QREZA_HOME_PATH &&
        locationState.pathname === QREZA_HOME_PATH &&
        !currentSearch &&
        !locationState.search &&
        !freshScanSignal
      ) {
        return;
      }

      if (typeof window !== 'undefined') {
        window.history.replaceState({}, '', QREZA_HOME_PATH);
      }
      setFreshScanSignal(null);
      setLocationState({ pathname: QREZA_HOME_PATH, search: '' });
      showHomeNotice(message, 'fa-receipt');
    },
    [freshScanSignal, locationState.pathname, locationState.search, showHomeNotice]
  );

  if (resolution.mode === 'preview') {
    return <PreviewCustomerApp tableResolution={resolution} />;
  }

  // على الصفحة الرئيسية "/" أو "/q/" أو عند غياب/عدم صلاحية رمز QR:
  // لا يتم تركيب LiveCustomerApp إطلاقًا — تُعرض شاشة البداية الفعلية فقط مع زر «مسح QR بالكاميرا»
  // دون زر «طلب النادل» أو المنيو أو السلة أو الفاتورة أو أي طلبات RPC.
  if (!resolution.qrPayload || resolution.reason) {
    return (
      <>
        <InvalidTableScreen
          settings={START_SCREEN_SETTINGS}
          reason={resolution.reason ?? 'missing'}
          rawParam={resolution.rawParam}
          onScanQrToken={handleNavigateToQr}
        />
        <Toast toast={homeNotice} />
      </>
    );
  }

  const activeScanSignal =
    freshScanSignal && freshScanSignal.token === resolution.qrPayload
      ? freshScanSignal
      : null;

  return (
    <>
      <LiveCustomerApp
        key={`${resolution.qrPayload}::${activeScanSignal?.nonce ?? 0}`}
        qrPayload={resolution.qrPayload}
        urlReason={resolution.reason}
        rawParam={resolution.rawParam}
        freshScanSignal={activeScanSignal}
        onNavigateToQr={handleNavigateToQr}
        onForceExitToHome={handleForceExitToHome}
      />
      <Toast toast={homeNotice} />
    </>
  );
}

function PreviewCustomerApp({
  tableResolution,
}: {
  tableResolution: ReturnType<typeof resolveQrFromLocation>;
}) {
  const table = tableResolution.table;

  const initialLoad = useMemo(
    () => (table ? loadTableSessionDetailed(table.id) : null),
    [table]
  );

  const [session, setSession] = useState<TableSessionState | null>(
    () => initialLoad?.session ?? null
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
  // مفتاح idempotency مستقر لنفس عملية إرسال السلة لمنع تكرار الدفعة عند إعادة المحاولة
  const pendingIdempotencyKeyRef = useRef<string | null>(null);
  const submittingLockRef = useRef(false);

  const showToast = useCallback((message: string, icon = 'fa-circle-check') => {
    setToast({ message, icon, id: Date.now() });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3600);
  }, []);

  useEffect(() => {
    if (initialLoad?.loadError) {
      showToast(initialLoad.loadError, 'fa-triangle-exclamation');
    }
  }, [initialLoad, showToast]);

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

  useEffect(() => {
    if (!table) return;
    return registerLocalTestBridge(table.id, (nextSession, message) => {
      setSession(nextSession);
      if (message) {
        showToast(message, 'fa-circle-exclamation');
      }
    });
  }, [table, showToast]);

  const commitSession = useCallback(
    (updater: (prev: TableSessionState) => TableSessionState) => {
      setSession((prev) => {
        if (!prev) return prev;
        const next = updater(prev);
        const saved = saveTableSession(next);
        if (!saved.ok) {
          showToast(
            saved.error ?? 'تعذر حفظ بيانات الزائر محلياً',
            'fa-triangle-exclamation'
          );
        }
        return next;
      });
    },
    [showToast]
  );

  if (!table || !session) {
    return (
      <InvalidTableScreen
        settings={RESTAURANT_SETTINGS}
        reason={tableResolution.reason ?? 'missing'}
        rawParam={tableResolution.rawParam}
        isPreviewMode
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

  const resetPendingIdempotencyKey = () => {
    pendingIdempotencyKeyRef.current = null;
  };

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
    resetPendingIdempotencyKey();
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
    resetPendingIdempotencyKey();
    commitSession((prev) => {
      const nextCart = changeCartItemQty(prev.cart, cartItemId, delta);
      if (nextCart.length === 0) {
        setIsCartOpen(false);
      }
      return { ...prev, cart: nextCart };
    });
  };

  const handleRemoveCartItem = (cartItemId: string) => {
    resetPendingIdempotencyKey();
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
    resetPendingIdempotencyKey();
    commitSession((prev) => ({
      ...prev,
      activeCouponCode: found.code,
    }));
    showToast(`تم تطبيق كود الخصم للدفعة القادمة: ${found.code}`);
    return true;
  };

  const handleRemoveCoupon = () => {
    resetPendingIdempotencyKey();
    commitSession((prev) => ({
      ...prev,
      activeCouponCode: null,
    }));
  };

  const handleConfirmSendOrder = () => {
    if (submittingLockRef.current || isSubmittingOrder) return;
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

    const idempotencyKey =
      pendingIdempotencyKeyRef.current ?? uid(`idem_${table.id}`);
    pendingIdempotencyKeyRef.current = idempotencyKey;

    submittingLockRef.current = true;
    setIsSubmittingOrder(true);

    submitTimerRef.current = window.setTimeout(() => {
      let sentOrderId = '';
      let sentBatchNumber = 1;
      let wasDuplicate = false;

      commitSession((prev) => {
        const result = sendCartAsOrderBatch(
          prev,
          table.id,
          prev.cart,
          prev.activeCouponCode,
          RESTAURANT_SETTINGS,
          idempotencyKey
        );

        if (result.duplicate) {
          wasDuplicate = true;
          return prev;
        }

        if (result.blockedReason || !result.order || !result.batch) {
          return prev;
        }

        sentOrderId = result.order.id;
        sentBatchNumber = result.batch.batchNumber;

        return {
          ...prev,
          orders: result.orders,
          activeOrderId: result.order.id,
          cart: [],
          billRequested: result.order.status === 'bill_requested',
          processedIdempotencyKeys: result.processedIdempotencyKeys,
          unreadNotifications: [
            {
              id: uid('notif'),
              type: 'order_batch',
              orderId: result.order.id,
              batchId: result.batch.id,
              message: `تم تسجيل الدفعة #${sentBatchNumber} ضمن الفاتورة ${sentOrderId} محلياً.`,
              createdAt: nowTimeStr(),
              read: false,
            },
            ...prev.unreadNotifications,
          ],
        };
      });

      submittingLockRef.current = false;
      setIsSubmittingOrder(false);

      if (wasDuplicate) {
        showToast('تم منع تكرار إرسال الدفعة نفسها', 'fa-shield-halved');
        return;
      }

      if (sentOrderId) {
        pendingIdempotencyKeyRef.current = null;
        setIsCartOpen(false);
        showToast(
          `تم تسجيل الدفعة #${sentBatchNumber} في الفاتورة ${sentOrderId} (محاكاة محلية)`,
          'fa-circle-check'
        );
      }
    }, 350);
  };

  const handleOpenOrderStatus = () => {
    if (!openOrder) return;
    setIsOrderStatusOpen(true);
  };

  const handleAcknowledgeNotification = (notificationId: string) => {
    commitSession((prev) => ({
      ...prev,
      unreadNotifications: markNotificationsAsRead(prev.unreadNotifications, {
        ids: [notificationId],
      }),
    }));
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
    let alreadyReq = false;

    commitSession((prev) => {
      const result = markOrderAsBillRequested(prev.orders, openOrder.id);
      if (result.alreadyRequested) {
        alreadyReq = true;
        return prev;
      }
      return {
        ...prev,
        orders: result.orders,
        billRequested: true,
        billRequestedAt: result.billRequestedAt,
        unreadNotifications: [
          {
            id: uid('notif'),
            type: 'bill_requested',
            orderId: openOrder.id,
            message: `تم تسجيل طلب الفاتورة للطلب ${openOrder.id} محلياً.`,
            createdAt: nowTimeStr(),
            read: false,
          },
          ...prev.unreadNotifications,
        ],
      };
    });

    setIsBillOpen(false);
    if (alreadyReq) {
      showToast('تم إرسال طلب الفاتورة بالفعل لهذه الطاولة', 'fa-circle-info');
    } else {
      showToast('تم تسجيل طلب الفاتورة محلياً (محاكاة تجريبية)', 'fa-receipt');
    }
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
        {
          id: uid('notif'),
          type: 'waiter_call',
          message: `تم تسجيل استدعاء النادل (${reason}) محلياً.`,
          createdAt: nowTimeStr(),
          read: false,
        },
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
            unreadNotifications={session.unreadNotifications}
            onOpenOrderStatus={handleOpenOrderStatus}
            onOpenWaiter={handleOpenWaiter}
            onOpenBill={handleOpenBill}
            onAcknowledgeNotification={handleAcknowledgeNotification}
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
        notifications={session.unreadNotifications}
        onClose={() => setIsOrderStatusOpen(false)}
        onOpenBill={handleOpenBill}
        onAcknowledgeNotification={handleAcknowledgeNotification}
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
