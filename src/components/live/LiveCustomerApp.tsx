import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { isSupabaseConfigured } from '../../lib/supabase';
import { fetchLiveMenu } from '../../services/menuService';
import {
  callWaiter,
  extractRpcErrorFromUnknown,
  fetchCustomerNotifications,
  fetchSharedInvoiceResult,
  markCustomerNotificationRead,
  requestTableBill,
  submitOrderBatch,
} from '../../services/orderRpcService';
import { subscribeToLiveChannels } from '../../services/realtimeService';
import {
  checkActiveSessionClosure,
  classifyExplicitSessionClosedError,
  clearLocalLiveCart,
  clearSessionHint,
  connectTableSession,
  IDENTITY_CHANGED_USER_MESSAGE,
  INVOICE_CLOSED_USER_MESSAGE,
  loadLocalLiveCart,
  markSessionEnded,
  RESTORE_UNCONFIRMED_USER_MESSAGE,
  saveLocalLiveCart,
  SESSION_CLOSED_USER_MESSAGE,
  TABLE_CLOSED_USER_MESSAGE,
  type EndedSessionReason,
  type FreshQrScanSignal,
} from '../../services/sessionService';
import type { RealtimeCloseReason } from '../../services/realtimeService';
import {
  createForcedExitCoordinator,
  getForcedRedirectReason,
  processMenuRefreshDecision,
  SESSION_ENDED_REDIRECT_MESSAGE,
  type ForcedExitCoordinator,
  type ServerClosureCheckOutcome,
} from '../../utils/sessionExit';
import type {
  CartItem,
  FeatureFlags,
  MenuCategory,
  MenuItem,
  ModifierGroup,
  RestaurantSettings,
  RestaurantTable,
  ToastMessage,
  TotalsBreakdown,
} from '../../types/menu';
import type {
  CustomerNotification,
  LiveTableSession,
  SharedInvoiceData,
} from '../../types/supabase';
import {
  changeCartItemQty,
  getCartItemsCount,
  removeCartItemById,
  upsertCartItem,
} from '../../utils/cart';
import { sanitizeImageUrl } from '../../utils/url';
import { generateUUID } from '../../utils/uuid';
import { BannerHeader } from '../BannerHeader';
import { CartBar } from '../CartBar';
import { CategoryItemsView } from '../CategoryItemsView';
import { HomeCategoriesView } from '../HomeCategoriesView';
import { InvalidTableScreen } from '../InvalidTableScreen';
import { SearchBar } from '../SearchBar';
import { Toast } from '../Toast';
import { CartModal } from '../modals/CartModal';
import { ItemDetailModal } from '../modals/ItemDetailModal';
import { WaiterModal } from '../modals/WaiterModal';
import { LiveBillModal } from './LiveBillModal';
import { LiveOrderStatusModal } from './LiveOrderStatusModal';
import { LiveTableActionBar } from './LiveTableActionBar';
import { SessionClosingOverlay } from './SessionClosingOverlay';

interface LiveCustomerAppProps {
  qrPayload: string | null;
  urlReason: 'missing' | 'invalid' | null;
  rawParam: string | null;
  freshScanSignal?: FreshQrScanSignal | null;
  onNavigateToQr?: (token: string, scanSignal: FreshQrScanSignal) => void;
  onForceExitToHome?: (reason: EndedSessionReason, message: string) => void;
}

const LIVE_FEATURES: FeatureFlags = {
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
};

