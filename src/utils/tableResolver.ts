import { DEFAULT_TABLES } from '../data/restaurantConfig';
import type { RestaurantTable } from '../types/menu';

export interface TableResolutionResult {
  mode: 'live' | 'preview';
  qrPayload: string | null;
  table: RestaurantTable | null;
  rawParam: string | null;
  reason: 'missing' | 'invalid' | null;
}

const QR_PATH_REGEX = /^\/q\/([^/?#]+)\/?$/;

export function isExplicitPreviewMode(
  search: string = typeof window !== 'undefined' ? window.location.search : ''
): boolean {
  const params = new URLSearchParams(search);
  const flag = params.get('preview')?.trim().toLowerCase();
  return flag === '1' || flag === 'true';
}

/**
 * التحقق من سلامة رمز QR المستخرج من المسار /q/{token}
 * مع رفض الرموز الفارغة أو محاولات التنقل بين المسارات.
 */
function sanitizeQrToken(rawSegment: string): string | null {
  try {
    const decoded = decodeURIComponent(rawSegment).trim();
    if (!decoded) return null;
    if (decoded === '.' || decoded === '..') return null;
    if (decoded.includes('/') || decoded.includes('\\')) return null;
    if (decoded.length > 512) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * استخراج رمز QR من المسار /q/{token} في وضع التشغيل الحقيقي.
 * وضع المعاينة المحلية (Preview) لا يُفعّل إلا عند تمرير ?preview=1 صراحةً.
 */
export function resolveQrFromLocation(
  pathname: string = typeof window !== 'undefined' ? window.location.pathname : '/',
  search: string = typeof window !== 'undefined' ? window.location.search : '',
  previewTables: RestaurantTable[] = DEFAULT_TABLES
): TableResolutionResult {
  if (isExplicitPreviewMode(search)) {
    const params = new URLSearchParams(search);
    const raw = params.get('table')?.trim() ?? '';
    if (!raw) {
      return {
        mode: 'preview',
        qrPayload: null,
        table: null,
        rawParam: null,
        reason: 'missing',
      };
    }
    const matched = previewTables.find((t) => t.number === raw || t.id === raw);
    if (!matched) {
      return {
        mode: 'preview',
        qrPayload: null,
        table: null,
        rawParam: raw,
        reason: 'invalid',
      };
    }
    return {
      mode: 'preview',
      qrPayload: null,
      table: matched,
      rawParam: raw,
      reason: null,
    };
  }

  // الوضع الحقيقي: القراءة من مسار /q/{token} فقط دون الاعتماد على DEFAULT_TABLES
  const normalizedPath = pathname.trim();
  const match = QR_PATH_REGEX.exec(normalizedPath);

  if (!match) {
    if (normalizedPath.startsWith('/q/') && normalizedPath !== '/q/') {
      return {
        mode: 'live',
        qrPayload: null,
        table: null,
        rawParam: normalizedPath,
        reason: 'invalid',
      };
    }
    return {
      mode: 'live',
      qrPayload: null,
      table: null,
      rawParam: null,
      reason: 'missing',
    };
  }

  const token = sanitizeQrToken(match[1]);
  if (!token) {
    return {
      mode: 'live',
      qrPayload: null,
      table: null,
      rawParam: match[1],
      reason: 'invalid',
    };
  }

  return {
    mode: 'live',
    qrPayload: token,
    table: null,
    rawParam: token,
    reason: null,
  };
}

/**
 * دالة توافقية للوحدات القديمة في وضع Preview فقط.
 */
export function resolveTableFromUrl(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
  tables: RestaurantTable[] = DEFAULT_TABLES
): Omit<TableResolutionResult, 'mode' | 'qrPayload'> {
  const params = new URLSearchParams(search);
  const raw = params.get('table');
  const trimmed = raw?.trim() ?? '';

  if (!trimmed) {
    return { table: null, rawParam: null, reason: 'missing' };
  }

  const matched = tables.find((t) => t.number === trimmed || t.id === trimmed);
  if (!matched) {
    return { table: null, rawParam: trimmed, reason: 'invalid' };
  }

  return { table: matched, rawParam: trimmed, reason: null };
}
