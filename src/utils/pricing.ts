import type {
  CartItem,
  OrderBatch,
  OrderBatchItem,
  OrderTotalsSummary,
  PricingConfig,
  RestaurantSettings,
  TotalsBreakdown,
  BatchPricingSnapshot,
  Coupon,
  Order,
} from '../types/menu';

function computeTotalsWithCoupon(
  itemsArray: Array<CartItem | OrderBatchItem>,
  pricing: PricingConfig,
  features: {
    serviceFeeEnabled: boolean;
    taxEnabled: boolean;
    discountEnabled: boolean;
    couponsEnabled: boolean;
    showFeeBreakdownToCustomer: boolean;
  },
  coupon: Pick<Coupon, 'type' | 'value'> | null
): TotalsBreakdown {
  const eligibleItems = itemsArray.filter(
    (it) => !('status' in it) || it.status !== 'unavailable'
  );

  const subtotal = eligibleItems.reduce(
    (sum, it) => sum + Number(it.unitPrice) * Number(it.qty),
    0
  );

  let discountAmount = 0;
  let couponDiscount = 0;

  if (features.discountEnabled && pricing.discountValue > 0 && subtotal > 0) {
    discountAmount +=
      pricing.discountType === 'percent'
        ? (subtotal * pricing.discountValue) / 100
        : pricing.discountValue;
  }

  if (features.couponsEnabled && coupon && subtotal > 0) {
    couponDiscount =
      coupon.type === 'percent'
        ? (subtotal * coupon.value) / 100
        : coupon.value;
    discountAmount += couponDiscount;
  }

  discountAmount = Math.min(discountAmount, subtotal);
  const afterDiscount = Math.max(0, subtotal - discountAmount);

  const feeBase = pricing.discountScope === 'items' ? afterDiscount : subtotal;

  let serviceFee = 0;
  if (features.serviceFeeEnabled && subtotal > 0) {
    serviceFee =
      pricing.serviceFeeType === 'percent'
        ? (feeBase * pricing.serviceFeeValue) / 100
        : pricing.serviceFeeValue;
  }

  let taxAmount = 0;
  if (features.taxEnabled && subtotal > 0) {
    const taxableBase =
      afterDiscount + (pricing.discountScope === 'order' ? serviceFee : 0);
    if (pricing.taxInclusive) {
      taxAmount = taxableBase - taxableBase / (1 + pricing.taxPercent / 100);
    } else {
      taxAmount = taxableBase * (pricing.taxPercent / 100);
    }
  }

  const grandTotal =
    afterDiscount + serviceFee + (pricing.taxInclusive ? 0 : taxAmount);

  return {
    subtotal: Math.round(subtotal),
    discountAmount: Math.round(discountAmount),
    couponDiscount: Math.round(couponDiscount),
    serviceFee: Math.round(serviceFee),
    taxAmount: Math.round(taxAmount),
    taxInclusive: pricing.taxInclusive,
    grandTotal: Math.round(grandTotal),
    showBreakdown: features.showFeeBreakdownToCustomer,
  };
}

export function calculateTotals(
  itemsArray: Array<CartItem | OrderBatchItem>,
  settings: RestaurantSettings,
  couponCode: string | null = null
): TotalsBreakdown {
  const coupon =
    settings.features.couponsEnabled && couponCode
      ? settings.coupons.find(
          (x) => x.code.toUpperCase() === couponCode.toUpperCase() && x.active
        ) || null
      : null;

  return computeTotalsWithCoupon(
    itemsArray,
    settings.pricing,
    settings.features,
    coupon ? { type: coupon.type, value: coupon.value } : null
  );
}

/**
 * إنشاء لقطة تسعير مجمدة وقت إرسال الدفعة.
 * تضمن عدم تأثر الدفعات السابقة بتغيير كوبون أو إعدادات لاحقة.
 */
export function createBatchPricingSnapshot(
  items: OrderBatchItem[],
  settings: RestaurantSettings,
  couponCode: string | null
): BatchPricingSnapshot {
  const matchedCoupon =
    settings.features.couponsEnabled && couponCode
      ? settings.coupons.find(
          (x) => x.code.toUpperCase() === couponCode.toUpperCase() && x.active
        ) || null
      : null;

  const frozenPricing: PricingConfig = { ...settings.pricing };
  const frozenFeatures = {
    serviceFeeEnabled: settings.features.serviceFeeEnabled,
    taxEnabled: settings.features.taxEnabled,
    discountEnabled: settings.features.discountEnabled,
    couponsEnabled: settings.features.couponsEnabled,
    showFeeBreakdownToCustomer: settings.features.showFeeBreakdownToCustomer,
  };

  const totals = computeTotalsWithCoupon(
    items,
    frozenPricing,
    frozenFeatures,
    matchedCoupon ? { type: matchedCoupon.type, value: matchedCoupon.value } : null
  );

  return {
    couponCode: matchedCoupon ? matchedCoupon.code : null,
    couponType: matchedCoupon ? matchedCoupon.type : null,
    couponValue: matchedCoupon ? matchedCoupon.value : null,
    couponLabel: matchedCoupon ? matchedCoupon.label : null,
    pricing: frozenPricing,
    features: frozenFeatures,
    originalTotals: totals,
    currentTotals: totals,
  };
}