function buildLiveSettings(session: LiveTableSession | null): RestaurantSettings {
  return {
    restaurantName: session?.restaurantName || 'QREZA Menu',
    restaurantDesc: session?.restaurantDesc || 'اطلب مباشرة من طاولتك بسهولة',
    bannerUrl: sanitizeImageUrl(session?.bannerUrl),
    isOpen: session?.isOpen ?? true,
    workingHours: session?.workingHours || '',
    features: LIVE_FEATURES,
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
}

function buildCartEstimate(cart: CartItem[]): TotalsBreakdown {
  const rawSum = cart.reduce((sum, item) => sum + item.unitPrice * item.qty, 0);
  const rounded = Math.round((rawSum + Number.EPSILON) * 100) / 100;
  return {
    subtotal: rounded,
    discountAmount: 0,
    couponDiscount: 0,
    serviceFee: 0,
    taxAmount: 0,
    taxInclusive: true,
    grandTotal: rounded,
    showBreakdown: false,
  };
}

export function LiveCustomerApp({
  qrPayload,
  urlReason,
  rawParam,
  freshScanSignal,
  onNavigateToQr,
  onForceExitToHome,
}: LiveCustomerAppProps) {
  const configured = isSupabaseConfigured();

  const [bootState, setBootState] = useState<
    | 'loading'
    | 'ready'
    | 'closed'
    | 'session_closed'
    | 'invoice_closed'
    | 'restore_unconfirmed'
    | 'identity_changed'
    | 'auth_error'
    | 'error'
  >(() => {
    if (!qrPayload || urlReason) return 'error';
    if (!configured) return 'error';
    return 'loading';
  });
  const [bootError, setBootError] = useState<string | null>(null);
  const [closingState, setClosingState] = useState<{
    reason: EndedSessionReason;
    deadlineAt: number;
    secondsLeft: 1 | 2 | 3;
  } | null>(null);
  const [session, setSession] = useState<LiveTableSession | null>(null);

  const [categories, setCategories] = useState<MenuCategory[]>([]);
  const [items, setItems] = useState<MenuItem[]>([]);
  const [modifierGroups, setModifierGroups] = useState<ModifierGroup[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);

  const [invoice, setInvoice] = useState<SharedInvoiceData | null>(null);
  const [notifications, setNotifications] = useState<CustomerNotification[]>([]);

  const [cart, setCart] = useState<CartItem[]>([]);
  const pendingIdempotencyKeyRef = useRef<string | null>(null);

  const [activeCategoryId, setActiveCategoryId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');

  const [detailItem, setDetailItem] = useState<MenuItem | null>(null);
  const [editingCartItem, setEditingCartItem] = useState<CartItem | null>(null);
  const [isCartOpen, setIsCartOpen] = useState(false);
  const [isOrderStatusOpen, setIsOrderStatusOpen] = useState(false);
  const [isBillOpen, setIsBillOpen] = useState(false);
  const [isWaiterOpen, setIsWaiterOpen] = useState(false);

  const [isSubmittingOrder, setIsSubmittingOrder] = useState(false);
  const [isRequestingBill, setIsRequestingBill] = useState(false);
  const [waiterCooldownUntil, setWaiterCooldownUntil] = useState(0);
  const submittingLockRef = useRef(false);

  const [toast, setToast] = useState<ToastMessage | null>(null);
  const toastTimerRef = useRef<number | null>(null);
  const seenRejectedIdsRef = useRef<Set<string>>(new Set());
  // يمنع إعادة استخدام نفس إشارة المسح عند الضغط على Retry بعد استهلاكها
  const consumedScanNonceRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const realtimeCleanupRef = useRef<(() => void) | null>(null);
  const exitCoordinatorRef = useRef<ForcedExitCoordinator | null>(null);
  const activeSessionRef = useRef<LiveTableSession | null>(null);
  const prevMenuCountRef = useRef<number>(0);
  const closureVerifyInFlightRef = useRef<boolean>(false);
  const onForceExitToHomeRef = useRef(onForceExitToHome);

  useEffect(() => {
    onForceExitToHomeRef.current = onForceExitToHome;
  }, [onForceExitToHome]);

  useEffect(() => {
    activeSessionRef.current = session;
  }, [session]);

  const cleanupRealtimeSubscriptions = useCallback(() => {
    const cleanup = realtimeCleanupRef.current;
    realtimeCleanupRef.current = null;
    if (cleanup) {
      cleanup();
    }
  }, []);

  const clearLiveSessionUi = useCallback(() => {
    activeSessionRef.current = null;
    prevMenuCountRef.current = 0;
    closureVerifyInFlightRef.current = false;
    seenRejectedIdsRef.current.clear();
    submittingLockRef.current = false;
    pendingIdempotencyKeyRef.current = null;
    setSession(null);
    setInvoice(null);
    setCategories([]);
    setItems([]);
    setModifierGroups([]);
    setMenuLoading(false);
    setNotifications([]);
    setCart([]);
    setActiveCategoryId(null);
    setSearchQuery('');
    setDetailItem(null);
    setEditingCartItem(null);
    setIsSubmittingOrder(false);
    setIsRequestingBill(false);
    setWaiterCooldownUntil(0);
    setIsCartOpen(false);
    setIsOrderStatusOpen(false);
    setIsBillOpen(false);
    setIsWaiterOpen(false);
  }, []);

  const triggerForcedExitToHome = useCallback(
    (reason: EndedSessionReason, exitDeadlineAt?: number) => {
      if (!exitCoordinatorRef.current) {
        exitCoordinatorRef.current = createForcedExitCoordinator({
          cleanupRealtime: cleanupRealtimeSubscriptions,
          clearUiState: clearLiveSessionUi,
          onCountdownTick: (exitReason, secondsLeft, deadlineAt) => {
            if (!isMountedRef.current) return;
            setClosingState({ reason: exitReason, deadlineAt, secondsLeft });
          },
          navigateHome: (exitReason, message) => {
            if (!isMountedRef.current) return;
            if (onForceExitToHomeRef.current) {
              onForceExitToHomeRef.current(exitReason, message);
              return;
            }
            setClosingState(null);
            setBootError(message);
            setBootState(exitReason);
          },
        });
      }
      exitCoordinatorRef.current.trigger(
        reason,
        SESSION_ENDED_REDIRECT_MESSAGE,
        exitDeadlineAt
      );
    },
    [cleanupRealtimeSubscriptions, clearLiveSessionUi]
  );

  const showToast = useCallback((message: string, icon = 'fa-circle-check') => {
    setToast({ message, icon, id: Date.now() });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 3800);
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      exitCoordinatorRef.current?.cancel();
      cleanupRealtimeSubscriptions();
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, [cleanupRealtimeSubscriptions]);

  const handleSessionClosed = useCallback(
    (
      reason: RealtimeCloseReason,
      activeQrPayload?: string,
      activeSessionId?: string,
      activeAuthUid?: string
    ) => {
      // 1) حفظ علامة الإغلاق وموعد exitDeadlineAt أولًا قبل أي تنظيف أو تحويل
      if (
        activeQrPayload &&
        activeAuthUid &&
        (reason === 'session_closed' || reason === 'invoice_closed')
      ) {
        const marker = markSessionEnded(activeQrPayload, activeAuthUid, reason);
        // 2) تفعيل شاشة الإغلاق وبدء العدّ التنازلي فورًا ثم تنظيف Realtime/الواجهة بأمان
        triggerForcedExitToHome(reason, marker?.exitDeadlineAt);
        try {
          clearSessionHint(activeQrPayload);
          if (activeSessionId) clearLocalLiveCart(activeSessionId);
        } catch {
          // لا نمنع شاشة الإغلاق إذا فشل تنظيف التخزين المحلي
        }
        return;
      }

      if (reason === 'invoice_closed' || reason === 'session_closed') {
        triggerForcedExitToHome(reason);
        try {
          if (activeQrPayload) clearSessionHint(activeQrPayload);
          if (activeSessionId) clearLocalLiveCart(activeSessionId);
        } catch {
          // تجاهل
        }
        return;
      }

      try {
        if (activeQrPayload) clearSessionHint(activeQrPayload);
        if (activeSessionId) clearLocalLiveCart(activeSessionId);
      } catch {
        // تجاهل
      }
      cleanupRealtimeSubscriptions();
      clearLiveSessionUi();
      setBootError(TABLE_CLOSED_USER_MESSAGE);
      setBootState('closed');
    },
    [cleanupRealtimeSubscriptions, clearLiveSessionUi, triggerForcedExitToHome]
  );

  const handleRpcErrorIfClosed = useCallback(
    (rpcError: unknown, activeSession: LiveTableSession | null): EndedSessionReason | null => {
      if (!activeSession || !rpcError || typeof rpcError !== 'object') return null;
      const closedReason = classifyExplicitSessionClosedError(
        rpcError as Parameters<typeof classifyExplicitSessionClosedError>[0]
      );
      if (!closedReason) return null;
      handleSessionClosed(
        closedReason,
        activeSession.qrPayload,
        activeSession.sessionId,
        activeSession.authUid
      );
      return closedReason;
    },
    [handleSessionClosed]
  );

  const refreshInvoice = useCallback(
    async (
      activeSession: LiveTableSession,
      options?: { silent?: boolean }
    ): Promise<ServerClosureCheckOutcome> => {
      try {
        const result = await fetchSharedInvoiceResult(activeSession.sessionId);
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) {
          return 'unconfirmed';
        }
        if (result.closureReason) {
          handleSessionClosed(
            result.closureReason,
            activeSession.qrPayload,
            activeSession.sessionId,
            activeSession.authUid
          );
          return result.closureReason;
        }
        if (result.invoice && result.confirmedOpen) {
          setInvoice(result.invoice);
          return 'open';
        }
        return 'unconfirmed';
      } catch (err) {
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) {
          return 'unconfirmed';
        }
        const closedReason = handleRpcErrorIfClosed(
          extractRpcErrorFromUnknown(err),
          activeSession
        );
        if (closedReason) {
          return closedReason;
        }
        if (!options?.silent) {
          showToast(
            err instanceof Error ? err.message : 'تعذر تحديث الفاتورة المشتركة.',
            'fa-triangle-exclamation'
          );
        }
        return 'unconfirmed';
      }
    },
    [handleRpcErrorIfClosed, handleSessionClosed, showToast]
  );

  const verifyServerClosureOnEmptyMenu = useCallback(
    async (activeSession: LiveTableSession): Promise<ServerClosureCheckOutcome> => {
      const invoiceOutcome = await refreshInvoice(activeSession, { silent: true });
      if (
        invoiceOutcome === 'invoice_closed' ||
        invoiceOutcome === 'session_closed' ||
        invoiceOutcome === 'table_closed'
      ) {
        return invoiceOutcome;
      }

      // فحص حالة الجلسة عبر restore_session_customer_v1 (قراءة فقط دون join_or_create)
      const sessionOutcome = await checkActiveSessionClosure(
        activeSession.sessionId,
        activeSession.qrPayload,
        activeSession.authUid
      );
      if (
        sessionOutcome === 'invoice_closed' ||
        sessionOutcome === 'session_closed' ||
        sessionOutcome === 'table_closed'
      ) {
        return sessionOutcome;
      }

      if (invoiceOutcome === 'open' && sessionOutcome === 'open') {
        return 'open';
      }
      return 'unconfirmed';
    },
    [refreshInvoice]
  );

  const refreshMenu = useCallback(
    async (restaurantId: string) => {
      try {
        setMenuLoading(true);
        const menu = await fetchLiveMenu(restaurantId);
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
        const activeSession = activeSessionRef.current;

        await processMenuRefreshDecision({
          previousCategoryCount: prevMenuCountRef.current,
          nextMenu: menu,
          hasActiveSession: Boolean(activeSession),
          isVerificationInFlight: closureVerifyInFlightRef.current,
          isExitTriggered: () =>
            !isMountedRef.current || Boolean(exitCoordinatorRef.current?.hasTriggered()),
          setVerificationInFlight: (inFlight) => {
            closureVerifyInFlightRef.current = inFlight;
          },
          verifyServerClosure: async () => {
            if (!activeSession) return 'unconfirmed';
            return verifyServerClosureOnEmptyMenu(activeSession);
          },
          onApplyMenu: (nextMenu) => {
            prevMenuCountRef.current = nextMenu.categories.length;
            // لا نمسح السلة أبداً عند تحديث المنيو
            setCategories(nextMenu.categories);
            setItems(nextMenu.items);
            setModifierGroups(nextMenu.modifierGroups);
          },
          onConfirmClose: (reason) => {
            if (!activeSession) return;
            handleSessionClosed(
              reason,
              activeSession.qrPayload,
              activeSession.sessionId,
              activeSession.authUid
            );
          },
        });
      } catch (err) {
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
        showToast(
          err instanceof Error ? err.message : 'تعذر تحديث المنيو حالياً.',
          'fa-triangle-exclamation'
        );
      } finally {
        if (isMountedRef.current && !exitCoordinatorRef.current?.hasTriggered()) {
          setMenuLoading(false);
        }
      }
    },
    [handleSessionClosed, showToast, verifyServerClosureOnEmptyMenu]
  );

  const refreshNotifications = useCallback(
    async (sessionId: string) => {
      try {
        const list = await fetchCustomerNotifications(sessionId);
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
        setNotifications(list);
        for (const notif of list) {
          if (
            !notif.isRead &&
            notif.isRejectedItem &&
            !seenRejectedIdsRef.current.has(notif.id)
          ) {
            seenRejectedIdsRef.current.add(notif.id);
            showToast(notif.message, 'fa-circle-exclamation');
          }
        }
      } catch (err) {
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
        handleRpcErrorIfClosed(
          extractRpcErrorFromUnknown(err),
          activeSessionRef.current
        );
      }
    },
    [handleRpcErrorIfClosed, showToast]
  );

  const bootstrap = useCallback(async () => {
    if (!qrPayload || urlReason || !configured) return;
    if (exitCoordinatorRef.current?.hasTriggered()) return;
    setBootState('loading');
    setBootError(null);

    // تُمرّر إشارة المسح الفعلي مرة واحدة فقط بعد نجاح مسح QR بالكاميرا؛
    // أما Refresh وRetry وتعديل URL فلا تحمل إشارة صالحة ولا تتجاوز علامة انتهاء الجلسة.
    let signalForAttempt: FreshQrScanSignal | null = null;
    if (
      freshScanSignal &&
      freshScanSignal.token === qrPayload &&
      freshScanSignal.source === 'camera_qr_scan' &&
      consumedScanNonceRef.current !== freshScanSignal.nonce
    ) {
      consumedScanNonceRef.current = freshScanSignal.nonce;
      signalForAttempt = freshScanSignal;
    }

    const result = await connectTableSession(qrPayload, {
      freshScanSignal: signalForAttempt,
    });
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;

    if (result.diagnostic && typeof console !== 'undefined' && console.warn) {
      console.warn('[QREZA Menu] Session connection diagnostic:', {
        stage: result.diagnostic.stage,
        code: result.diagnostic.code,
        rawMessage: result.diagnostic.rawMessage,
        details: result.diagnostic.details,
        hint: result.diagnostic.hint,
      });
    }

    if (result.isClosed && result.errorKind === 'table_closed') {
      cleanupRealtimeSubscriptions();
      clearLiveSessionUi();
      setBootError(TABLE_CLOSED_USER_MESSAGE);
      setBootState('closed');
      return;
    }

    const forcedRedirectReason = getForcedRedirectReason(result.errorKind);
    if (forcedRedirectReason) {
      triggerForcedExitToHome(forcedRedirectReason, result.exitDeadlineAt);
      return;
    }

    if (result.errorKind === 'restore_unconfirmed') {
      setSession(null);
      setBootError(result.error || RESTORE_UNCONFIRMED_USER_MESSAGE);
      setBootState('restore_unconfirmed');
      return;
    }
    if (result.errorKind === 'identity_changed') {
      setSession(null);
      setBootError(result.error || IDENTITY_CHANGED_USER_MESSAGE);
      setBootState('identity_changed');
      return;
    }
    if (result.errorKind === 'auth') {
      setSession(null);
      setBootError(result.error || 'تعذر تأمين جلسة الزائر.');
      setBootState('auth_error');
      return;
    }
    if (!result.session) {
      setSession(null);
      setBootError(result.error || 'تعذر الاتصال بالطاولة.');
      setBootState('error');
      return;
    }

    const active = result.session;
    activeSessionRef.current = active;
    prevMenuCountRef.current = 0;
    const savedCart = loadLocalLiveCart(active.sessionId);
    setCart(savedCart.items);
    pendingIdempotencyKeyRef.current = savedCart.pendingIdempotencyKey;

    setSession(active);
    setBootState('ready');

    await Promise.all([
      refreshMenu(active.restaurantId),
      refreshInvoice(active),
      refreshNotifications(active.sessionId),
    ]);
  }, [
    configured,
    freshScanSignal,
    qrPayload,
    urlReason,
    cleanupRealtimeSubscriptions,
    clearLiveSessionUi,
    triggerForcedExitToHome,
    refreshMenu,
    refreshInvoice,
    refreshNotifications,
  ]);

  useEffect(() => {
    void bootstrap();
  }, [bootstrap]);

  // الاشتراك في قنوات Realtime الخاصة المطلوبة
  useEffect(() => {
    if (!session) return;
    let isMounted = true;

    void subscribeToLiveChannels({
      sessionId: session.sessionId,
      restaurantId: session.restaurantId,
      authUid: session.authUid,
      onSessionUpdate: ({ isClosed, closeReason }) => {
        if (!isMounted || exitCoordinatorRef.current?.hasTriggered()) return;
        if (closeReason === 'table_closed' || isClosed) {
          handleSessionClosed(
            'table_closed',
            session.qrPayload,
            session.sessionId,
            session.authUid
          );
          return;
        }
        if (closeReason === 'session_closed' || closeReason === 'invoice_closed') {
          handleSessionClosed(
            closeReason,
            session.qrPayload,
            session.sessionId,
            session.authUid
          );
          return;
        }
        void refreshInvoice(session);
      },
      onMenuUpdate: () => {
        if (!isMounted || exitCoordinatorRef.current?.hasTriggered()) return;
        void refreshMenu(session.restaurantId);
      },
      onCustomerUpdate: () => {
        if (!isMounted || exitCoordinatorRef.current?.hasTriggered()) return;
        void refreshNotifications(session.sessionId);
        void refreshInvoice(session);
      },
    }).then((unsub) => {
      if (!isMounted || exitCoordinatorRef.current?.hasTriggered()) {
        unsub();
      } else {
        cleanupRealtimeSubscriptions();
        realtimeCleanupRef.current = unsub;
      }
    });

    return () => {
      isMounted = false;
      cleanupRealtimeSubscriptions();
    };
  }, [
    session,
    cleanupRealtimeSubscriptions,
    handleSessionClosed,
    refreshInvoice,
    refreshMenu,
    refreshNotifications,
  ]);

  // إعادة تحميل البيانات عند عودة الشبكة أو فتح التبويب مجدداً
  useEffect(() => {
    if (!session) return;
    const reloadAll = () => {
      if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
      void refreshInvoice(session);
      void refreshMenu(session.restaurantId);
      void refreshNotifications(session.sessionId);
    };
    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        reloadAll();
      }
    };
    window.addEventListener('online', reloadAll);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', reloadAll);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [session, refreshInvoice, refreshMenu, refreshNotifications]);

  const liveSettings = useMemo(() => buildLiveSettings(session), [session]);
  const liveTable: RestaurantTable | null = useMemo(
    () =>
      session
        ? {
            id: session.tableId,
            number: session.tableNumber || session.tableName,
            name: session.tableName,
            seats: 4,
            status: 'occupied',
          }
        : null,
    [session]
  );

  const persistCart = useCallback(
    (nextItems: CartItem[], nextIdempotencyKey: string | null) => {
      setCart(nextItems);
      pendingIdempotencyKeyRef.current = nextIdempotencyKey;
      if (session) {
        saveLocalLiveCart(session.sessionId, {
          items: nextItems,
          pendingIdempotencyKey: nextIdempotencyKey,
        });
      }
    },
    [session]
  );

  if (!qrPayload || urlReason) {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason={urlReason ?? 'missing'}
        rawParam={rawParam}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  // فور بدء مسار الخروج الإجباري، تُزال جميع عناصر واجهة المطعم نهائيًا ولا يظهر إلا مؤقت الخروج
  if (closingState) {
    return (
      <div className="min-h-screen w-full bg-obsidian flex items-center justify-center">
        <SessionClosingOverlay secondsLeft={closingState.secondsLeft} />
      </div>
    );
  }

  if (!configured) {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="config_missing"
        rawParam={rawParam}
        errorMessage="يرجى ضبط متغيرات VITE_SUPABASE_URL و VITE_SUPABASE_ANON_KEY للاتصال بقاعدة بيانات Supabase DEV."
      />
    );
  }

  if (bootState === 'loading') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="loading"
        rawParam={rawParam}
      />
    );
  }

  if (bootState === 'closed') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="closed"
        rawParam={rawParam}
        errorMessage={bootError || TABLE_CLOSED_USER_MESSAGE}
        onRetry={() => void bootstrap()}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  if (bootState === 'session_closed') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="session_closed"
        rawParam={rawParam}
        errorMessage={bootError || SESSION_CLOSED_USER_MESSAGE}
        onRetry={() => void bootstrap()}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  if (bootState === 'invoice_closed') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="invoice_closed"
        rawParam={rawParam}
        errorMessage={bootError}
        onRetry={() => void bootstrap()}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  if (bootState === 'restore_unconfirmed') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="restore_unconfirmed"
        rawParam={rawParam}
        errorMessage={bootError || RESTORE_UNCONFIRMED_USER_MESSAGE}
        onRetry={() => void bootstrap()}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  if (bootState === 'identity_changed') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="identity_changed"
        rawParam={rawParam}
        errorMessage={bootError || IDENTITY_CHANGED_USER_MESSAGE}
        onRetry={() => void bootstrap()}
        onScanQrToken={onNavigateToQr}
      />
    );
  }

  if (bootState === 'auth_error') {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="auth_error"
        rawParam={rawParam}
        errorMessage={bootError}
        onRetry={() => void bootstrap()}
      />
    );
  }

  if (bootState === 'error' || !session || !liveTable) {
    return (
      <InvalidTableScreen
        settings={liveSettings}
        reason="network_error"
        rawParam={rawParam}
        errorMessage={bootError}
        onRetry={() => void bootstrap()}
      />
    );
  }

  const cartCount = getCartItemsCount(cart);
  const cartEstimate = buildCartEstimate(cart);
  const showCategoryView =
    searchQuery.trim() !== '' || activeCategoryId !== null;

  const handleOpenItem = (item: MenuItem) => {
    setEditingCartItem(null);
    setDetailItem(item);
  };

  const handleEditCartItem = (entry: CartItem) => {
    const found = items.find((i) => i.id === entry.itemId);
    if (!found) {
      showToast('هذا الصنف لم يعد متاحاً للتعديل في المنيو الحالي', 'fa-circle-info');
      return;
    }
    setEditingCartItem(entry);
    setDetailItem(found);
  };

  const handleSaveItemToCart = (entry: CartItem, isEditing: boolean) => {
    const nextCart = upsertCartItem(
      cart,
      entry,
      isEditing ? entry.cartItemId : null
    );
    // تعديل محتوى السلة ينشئ محاولة إرسال جديدة بمفتاح جديد
    persistCart(nextCart, null);
    setDetailItem(null);
    setEditingCartItem(null);
    showToast(
      isEditing
        ? 'تم تحديث الصنف في السلة'
        : `تمت إضافة "${entry.name}" إلى السلة`
    );
  };

  const handleChangeCartQty = (cartItemId: string, delta: number) => {
    const nextCart = changeCartItemQty(cart, cartItemId, delta);
    persistCart(nextCart, null);
    if (nextCart.length === 0) {
      setIsCartOpen(false);
    }
  };

  const handleRemoveCartItem = (cartItemId: string) => {
    const nextCart = removeCartItemById(cart, cartItemId);
    persistCart(nextCart, null);
    if (nextCart.length === 0) {
      setIsCartOpen(false);
    }
  };

  const handleOpenCart = () => {
    if (cart.length === 0) {
      showToast('السلة فارغة، أضف أصنافاً أولاً', 'fa-circle-info');
      return;
    }
    setIsCartOpen(true);
  };

  const handleConfirmSendOrder = async () => {
    if (submittingLockRef.current || isSubmittingOrder) return;
    if (cart.length === 0) {
      showToast('لا يمكن إرسال طلب فارغ', 'fa-circle-exclamation');
      return;
    }

    // مفتاح idempotency مستقر لنفس المحاولة حتى نجاح الإرسال أو تغيير السلة
    const idempotencyKey = pendingIdempotencyKeyRef.current ?? generateUUID();
    persistCart(cart, idempotencyKey);

    submittingLockRef.current = true;
    setIsSubmittingOrder(true);

    try {
      const result = await submitOrderBatch(
        session.sessionId,
        idempotencyKey,
        cart
      );

      if (!result.success) {
        if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
        if (handleRpcErrorIfClosed(result.rpcError, session)) return;
        // نحتفظ بالسلة ومفتاح idempotency لإعادة المحاولة بأمان
        showToast(
          result.error || 'تعذر إرسال الطلب. تم الاحتفاظ بالسلة للمحاولة مجدداً.',
          'fa-triangle-exclamation'
        );
        return;
      }

      // تفريغ السلة فقط بعد تأكيد نجاح الخادم
      clearLocalLiveCart(session.sessionId);
      setCart([]);
      pendingIdempotencyKeyRef.current = null;
      setIsCartOpen(false);

      showToast(
        result.duplicate
          ? 'تم التأكد من استلام الطلب مسبقاً دون تكرار'
          : 'تم إرسال الطلب بنجاح',
        result.duplicate ? 'fa-shield-halved' : 'fa-circle-check'
      );

      await Promise.all([
        refreshInvoice(session),
        refreshNotifications(session.sessionId),
      ]);
    } finally {
      submittingLockRef.current = false;
      setIsSubmittingOrder(false);
    }
  };

  const handleConfirmBillRequest = async () => {
    if (isRequestingBill || exitCoordinatorRef.current?.hasTriggered()) return;
    setIsRequestingBill(true);
    try {
      const res = await requestTableBill(session.sessionId);
      if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
      if (!res.success) {
        if (handleRpcErrorIfClosed(res.rpcError, session)) return;
        showToast(
          res.error || 'تعذر إرسال طلب الفاتورة حالياً.',
          'fa-triangle-exclamation'
        );
        return;
      }
      setIsBillOpen(false);
      showToast('تم إرسال طلب الفاتورة بنجاح', 'fa-receipt');
      await refreshInvoice(session);
    } finally {
      if (isMountedRef.current && !exitCoordinatorRef.current?.hasTriggered()) {
        setIsRequestingBill(false);
      }
    }
  };

  const handleOpenWaiter = () => {
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
    const remainingSec = Math.ceil((waiterCooldownUntil - Date.now()) / 1000);
    if (remainingSec > 0) {
      showToast(
        `تم إرسال استدعاء قبل قليل، يرجى الانتظار ${remainingSec} ثانية`,
        'fa-clock'
      );
      return;
    }
    setIsWaiterOpen(true);
  };

  const handleConfirmWaiterCall = async (reason: string, note: string) => {
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
    const res = await callWaiter(session.sessionId, reason, note);
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
    if (!res.success) {
      if (handleRpcErrorIfClosed(res.rpcError, session)) return;
      if (res.cooldownSeconds && res.cooldownSeconds > 0) {
        setWaiterCooldownUntil(Date.now() + res.cooldownSeconds * 1000);
      }
      showToast(
        res.error || 'تعذر استدعاء النادل حالياً.',
        'fa-triangle-exclamation'
      );
      return;
    }
    if (res.cooldownSeconds && res.cooldownSeconds > 0) {
      setWaiterCooldownUntil(Date.now() + res.cooldownSeconds * 1000);
    }
    setIsWaiterOpen(false);
    showToast(`تم استدعاء النادل (${reason})`, 'fa-bell-concierge');
  };

  const handleMarkNotificationRead = async (notificationId: string) => {
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
    const res = await markCustomerNotificationRead(notificationId);
    if (!isMountedRef.current || exitCoordinatorRef.current?.hasTriggered()) return;
    if (!res.success) {
      if (handleRpcErrorIfClosed(res.rpcError, session)) return;
      showToast(
        res.error || 'تعذر تحديث حالة الإشعار.',
        'fa-triangle-exclamation'
      );
      return;
    }
    setNotifications((prev) =>
      prev.map((n) => (n.id === notificationId ? { ...n, isRead: true } : n))
    );
  };

  return (
    <>
      <div className="w-full flex justify-center items-start py-0 sm:py-6 px-0 sm:px-4 flex-grow">
        <div className="w-full max-w-[480px] min-h-[820px] bg-obsidian sm:rounded-[34px] border-0 sm:border sm:border-gold/30 shadow-[0_25px_80px_rgba(0,0,0,0.95)] overflow-hidden flex flex-col relative pb-28">
          <BannerHeader settings={liveSettings} />

          <LiveTableActionBar
            session={session}
            invoice={invoice}
            notifications={notifications}
            onOpenOrderStatus={() => setIsOrderStatusOpen(true)}
            onOpenWaiter={handleOpenWaiter}
            onOpenBill={() => setIsBillOpen(true)}
            onMarkNotificationRead={(id) => void handleMarkNotificationRead(id)}
          />

          <SearchBar
            value={searchQuery}
            onChange={setSearchQuery}
            onClear={() => setSearchQuery('')}
          />

          <main className="flex-grow flex flex-col px-4 pb-6 pt-3">
            {menuLoading && categories.length === 0 ? (
              <div className="flex-grow flex flex-col items-center justify-center py-16 text-gold-light text-xs gap-3">
                <i className="fa-solid fa-circle-notch fa-spin text-2xl text-gold" />
                <span>جاري تحميل المنيو...</span>
              </div>
            ) : categories.length === 0 ? (
              <div className="flex-grow flex flex-col items-center justify-center py-16 text-neutral-400 text-xs gap-2 text-center">
                <i className="fa-solid fa-utensils text-2xl text-gold/60" />
                <span>لا توجد أصناف متاحة في المنيو حالياً.</span>
              </div>
            ) : showCategoryView ? (
              <CategoryItemsView
                categories={categories}
                items={items}
                activeCategoryId={activeCategoryId}
                searchQuery={searchQuery}
                features={LIVE_FEATURES}
                onGoHome={() => {
                  setActiveCategoryId(null);
                  setSearchQuery('');
                }}
                onSelectCategory={(categoryId) => {
                  setActiveCategoryId(categoryId);
                  setSearchQuery('');
                }}
                onOpenItem={handleOpenItem}
              />
            ) : (
              <HomeCategoriesView
                categories={categories}
                items={items}
                onSelectCategory={(categoryId) => {
                  setActiveCategoryId(categoryId);
                  setSearchQuery('');
                }}
              />
            )}
          </main>

          <CartBar
            count={cartCount}
            grandTotal={cartEstimate.grandTotal}
            onOpenCart={handleOpenCart}
          />
        </div>
      </div>

      <ItemDetailModal
        item={detailItem}
        editingCartItem={editingCartItem}
        modifierGroups={modifierGroups}
        features={LIVE_FEATURES}
        onClose={() => {
          setDetailItem(null);
          setEditingCartItem(null);
        }}
        onSave={handleSaveItemToCart}
        onToast={showToast}
      />

      <CartModal
        isOpen={isCartOpen}
        table={liveTable}
        cart={cart}
        settings={liveSettings}
        totals={cartEstimate}
        activeCouponCode={null}
        isSubmittingOrder={isSubmittingOrder}
        isLiveMode
        onClose={() => setIsCartOpen(false)}
        onChangeQty={handleChangeCartQty}
        onRemoveItem={handleRemoveCartItem}
        onEditItem={handleEditCartItem}
        onApplyCoupon={() => false}
        onRemoveCoupon={() => undefined}
        onConfirmSendOrder={() => void handleConfirmSendOrder()}
      />

      <LiveOrderStatusModal
        isOpen={isOrderStatusOpen}
        session={session}
        invoice={invoice}
        notifications={notifications}
        onClose={() => setIsOrderStatusOpen(false)}
        onOpenBill={() => setIsBillOpen(true)}
        onMarkNotificationRead={(id) => void handleMarkNotificationRead(id)}
      />

      <LiveBillModal
        isOpen={isBillOpen}
        session={session}
        invoice={invoice}
        isSubmitting={isRequestingBill}
        onClose={() => setIsBillOpen(false)}
        onConfirmBillRequest={() => void handleConfirmBillRequest()}
      />

      <WaiterModal
        isOpen={isWaiterOpen}
        onClose={() => setIsWaiterOpen(false)}
        onConfirm={(reason, note) => void handleConfirmWaiterCall(reason, note)}
      />

      <Toast toast={toast} />
    </>
  );
}
