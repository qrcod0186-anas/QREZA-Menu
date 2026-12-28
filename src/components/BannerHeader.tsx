import { BANNER_FALLBACK_URL } from '../data/restaurantConfig';
import type { RestaurantSettings } from '../types/menu';
import { sanitizeImageUrl } from '../utils/url';

interface BannerHeaderProps {
  settings: RestaurantSettings;
}

export function BannerHeader({ settings }: BannerHeaderProps) {
  const bannerSrc = sanitizeImageUrl(settings.bannerUrl, BANNER_FALLBACK_URL);

  return (
    <>
      {/* بانر علوي مع الشعار وحالة المطعم */}
      <div className="relative h-52 w-full overflow-hidden shrink-0">
        <img
          src={bannerSrc}
          onError={(e) => {
            e.currentTarget.src = BANNER_FALLBACK_URL;
          }}
          alt="QREZA Smart Menu"
          className="w-full h-full object-cover opacity-50 scale-105"
        />
        <div className="absolute inset-0 bg-gradient-to-b from-black/40 via-obsidian/70 to-obsidian" />

        {/* حالة المطعم وساعات العمل في الأعلى */}
        <div className="absolute top-3 inset-x-4 flex items-center justify-between text-[11px]">
          {settings.isOpen ? (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 font-bold backdrop-blur-sm">
              <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />
              مفتوح الآن
            </span>
          ) : (
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-red-500/20 border border-red-500/40 text-red-300 font-bold backdrop-blur-sm">
              <span className="w-2 h-2 rounded-full bg-red-400" />
              مغلق حالياً
            </span>
          )}
          {settings.workingHours && (
            <span className="px-2.5 py-1 rounded-full bg-black/50 border border-gold/25 text-neutral-200 backdrop-blur-sm">
              <i className="fa-regular fa-clock text-gold ml-1" />
              {settings.workingHours}
            </span>
          )}
        </div>

        {/* شعار QREZA واسم المطعم */}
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
          <p className="text-[11px] text-neutral-300 mt-0.5 line-clamp-1">
            {settings.restaurantDesc}
          </p>
        </div>
      </div>

      {/* تنبيه في حال كان المطعم مغلقاً */}
      {!settings.isOpen && (
        <div className="mx-4 mb-2 px-3 py-2 rounded-xl bg-red-500/15 border border-red-500/40 text-red-200 text-xs text-center font-semibold">
          <i className="fa-solid fa-door-closed ml-1" />
          المطعم مغلق حالياً لاستقبال الطلبات الجديدة. يمكنك تصفح المنيو فقط.
        </div>
      )}
    </>
  );
}
