import { AppError } from '../utils/AppError.js';
import {
  assertUuid,
  getCurrencyDecimalScale,
  parseVersionInt,
  validateAvailabilityPayload,
  validateBulkMenuPayload,
  validateCategoryCreatePayload,
  validateCategoryReorderPayload,
  validateCategoryUpdatePayload,
  validateMenuItemPayload,
  validateMenuListQuery,
} from '../validators/menu.validator.js';
import {
  createSignedMenuImageUrl,
  SIGNED_URL_TTL_SECONDS,
} from './menuMedia.service.js';

const mapCategory = (row) => ({
  id: row.id,
  restaurantId: row.restaurant_id,
  name: row.name,
  description: row.description ?? null,
  sortOrder: row.sort_order,
  isVisible: Boolean(row.is_visible),
  isArchived: Boolean(row.is_archived),
  archivedAt: row.archived_at ?? null,
  version: row.version,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const mapVariant = (v) => ({
  id: v.id,
  itemId: v.item_id,
  label: v.label,
  price: Number(v.price),
  isAvailable: Boolean(v.is_available),
  sortOrder: v.sort_order,
  version: v.version,
});

const mapModifierOption = (o) => ({
  id: o.id,
  groupId: o.group_id,
  name: o.name,
  additionalPrice: Number(o.additional_price),
  isAvailable: Boolean(o.is_available),
  sortOrder: o.sort_order,
});

const mapModifierGroup = (g, optionsByGroupId) => ({
  id: g.id,
  itemId: g.item_id,
  name: g.name,
  minSelections: g.min_selections,
  maxSelections: g.max_selections,
  isRequired: Boolean(g.is_required),
  isAvailable: Boolean(g.is_available),
  sortOrder: g.sort_order,
  version: g.version,
  options: (optionsByGroupId.get(g.id) || []).sort((a, b) => a.sortOrder - b.sortOrder),
});

const mapItemBase = (row, signedImageUrl = null, variants = [], modifierGroups = []) => ({
  id: row.id,
  restaurantId: row.restaurant_id,
  categoryId: row.category_id,
  name: row.name,
  description: row.description ?? null,
  basePrice: Number(row.base_price),
  dietaryType: row.dietary_type,
  allergens: Array.isArray(row.allergens) ? row.allergens : [],
  prepTimeMinutes: row.prep_time_minutes ?? null,
  itemNotes: row.item_notes ?? null,
  availabilityStatus: row.availability_status,
  isVisible: Boolean(row.is_visible),
  isArchived: Boolean(row.is_archived),
  archivedAt: row.archived_at ?? null,
  sortOrder: row.sort_order,
  primaryMediaId: row.primary_media_id ?? null,
  imageUrl: signedImageUrl,
  imageUrlTtlSeconds: signedImageUrl ? SIGNED_URL_TTL_SECONDS : null,
  version: row.version,
  variants,
  modifierGroups,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const fetchRestaurantCurrency = async (supabase, restaurantId) => {
  const { data, error } = await supabase
    .from('restaurants')
    .select('id, currency, name, slug')
    .eq('id', restaurantId)
    .single();
  if (error || !data) {
    throw error || new AppError('Restaurant not found', 404, 'RESTAURANT_NOT_FOUND');
  }
  return {
    id: data.id,
    name: data.name,
    slug: data.slug,
    currency: data.currency,
    decimalScale: getCurrencyDecimalScale(data.currency),
  };
};

const hydrateItemsWithRelations = async (supabase, restaurantId, itemRows) => {
  if (!itemRows || itemRows.length === 0) return [];
  const itemIds = itemRows.map((i) => i.id);
  const mediaIds = itemRows.map((i) => i.primary_media_id).filter(Boolean);

  const [variantsRes, groupsRes, mediaRes] = await Promise.all([
    supabase
      .from('menu_item_variants')
      .select('id, item_id, label, price, is_available, sort_order, version')
      .eq('restaurant_id', restaurantId)
      .in('item_id', itemIds)
      .order('sort_order', { ascending: true }),
    supabase
      .from('menu_modifier_groups')
      .select('id, item_id, name, min_selections, max_selections, is_required, is_available, sort_order, version')
      .eq('restaurant_id', restaurantId)
      .in('item_id', itemIds)
      .order('sort_order', { ascending: true }),
    mediaIds.length > 0
      ? supabase
          .from('menu_item_media')
          .select('id, object_path, status')
          .eq('restaurant_id', restaurantId)
          .in('id', mediaIds)
          .eq('status', 'attached')
      : Promise.resolve({ data: [], error: null }),
  ]);

  if (variantsRes.error) throw variantsRes.error;
  if (groupsRes.error) throw groupsRes.error;
  if (mediaRes.error) throw mediaRes.error;

  const groupIds = (groupsRes.data || []).map((g) => g.id);
  const optionsRes =
    groupIds.length > 0
      ? await supabase
          .from('menu_modifier_options')
          .select('id, group_id, name, additional_price, is_available, sort_order')
          .eq('restaurant_id', restaurantId)
          .in('group_id', groupIds)
          .order('sort_order', { ascending: true })
      : { data: [], error: null };

  if (optionsRes.error) throw optionsRes.error;

  const variantsByItem = new Map();
  for (const v of variantsRes.data || []) {
    const list = variantsByItem.get(v.item_id) || [];
    list.push(mapVariant(v));
    variantsByItem.set(v.item_id, list);
  }

  const optionsByGroup = new Map();
  for (const o of optionsRes.data || []) {
    const list = optionsByGroup.get(o.group_id) || [];
    list.push(mapModifierOption(o));
    optionsByGroup.set(o.group_id, list);
  }

  const groupsByItem = new Map();
  for (const g of groupsRes.data || []) {
    const list = groupsByItem.get(g.item_id) || [];
    list.push(mapModifierGroup(g, optionsByGroup));
    groupsByItem.set(g.item_id, list);
  }

  const signedUrlByMediaId = new Map();
  await Promise.all(
    (mediaRes.data || []).map(async (m) => {
      const url = await createSignedMenuImageUrl(supabase, m.object_path);
      if (url) signedUrlByMediaId.set(m.id, url);
    })
  );

  return itemRows.map((row) =>
    mapItemBase(
      row,
      row.primary_media_id ? signedUrlByMediaId.get(row.primary_media_id) ?? null : null,
      variantsByItem.get(row.id) || [],
      groupsByItem.get(row.id) || []
    )
  );
};

export const getMenuSummary = async ({ supabase, restaurantId }) => {
  const [venue, catRes, itemRes] = await Promise.all([
    fetchRestaurantCurrency(supabase, restaurantId),
    supabase
      .from('menu_categories')
      .select('id, is_archived, is_visible')
      .eq('restaurant_id', restaurantId),
    supabase
      .from('menu_items')
      .select('id, is_archived, is_visible, availability_status')
      .eq('restaurant_id', restaurantId),
  ]);

  if (catRes.error) throw catRes.error;
  if (itemRes.error) throw itemRes.error;

  const cats = catRes.data || [];
  const items = itemRes.data || [];

  const activeCategoriesCount = cats.filter((c) => !c.is_archived).length;
  const archivedCategoriesCount = cats.filter((c) => c.is_archived).length;
  const activeItems = items.filter((i) => !i.is_archived);
  const availableItemsCount = activeItems.filter((i) => i.availability_status === 'available').length;
  const unavailableItemsCount = activeItems.filter((i) => i.availability_status === 'unavailable').length;
  const archivedItemsCount = items.filter((i) => i.is_archived).length;

  return {
    restaurant: venue,
    summary: {
      activeCategoriesCount,
      archivedCategoriesCount,
      activeItemsCount: activeItems.length,
      availableItemsCount,
      unavailableItemsCount,
      archivedItemsCount,
      totalItemsEverCreated: items.length,
      currencyLocked: items.length > 0,
    },
  };
};

export const listMenuCategories = async ({ supabase, restaurantId, includeArchived = false }) => {
  let query = supabase
    .from('menu_categories')
    .select('*')
    .eq('restaurant_id', restaurantId)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });

  if (!includeArchived) {
    query = query.eq('is_archived', false);
  }

  const { data, error } = await query;
  if (error) throw error;

  const { data: itemCounts, error: cntErr } = await supabase
    .from('menu_items')
    .select('category_id, is_archived')
    .eq('restaurant_id', restaurantId);
  if (cntErr) throw cntErr;

  const activeCounts = new Map();
  for (const row of itemCounts || []) {
    if (!row.is_archived) {
      activeCounts.set(row.category_id, (activeCounts.get(row.category_id) || 0) + 1);
    }
  }

  return {
    categories: (data || []).map((row) => ({
      ...mapCategory(row),
      activeItemCount: activeCounts.get(row.id) || 0,
    })),
  };
};

export const createMenuCategory = async ({ supabase, restaurantId, payload }) => {
  const clean = validateCategoryCreatePayload(payload);
  const { data, error } = await supabase.rpc('create_menu_category', {
    p_restaurant_id: restaurantId,
    p_name: clean.name,
    p_description: clean.description,
    p_is_visible: clean.isVisible,
  });
  if (error) throw error;
  return { category: data };
};

export const updateMenuCategory = async ({ supabase, restaurantId, categoryId, payload }) => {
  const cleanId = assertUuid(categoryId, 'categoryId');
  const clean = validateCategoryUpdatePayload(payload);
  const { data, error } = await supabase.rpc('update_menu_category', {
    p_restaurant_id: restaurantId,
    p_category_id: cleanId,
    p_expected_version: clean.version,
    p_name: clean.name,
    p_description: clean.description,
    p_is_visible: clean.isVisible,
  });
  if (error) throw error;
  return { category: data };
};

export const reorderMenuCategories = async ({ supabase, restaurantId, payload }) => {
  const clean = validateCategoryReorderPayload(payload);
  const { data, error } = await supabase.rpc('reorder_menu_categories', {
    p_restaurant_id: restaurantId,
    p_ordered_category_ids: clean.orderedCategoryIds,
    p_expected_versions: clean.expectedVersions,
  });
  if (error) throw error;
  return data;
};

export const archiveMenuCategory = async ({ supabase, restaurantId, categoryId, version }) => {
  const cleanId = assertUuid(categoryId, 'categoryId');
  const cleanVer = parseVersionInt(version, 'version');
  const { data, error } = await supabase.rpc('archive_menu_category', {
    p_restaurant_id: restaurantId,
    p_category_id: cleanId,
    p_expected_version: cleanVer,
  });
  if (error) throw error;
  return { category: data };
};

export const restoreMenuCategory = async ({ supabase, restaurantId, categoryId, version }) => {
  const cleanId = assertUuid(categoryId, 'categoryId');
  const cleanVer = parseVersionInt(version, 'version');
  const { data, error } = await supabase.rpc('restore_menu_category', {
    p_restaurant_id: restaurantId,
    p_category_id: cleanId,
    p_expected_version: cleanVer,
  });
  if (error) throw error;
  return { category: data };
};

export const listMenuItems = async ({ supabase, restaurantId, queryParams }) => {
  const filters = validateMenuListQuery(queryParams);
  const venue = await fetchRestaurantCurrency(supabase, restaurantId);

  let query = supabase
    .from('menu_items')
    .select('*', { count: 'exact' })
    .eq('restaurant_id', restaurantId)
    .eq('is_archived', filters.archived);

  if (filters.categoryId) {
    query = query.eq('category_id', filters.categoryId);
  }
  if (filters.availability) {
    query = query.eq('availability_status', filters.availability);
  }
  if (filters.dietaryType) {
    query = query.eq('dietary_type', filters.dietaryType);
  }
  if (filters.search) {
    const escaped = filters.search.replace(/[%_\\]/g, '\\$&');
    query = query.ilike('name', `%${escaped}%`);
  }

  query = query
    .order(filters.sortBy, { ascending: filters.sortDir === 'asc' })
    .order('name', { ascending: true });

  const from = (filters.page - 1) * filters.pageSize;
  const to = from + filters.pageSize - 1;
  query = query.range(from, to);

  const { data, count, error } = await query;
  if (error) throw error;

  const items = await hydrateItemsWithRelations(supabase, restaurantId, data || []);
  const totalCount = Number.isInteger(count) ? count : items.length;

  return {
    restaurant: venue,
    items,
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      totalCount,
      totalPages: Math.max(1, Math.ceil(totalCount / filters.pageSize)),
    },
  };
};

export const getMenuItemDetail = async ({ supabase, restaurantId, itemId }) => {
  const cleanId = assertUuid(itemId, 'itemId');
  const venue = await fetchRestaurantCurrency(supabase, restaurantId);

  const { data, error } = await supabase
    .from('menu_items')
    .select('*')
    .eq('restaurant_id', restaurantId)
    .eq('id', cleanId)
    .maybeSingle();

  if (error) throw error;
  if (!data) {
    throw new AppError('Menu item not found', 404, 'MENU_ITEM_NOT_FOUND');
  }

  const [hydrated] = await hydrateItemsWithRelations(supabase, restaurantId, [data]);
  return { restaurant: venue, item: hydrated };
};

export const createMenuItem = async ({ supabase, restaurantId, payload }) => {
  const venue = await fetchRestaurantCurrency(supabase, restaurantId);
  const clean = validateMenuItemPayload(payload, venue.currency, { requireVersion: false });

  const { data, error } = await supabase.rpc('create_menu_item', {
    p_restaurant_id: restaurantId,
    p_category_id: clean.categoryId,
    p_name: clean.name,
    p_description: clean.description,
    p_base_price: clean.basePrice,
    p_dietary_type: clean.dietaryType,
    p_allergens: clean.allergens,
    p_prep_time_minutes: clean.prepTimeMinutes,
    p_item_notes: clean.itemNotes,
    p_availability_status: clean.availabilityStatus,
    p_is_visible: clean.isVisible,
    p_variants: clean.variants,
    p_modifier_groups: clean.modifierGroups,
  });

  if (error) throw error;
  return getMenuItemDetail({ supabase, restaurantId, itemId: data.id });
};

export const updateMenuItem = async ({ supabase, restaurantId, itemId, payload }) => {
  const cleanId = assertUuid(itemId, 'itemId');
  const venue = await fetchRestaurantCurrency(supabase, restaurantId);
  const clean = validateMenuItemPayload(payload, venue.currency, { requireVersion: true });

  const { error } = await supabase.rpc('update_menu_item', {
    p_restaurant_id: restaurantId,
    p_item_id: cleanId,
    p_expected_version: clean.version,
    p_category_id: clean.categoryId,
    p_name: clean.name,
    p_description: clean.description,
    p_base_price: clean.basePrice,
    p_dietary_type: clean.dietaryType,
    p_allergens: clean.allergens,
    p_prep_time_minutes: clean.prepTimeMinutes,
    p_item_notes: clean.itemNotes,
    p_availability_status: clean.availabilityStatus,
    p_is_visible: clean.isVisible,
    p_variants: clean.variants,
    p_modifier_groups: clean.modifierGroups,
  });

  if (error) throw error;
  return getMenuItemDetail({ supabase, restaurantId, itemId: cleanId });
};

export const setMenuItemAvailability = async ({ supabase, restaurantId, itemId, payload }) => {
  const cleanId = assertUuid(itemId, 'itemId');
  const clean = validateAvailabilityPayload(payload);
  const { data, error } = await supabase.rpc('set_menu_item_availability', {
    p_restaurant_id: restaurantId,
    p_item_id: cleanId,
    p_expected_version: clean.version,
    p_availability_status: clean.availabilityStatus,
  });
  if (error) throw error;
  return { item: data };
};

export const archiveMenuItem = async ({ supabase, restaurantId, itemId, version }) => {
  const cleanId = assertUuid(itemId, 'itemId');
  const cleanVer = parseVersionInt(version, 'version');
  const { data, error } = await supabase.rpc('archive_menu_item', {
    p_restaurant_id: restaurantId,
    p_item_id: cleanId,
    p_expected_version: cleanVer,
  });
  if (error) throw error;
  return { item: data };
};

export const restoreMenuItem = async ({ supabase, restaurantId, itemId, version }) => {
  const cleanId = assertUuid(itemId, 'itemId');
  const cleanVer = parseVersionInt(version, 'version');
  const { data, error } = await supabase.rpc('restore_menu_item', {
    p_restaurant_id: restaurantId,
    p_item_id: cleanId,
    p_expected_version: cleanVer,
  });
  if (error) throw error;
  return { item: data };
};

export const bulkUpdateMenuItems = async ({ supabase, restaurantId, payload }) => {
  const clean = validateBulkMenuPayload(payload);
  const { data, error } = await supabase.rpc('bulk_update_menu_items', {
    p_restaurant_id: restaurantId,
    p_item_ids: clean.itemIds,
    p_action: clean.action,
    p_target_category_id: clean.targetCategoryId,
  });
  if (error) throw error;
  return data;
};

export const getAuthenticatedMenuPreview = async ({ supabase, restaurantId }) => {
  const venue = await fetchRestaurantCurrency(supabase, restaurantId);

  const [catsRes, itemsRes] = await Promise.all([
    supabase
      .from('menu_categories')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('is_archived', false)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true }),
    supabase
      .from('menu_items')
      .select('*')
      .eq('restaurant_id', restaurantId)
      .eq('is_archived', false)
      .order('sort_order', { ascending: true })
      .order('name', { ascending: true }),
  ]);

  if (catsRes.error) throw catsRes.error;
  if (itemsRes.error) throw itemsRes.error;

  const hydratedItems = await hydrateItemsWithRelations(supabase, restaurantId, itemsRes.data || []);
  const itemsByCategory = new Map();
  for (const item of hydratedItems) {
    const list = itemsByCategory.get(item.categoryId) || [];
    list.push(item);
    itemsByCategory.set(item.categoryId, list);
  }

  return {
    restaurant: venue,
    categories: (catsRes.data || []).map((cat) => ({
      ...mapCategory(cat),
      items: itemsByCategory.get(cat.id) || [],
    })),
  };
};
