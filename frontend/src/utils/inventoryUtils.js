export const INVENTORY_UNIT_OPTIONS = Object.freeze([
  { value: 'kg', label: 'Kilograms (kg)', family: 'mass' },
  { value: 'g', label: 'Grams (g)', family: 'mass' },
  { value: 'l', label: 'Litres (l)', family: 'volume' },
  { value: 'ml', label: 'Millilitres (ml)', family: 'volume' },
  { value: 'pcs', label: 'Pieces (pcs)', family: 'count' },
  { value: 'unit', label: 'Units (unit)', family: 'count' },
]);

export const getCompatibleUnits = (stockUnit) => {
  const match = INVENTORY_UNIT_OPTIONS.find((u) => u.value === stockUnit);
  if (!match) return INVENTORY_UNIT_OPTIONS;
  return INVENTORY_UNIT_OPTIONS.filter((u) => u.family === match.family);
};

export const STOCK_STATUS_META = Object.freeze({
  healthy: { label: 'In Stock', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  low_stock: { label: 'Low Stock', tone: 'bg-amber-50 text-amber-900 border-amber-200' },
  out_of_stock: { label: 'Out of Stock', tone: 'bg-red-50 text-red-800 border-red-200' },
});

export const MOVEMENT_TYPE_META = Object.freeze({
  restock: { label: 'Restock', tone: 'bg-emerald-50 text-emerald-800' },
  manual_adjustment: { label: 'Adjustment', tone: 'bg-blue-50 text-blue-800' },
  wastage: { label: 'Wastage', tone: 'bg-amber-50 text-amber-900' },
  spoilage: { label: 'Spoilage', tone: 'bg-red-50 text-red-800' },
  correction: { label: 'Correction', tone: 'bg-indigo-50 text-indigo-800' },
  order_deduction: { label: 'Order Deduction', tone: 'bg-stone-100 text-stone-800' },
  order_reversal: { label: 'Order Reversal', tone: 'bg-purple-50 text-purple-800' },
});

export const formatStockQuantity = (qty, unit) => {
  const num = Number(qty ?? 0);
  const formatted = Number.isFinite(num)
    ? Number(num.toFixed(3)).toString()
    : '0';
  return `${formatted} ${unit || ''}`.trim();
};

export const formatInventoryMoney = (amount, currency = 'INR') => {
  const num = Number(amount ?? 0);
  try {
    return new Intl.NumberFormat('en-IN', {
      style: 'currency',
      currency: String(currency || 'INR').toUpperCase(),
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }).format(Number.isFinite(num) ? num : 0);
  } catch {
    return `${currency || 'INR'} ${(Number.isFinite(num) ? num : 0).toFixed(2)}`;
  }
};

export const makeInventoryUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};
