import type { CartItem, RestaurantSettings, TotalsBreakdown } from '../types/menu';

export function calculateTotals(
  itemsArray: CartItem[],
  settings: RestaurantSettings,
  couponCode: string | null = null
): TotalsBreakdown {
  const p = settings.pricing;
  const f = settings.features;

  const subtotal = itemsArray.reduce(
    (sum, it) => sum + Number(it.unitPrice) * Number(it.qty),
    0
  );

  let discountAmount = 0;
  let couponDiscount = 0;

  if (f.discountEnabled && p.discountValue > 0) {
    discountAmount +=
      p.discountType === 'percent'
        ? (subtotal * p.discountValue) / 100
        : p.discountValue;
  }

  if (f.couponsEnabled && couponCode) {
    const found = settings.coupons.find(
      (x) => x.code.toUpperCase() === couponCode.toUpperCase() && x.active
    );
    if (found) {
      couponDiscount =
        found.type === 'percent'
          ? (subtotal * found.value) / 100
          : found.value;
      discountAmount += couponDiscount;
    }
  }

  discountAmount = Math.min(discountAmount, subtotal);
  const afterDiscount = Math.max(0, subtotal - discountAmount);

  const feeBase = p.discountScope === 'items' ? afterDiscount : subtotal;

  let serviceFee = 0;
  if (f.serviceFeeEnabled && subtotal > 0) {
    serviceFee =
      p.serviceFeeType === 'percent'
        ? (feeBase * p.serviceFeeValue) / 100
        : p.serviceFeeValue;
  }

  let taxAmount = 0;
  if (f.taxEnabled && subtotal > 0) {
    const taxableBase =
      afterDiscount + (p.discountScope === 'order' ? serviceFee : 0);
    if (p.taxInclusive) {
      taxAmount = taxableBase - taxableBase / (1 + p.taxPercent / 100);
    } else {
      taxAmount = taxableBase * (p.taxPercent / 100);
    }
  }

  const grandTotal =
    afterDiscount + serviceFee + (p.taxInclusive ? 0 : taxAmount);

  return {
    subtotal: Math.round(subtotal),
    discountAmount: Math.round(discountAmount),
    couponDiscount: Math.round(couponDiscount),
    serviceFee: Math.round(serviceFee),
    taxAmount: Math.round(taxAmount),
    taxInclusive: p.taxInclusive,
    grandTotal: Math.round(grandTotal),
    showBreakdown: f.showFeeBreakdownToCustomer,
  };
}