/**
 * إعادة احتساب إجمالي دفعة واحدة انطلاقاً من أصنافها الحالية ولقطتها المجمدة فقط.
 * تستبعد الأصناف ذات الحالة "unavailable" مرة واحدة فقط مهما تكرر الاستدعاء.
 */
export function recalculateBatchTotals(
  batch: OrderBatch,
  fallbackSettings?: RestaurantSettings
): TotalsBreakdown {
  const snap = batch.pricingSnapshot;
  if (snap) {
    const coupon =
      snap.couponCode && snap.couponType && snap.couponValue !== null
        ? { type: snap.couponType, value: snap.couponValue }
        : null;
    return computeTotalsWithCoupon(batch.items, snap.pricing, snap.features, coupon);
  }
  if (fallbackSettings) {
    return calculateTotals(batch.items, fallbackSettings, null);
  }
  const subtotal = batch.items
    .filter((i) => i.status !== 'unavailable')
    .reduce((s, i) => s + Number(i.unitPrice) * Number(i.qty), 0);
  return {
    subtotal: Math.round(subtotal),
    discountAmount: 0,
    couponDiscount: 0,
    serviceFee: 0,
    taxAmount: 0,
    taxInclusive: false,
    grandTotal: Math.round(subtotal),
    showBreakdown: true,
  };
}

/**
 * احتساب الإجمالي الكلي للفاتورة عبر جمع إجماليات الدفعات المستقلة.
 * يضمن:
 * 1. عدم تأثير كوبون دفعة جديدة على خصم الدفعات القديمة.
 * 2. استبعاد قيمة كل صنف غير متوفر مرة واحدة فقط.
 */
export function calculateOrderTotals(
  order: Order,
  fallbackSettings: RestaurantSettings
): OrderTotalsSummary {
  let subtotal = 0;
  let discountAmount = 0;
  let couponDiscount = 0;
  let serviceFee = 0;
  let taxAmount = 0;
  let grandTotal = 0;
  let excludedUnavailableTotal = 0;
  let activeItemsCount = 0;
  let unavailableItemsCount = 0;
  let taxInclusive = fallbackSettings.pricing.taxInclusive;
  let showBreakdown = fallbackSettings.features.showFeeBreakdownToCustomer;
  const appliedCouponCodes: string[] = [];

  for (const batch of order.batches) {
    const bt = recalculateBatchTotals(batch, fallbackSettings);
    subtotal += bt.subtotal;
    discountAmount += bt.discountAmount;
    couponDiscount += bt.couponDiscount;
    serviceFee += bt.serviceFee;
    taxAmount += bt.taxAmount;
    grandTotal += bt.grandTotal;
    taxInclusive = bt.taxInclusive;
    showBreakdown = bt.showBreakdown;

    if (batch.pricingSnapshot?.couponCode) {
      const code = batch.pricingSnapshot.couponCode;
      if (!appliedCouponCodes.includes(code)) {
        appliedCouponCodes.push(code);
      }
    }

    for (const item of batch.items) {
      const lineTotal = Number(item.unitPrice) * Number(item.qty);
      if (item.status === 'unavailable') {
        excludedUnavailableTotal += lineTotal;
        unavailableItemsCount += item.qty;
      } else {
        activeItemsCount += item.qty;
      }
    }
  }

  return {
    subtotal: Math.round(subtotal),
    discountAmount: Math.round(discountAmount),
    couponDiscount: Math.round(couponDiscount),
    serviceFee: Math.round(serviceFee),
    taxAmount: Math.round(taxAmount),
    taxInclusive,
    grandTotal: Math.round(grandTotal),
    showBreakdown,
    excludedUnavailableTotal: Math.round(excludedUnavailableTotal),
    activeItemsCount,
    unavailableItemsCount,
    hasCouponApplied: appliedCouponCodes.length > 0,
    appliedCouponCodes,
  };
}
