export const DIETARY_OPTIONS = Object.freeze([
  { value: 'veg', label: 'Vegetarian' },
  { value: 'vegan', label: 'Vegan' },
  { value: 'egg', label: 'Contains Egg' },
  { value: 'non_veg', label: 'Non-Vegetarian' },
  { value: 'unspecified', label: 'Unspecified' },
]);

export const ALLERGEN_OPTIONS = Object.freeze([
  'dairy',
  'nuts',
  'peanuts',
  'gluten',
  'soy',
  'eggs',
  'shellfish',
  'fish',
  'sesame',
  'mustard',
  'sulfites',
  'celery',
]);

export const MAX_IMAGE_FILE_BYTES = 5 * 1024 * 1024;
export const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

export const getCurrencyScale = (currency) =>
  String(currency || '').toUpperCase() === 'JPY' ? 0 : 2;

export const formatMenuMoney = (amount, currency = 'INR') => {
  const num = Number(amount);
  if (!Number.isFinite(num)) return '—';
  const scale = getCurrencyScale(currency);
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: String(currency || 'INR').toUpperCase(),
      minimumFractionDigits: scale,
      maximumFractionDigits: scale,
    }).format(num);
  } catch {
    return `${currency} ${num.toFixed(scale)}`;
  }
};

export const validateMenuCategoryDraft = (draft) => {
  const errors = {};
  const name = String(draft?.name ?? '').trim();
  const description = String(draft?.description ?? '').trim();
  if (name.length < 1 || name.length > 80) {
    errors.name = 'Category name must be between 1 and 80 characters.';
  }
  if (description.length > 300) {
    errors.description = 'Description cannot exceed 300 characters.';
  }
  return errors;
};

export const validateMenuItemDraft = (draft, currency = 'INR') => {
  const errors = {};
  const scale = getCurrencyScale(currency);

  const name = String(draft?.name ?? '').trim();
  if (name.length < 1 || name.length > 120) {
    errors.name = 'Dish name must be between 1 and 120 characters.';
  }
  if (!draft?.categoryId) {
    errors.categoryId = 'Please select a category.';
  }

  const priceNum = Number(draft?.basePrice);
  if (draft?.basePrice === '' || draft?.basePrice === null || draft?.basePrice === undefined || !Number.isFinite(priceNum) || priceNum < 0) {
    errors.basePrice = 'Enter a valid non-negative price.';
  } else if (scale === 0 && Math.trunc(priceNum) !== priceNum) {
    errors.basePrice = `${currency} does not allow decimal places.`;
  }

  const description = String(draft?.description ?? '').trim();
  if (description.length > 600) {
    errors.description = 'Description cannot exceed 600 characters.';
  }

  if (draft?.prepTimeMinutes !== '' && draft?.prepTimeMinutes !== null && draft?.prepTimeMinutes !== undefined) {
    const prep = Number(draft.prepTimeMinutes);
    if (!Number.isInteger(prep) || prep < 1 || prep > 240) {
      errors.prepTimeMinutes = 'Prep time must be between 1 and 240 minutes.';
    }
  }

  const itemNotes = String(draft?.itemNotes ?? '').trim();
  if (itemNotes.length > 250) {
    errors.itemNotes = 'Chef / kitchen note cannot exceed 250 characters.';
  }

  const variants = Array.isArray(draft?.variants) ? draft.variants : [];
  if (variants.length > 25) {
    errors.variants = 'A dish cannot have more than 25 variants.';
  }
  const seenVariantLabels = new Set();
  for (let i = 0; !errors.variants && i < variants.length; i += 1) {
    const v = variants[i];
    const lbl = String(v?.label ?? '').trim();
    const vp = Number(v?.price);
    if (!lbl || lbl.length > 60) {
      errors.variants = `Variant #${i + 1} needs a label (1–60 chars).`;
      break;
    }
    if (seenVariantLabels.has(lbl.toLowerCase())) {
      errors.variants = `Duplicate variant label "${lbl}".`;
      break;
    }
    seenVariantLabels.add(lbl.toLowerCase());
    if (v?.price === '' || !Number.isFinite(vp) || vp < 0 || (scale === 0 && Math.trunc(vp) !== vp)) {
      errors.variants = `Variant "${lbl}" has an invalid price for ${currency}.`;
      break;
    }
  }

  const groups = Array.isArray(draft?.modifierGroups) ? draft.modifierGroups : [];
  if (groups.length > 20) {
    errors.modifierGroups = 'A dish cannot have more than 20 add-on groups.';
  }
  const seenGroupNames = new Set();
  for (let i = 0; !errors.modifierGroups && i < groups.length; i += 1) {
    const g = groups[i];
    const gName = String(g?.name ?? '').trim();
    if (!gName || gName.length > 80) {
      errors.modifierGroups = `Add-on group #${i + 1} needs a name.`;
      break;
    }
    if (seenGroupNames.has(gName.toLowerCase())) {
      errors.modifierGroups = `Duplicate add-on group "${gName}".`;
      break;
    }
    seenGroupNames.add(gName.toLowerCase());

    const minSel = Number(g?.minSelections ?? (g?.isRequired ? 1 : 0));
    const maxSel = Number(g?.maxSelections ?? 1);
    if (!Number.isInteger(minSel) || !Number.isInteger(maxSel) || minSel < 0 || maxSel < 1 || maxSel < minSel) {
      errors.modifierGroups = `Invalid min/max selections in "${gName}".`;
      break;
    }
    if (g?.isRequired && minSel < 1) {
      errors.modifierGroups = `Required group "${gName}" must require at least 1 selection.`;
      break;
    }
    if (!g?.isRequired && minSel !== 0) {
      errors.modifierGroups = `Optional group "${gName}" must have minimum selections = 0.`;
      break;
    }
    const opts = Array.isArray(g?.options) ? g.options : [];
    if (opts.length === 0) {
      errors.modifierGroups = `Add-on group "${gName}" must have at least 1 option.`;
      break;
    }
    if (opts.length > 30) {
      errors.modifierGroups = `Add-on group "${gName}" cannot have more than 30 options.`;
      break;
    }
    const availOpts = opts.filter((o) => o?.isAvailable !== false).length;
    if (g?.isRequired && availOpts < minSel) {
      errors.modifierGroups = `Required group "${gName}" needs at least ${minSel} available option(s).`;
      break;
    }
    for (const o of opts) {
      const oName = String(o?.name ?? '').trim();
      const oPrice = Number(o?.additionalPrice ?? 0);
      if (!oName || !Number.isFinite(oPrice) || oPrice < 0 || (scale === 0 && Math.trunc(oPrice) !== oPrice)) {
        errors.modifierGroups = `Invalid option in "${gName}".`;
        break;
      }
    }
    if (errors.modifierGroups) break;
  }

  return errors;
};

export const validateImageFileSelection = (file) => {
  if (!file) return 'No file selected.';
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    return 'Only JPEG, PNG, and WebP images are supported.';
  }
  if (file.size > MAX_IMAGE_FILE_BYTES) {
    return 'Image file size must be 5 MB or smaller.';
  }
  return null;
};
