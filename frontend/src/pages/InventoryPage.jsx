import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Archive,
  BookOpen,
  History,
  Package,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import {
  INVENTORY_UNIT_OPTIONS,
  MOVEMENT_TYPE_META,
  STOCK_STATUS_META,
  createInventoryService,
  formatInventoryMoney,
  formatStockQuantity,
  getCompatibleUnits,
  makeInventoryUuid,
} from '../services/inventoryService';
import { createMenuService } from '../services/menuService';

const STATUS_FILTERS = [
  { id: 'all', label: 'All Active' },
  { id: 'low_stock', label: 'Low Stock' },
  { id: 'out_of_stock', label: 'Out of Stock' },
  { id: 'healthy', label: 'Healthy' },
  { id: 'archived', label: 'Archived' },
];

const MOVEMENT_FILTERS = [
  { id: 'all', label: 'All Movements' },
  { id: 'restock', label: 'Restock' },
  { id: 'order_deduction', label: 'Order Deduction' },
  { id: 'order_reversal', label: 'Order Reversal' },
  { id: 'wastage', label: 'Wastage' },
  { id: 'spoilage', label: 'Spoilage' },
  { id: 'manual_adjustment', label: 'Adjustment' },
  { id: 'correction', label: 'Correction' },
];

export function InventoryPage() {
  const { activeRestaurant, activeRole, getTenantApiClient } = useAppContext();
  const { sessionEpoch = 0 } = useAuth();
  const restaurantId = activeRestaurant?.id || null;
  const currency = activeRestaurant?.currency || 'INR';

  const canViewInventory = ['owner', 'manager', 'kitchen'].includes(activeRole);
  const canManageInventory = ['owner', 'manager'].includes(activeRole);

  const tenantApiClient = useMemo(() => {
    if (!restaurantId || !canViewInventory) return null;
    return typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurantId;
  }, [restaurantId, canViewInventory, getTenantApiClient, sessionEpoch]);

  const inventoryService = useMemo(
    () => (tenantApiClient ? createInventoryService(tenantApiClient) : null),
    [tenantApiClient]
  );

  const [activeTab, setActiveTab] = useState('stock'); // 'stock' | 'recipes' | 'movements'
  const [summary, setSummary] = useState(null);
  const [items, setItems] = useState([]);
  const [movements, setMovements] = useState([]);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [movementTypeFilter, setMovementTypeFilter] = useState('all');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  // Create / Edit Item modal
  const [itemModalOpen, setItemModalOpen] = useState(false);
  const [editingItem, setEditingItem] = useState(null);
  const [formState, setFormState] = useState({
    name: '',
    sku: '',
    category: 'General',
    unit: 'kg',
    initialQuantity: '0',
    minStockLevel: '0',
    unitCost: '0',
    supplierName: '',
    supplierContact: '',
    allowNegativeStock: false,
  });
  const [formBusy, setFormBusy] = useState(false);
  const [formError, setFormError] = useState('');

  // Stock Movement modal
  const [moveTarget, setMoveTarget] = useState(null);
  const [moveType, setMoveType] = useState('restock');
  const [moveQty, setMoveQty] = useState('');
  const [moveCost, setMoveCost] = useState('');
  const [moveReason, setMoveReason] = useState('');
  const [moveBusy, setMoveBusy] = useState(false);
  const [moveError, setMoveError] = useState('');
  const moveIdemRef = useRef(null);

  // Recipes tab state
  const [menuItems, setMenuItems] = useState([]);
  const [selectedMenuItemId, setSelectedMenuItemId] = useState('');
  const [recipeData, setRecipeData] = useState(null);
  const [recipeRows, setRecipeRows] = useState([]);
  const [recipeLoading, setRecipeLoading] = useState(false);
  const [recipeBusy, setRecipeBusy] = useState(false);
  const [recipeError, setRecipeError] = useState('');

  const loadGenRef = useRef(0);
  const abortRef = useRef(null);

  const loadInventoryData = useCallback(async () => {
    if (!inventoryService || !restaurantId || !canViewInventory) return;
    const gen = ++loadGenRef.current;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;

    setLoading(true);
    setError('');
    try {
      const promises = [
        inventoryService.listItems(
          {
            search,
            stockStatus: statusFilter,
            includeArchived: statusFilter === 'archived',
          },
          controller.signal
        ),
        inventoryService.listMovements(
          { movementType: movementTypeFilter, limit: 60 },
          controller.signal
        ),
      ];
      if (canManageInventory) {
        promises.push(inventoryService.getSummary(controller.signal));
      }

      const [itemList, movList, sumData] = await Promise.all(promises);
      if (gen !== loadGenRef.current) return;
      setItems(itemList);
      setMovements(movList);
      if (canManageInventory) setSummary(sumData || null);
    } catch (err) {
      if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') return;
      if (gen !== loadGenRef.current) return;
      setError(err?.response?.data?.error?.message || 'Unable to load inventory workspace.');
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }, [
    inventoryService,
    restaurantId,
    canViewInventory,
    canManageInventory,
    search,
    statusFilter,
    movementTypeFilter,
  ]);

  useEffect(() => {
    setItems([]);
    setMovements([]);
    setSummary(null);
    setSelectedMenuItemId('');
    setRecipeData(null);
    setRecipeRows([]);
    setError('');
    setNotice('');
  }, [restaurantId]);

  useEffect(() => {
    loadInventoryData();
    return () => abortRef.current?.abort();
  }, [loadInventoryData]);

  // Load menu items when entering Recipes tab (Owner/Manager only)
  useEffect(() => {
    if (activeTab !== 'recipes' || !canManageInventory || !tenantApiClient || !restaurantId) return;
    let cancelled = false;
    createMenuService(tenantApiClient)
      .listItems({ page: 1, limit: 100 })
      .then((res) => {
        if (!cancelled) setMenuItems(res?.data?.items || res?.items || []);
      })
      .catch(() => {
        if (!cancelled) setMenuItems([]);
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, canManageInventory, tenantApiClient, restaurantId]);

  const loadRecipe = useCallback(
    async (menuItemId) => {
      if (!inventoryService || !menuItemId) return;
      setSelectedMenuItemId(menuItemId);
      setRecipeLoading(true);
      setRecipeError('');
      try {
        const data = await inventoryService.getRecipe(menuItemId);
        setRecipeData(data);
        setRecipeRows(
          (data?.ingredients || []).map((ing) => ({
            inventoryItemId: ing.inventoryItemId,
            quantityRequired: String(ing.quantityRequired),
            unit: ing.unit,
            notes: ing.notes || '',
          }))
        );
      } catch (err) {
        setRecipeError(err?.response?.data?.error?.message || 'Unable to load recipe.');
      } finally {
        setRecipeLoading(false);
      }
    },
    [inventoryService]
  );

  const openCreateModal = () => {
    setEditingItem(null);
    setFormState({
      name: '',
      sku: '',
      category: 'General',
      unit: 'kg',
      initialQuantity: '0',
      minStockLevel: '0',
      unitCost: '0',
      supplierName: '',
      supplierContact: '',
      allowNegativeStock: false,
    });
    setFormError('');
    setItemModalOpen(true);
  };

  const openEditModal = (item) => {
    setEditingItem(item);
    setFormState({
      name: item.name || '',
      sku: item.sku || '',
      category: item.category || 'General',
      unit: item.unit || 'kg',
      initialQuantity: String(item.currentQuantity ?? 0),
      minStockLevel: String(item.minStockLevel ?? 0),
      unitCost: String(item.unitCost ?? 0),
      supplierName: item.supplierName || '',
      supplierContact: item.supplierContact || '',
      allowNegativeStock: Boolean(item.allowNegativeStock),
    });
    setFormError('');
    setItemModalOpen(true);
  };

  const handleSaveItem = async (e) => {
    e.preventDefault();
    if (!inventoryService || formBusy) return;
    setFormBusy(true);
    setFormError('');
    try {
      if (editingItem) {
        await inventoryService.updateItem(editingItem.id, {
          expectedVersion: editingItem.version,
          name: formState.name.trim(),
          sku: formState.sku.trim() || null,
          category: formState.category.trim() || 'General',
          minStockLevel: Number(formState.minStockLevel || 0),
          unitCost: Number(formState.unitCost || 0),
          supplierName: formState.supplierName.trim() || null,
          supplierContact: formState.supplierContact.trim() || null,
          allowNegativeStock: formState.allowNegativeStock,
        });
        setNotice(`Updated "${formState.name.trim()}".`);
      } else {
        await inventoryService.createItem({
          name: formState.name.trim(),
          sku: formState.sku.trim() || null,
          category: formState.category.trim() || 'General',
          unit: formState.unit,
          initialQuantity: Number(formState.initialQuantity || 0),
          minStockLevel: Number(formState.minStockLevel || 0),
          unitCost: Number(formState.unitCost || 0),
          supplierName: formState.supplierName.trim() || null,
          supplierContact: formState.supplierContact.trim() || null,
          allowNegativeStock: formState.allowNegativeStock,
        });
        setNotice(`Added "${formState.name.trim()}" to inventory.`);
      }
      setItemModalOpen(false);
      await loadInventoryData();
    } catch (err) {
      setFormError(err?.response?.data?.error?.message || 'Unable to save inventory item.');
    } finally {
      setFormBusy(false);
    }
  };

  const handleToggleArchive = async (item) => {
    if (!inventoryService) return;
    setError('');
    try {
      await inventoryService.archiveItem(item.id, {
        expectedVersion: item.version,
        archived: !item.isArchived,
      });
      setNotice(item.isArchived ? `Restored "${item.name}".` : `Archived "${item.name}".`);
      await loadInventoryData();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to update archive status.');
    }
  };

  const openMovementModal = (item) => {
    moveIdemRef.current = makeInventoryUuid();
    setMoveTarget(item);
    setMoveType('restock');
    setMoveQty('');
    setMoveCost(String(item.unitCost ?? 0));
    setMoveReason('');
    setMoveError('');
  };

  const handleRecordMovement = async (e) => {
    e.preventDefault();
    if (!inventoryService || !moveTarget || moveBusy) return;
    setMoveBusy(true);
    setMoveError('');
    try {
      const rawQty = Number(moveQty);
      const signedDelta =
        moveType === 'wastage' || moveType === 'spoilage' ? -Math.abs(rawQty) : rawQty;
      await inventoryService.recordMovement(moveTarget.id, {
        idempotencyKey: moveIdemRef.current || makeInventoryUuid(),
        movementType: moveType,
        quantityDelta: signedDelta,
        reason: moveReason.trim(),
        unitCost: moveType === 'restock' && moveCost !== '' ? Number(moveCost) : null,
      });
      setMoveTarget(null);
      setNotice('Stock movement recorded.');
      await loadInventoryData();
    } catch (err) {
      setMoveError(err?.response?.data?.error?.message || 'Unable to record stock movement.');
    } finally {
      setMoveBusy(false);
    }
  };

  const activeIngredients = useMemo(() => items.filter((i) => !i.isArchived), [items]);

  const handleAddRecipeRow = () => {
    const first = activeIngredients.find(
      (ing) => !recipeRows.some((r) => r.inventoryItemId === ing.id)
    );
    if (!first) return;
    setRecipeRows((prev) => [
      ...prev,
      { inventoryItemId: first.id, quantityRequired: '1', unit: first.unit, notes: '' },
    ]);
  };

  const handleSaveRecipe = async (e) => {
    e.preventDefault();
    if (!inventoryService || !selectedMenuItemId || recipeBusy) return;
    setRecipeBusy(true);
    setRecipeError('');
    try {
      const payload = recipeRows.map((r) => ({
        inventoryItemId: r.inventoryItemId,
        quantityRequired: Number(r.quantityRequired),
        unit: r.unit,
        notes: r.notes.trim() || null,
      }));
      const saved = await inventoryService.saveRecipe(selectedMenuItemId, payload);
      setRecipeData(saved);
      setNotice(`Recipe saved for "${saved?.menuItemName || 'dish'}".`);
      await loadInventoryData();
    } catch (err) {
      setRecipeError(err?.response?.data?.error?.message || 'Unable to save recipe.');
    } finally {
      setRecipeBusy(false);
    }
  };

  // Waiter role guard — never issues unauthorized API calls
  if (!canViewInventory) {
    return (
      <div className="mx-auto max-w-xl py-12">
        <div className="surface-card space-y-4 p-6 text-center">
          <ShieldAlert className="mx-auto h-10 w-10 text-amber-600" aria-hidden="true" />
          <h1 className="text-lg font-bold text-ink">Inventory Access Restricted</h1>
          <p className="text-sm text-ink-secondary">
            Inventory and recipe management are available to Owners, Managers, and Kitchen staff.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="surface-card flex flex-wrap items-center justify-between gap-4 p-5">
        <div className="flex items-center gap-3">
          <span className="flex h-11 w-11 items-center justify-center rounded-xl bg-brand/10 text-brand">
            <Package className="h-5 w-5" aria-hidden="true" />
          </span>
          <div>
            <h1 className="text-lg font-bold text-ink">Inventory & Recipe Management</h1>
            <p className="text-xs text-ink-secondary">
              Ingredient tracking, recipe mapping, automatic order deductions, and stock audit ledger
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadInventoryData}
            className="inline-flex items-center gap-1.5 rounded-xl border border-line bg-canvas-surface px-3 py-2 text-xs font-semibold text-ink hover:bg-canvas-subtle"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Refresh
          </button>
          {canManageInventory && (
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-3.5 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
            >
              <Plus className="h-4 w-4" /> Add Ingredient
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          <AlertTriangle className="h-4 w-4 shrink-0" /> {error}
        </div>
      )}
      {notice && (
        <div className="flex items-center justify-between rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice('')} className="text-xs font-semibold underline">
            Dismiss
          </button>
        </div>
      )}

      {/* Owner/Manager KPI Strip & Low-Stock Alerts */}
      {canManageInventory && summary?.metrics && (
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
          <div className="surface-card p-4">
            <p className="text-xs font-medium text-ink-muted">Active Ingredients</p>
            <p className="mt-1 text-2xl font-bold text-ink">{summary.metrics.totalItems}</p>
          </div>
          <div className="surface-card p-4">
            <p className="text-xs font-medium text-ink-muted">Low Stock Alerts</p>
            <p className="mt-1 text-2xl font-bold text-amber-700">{summary.metrics.lowStockCount}</p>
          </div>
          <div className="surface-card p-4">
            <p className="text-xs font-medium text-ink-muted">Out of Stock</p>
            <p className="mt-1 text-2xl font-bold text-red-700">{summary.metrics.outOfStockCount}</p>
          </div>
          <div className="surface-card p-4">
            <p className="text-xs font-medium text-ink-muted">Inventory Valuation</p>
            <p className="mt-1 text-2xl font-bold text-emerald-700">
              {formatInventoryMoney(summary.metrics.totalValuation, currency)}
            </p>
          </div>
        </div>
      )}

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-line pb-2">
        <button
          type="button"
          onClick={() => setActiveTab('stock')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
            activeTab === 'stock'
              ? 'bg-ink text-canvas-surface'
              : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
          }`}
        >
          <Package className="h-3.5 w-3.5" /> Stock Catalog ({items.length})
        </button>
        {canManageInventory && (
          <button
            type="button"
            onClick={() => setActiveTab('recipes')}
            className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
              activeTab === 'recipes'
                ? 'bg-ink text-canvas-surface'
                : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
            }`}
          >
            <BookOpen className="h-3.5 w-3.5" /> Dish Recipes
          </button>
        )}
        <button
          type="button"
          onClick={() => setActiveTab('movements')}
          className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-semibold ${
            activeTab === 'movements'
              ? 'bg-ink text-canvas-surface'
              : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
          }`}
        >
          <History className="h-3.5 w-3.5" /> Movement Ledger
        </button>
      </div>

      {/* TAB 1: STOCK CATALOG */}
      {activeTab === 'stock' && (
        <section className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-ink-muted" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search ingredient, SKU, supplier..."
                className="w-full rounded-xl border border-line bg-canvas py-2 pl-9 pr-3 text-xs"
              />
            </div>
            <div className="flex flex-wrap gap-1.5">
              {STATUS_FILTERS.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setStatusFilter(f.id)}
                  className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                    statusFilter === f.id
                      ? 'bg-ink text-canvas-surface'
                      : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          {loading ? (
            <p className="py-8 text-center text-xs text-ink-muted">Loading inventory items…</p>
          ) : items.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line py-10 text-center text-xs text-ink-muted">
              No inventory items found for the current filter.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                    <th className="py-2 pr-3">Ingredient</th>
                    <th className="py-2 pr-3">Category</th>
                    <th className="py-2 pr-3">Status</th>
                    <th className="py-2 pr-3 text-right">On Hand</th>
                    <th className="py-2 pr-3 text-right">Min Level</th>
                    <th className="py-2 pr-3 text-right">Unit Cost</th>
                    {canManageInventory && <th className="py-2 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {items.map((item) => {
                    const meta = STOCK_STATUS_META[item.stockStatus] || STOCK_STATUS_META.healthy;
                    return (
                      <tr key={item.id} className="hover:bg-canvas-subtle">
                        <td className="py-3 pr-3">
                          <p className="font-semibold text-ink">{item.name}</p>
                          <p className="text-[11px] text-ink-muted">
                            {item.sku ? `SKU: ${item.sku}` : 'No SKU'}
                            {item.supplierName ? ` · ${item.supplierName}` : ''}
                          </p>
                        </td>
                        <td className="py-3 pr-3 text-ink-secondary">{item.category}</td>
                        <td className="py-3 pr-3">
                          {item.isArchived ? (
                            <span className="rounded-full border border-stone-200 bg-stone-100 px-2 py-0.5 text-[11px] font-semibold text-stone-600">
                              Archived
                            </span>
                          ) : (
                            <span className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${meta.tone}`}>
                              {meta.label}
                            </span>
                          )}
                        </td>
                        <td className="py-3 pr-3 text-right font-semibold text-ink">
                          {formatStockQuantity(item.currentQuantity, item.unit)}
                        </td>
                        <td className="py-3 pr-3 text-right text-ink-secondary">
                          {formatStockQuantity(item.minStockLevel, item.unit)}
                        </td>
                        <td className="py-3 pr-3 text-right text-ink-secondary">
                          {formatInventoryMoney(item.unitCost, currency)}/{item.unit}
                        </td>
                        {canManageInventory && (
                          <td className="py-3 text-right">
                            <div className="inline-flex items-center gap-1.5">
                              {!item.isArchived && (
                                <button
                                  type="button"
                                  onClick={() => openMovementModal(item)}
                                  className="inline-flex items-center gap-1 rounded-lg bg-brand/10 px-2 py-1 text-[11px] font-semibold text-brand hover:bg-brand/20"
                                >
                                  <SlidersHorizontal className="h-3 w-3" /> Adjust
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => openEditModal(item)}
                                className="rounded-lg border border-line p-1.5 text-ink-secondary hover:text-ink"
                                title="Edit item"
                              >
                                <Pencil className="h-3.5 w-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleToggleArchive(item)}
                                className="rounded-lg border border-line p-1.5 text-ink-secondary hover:text-ink"
                                title={item.isArchived ? 'Restore item' : 'Archive item'}
                              >
                                <Archive className="h-3.5 w-3.5" />
                              </button>
                            </div>
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* TAB 2: RECIPES */}
      {activeTab === 'recipes' && canManageInventory && (
        <section className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div className="w-full max-w-sm">
              <label className="mb-1 block text-xs font-semibold text-ink">Select Menu Item</label>
              <select
                value={selectedMenuItemId}
                onChange={(e) => loadRecipe(e.target.value)}
                className="w-full rounded-xl border border-line bg-canvas px-3 py-2 text-xs"
              >
                <option value="">Choose a dish to configure its recipe…</option>
                {menuItems.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name} ({formatInventoryMoney(m.basePrice, currency)})
                  </option>
                ))}
              </select>
            </div>
            {selectedMenuItemId && recipeData && (
              <span
                className={`rounded-full border px-3 py-1 text-xs font-semibold ${
                  recipeData.canPrepare
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {recipeData.canPrepare ? 'Ingredients Available' : 'Insufficient Stock for 1 Portion'}
              </span>
            )}
          </div>

          {recipeError && (
            <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{recipeError}</div>
          )}

          {!selectedMenuItemId ? (
            <p className="rounded-xl border border-dashed border-line py-10 text-center text-xs text-ink-muted">
              Choose a menu dish above to define its required ingredients. Stock is automatically deducted when the kitchen accepts an order.
            </p>
          ) : recipeLoading ? (
            <p className="py-8 text-center text-xs text-ink-muted">Loading recipe…</p>
          ) : (
            <form onSubmit={handleSaveRecipe} className="space-y-3">
              {recipeRows.map((row, idx) => {
                const invObj = activeIngredients.find((i) => i.id === row.inventoryItemId);
                const compatibleUnits = getCompatibleUnits(invObj?.unit);
                return (
                  <div
                    key={`${row.inventoryItemId}-${idx}`}
                    className="grid grid-cols-1 gap-2 rounded-xl border border-line bg-canvas p-3 sm:grid-cols-12"
                  >
                    <select
                      value={row.inventoryItemId}
                      onChange={(e) => {
                        const nextInv = activeIngredients.find((i) => i.id === e.target.value);
                        setRecipeRows((prev) =>
                          prev.map((r, i) =>
                            i === idx
                              ? { ...r, inventoryItemId: e.target.value, unit: nextInv?.unit || r.unit }
                              : r
                          )
                        );
                      }}
                      className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs sm:col-span-5"
                    >
                      {activeIngredients.map((ing) => (
                        <option key={ing.id} value={ing.id}>
                          {ing.name} (On hand: {formatStockQuantity(ing.currentQuantity, ing.unit)})
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      min="0.001"
                      step="0.001"
                      required
                      value={row.quantityRequired}
                      onChange={(e) =>
                        setRecipeRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, quantityRequired: e.target.value } : r))
                        )
                      }
                      className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                    />
                    <select
                      value={row.unit}
                      onChange={(e) =>
                        setRecipeRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, unit: e.target.value } : r))
                        )
                      }
                      className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                    >
                      {compatibleUnits.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.value}
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      placeholder="Prep note"
                      value={row.notes}
                      onChange={(e) =>
                        setRecipeRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, notes: e.target.value } : r))
                        )
                      }
                      className="rounded-lg border border-line bg-white px-2.5 py-1.5 text-xs sm:col-span-2"
                    />
                    <button
                      type="button"
                      onClick={() => setRecipeRows((prev) => prev.filter((_, i) => i !== idx))}
                      className="inline-flex items-center justify-center rounded-lg border border-line text-ink-muted hover:text-red-700 sm:col-span-1"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                );
              })}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <button
                  type="button"
                  disabled={activeIngredients.length === 0}
                  onClick={handleAddRecipeRow}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-line px-3 py-2 text-xs font-semibold text-ink hover:bg-canvas-subtle disabled:opacity-50"
                >
                  <Plus className="h-3.5 w-3.5" /> Add Ingredient Row
                </button>
                <button
                  type="submit"
                  disabled={recipeBusy}
                  className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
                >
                  {recipeBusy ? 'Saving Recipe…' : 'Save Recipe'}
                </button>
              </div>
            </form>
          )}
        </section>
      )}

      {/* TAB 3: MOVEMENT LEDGER */}
      {activeTab === 'movements' && (
        <section className="surface-card space-y-4 p-5">
          <div className="flex flex-wrap gap-1.5">
            {MOVEMENT_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setMovementTypeFilter(f.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                  movementTypeFilter === f.id
                    ? 'bg-ink text-canvas-surface'
                    : 'bg-canvas-subtle text-ink-secondary hover:text-ink'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {movements.length === 0 ? (
            <p className="rounded-xl border border-dashed border-line py-10 text-center text-xs text-ink-muted">
              No stock movements recorded yet.
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-line text-[11px] uppercase tracking-wider text-ink-muted">
                    <th className="py-2 pr-3">Time</th>
                    <th className="py-2 pr-3">Ingredient</th>
                    <th className="py-2 pr-3">Type</th>
                    <th className="py-2 pr-3 text-right">Delta</th>
                    <th className="py-2 pr-3 text-right">After</th>
                    <th className="py-2">Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {movements.map((m) => {
                    const meta = MOVEMENT_TYPE_META[m.movementType] || {
                      label: m.movementType,
                      tone: 'bg-stone-100 text-stone-700',
                    };
                    const positive = Number(m.quantityDelta) > 0;
                    return (
                      <tr key={m.id}>
                        <td className="py-2.5 pr-3 whitespace-nowrap text-ink-muted">
                          {new Date(m.createdAt).toLocaleString()}
                        </td>
                        <td className="py-2.5 pr-3 font-semibold text-ink">{m.itemName}</td>
                        <td className="py-2.5 pr-3">
                          <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${meta.tone}`}>
                            {meta.label}
                          </span>
                        </td>
                        <td
                          className={`py-2.5 pr-3 text-right font-mono font-semibold ${
                            positive ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {positive ? '+' : ''}
                          {formatStockQuantity(m.quantityDelta, m.unit)}
                        </td>
                        <td className="py-2.5 pr-3 text-right text-ink-secondary">
                          {formatStockQuantity(m.quantityAfter, m.unit)}
                        </td>
                        <td className="py-2.5 text-ink-secondary">{m.reason}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {/* MODAL: CREATE / EDIT INGREDIENT */}
      {itemModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleSaveItem} className="max-h-[90vh] w-full max-w-lg space-y-3 overflow-y-auto rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">
                {editingItem ? `Edit ${editingItem.name}` : 'Add Inventory Ingredient'}
              </h2>
              <button type="button" onClick={() => setItemModalOpen(false)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            {formError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{formError}</div>}
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-ink">Ingredient Name *</label>
                <input
                  type="text"
                  required
                  maxLength={120}
                  value={formState.name}
                  onChange={(e) => setFormState((s) => ({ ...s, name: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">Category</label>
                <input
                  type="text"
                  maxLength={60}
                  value={formState.category}
                  onChange={(e) => setFormState((s) => ({ ...s, category: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">SKU (optional)</label>
                <input
                  type="text"
                  maxLength={40}
                  value={formState.sku}
                  onChange={(e) => setFormState((s) => ({ ...s, sku: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              {!editingItem && (
                <>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-ink">Stock Unit *</label>
                    <select
                      value={formState.unit}
                      onChange={(e) => setFormState((s) => ({ ...s, unit: e.target.value }))}
                      className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                    >
                      {INVENTORY_UNIT_OPTIONS.map((u) => (
                        <option key={u.value} value={u.value}>
                          {u.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="mb-1 block text-xs font-semibold text-ink">Opening Quantity</label>
                    <input
                      type="number"
                      min="0"
                      step="0.001"
                      value={formState.initialQuantity}
                      onChange={(e) => setFormState((s) => ({ ...s, initialQuantity: e.target.value }))}
                      className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                    />
                  </div>
                </>
              )}
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">Minimum Stock Alert</label>
                <input
                  type="number"
                  min="0"
                  step="0.001"
                  value={formState.minStockLevel}
                  onChange={(e) => setFormState((s) => ({ ...s, minStockLevel: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">Unit Cost ({currency})</label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={formState.unitCost}
                  onChange={(e) => setFormState((s) => ({ ...s, unitCost: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">Supplier Name</label>
                <input
                  type="text"
                  maxLength={120}
                  value={formState.supplierName}
                  onChange={(e) => setFormState((s) => ({ ...s, supplierName: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">Supplier Contact</label>
                <input
                  type="text"
                  maxLength={120}
                  value={formState.supplierContact}
                  onChange={(e) => setFormState((s) => ({ ...s, supplierContact: e.target.value }))}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-ink-secondary">
              <input
                type="checkbox"
                checked={formState.allowNegativeStock}
                onChange={(e) => setFormState((s) => ({ ...s, allowNegativeStock: e.target.checked }))}
              />
              Permit negative stock balance during peak service (default: off)
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setItemModalOpen(false)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={formBusy}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {formBusy ? 'Saving…' : editingItem ? 'Save Changes' : 'Create Ingredient'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL: RECORD STOCK MOVEMENT */}
      {moveTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4" role="dialog" aria-modal="true">
          <form onSubmit={handleRecordMovement} className="w-full max-w-md space-y-3 rounded-2xl bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-bold text-ink">Adjust Stock · {moveTarget.name}</h2>
              <button type="button" onClick={() => setMoveTarget(null)} className="rounded p-1 text-ink-muted">
                <X className="h-5 w-5" />
              </button>
            </div>
            <p className="text-xs text-ink-secondary">
              Current balance:{' '}
              <strong className="text-ink">
                {formatStockQuantity(moveTarget.currentQuantity, moveTarget.unit)}
              </strong>
            </p>
            {moveError && <div className="rounded-xl bg-red-50 px-3 py-2 text-xs text-red-800">{moveError}</div>}
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Movement Type</label>
              <select
                value={moveType}
                onChange={(e) => setMoveType(e.target.value)}
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              >
                <option value="restock">Restock / Purchase (+)</option>
                <option value="wastage">Wastage (-)</option>
                <option value="spoilage">Spoilage (-)</option>
                <option value="manual_adjustment">Manual Adjustment (+/-)</option>
                <option value="correction">Stock Count Correction (+/-)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">
                Quantity ({moveTarget.unit}) *
              </label>
              <input
                type="number"
                step="0.001"
                required
                value={moveQty}
                onChange={(e) => setMoveQty(e.target.value)}
                placeholder={moveType === 'wastage' || moveType === 'spoilage' ? 'Positive amount lost' : 'e.g., 5.0'}
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            {moveType === 'restock' && (
              <div>
                <label className="mb-1 block text-xs font-semibold text-ink">
                  Updated Unit Cost ({currency})
                </label>
                <input
                  type="number"
                  min="0"
                  step="0.01"
                  value={moveCost}
                  onChange={(e) => setMoveCost(e.target.value)}
                  className="w-full rounded-xl border border-line px-3 py-2 text-sm"
                />
              </div>
            )}
            <div>
              <label className="mb-1 block text-xs font-semibold text-ink">Reason *</label>
              <input
                type="text"
                required
                minLength={2}
                maxLength={250}
                value={moveReason}
                onChange={(e) => setMoveReason(e.target.value)}
                placeholder="e.g., Weekly vendor delivery #402"
                className="w-full rounded-xl border border-line px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setMoveTarget(null)}
                className="rounded-xl border border-line px-4 py-2 text-xs font-semibold text-ink"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={moveBusy || moveReason.trim().length < 2}
                className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {moveBusy ? 'Recording…' : 'Record Movement'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
