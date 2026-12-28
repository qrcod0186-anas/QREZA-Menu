export type CameraErrorKind =
  | 'unsupported'
  | 'permission_denied'
  | 'no_camera'
  | 'camera_busy'
  | 'stream_ended'
  | 'unknown';

export interface CameraErrorInfo {
  kind: CameraErrorKind;
  message: string;
}

export interface StoppableTrack {
  stop: () => void;
  readyState?: string;
}

export interface StoppableStream {
  getTracks: () => StoppableTrack[];
}

export function isCameraScanningSupported(
  nav: { mediaDevices?: { getUserMedia?: unknown } } | undefined =
    typeof navigator !== 'undefined' ? navigator : undefined
): boolean {
  return Boolean(
    nav &&
      nav.mediaDevices &&
      typeof nav.mediaDevices.getUserMedia === 'function'
  );
}

/**
 * تصنيف أخطاء الكاميرا إلى رسائل عربية واضحة للعميل.
 */
export function mapCameraError(error: unknown): CameraErrorInfo {
  if (!error || typeof error !== 'object') {
    return {
      kind: 'unknown',
      message: 'تعذر تشغيل الكاميرا. يرجى المحاولة مجدداً.',
    };
  }

  const name =
    typeof (error as { name?: unknown }).name === 'string'
      ? (error as { name: string }).name
      : '';

  if (
    name === 'NotAllowedError' ||
    name === 'PermissionDeniedError' ||
    name === 'SecurityError'
  ) {
    return {
      kind: 'permission_denied',
      message:
        'تم رفض إذن استخدام الكاميرا. يرجى السماح بالوصول إلى الكاميرا من إعدادات المتصفح ثم إعادة المحاولة.',
    };
  }

  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      kind: 'no_camera',
      message: 'لم يتم العثور على كاميرا متاحة على هذا الجهاز.',
    };
  }

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      kind: 'camera_busy',
      message:
        'تعذر تشغيل الكاميرا حاليًا لأنها قيد الاستخدام من تطبيق آخر أو تعذر بدء البث.',
    };
  }

  if (name === 'OverconstrainedError' || name === 'ConstraintNotSatisfiedError') {
    return {
      kind: 'no_camera',
      message: 'الكاميرا المطلوبة غير متوفرة على هذا الجهاز.',
    };
  }

  return {
    kind: 'unknown',
    message: 'تعذر تشغيل الكاميرا. يرجى التحقق من الأذونات والمحاولة مجدداً.',
  };
}

/**
 * إيقاف جميع مسارات MediaStream بأمان لمنع بقاء الكاميرا قيد التشغيل.
 */
export function stopMediaStream(stream: StoppableStream | null | undefined): void {
  if (!stream) return;
  try {
    const tracks = stream.getTracks();
    for (const track of tracks) {
      try {
        track.stop();
      } catch {
        // تجاهل أخطاء الإيقاف الفردية لإتمام إيقاف باقي المسارات
      }
    }
  } catch {
    // تجاهل
  }
}

/**
 * التحقق الآمن من دعم الفلاش (Torch) دون افتراض وجوده على الجهاز.
 */
export function isTorchSupported(
  track: MediaStreamTrack | null | undefined
): boolean {
  if (!track || typeof track.getCapabilities !== 'function') return false;
  try {
    const caps = track.getCapabilities() as { torch?: boolean };
    return Boolean(caps && caps.torch === true);
  } catch {
    return false;
  }
}

/**
 * حارس لمنع تكرار معالجة نفس رمز QR عند التقاط عدة إطارات متتالية.
 */
export class QrScanLock {
  private locked = false;
  private lastInvalidText = '';
  private lastInvalidAt = 0;

  tryAcquireSuccessLock(): boolean {
    if (this.locked) return false;
    this.locked = true;
    return true;
  }

  shouldReportInvalid(text: string, nowMs: number = Date.now(), cooldownMs = 1800): boolean {
    if (this.locked) return false;
    if (text === this.lastInvalidText && nowMs - this.lastInvalidAt < cooldownMs) {
      return false;
    }
    this.lastInvalidText = text;
    this.lastInvalidAt = nowMs;
    return true;
  }

  reset(): void {
    this.locked = false;
    this.lastInvalidText = '';
    this.lastInvalidAt = 0;
  }
}
