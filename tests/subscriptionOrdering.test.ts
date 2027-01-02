import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CartModal } from '../src/components/modals/CartModal.tsx';
import { mapLiveMenuRows } from '../src/services/menuService.ts';
import {
  fetchSharedInvoiceResult,
  submitOrderBatch,
} from '../src/services/orderRpcService.ts';
import {
  connectTableSession,
  loadLocalLiveCart,
  mapRpcSessionResponse,
  saveLocalLiveCart,
  type SessionStorageLike,
} from '../src/services/sessionService.ts';
import {
  classifySubscriptionBlockedError,
  isOrderSubmissionBlockedBySubscription,
  parseSubscriptionSnapshot,
  resolveSubscriptionBlockState,
  RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE,
} from '../src/services/subscriptionService.ts';
import type { CartItem, RestaurantSettings, RestaurantTable } from '../src/types/menu.ts';
import { upsertCartItem } from '../src/utils/cart.ts';

const VALID_IDEMPOTENCY_KEY = '11111111-2222-4333-8444-555555555555';

function createMemoryStorage(): SessionStorageLike {
  const data = new Map<string, string>();
  return {
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => {
      data.set(key, value);
    },
    removeItem: (key) => {
      data.delete(key);
    },
  };
}

const SAMPLE_CART_ITEM: CartItem = {
  cartItemId: 'cart-1',
  itemId: 'item-burger-1',
  name: 'برجر كلاسيك',
  sizeId: 'size-regular',
  sizeName: 'وسط',
  modifiers: [{ id: 'mod-cheese', groupId: 'grp-1', name: 'جبن إضافي', price: 15 }],
  unitPrice: 120,
  qty: 2,
  note: 'بدون بصل',
  img: 'https://example.com/burger.jpg',
};

