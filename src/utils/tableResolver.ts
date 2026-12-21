import { DEFAULT_TABLES } from '../data/restaurantConfig';
import type { RestaurantTable } from '../types/menu';

export interface TableResolutionResult {
  table: RestaurantTable | null;
  rawParam: string | null;
  reason: 'missing' | 'invalid' | null;
}

/**
 * قراءة معرف أو رقم الطاولة من معامل الرابط "table".
 * لا يتم إسناد الزائر تلقائياً إلى أي طاولة عشوائية إذا كان المعامل مفقوداً أو غير صالح.
 */
export function resolveTableFromUrl(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
  tables: RestaurantTable[] = DEFAULT_TABLES
): TableResolutionResult {
  const params = new URLSearchParams(search);
  const raw = params.get('table');
  const trimmed = raw?.trim() ?? '';

  if (!trimmed) {
    return { table: null, rawParam: null, reason: 'missing' };
  }

  const matched = tables.find(
    (t) => t.number === trimmed || t.id === trimmed
  );

  if (!matched) {
    return { table: null, rawParam: trimmed, reason: 'invalid' };
  }

  return { table: matched, rawParam: trimmed, reason: null };
}
