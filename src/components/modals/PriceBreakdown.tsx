import type { RestaurantSettings, TotalsBreakdown } from '../../types/menu';

interface PriceBreakdownProps {
  totals: TotalsBreakdown;
  settings: RestaurantSettings;
  couponCode: string | null;
  appliedCouponCodes?: string[];
}

export function PriceBreakdown({
  totals,
  settings,
  couponCode,
  appliedCouponCodes,
}: PriceBreakdownProps) {
  const { pricing, features } = settings;

  if (!totals.showBreakdown) {
    return (
      <div className="text-[11px] text-neutral-400">
        تُحتسب الأسعار شاملة سياسة المطعم والرسوم المطبقة.
      </div>
    );
  }

  const couponText =
    appliedCouponCodes && appliedCouponCodes.length > 0
      ? `(${appliedCouponCodes.join('، ')})`
      : couponCode
        ? '(شامل الكوبون)'
        : '';

  return (
    <>
      <div className="flex justify-between text-neutral-300">
        <span>إجمالي الأصناف</span>
        <span className="font-semibold">{totals.subtotal} ج.م</span>
      </div>

      {totals.discountAmount > 0 && (
        <div className="flex justify-between text-emerald-300">
          <span>الخصم {couponText}</span>
          <span className="font-semibold">- {totals.discountAmount} ج.م</span>
        </div>
      )}

      {features.serviceFeeEnabled && totals.serviceFee > 0 && (
        <div className="flex justify-between text-neutral-300">
          <span>
            {pricing.serviceFeeType === 'percent'
              ? `رسوم الخدمة (${pricing.serviceFeeValue}%)`
              : 'رسوم الخدمة (ثابت)'}
          </span>
          <span className="font-semibold">{totals.serviceFee} ج.م</span>
        </div>
      )}

      {features.taxEnabled && totals.taxAmount > 0 && (
        <div className="flex justify-between text-neutral-300">
          <span>
            {pricing.taxInclusive
              ? `ضريبة القيمة المضافة (${pricing.taxPercent}% مضمنة)`
              : `ضريبة القيمة المضافة (${pricing.taxPercent}%)`}
          </span>
          <span className="font-semibold">{totals.taxAmount} ج.م</span>
        </div>
      )}
    </>
  );
}
