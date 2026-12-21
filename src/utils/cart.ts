import type {
  CartItem,
  FeatureFlags,
  MenuItem,
  ModifierGroup,
  SelectedModifier,
} from '../types/menu';

export function getCartItemsCount(cart: CartItem[]): number {
  return cart.reduce((sum, item) => sum + item.qty, 0);
}

export function computeItemUnitPrice(
  item: MenuItem,
  sizeId: string | null,
  selectedMods: Record<string, SelectedModifier>,
  sizesEnabled: boolean
): number {
  let base = item.price;
  if (sizesEnabled && sizeId) {
    const sz = item.sizes.find((s) => s.id === sizeId);
    if (sz) base = sz.price;
  }
  const modsTotal = Object.values(selectedMods).reduce(
    (sum, mod) => sum + Number(mod.price),
    0
  );
  return base + modsTotal;
}

export function validateRequiredModifiers(
  item: MenuItem,
  modifierGroups: ModifierGroup[],
  selectedMods: Record<string, SelectedModifier>,
  features: FeatureFlags
): string | null {
  if (!features.addonsEnabled || !item.modifierGroupIds?.length) {
    return null;
  }
  for (const gid of item.modifierGroupIds) {
    const group = modifierGroups.find((g) => g.id === gid && g.active);
    if (!group || !group.required) continue;
    const count = Object.keys(selectedMods).filter((k) =>
      k.startsWith(`${gid}::`)
    ).length;
    if (count < group.min) {
      return `يرجى اختيار "${group.name}" (${group.min} على الأقل)`;
    }
  }
  return null;
}

export function upsertCartItem(
  cart: CartItem[],
  entry: CartItem,
  editingCartItemId: string | null
): CartItem[] {
  if (editingCartItemId) {
    return cart.map((item) =>
      item.cartItemId === editingCartItemId ? entry : item
    );
  }
  return [...cart, entry];
}

export function changeCartItemQty(
  cart: CartItem[],
  cartItemId: string,
  delta: number
): CartItem[] {
  return cart
    .map((item) =>
      item.cartItemId === cartItemId
        ? { ...item, qty: item.qty + delta }
        : item
    )
    .filter((item) => item.qty > 0);
}

export function removeCartItemById(
  cart: CartItem[],
  cartItemId: string
): CartItem[] {
  return cart.filter((item) => item.cartItemId !== cartItemId);
}