const SAMPLE_SETTINGS: RestaurantSettings = {
  restaurantName: 'QREZA Test',
  restaurantDesc: '',
  bannerUrl: '',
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

const SAMPLE_TABLE: RestaurantTable = {
  id: 'tbl-1',
  number: '5',
  name: 'طاولة رقم 5',
  seats: 4,
  status: 'occupied',
};

describe('QREZA Menu — Subscription-Aware Customer Ordering', () => {
  it('1. فتح رابط QR ينجح ولا يُمنع عند انتهاء الاشتراك ويحفظ الحقول الحقيقية القادمة من الخادم فقط', async () => {
    const storage = createMemoryStorage();
    const res = await connectTableSession('qr_sub_expired', {
      deps: {
        storage,
        ensureAuth: async () => ({ authUid: 'anon-uid-sub' }),
        syncRealtime: async () => undefined,
        rpc: async (fn) => {
          assert.equal(fn, 'join_or_create_table_session_v1');
          return {
            data: {
              restaurant_id: 'rest-1',
              restaurant_subscription_status: 'expired',
              accepting_orders: false,
              table: { id: 'tbl-1', number: '5', service_status: 'open' },
              session: { id: 'sess-sub-1', status: 'open' },
              invoice: { id: 'inv-sub-1', status: 'open' },
            },
            error: null,
          };
        },
      },
    });

    assert.equal(res.error, null);
    assert.equal(res.isClosed, false);
    assert.ok(res.session);
    assert.equal(res.session.sessionId, 'sess-sub-1');
    assert.equal(res.session.subscriptionStatus, 'expired');
    assert.equal(res.session.acceptingOrders, false);
  });

  it('2. غياب حقول الاشتراك لا ينتج بيانات وهمية (state=unknown وacceptingOrders=null)', () => {
    const snap = parseSubscriptionSnapshot(
      { restaurant_id: 'rest-1', session: { id: 's-1', status: 'open' } },
      'session_payload'
    );
    assert.equal(snap.state, 'unknown');
    assert.equal(snap.acceptingOrders, null);
    assert.equal(snap.source, 'none');

    const mapped = mapRpcSessionResponse(
      {
        restaurant_id: 'rest-1',
        table: { id: 't-1', number: '2', service_status: 'open' },
        session: { id: 's-1', status: 'open' },
      },
      'uid-1',
      'qr_1'
    );
    assert.ok(mapped);
    assert.equal(mapped.subscriptionStatus, undefined);
    assert.equal(mapped.acceptingOrders, undefined);
  });

  it('3. عرض المنيو وإضافة الأصناف للسلة وحفظها يعمل بشكل طبيعي دون مسح السلة', () => {
    const menu = mapLiveMenuRows({
      categories: [{ id: 'cat-1', name_ar: 'المشويات', sort_order: 1, is_available: true }],
      items: [
        {
          id: 'item-burger-1',
          category_id: 'cat-1',
          name_ar: 'برجر كلاسيك',
          price: 105,
          is_available: true,
        },
      ],
      sizes: [],
      modifierGroups: [],
      modifierOptions: [],
      itemModifierGroups: [],
    });

    assert.equal(menu.categories.length, 1);
    assert.equal(menu.items.length, 1);
    assert.equal(menu.items[0].name, 'برجر كلاسيك');

    const cart = upsertCartItem([], SAMPLE_CART_ITEM, null);
    assert.equal(cart.length, 1);

    const storage = createMemoryStorage();
    const prevStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      value: storage,
      configurable: true,
      writable: true,
    });
    try {
      saveLocalLiveCart('sess-sub-1', {
        items: cart,
        pendingIdempotencyKey: VALID_IDEMPOTENCY_KEY,
      });

      const reloaded = loadLocalLiveCart('sess-sub-1');
      assert.equal(reloaded.items.length, 1);
      assert.equal(reloaded.items[0].name, 'برجر كلاسيك');
      assert.equal(reloaded.pendingIdempotencyKey, VALID_IDEMPOTENCY_KEY);
    } finally {
      if (prevStorage) {
        Object.defineProperty(globalThis, 'localStorage', prevStorage);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it('4. إرسال الطلب عند الاشتراك الفعال يرسل الحمولة الصحيحة بدون أسعار عميل ويحفظ idempotency', async () => {
    const capturedCalls: Array<{ fn: string; args: Record<string, unknown> }> = [];
    const ok = await submitOrderBatch(
      'sess-active-1',
      VALID_IDEMPOTENCY_KEY,
      [SAMPLE_CART_ITEM],
      async (fn, args) => {
        capturedCalls.push({ fn, args });
        return {
          data: { batch_id: 'batch-1', invoice_id: 'inv-1', status: 'sent', duplicate: false },
          error: null,
        };
      }
    );

    assert.equal(ok.success, true);
    assert.equal(ok.batchId, 'batch-1');
    assert.equal(ok.duplicate, false);
    assert.equal(capturedCalls[0].fn, 'submit_customer_order_batch_v1');
    assert.equal(capturedCalls[0].args.p_session_id, 'sess-active-1');
    assert.equal(capturedCalls[0].args.p_idempotency_key, VALID_IDEMPOTENCY_KEY);
    const sentItems = capturedCalls[0].args.p_items as Record<string, unknown>[];
    assert.equal(sentItems[0].unit_price, undefined);
    assert.equal(sentItems[0].price, undefined);
    assert.equal(sentItems[0].quantity, 2);

    const replay = await submitOrderBatch(
      'sess-active-1',
      VALID_IDEMPOTENCY_KEY,
      [SAMPLE_CART_ITEM],
      async () => ({
        data: { batch_id: 'batch-1', invoice_id: 'inv-1', status: 'sent', duplicate: true },
        error: null,
      })
    );
    assert.equal(replay.success, true);
    assert.equal(replay.duplicate, true);
  });

  it('5. رفض الخادم للطلب الجديد بسبب انتهاء أو عدم فعالية الاشتراك يُصنَّف بدقة ولا يمسح السلة', async () => {
    const expiredRes = await submitOrderBatch(
      'sess-sub-1',
      VALID_IDEMPOTENCY_KEY,
      [SAMPLE_CART_ITEM],
      async () => ({
        data: null,
        error: { code: 'subscription_expired', message: 'Restaurant subscription expired' },
      })
    );
    assert.equal(expiredRes.success, false);
    assert.equal(expiredRes.blockedBySubscription, true);
    assert.equal(expiredRes.subscriptionState, 'expired');
    assert.equal(expiredRes.error, RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE);

    const inactiveRes = await submitOrderBatch(
      'sess-sub-1',
      VALID_IDEMPOTENCY_KEY,
      [SAMPLE_CART_ITEM],
      async () => ({
        data: null,
        error: { code: 'P0001', message: 'Restaurant is not accepting orders right now' },
      })
    );
    assert.equal(inactiveRes.success, false);
    assert.equal(inactiveRes.blockedBySubscription, true);
    assert.equal(inactiveRes.subscriptionState, 'inactive');
    assert.equal(inactiveRes.error, RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE);
  });

  it('6. أخطاء P0001 العامة والشبكة والمصادقة وإغلاق الجلسة لا تُصنَّف كخطأ اشتراك', () => {
    assert.equal(
      classifySubscriptionBlockedError({ code: 'P0001', message: 'unknown error' }),
      null
    );
    assert.equal(
      classifySubscriptionBlockedError({ code: '42501', message: 'permission denied' }),
      null
    );
    assert.equal(
      classifySubscriptionBlockedError({ message: 'Failed to fetch network error' }),
      null
    );
    assert.equal(
      classifySubscriptionBlockedError({ message: 'table session closed' }),
      null
    );
    assert.equal(
      classifySubscriptionBlockedError({ message: 'invoice already closed' }),
      null
    );
    assert.equal(
      classifySubscriptionBlockedError({ message: 'JWT expired' }),
      null
    );
  });

  it('7. دمج حالة حظر الاشتراك يحافظ على الحظر المؤكد عند غياب الحقول ويرفعه فقط عند تأكيد active', () => {
    assert.equal(
      resolveSubscriptionBlockState('expired', { state: 'unknown', acceptingOrders: null }),
      'expired'
    );
    assert.equal(
      resolveSubscriptionBlockState(null, { state: 'inactive', acceptingOrders: false }),
      'inactive'
    );
    assert.equal(
      resolveSubscriptionBlockState('expired', { state: 'active', acceptingOrders: true }),
      null
    );
    assert.equal(isOrderSubmissionBlockedBySubscription('expired'), true);
    assert.equal(isOrderSubmissionBlockedBySubscription('inactive'), true);
    assert.equal(isOrderSubmissionBlockedBySubscription(null), false);
  });

  it('8. CartModal يعرض رسالة التوقف ويعطّل زر الإرسال مع الاحتفاظ بجميع أصناف السلة', () => {
    const html = renderToStaticMarkup(
      createElement(CartModal, {
        isOpen: true,
        table: SAMPLE_TABLE,
        cart: [SAMPLE_CART_ITEM],
        settings: SAMPLE_SETTINGS,
        totals: {
          subtotal: 240,
          discountAmount: 0,
          couponDiscount: 0,
          serviceFee: 0,
          taxAmount: 0,
          taxInclusive: true,
          grandTotal: 240,
          showBreakdown: false,
        },
        activeCouponCode: null,
        isSubmittingOrder: false,
        isLiveMode: true,
        subscriptionBlocked: true,
        subscriptionBlockedMessage: RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE,
        onClose: () => undefined,
        onChangeQty: () => undefined,
        onRemoveItem: () => undefined,
        onEditItem: () => undefined,
        onApplyCoupon: () => false,
        onRemoveCoupon: () => undefined,
        onConfirmSendOrder: () => undefined,
      })
    );

    assert.ok(html.includes(RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE));
    assert.ok(html.includes('برجر كلاسيك'));
    assert.ok(html.includes('الطلبات الجديدة متوقفة مؤقتًا'));
    assert.match(html, /disabled=""/);
  });

  it('9. الطلبات والفواتير القائمة تبقى قابلة للعرض ولا يُغلِق LiveCustomerApp الجلسة عند منع الاشتراك', async () => {
    const invoiceRes = await fetchSharedInvoiceResult('sess-sub-1', async () => ({
      data: {
        session_id: 'sess-sub-1',
        invoice_id: 'inv-sub-1',
        invoice_status: 'open',
        subscription_status: 'expired',
        approved_items: [
          {
            order_item_id: 'oi-1',
            menu_item_id: 'item-burger-1',
            name_ar: 'برجر كلاسيك',
            quantity: 1,
            unit_price: 120,
            line_total: 120,
            status: 'approved',
          },
        ],
      },
      error: null,
    }));

    assert.equal(invoiceRes.confirmedOpen, true);
    assert.equal(invoiceRes.closureReason, null);
    assert.equal(invoiceRes.invoice?.approvedItems.length, 1);

    const liveSrc = readFileSync(
      new URL('../src/components/live/LiveCustomerApp.tsx', import.meta.url),
      'utf8'
    );
    assert.match(liveSrc, /if \(result\.blockedBySubscription\)/);
    assert.match(liveSrc, /subscriptionBlocked=\{isOrderSubmissionBlockedBySubscription\(subscriptionBlockReason\)\}/);
    assert.match(liveSrc, /RESTAURANT_SUBSCRIPTION_PAUSED_MESSAGE/);
    assert.doesNotMatch(
      liveSrc,
      /if \(result\.blockedBySubscription\)[\s\S]{0,260}(clearLocalLiveCart|handleSessionClosed|setCart\(\[\]\))/
    );
  });
});
