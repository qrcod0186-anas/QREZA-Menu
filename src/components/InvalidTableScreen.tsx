import { useState } from 'react';
import { BANNER_FALLBACK_URL } from '../data/restaurantConfig';
import type { RestaurantSettings } from '../types/menu';
import { sanitizeImageUrl } from '../utils/url';
import type { FreshQrScanSignal } from '../services/sessionService';
import { QrScannerModal } from './QrScannerModal';

export type InvalidTableReason =
  | 'missing'
  | 'invalid'
  | 'closed'
  | 'session_closed'
  | 'invoice_closed'
  | 'restore_unconfirmed'
  | 'identity_changed'
  | 'auth_error'
  | 'loading'
  | 'config_missing'
  | 'network_error';

interface InvalidTableScreenProps {
  settings: RestaurantSettings;
  reason: InvalidTableReason;
  rawParam: string | null;
  errorMessage?: string | null;
  isPreviewMode?: boolean;
  onRetry?: () => void;
  onScanQrToken?: (token: string, scanSignal: FreshQrScanSignal) => void;
}

export function InvalidTableScreen({
  settings,
  reason,
  rawParam,
  errorMessage,
  isPreviewMode = false,
  onRetry,
  onScanQrToken,
}: InvalidTableScreenProps) {
  const [isScannerOpen, setIsScannerOpen] = useState(false);
  const bannerSrc = sanitizeImageUrl(settings.bannerUrl, BANNER_FALLBACK_URL);

  let iconClass = 'fa-solid fa-qrcode';
  let title = 'رابط الطاولة غير صحيح';
  let description = `لم نتمكن من العثور على طاولة مطابقة للمعرف (${rawParam ?? ''}). يرجى إعادة مسح رمز QR الصحيح الموجود على الطاولة.`;
  let boxTitle = 'تنبيه أمان الجلسة';
  let boxText =
    'لا يتم إسناد الزائر تلقائياً إلى أي طاولة عشوائية للحفاظ على دقة الطلبات والفواتير.';
  let hintPath = isPreviewMode ? '?preview=1&table=<number>' : '/q/{token}';

  if (reason === 'missing') {
    title = 'لم يتم تحديد الطاولة';
    description =
      'يرجى مسح رمز QR الموجود على طاولتك لفتح المنيو الخاص بطاولتك وبدء الطلب بأمان.';
  } else if (reason === 'closed') {
    iconClass = 'fa-solid fa-door-closed';
    title = 'الطاولة مغلقة حاليًا';
    description =
      errorMessage ||
      'تم إغلاق هذه الطاولة إداريًا من قِبل المطعم. يرجى التواصل مع طاقم الخدمة أو إعادة مسح رمز QR عند إعادة فتح الطاولة.';
    boxTitle = 'حالة الطاولة';
    boxText =
      'لضمان دقة الفواتير، لا يمكن إرسال طلبات أو الانضمام إلى طاولة مغلقة إداريًا.';
  } else if (reason === 'session_closed') {
    iconClass = 'fa-solid fa-clock-rotate-left';
    title = 'انتهت جلسة الطاولة الحالية';
    description =
      errorMessage ||
      'أُغلقت جلسة الطلب السابقة لهذه الطاولة. امسح رمز QR بالكاميرا لبدء جلسة جديدة.';
    boxTitle = 'حالة الجلسة';
    boxText =
      'انتهاء الجلسة السابقة لا يعني أن الطاولة مغلقة إداريًا؛ إعادة تحميل الصفحة لا تنشئ جلسة جديدة إلا بعد مسح QR فعلي.';
  } else if (reason === 'invoice_closed') {
    iconClass = 'fa-solid fa-receipt';
    title = 'تم إغلاق الفاتورة';
    description =
      errorMessage ||
      'أُغلقت الفاتورة الحالية لهذه الجلسة. امسح رمز QR بالكاميرا للتحقق من الطاولة أو بدء جلسة طلب جديدة.';
    boxTitle = 'حالة الفاتورة';
    boxText =
      'إغلاق الفاتورة يخص الحساب السابق فقط ولا يعني إغلاق الطاولة إداريًا؛ يلزم مسح QR جديد لبدء جلسة أخرى.';
  } else if (reason === 'restore_unconfirmed') {
    iconClass = 'fa-solid fa-hourglass-half';
    title = 'تعذر تأكيد الجلسة السابقة';
    description =
      errorMessage ||
      'تعذر تأكيد حالة جلستك السابقة من الخادم حاليًا. يمكنك إعادة المحاولة أو مسح رمز QR بالكاميرا.';
    boxTitle = 'حماية الجلسة';
    boxText =
      'حرصًا على دقة الفاتورة، لا يتم إنشاء جلسة جديدة تلقائيًا حتى يؤكد الخادم حالة جلستك السابقة.';
  } else if (reason === 'identity_changed') {
    iconClass = 'fa-solid fa-user-shield';
    title = 'تغيّرت هوية الجلسة على هذا الجهاز';
    description =
      errorMessage ||
      'يوجد أثر جلسة سابقة على هذا الجهاز لهوية مختلفة. امسح رمز QR بالكاميرا للمتابعة بأمان.';
    boxTitle = 'حماية الجلسة';
    boxText =
      'لا يتم تجاوز أثر الجلسة السابقة أو إنشاء جلسة جديدة تلقائيًا عند تغيّر الهوية؛ يرجى مسح رمز QR بالكاميرا.';
  } else if (reason === 'auth_error') {
    iconClass = 'fa-solid fa-shield-halved';
    title = 'تعذر تأمين جلسة الزائر';
    description =
      errorMessage ||
      'تعذر إنشاء جلسة مصادقة آمنة مع الخادم حاليًا. يرجى المحاولة مجدداً.';
    boxTitle = 'حالة المصادقة';
    boxText =
      'لا يتم إنشاء جلسة محلية بديلة ولا يُفترض أن الطاولة مغلقة عند فشل المصادقة.';
  } else if (reason === 'loading') {
    iconClass = 'fa-solid fa-circle-notch fa-spin';
    title = 'جاري فتح الطاولة...';
    description = 'يتم الآن التحقق من رمز QR وتأمين جلستك مع الخادم.';
    boxTitle = 'اتصال آمن';
    boxText = 'يرجى الانتظار لحظات، لن تحتاج إلى تسجيل دخول.';
  } else if (reason === 'config_missing') {
    iconClass = 'fa-solid fa-plug-circle-exclamation';
    title = 'تعذر الاتصال بالخدمة';
    description =
      errorMessage ||
      'إعدادات الاتصال بقاعدة بيانات المطعم غير مكتملة في هذه البيئة حالياً.';
    boxTitle = 'تنبيه التشغيل';
    boxText = 'لا يتم إنشاء جلسة محلية بديلة في وضع التشغيل الحقيقي.';
  } else if (reason === 'network_error') {
    iconClass = 'fa-solid fa-wifi';
    title = 'تعذر الاتصال بالخادم';
    description =
      errorMessage ||
      'حدث خطأ أثناء الاتصال بخادم الطاولات. يرجى التحقق من اتصال الإنترنت والمحاولة مجدداً.';
    boxTitle = 'تنبيه الجلسة';
    boxText = 'لا يتم إنشاء جلسة محلية بديلة عند فشل الاتصال.';
  }

  return (
    <div className="w-full flex justify-center items-start py-0 sm:py-6 px-0 sm:px-4 flex-grow">
      <div className="w-full max-w-[480px] min-h-[820px] bg-obsidian sm:rounded-[34px] border-0 sm:border sm:border-gold/30 shadow-[0_25px_80px_rgba(0,0,0,0.95)] overflow-hidden flex flex-col relative">
        <div className="relative h-52 w-full overflow-hidden shrink-0">
          <img
            src={bannerSrc}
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
          <div
            className={`w-16 h-16 rounded-2xl border flex items-center justify-center text-2xl mb-4 shadow-[0_0_25px_rgba(212,175,55,0.18)] ${
              reason === 'closed'
                ? 'bg-red-500/15 border-red-500/40 text-red-300'
                : reason === 'session_closed' ||
                    reason === 'invoice_closed' ||
                    reason === 'restore_unconfirmed' ||
                    reason === 'identity_changed'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-300'
                  : 'bg-gold/10 border-gold/40 text-gold'
            }`}
          >
            <i className={iconClass} />
          </div>

          <h1
            className={`text-lg font-bold mb-2 ${
              reason === 'closed'
                ? 'text-red-300'
                : reason === 'session_closed' ||
                    reason === 'invoice_closed' ||
                    reason === 'restore_unconfirmed' ||
                    reason === 'identity_changed'
                  ? 'text-amber-300'
                  : 'text-gold-gradient'
            }`}
          >
            {title}
          </h1>

          <div className="gold-divider my-2">
            <span className="gold-diamond" />
          </div>

          <p className="text-xs text-neutral-300 leading-relaxed max-w-xs mt-2">
            {description}
          </p>

          {onScanQrToken &&
            !isPreviewMode &&
            (reason === 'missing' ||
              reason === 'invalid' ||
              reason === 'closed' ||
              reason === 'session_closed' ||
              reason === 'invoice_closed' ||
              reason === 'restore_unconfirmed' ||
              reason === 'identity_changed') && (
              <button
                type="button"
                onClick={() => setIsScannerOpen(true)}
                className="mt-5 w-full max-w-xs py-3 px-5 rounded-xl bg-gradient-to-l from-gold-dark to-gold text-obsidian text-xs sm:text-sm font-extrabold hover:brightness-110 active:scale-95 transition-all flex items-center justify-center gap-2 shadow-lg"
              >
                <i className="fa-solid fa-camera" />
                <span>مسح QR بالكاميرا</span>
              </button>
            )}

          {onRetry &&
            (reason === 'network_error' ||
              reason === 'auth_error' ||
              reason === 'closed' ||
              reason === 'session_closed' ||
              reason === 'invoice_closed' ||
              reason === 'restore_unconfirmed' ||
              reason === 'identity_changed') && (
              <button
                type="button"
                onClick={onRetry}
                className="mt-3 px-5 py-2.5 rounded-xl bg-charcoal border border-gold/45 text-gold-light text-xs font-bold hover:bg-gold/15 active:scale-95 transition-all flex items-center gap-2"
              >
                <i className="fa-solid fa-rotate-right" />
                <span>إعادة المحاولة</span>
              </button>
            )}

          <div className="mt-6 w-full max-w-xs rounded-2xl bg-charcoal border border-gold/25 p-4 text-[11px] text-neutral-400 space-y-1.5">
            <div className="flex items-center justify-center gap-2 text-gold-light font-bold">
              <i className="fa-solid fa-circle-info" />
              <span>{boxTitle}</span>
            </div>
            <p className="leading-relaxed">{boxText}</p>
            {(reason === 'missing' || reason === 'invalid') && (
              <p className="text-[10px] text-neutral-500 pt-1" dir="ltr">
                {hintPath}
              </p>
            )}
          </div>
        </main>
      </div>

      {onScanQrToken && (
        <QrScannerModal
          isOpen={isScannerOpen}
          onClose={() => setIsScannerOpen(false)}
          onScanSuccess={(token, scanSignal) => {
            setIsScannerOpen(false);
            onScanQrToken(token, scanSignal);
          }}
        />
      )}
    </div>
  );
}
