import { getSupabaseClient } from '../lib/supabase';
import type {
  MenuCategory,
  MenuItem,
  MenuSize,
  ModifierGroup,
  ModifierOption,
} from '../types/menu';
import type { LiveMenuPayload } from '../types/supabase';
import { sanitizeImageUrl } from '../utils/url';

export interface RawMenuTablesInput {
  categories: Record<string, unknown>[];
  items: Record<string, unknown>[];
  sizes: Record<string, unknown>[];
  modifierGroups: Record<string, unknown>[];
  modifierOptions: Record<string, unknown>[];
  itemModifierGroups: Record<string, unknown>[];
}

function readStr(row: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  }
  return '';
}

function readNum(row: Record<string, unknown>, keys: string[], fallback = 0): number {
  for (const k of keys) {
    const v = row[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return fallback;
}

function isRowArchived(row: Record<string, unknown>): boolean {
  if (row.is_archived === true || row.archived === true) return true;
  if (typeof row.archived_at === 'string' && row.archived_at.trim() !== '') {
    return true;
  }
  if (typeof row.deleted_at === 'string' && row.deleted_at.trim() !== '') {
    return true;
  }
  if (typeof row.status === 'string' && row.status.toLowerCase() === 'archived') {
    return true;
  }
  return false;
}

function isRowAvailable(row: Record<string, unknown>): boolean {
  if (isRowArchived(row)) return false;
  if (row.is_available === false || row.available === false) return false;
  if (row.is_active === false || row.active === false) return false;
  if (row.out_of_stock === true || row.is_out_of_stock === true) return false;
  if (typeof row.status === 'string') {
    const s = row.status.toLowerCase();
    if (s === 'unavailable' || s === 'out_of_stock' || s === 'inactive' || s === 'hidden') {
      return false;
    }
  }
  return true;
}

/**
 * تحويل صفوف جداول المنيو الستة من Supabase إلى البنية المستخدمة في واجهة QREZA Menu
 * مع الحفاظ على ترتيب الخادم واستبعاد الأصناف/الأقسام غير المتاحة أو المؤرشفة.
 */
export function mapLiveMenuRows(raw: RawMenuTablesInput): LiveMenuPayload {
  const categories: MenuCategory[] = raw.categories
    .filter((row) => isRowAvailable(row))
    .map((row) => ({
      id: readStr(row, ['id', 'category_id']),
      titleAr:
        readStr(row, ['name_ar', 'title_ar', 'name', 'title']) || 'قسم',
      titleEn: readStr(row, ['name_en', 'title_en', 'subtitle']),
      icon: readStr(row, ['icon', 'fa_icon']) || 'fa-utensils',
      order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
    }))
    .filter((cat) => Boolean(cat.id))
    .sort((a, b) => a.order - b.order);

  const activeCategoryIds = new Set(categories.map((c) => c.id));

  // خيارات الإضافات مجمعة حسب المجموعة
  const optionsByGroup = new Map<string, (ModifierOption & { order: number })[]>();
  for (const row of raw.modifierOptions) {
    if (!isRowAvailable(row)) continue;
    const id = readStr(row, ['id', 'option_id', 'modifier_option_id']);
    const groupId = readStr(row, ['modifier_group_id', 'group_id']);
    if (!id || !groupId) continue;

    const list = optionsByGroup.get(groupId) ?? [];
    list.push({
      id,
      name: readStr(row, ['name_ar', 'name', 'label', 'title']) || 'إضافة',
      price: readNum(row, ['price', 'price_delta', 'extra_price', 'amount'], 0),
      order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
    });
    optionsByGroup.set(groupId, list);
  }

  const modifierGroups: ModifierGroup[] = raw.modifierGroups
    .filter((row) => isRowAvailable(row))
    .map((row) => {
      const id = readStr(row, ['id', 'group_id', 'modifier_group_id']);
      const sortedOpts = (optionsByGroup.get(id) ?? [])
        .sort((a, b) => a.order - b.order)
        .map(({ id: optId, name, price }) => ({ id: optId, name, price }));
      const required = Boolean(row.is_required ?? row.required ?? false);
      const minRaw = readNum(row, ['min_select', 'min_selections', 'min'], required ? 1 : 0);
      const maxRaw = readNum(
        row,
        ['max_select', 'max_selections', 'max'],
        Math.max(1, sortedOpts.length || 1)
      );
      return {
        id,
        name: readStr(row, ['name_ar', 'name', 'title']) || 'إضافات',
        required,
        min: Math.max(0, minRaw),
        max: Math.max(1, maxRaw),
        active: true,
        options: sortedOpts,
        _order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
      };
    })
    .filter((g) => Boolean(g.id) && g.options.length > 0)
    .sort((a, b) => a._order - b._order)
    .map(({ _order: _unused, ...rest }) => rest);

  const activeGroupIds = new Set(modifierGroups.map((g) => g.id));

  // ربط الأصناف بمجموعات الإضافات
  const groupIdsByItem = new Map<string, { groupId: string; order: number }[]>();
  for (const row of raw.itemModifierGroups) {
    if (isRowArchived(row)) continue;
    if (row.is_active === false || row.active === false) continue;
    const itemId = readStr(row, ['menu_item_id', 'item_id']);
    const groupId = readStr(row, ['modifier_group_id', 'group_id']);
    if (!itemId || !groupId || !activeGroupIds.has(groupId)) continue;
    const list = groupIdsByItem.get(itemId) ?? [];
    list.push({
      groupId,
      order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
    });
    groupIdsByItem.set(itemId, list);
  }

  // الأحجام مجمعة حسب الصنف
  const sizesByItem = new Map<string, (MenuSize & { order: number })[]>();
  for (const row of raw.sizes) {
    if (!isRowAvailable(row)) continue;
    const id = readStr(row, ['id', 'size_id']);
    const itemId = readStr(row, ['menu_item_id', 'item_id']);
    if (!id || !itemId) continue;
    const list = sizesByItem.get(itemId) ?? [];
    list.push({
      id,
      name: readStr(row, ['name_ar', 'name', 'label']) || 'حجم',
      price: readNum(row, ['price', 'base_price', 'amount'], 0),
      order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
    });
    sizesByItem.set(itemId, list);
  }

  const items: MenuItem[] = raw.items
    .filter((row) => isRowAvailable(row))
    .map((row) => {
      const id = readStr(row, ['id', 'menu_item_id', 'item_id']);
      const categoryId = readStr(row, ['category_id', 'menu_category_id']);
      const sizes = (sizesByItem.get(id) ?? [])
        .sort((a, b) => a.order - b.order)
        .map(({ id: sizeId, name, price }) => ({ id: sizeId, name, price }));
      const modGroupIds = (groupIdsByItem.get(id) ?? [])
        .sort((a, b) => a.order - b.order)
        .map((entry) => entry.groupId);
      const uniqueModGroupIds = Array.from(new Set(modGroupIds));

      const rawPrep = row.prep_time_minutes ?? row.prep_time;
      const prepTime =
        typeof rawPrep === 'number' && Number.isFinite(rawPrep) && rawPrep > 0
          ? `${rawPrep} دقيقة`
          : typeof rawPrep === 'string'
            ? rawPrep.trim()
            : '';

      const basePrice = readNum(row, ['price', 'base_price', 'amount'], 0);
      const displayPrice =
        basePrice > 0 ? basePrice : sizes.length > 0 ? sizes[0].price : 0;

      return {
        id,
        categoryId,
        order: readNum(row, ['sort_order', 'display_order', 'order_index', 'order'], 0),
        name: readStr(row, ['name_ar', 'name', 'title']) || 'صنف',
        desc: readStr(row, ['description_ar', 'description', 'desc']),
        price: displayPrice,
        prepTime,
        available: true,
        outOfStock: false,
        availableHours: readStr(row, ['available_hours', 'availability_hours']),
        img: sanitizeImageUrl(row.image_url ?? row.img_url ?? row.img ?? row.photo_url),
        sizes,
        modifierGroupIds: uniqueModGroupIds,
      };
    })
    .filter((item) => Boolean(item.id) && activeCategoryIds.has(item.categoryId))
    .sort((a, b) => a.order - b.order);

  // إبقاء الأقسام التي تحتوي على أصناف متاحة فقط (أو حفظ جميع الأقسام النشطة إذا لم يُحمل أي صنف)
  const categoriesWithItems = new Set(items.map((it) => it.categoryId));
  const filteredCategories = categories.filter((c) => categoriesWithItems.has(c.id));

  return {
    categories: filteredCategories,
    items,
    modifierGroups,
  };
}

/**
 * قراءة المنيو الحقيقي مباشرة من جداول Supabase الستة لمطعم محدد.
 * لا يستخدم MENU_ITEMS أو MENU_CATEGORIES المحلية.
 * لا يعدّل حالة السلة عند إعادة التحميل.
 */
export async function fetchLiveMenu(restaurantId: string): Promise<LiveMenuPayload> {
  if (!restaurantId.trim()) {
    throw new Error('معرّف المطعم غير متوفر لتحميل المنيو.');
  }

  const client = getSupabaseClient();

  const [
    categoriesRes,
    itemsRes,
    sizesRes,
    groupsRes,
    optionsRes,
    itemGroupsRes,
  ] = await Promise.all([
    client
      .from('restaurant_menu_categories')
      .select('*')
      .eq('restaurant_id', restaurantId),
    client
      .from('restaurant_menu_items')
      .select('*')
      .eq('restaurant_id', restaurantId),
    client
      .from('restaurant_item_sizes')
      .select('*')
      .eq('restaurant_id', restaurantId),
    client
      .from('restaurant_modifier_groups')
      .select('*')
      .eq('restaurant_id', restaurantId),
    client
      .from('restaurant_modifier_options')
      .select('*')
      .eq('restaurant_id', restaurantId),
    client
      .from('restaurant_item_modifier_groups')
      .select('*')
      .eq('restaurant_id', restaurantId),
  ]);

  // إذا كان جدول ربط أو خيارات لا يحتوي على عمود restaurant_id مباشر، نعيد المحاولة بالقراءة المقيدة بـ RLS دون تعطل الصفحة
  let sizesData = sizesRes.data as Record<string, unknown>[] | null;
  if (sizesRes.error && sizesRes.error.message.includes('restaurant_id')) {
    const fallback = await client.from('restaurant_item_sizes').select('*');
    if (fallback.error) throw new Error('تعذر تحميل أحجام الأصناف.');
    sizesData = (fallback.data ?? []) as Record<string, unknown>[];
  } else if (sizesRes.error) {
    throw new Error('تعذر تحميل أحجام الأصناف.');
  }

  let optionsData = optionsRes.data as Record<string, unknown>[] | null;
  if (optionsRes.error && optionsRes.error.message.includes('restaurant_id')) {
    const fallback = await client.from('restaurant_modifier_options').select('*');
    if (fallback.error) throw new Error('تعذر تحميل خيارات الإضافات.');
    optionsData = (fallback.data ?? []) as Record<string, unknown>[];
  } else if (optionsRes.error) {
    throw new Error('تعذر تحميل خيارات الإضافات.');
  }

  let itemGroupsData = itemGroupsRes.data as Record<string, unknown>[] | null;
  if (itemGroupsRes.error && itemGroupsRes.error.message.includes('restaurant_id')) {
    const fallback = await client.from('restaurant_item_modifier_groups').select('*');
    if (fallback.error) throw new Error('تعذر تحميل ربط الإضافات بالأصناف.');
    itemGroupsData = (fallback.data ?? []) as Record<string, unknown>[];
  } else if (itemGroupsRes.error) {
    throw new Error('تعذر تحميل ربط الإضافات بالأصناف.');
  }

  if (categoriesRes.error) {
    throw new Error('تعذر تحميل أقسام المنيو.');
  }
  if (itemsRes.error) {
    throw new Error('تعذر تحميل أصناف المنيو.');
  }
  if (groupsRes.error) {
    throw new Error('تعذر تحميل مجموعات الإضافات.');
  }

  return mapLiveMenuRows({
    categories: (categoriesRes.data ?? []) as Record<string, unknown>[],
    items: (itemsRes.data ?? []) as Record<string, unknown>[],
    sizes: sizesData ?? [],
    modifierGroups: (groupsRes.data ?? []) as Record<string, unknown>[],
    modifierOptions: optionsData ?? [],
    itemModifierGroups: itemGroupsData ?? [],
  });
}
