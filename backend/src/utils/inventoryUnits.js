import { AppError } from './AppError.js';

export const INVENTORY_UNITS = Object.freeze(['kg', 'g', 'l', 'ml', 'pcs', 'unit']);

const UNIT_FAMILY = Object.freeze({
  kg: { family: 'mass', toBase: 1000 },
  g: { family: 'mass', toBase: 1 },
  l: { family: 'volume', toBase: 1000 },
  ml: { family: 'volume', toBase: 1 },
  pcs: { family: 'count', toBase: 1 },
  unit: { family: 'count', toBase: 1 },
});

export const getUnitFamily = (unit) => {
  const normalized = String(unit || '').trim().toLowerCase();
  return UNIT_FAMILY[normalized]?.family || null;
};

export const areUnitsCompatible = (fromUnit, toUnit) => {
  const f1 = getUnitFamily(fromUnit);
  const f2 = getUnitFamily(toUnit);
  return Boolean(f1 && f2 && f1 === f2);
};

export const convertInventoryQuantity = (quantity, fromUnit, toUnit) => {
  const num = Number(quantity);
  if (!Number.isFinite(num)) {
    throw new AppError('Quantity must be a finite number.', 400, 'INVALID_INVENTORY_QUANTITY');
  }
  const f1 = UNIT_FAMILY[String(fromUnit || '').trim().toLowerCase()];
  const f2 = UNIT_FAMILY[String(toUnit || '').trim().toLowerCase()];
  if (!f1 || !f2 || f1.family !== f2.family) {
    throw new AppError(
      `Unit "${fromUnit}" is not compatible with "${toUnit}".`,
      400,
      'INCOMPATIBLE_INVENTORY_UNIT'
    );
  }
  const converted = (num * f1.toBase) / f2.toBase;
  return Number(converted.toFixed(3));
};

export const deriveStockStatus = ({ currentQuantity, minStockLevel }) => {
  const qty = Number(currentQuantity ?? 0);
  const min = Number(minStockLevel ?? 0);
  if (qty <= 0) return 'out_of_stock';
  if (qty <= min) return 'low_stock';
  return 'healthy';
};
