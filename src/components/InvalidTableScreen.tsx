import { BANNER_FALLBACK_URL } from '../data/restaurantConfig';
import type { RestaurantSettings } from '../types/menu';

interface InvalidTableScreenProps {
  settings: RestaurantSettings;
  reason: 'missing' | 'invalid';
  rawParam: string | null;
}

export function InvalidTableScreen({
  settings,
  reason,
  rawParam,
}: InvalidTableScreenProps) {
  return (
    <div className="w-full flex justify-center items-start py-0 sm:py-6 px-0 sm:px-4 flex-grow">
      <div className="w-full max-w-[480px] min-h-[820px] bg-obsidian sm:rounded-[34px] border-0 sm:border sm:border-gold/30 shadow-[0_25px_80px_rgba(0,0,0,0.95)] overflow-hidden flex flex-col relative">
        <div className="relative h-52 w-full overflow-hidden shrink-0">
          <img
            src={settings.bannerUrl || BANNER_FALLBACK_URL}
            onError={(e) => {
              e.currentTarget.src = BANNER_FALLBACK_URL;
            }}
            alt="QREZA Smart Menu"
            className="w-full h-full object-cover opacity-40 scale-105"
          />
          <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-obsidian/70 to-obsidian" />

          <div className="absolute bottom-3 inset-x-0 text-center px-4">
            <div
              className="font-playfair text-4xl sm:text-5xl font-bold tracking-[0.12em] text-gold-gradient drop-shadow-lg"
              dir="ltr"
            >
              QREZA
            </div>
            <div className="flex items-center justify-center gap-3 mt-0.5" dir="ltr">
              <span className="h-[1px] w-8 bg-gold/60" />
              <span className="text-[11px] tracking-[0.22em] text-gold-light/90 uppercase font-medium">
                Smart • Menu
              </span>
              <span className="h-[1px] w-8 bg-gold/60" />
            </div>
            <div className="font-amiri text-2xl font-bold text-white mt-1 tracking-wide drop-shadow">
              {settings.restaurantName}
            </div>
          </div>
        </div>

        <main className="flex-grow flex flex-col items-center justify-center px-6 py-10 text-center fade-slide-in">
          <div className="w-16 h-16 rounded-2xl bg-gold/10 border border-gold/40 flex items-center justify-center text-gold text-2xl mb-4 shadow-[0_0_25px_rgba(212,175,55,0.18)]">
            <i className="fa-solid fa-qrcode" />
          </div>

          <h1 className="text-lg font-bold text-gold-gradient mb-2">
            {reason === 'missing'
              ? 'لم يتم تحديد رقم الطاولة'
              : 'رابط الطاولة غير صحيح'}
          </h1>

          <div className="gold-divider my-2">
            <span className="gold-diamond" />
          </div>

          <p className="text-xs text-neutral-300 leading-relaxed max-w-xs mt-2">
            {reason === 'missing'
              ? 'يرجى مسح رمز QR الموجود على طاولتك لفتح المنيو الخاص بطاولتك وبدء الطلب بأمان.'
              : `لم نتمكن من العثور على طاولة مطابقة للمعرف (${rawParam ?? ''}). يرجى إعادة مسح رمز QR الصحيح الموجود على الطاولة.`}
          </p>

          <div className="mt-6 w-full max-w-xs rounded-2xl bg-charcoal border border-gold/25 p-4 text-[11px] text-neutral-400 space-y-1.5">
            <div className="flex items-center justify-center gap-2 text-gold-light font-bold">
              <i className="fa-solid fa-circle-info" />
              <span>تنبيه أمان الجلسة</span>
            </div>
            <p className="leading-relaxed">
              لا يتم إسناد الزائر تلقائياً إلى أي طاولة عشوائية للحفاظ على دقة الطلبات والفواتير.
            </p>
            <p className="text-[10px] text-neutral-500 pt-1" dir="ltr">
              ?table=&lt;number&gt;
            </p>
          </div>
        </main>
      </div>
    </div>
  );
}
