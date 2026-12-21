import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Archive,
  Eye,
  EyeOff,
  FolderKanban,
  Image as ImageIcon,
  Pencil,
  Plus,
  RotateCcw,
  Search,
  SlidersHorizontal,
  UtensilsCrossed,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { useNavigationBlocker } from '../hooks/useNavigationBlocker';
import { createMenuService } from '../services/menuService';
const isCanceledError = (err) =>
  err?.code === 'WORKSPACE_CHANGED' ||
  err?.code === 'ERR_CANCELED' ||
  err?.name === 'CanceledError' ||
  err?.name === 'AbortError' ||
  err?.isCanceled === true;
import { ConfirmActionDialog } from '../components/team/ConfirmActionDialog';
import { MenuCategoryModal } from '../components/menu/MenuCategoryModal';
import { MenuItemEditorModal } from '../components/menu/MenuItemEditorModal';
import { ALLERGEN_OPTIONS, DIETARY_OPTIONS, formatMenuMoney } from '../utils/menuValidation';
import menuCollectionIllustration from '../assets/illustrations/menu/menu-collection.webp';
import firstMenuItemIllustration from '../assets/illustrations/menu/first-menu-item.webp';

const DIETARY_LABELS = Object.fromEntries(DIETARY_OPTIONS.map((d) => [d.value, d.label]));

export function MenuManagementPage() {
  const { restaurantId: paramRestaurantId } = useParams();
  const { activeRestaurant, activeMembership, activeRole, activeWorkspace, getTenantApiClient } =
    useAppContext();
  const currentRestaurant = activeRestaurant || activeWorkspace?.restaurant || null;
  const restaurantId = paramRestaurantId || currentRestaurant?.id || '';
  const { sessionEpoch, isAuthenticated } = useAuth();
  const isVerifiedWorkspace = Boolean(
    restaurantId && (!paramRestaurantId || currentRestaurant?.id === paramRestaurantId)
  );

  const role = activeRole || activeMembership?.role || activeWorkspace?.membership?.role;
  const isAdmin = role === 'owner' || role === 'manager';

  const [loading, setLoading] = useState(true);
  const [listLoading, setListLoading] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [actionNotice, setActionNotice] = useState('');

  const [summaryData, setSummaryData] = useState(null);
  const [categories, setCategories] = useState([]);
  const [items, setItems] = useState([]);
  const [pagination, setPagination] = useState({ page: 1, pageSize: 12, totalCount: 0, totalPages: 1 });

  // Filters & Search
  const [searchInput, setSearchInput] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [selectedCategoryId, setSelectedCategoryId] = useState('');
  const [availabilityFilter, setAvailabilityFilter] = useState('');
  const [dietaryFilter, setDietaryFilter] = useState('');
  const [sortBy, setSortBy] = useState('sort_order');
  const [sortDir, setSortDir] = useState('asc');
  const [showArchivedTab, setShowArchivedTab] = useState(false);
  const [page, setPage] = useState(1);

  // Selection & Modals
  const [selectedIds, setSelectedIds] = useState([]);
  const [bulkMoveTarget, setBulkMoveTarget] = useState('');
  const [categoryModalOpen, setCategoryModalOpen] = useState(false);
  const [editorState, setEditorState] = useState({ open: false, item: null });
  const [confirmState, setConfirmState] = useState({ open: false, type: null, payload: null });
  const [togglingIds, setTogglingIds] = useState({});
  const [bulkBusy, setBulkBusy] = useState(false);
  const [editorDirty, setEditorDirty] = useState(false);
  const [categoryModalDirty, setCategoryModalDirty] = useState(false);

  const loadGenRef = useRef(0);
  const activeContextKeyRef = useRef('');
  activeContextKeyRef.current = `${restaurantId}:${sessionEpoch}:${isAdmin ? 'admin' : 'restricted'}`;
  const refreshingUrlsRef = useRef(false);

  const service = useMemo(() => {
    if (!isVerifiedWorkspace) return null;
    const tenantClient =
      typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurantId;
    return createMenuService(tenantClient);
  }, [isVerifiedWorkspace, getTenantApiClient, restaurantId, sessionEpoch]);

  const shouldBlockNavigation = Boolean(
    (editorDirty || categoryModalDirty) &&
      isAdmin &&
      isVerifiedWorkspace &&
      isAuthenticated !== false
  );
  const navBlocker = useNavigationBlocker(shouldBlockNavigation);

  useEffect(() => {
    if (!shouldBlockNavigation || typeof window === 'undefined') return undefined;
    const handleBeforeUnload = (event) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => window.removeEventListener('beforeunload', handleBeforeUnload);
  }, [shouldBlockNavigation]);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(searchInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [searchInput]);

  const loadMetadata = useCallback(
    async (signal, expectedContext, gen) => {
      if (!service) return;
      const [sumRes, catRes] = await Promise.all([
        service.getSummary(signal),
        service.listCategories({ includeArchived: true, signal }),
      ]);
      if (
        signal?.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setSummaryData(sumRes.data);
      setCategories(catRes.data.categories || []);
    },
    [service]
  );

  const loadItems = useCallback(
    async (signal, expectedContext, gen) => {
      if (!service) return;
      const params = {
        page,
        pageSize: 12,
        sortBy,
        sortDir,
        archived: showArchivedTab ? 'true' : 'false',
        ...(debouncedSearch ? { search: debouncedSearch } : {}),
        ...(selectedCategoryId ? { categoryId: selectedCategoryId } : {}),
        ...(availabilityFilter ? { availability: availabilityFilter } : {}),
        ...(dietaryFilter ? { dietaryType: dietaryFilter } : {}),
      };
      const res = await service.listItems(params, signal);
      if (
        signal?.aborted ||
        gen !== loadGenRef.current ||
        activeContextKeyRef.current !== expectedContext
      ) {
        return;
      }
      setItems(res.data.items || []);
      setPagination(res.data.pagination || { page: 1, pageSize: 12, totalCount: 0, totalPages: 1 });
      setSelectedIds([]);
    },
    [service, page, sortBy, sortDir, showArchivedTab, debouncedSearch, selectedCategoryId, availabilityFilter, dietaryFilter]
  );

  const refreshAll = useCallback(
    async ({ silent = false } = {}) => {
      if (!isAdmin || !service) return;
      const gen = ++loadGenRef.current;
      const expectedContext = `${restaurantId}:${sessionEpoch}:${isAdmin ? 'admin' : 'restricted'}`;
      const controller = new AbortController();
      if (!silent) {
        setListLoading(true);
        setError('');
      }
      try {
        await Promise.all([
          loadMetadata(controller.signal, expectedContext, gen),
          loadItems(controller.signal, expectedContext, gen),
        ]);
      } catch (err) {
        if (
          isCanceledError(err) ||
          controller.signal.aborted ||
          gen !== loadGenRef.current ||
          activeContextKeyRef.current !== expectedContext
        ) {
          return;
        }
        if (!silent) {
          setError(err?.response?.data?.error?.message || err?.message || 'Unable to load menu.');
        }
      } finally {
        if (
          !silent &&
          gen === loadGenRef.current &&
          activeContextKeyRef.current === expectedContext
        ) {
          setLoading(false);
          setListLoading(false);
        }
      }
    },
    [isAdmin, service, restaurantId, sessionEpoch, loadMetadata, loadItems]
  );

  // Synchronously wipe previous-tenant state on workspace, session, or role change
  useEffect(() => {
    loadGenRef.current += 1;
    setLoading(true);
    setSummaryData(null);
    setCategories([]);
    setItems([]);
    setPagination({ page: 1, pageSize: 12, totalCount: 0, totalPages: 1 });
    setSelectedCategoryId('');
    setAvailabilityFilter('');
    setDietaryFilter('');
    setShowArchivedTab(false);
    setPage(1);
    setSelectedIds([]);
    setCategoryModalOpen(false);
    setEditorState({ open: false, item: null });
    setConfirmState({ open: false, type: null, payload: null });
    setActionError('');
    setActionNotice('');
    setEditorDirty(false);
    setCategoryModalDirty(false);
  }, [restaurantId, sessionEpoch, isAdmin]);

  useEffect(() => {
    if (!isAdmin || !service) {
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    const gen = ++loadGenRef.current;
    const expectedContext = `${restaurantId}:${sessionEpoch}:${isAdmin ? 'admin' : 'restricted'}`;
    setListLoading(true);
    setError('');

    Promise.all([
      loadMetadata(controller.signal, expectedContext, gen),
      loadItems(controller.signal, expectedContext, gen),
    ])
      .catch((err) => {
        if (
          isCanceledError(err) ||
          controller.signal.aborted ||
          gen !== loadGenRef.current ||
          activeContextKeyRef.current !== expectedContext
        ) {
          return;
        }
        setError(err?.response?.data?.error?.message || err?.message || 'Unable to load menu.');
      })
      .finally(() => {
        if (gen === loadGenRef.current && activeContextKeyRef.current === expectedContext) {
          setLoading(false);
          setListLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [isAdmin, service, loadMetadata, loadItems, restaurantId, sessionEpoch]);

  // Proactively refresh short-lived 300s signed URLs while visible
  useEffect(() => {
    if (!isAdmin || !service) return undefined;
    const timer = setInterval(() => {
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        refreshAll({ silent: true });
      }
    }, 270000);
    timer.unref?.();
    return () => clearInterval(timer);
  }, [isAdmin, service, refreshAll]);

  const handleSignedImageError = () => {
    if (refreshingUrlsRef.current || !service) return;
    refreshingUrlsRef.current = true;
    refreshAll({ silent: true }).finally(() => {
      refreshingUrlsRef.current = false;
    });
  };

  if (!isAdmin) {
    return (
      <div className="mx-auto max-w-3xl rounded-2xl border border-stone-200 bg-white p-8 text-center">
        <UtensilsCrossed className="mx-auto h-10 w-10 text-ink-muted" />
        <h1 className="mt-3 text-lg font-semibold text-ink">Menu Management Restricted</h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Only restaurant owners and managers can manage categories, dishes, and pricing.
        </p>
        <Link
          to={`/app/${restaurantId}/overview`}
          className="mt-4 inline-flex rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white"
        >
          Back to Overview
        </Link>
      </div>
    );
  }

  const currency = summaryData?.restaurant?.currency || currentRestaurant?.currency || 'INR';
  const summary = summaryData?.summary;
  const activeCategories = categories.filter((c) => !c.isArchived);
  const categoryNameById = new Map(categories.map((c) => [c.id, c.name]));

  const handleToggleAvailability = async (item) => {
    if (togglingIds[item.id]) return;
    const nextStatus = item.availabilityStatus === 'available' ? 'unavailable' : 'available';
    setTogglingIds((p) => ({ ...p, [item.id]: true }));
    setActionError('');
    try {
      await service.setItemAvailability(item.id, {
        availabilityStatus: nextStatus,
        version: item.version,
      });
      await refreshAll();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Unable to update availability.');
    } finally {
      setTogglingIds((p) => {
        const copy = { ...p };
        delete copy[item.id];
        return copy;
      });
    }
  };

  const handleSaveItem = async ({ itemId, payload, pendingFile }) => {
    const expectedContext = activeContextKeyRef.current;
    let savedRes;
    if (itemId) {
      savedRes = await service.updateItem(itemId, payload);
    } else {
      savedRes = await service.createItem(payload);
      const createdItem = savedRes?.data?.item;
      if (createdItem?.id && pendingFile) {
        try {
          await service.uploadItemImage(createdItem.id, pendingFile, createdItem.version);
        } catch (uploadErr) {
          if (activeContextKeyRef.current === expectedContext) {
            setActionNotice(`Dish "${createdItem.name}" created, but photo upload failed.`);
            await refreshAll();
          }
          const partialErr = new Error(
            uploadErr?.response?.data?.error?.message ||
              uploadErr?.message ||
              'Photo upload failed after dish creation.'
          );
          partialErr.code = 'PARTIAL_IMAGE_UPLOAD_FAILED';
          partialErr.createdItem = createdItem;
          partialErr.response = uploadErr?.response;
          throw partialErr;
        }
      }
    }
    if (activeContextKeyRef.current !== expectedContext) return null;
    setActionNotice(itemId ? 'Dish updated.' : 'Dish created.');
    await refreshAll();
    return savedRes?.data?.item;
  };

  const handleBulkAction = async (action, targetCategoryId = null) => {
    if (selectedIds.length === 0) return;
    setBulkBusy(true);
    setActionError('');
    try {
      await service.bulkUpdateItems({
        itemIds: selectedIds,
        action,
        ...(targetCategoryId ? { targetCategoryId } : {}),
      });
      setActionNotice(`Updated ${selectedIds.length} dish(es).`);
      setSelectedIds([]);
      setBulkMoveTarget('');
      await refreshAll();
    } catch (err) {
      setActionError(err?.response?.data?.error?.message || 'Bulk action failed.');
    } finally {
      setBulkBusy(false);
    }
  };

  const handleConfirmDialog = async () => {
    const { type, payload } = confirmState;
    setConfirmState({ open: false, type: null, payload: null });
    if (type === 'archive_item' && payload) {
      try {
        await service.archiveItem(payload.id, payload.version);
        setActionNotice(`Archived "${payload.name}".`);
        await refreshAll();
      } catch (err) {
        setActionError(err?.response?.data?.error?.message || 'Unable to archive dish.');
      }
    } else if (type === 'bulk_archive') {
      await handleBulkAction('archive');
    }
  };

  const allChecked = items.length > 0 && items.every((i) => selectedIds.includes(i.id));

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-brand">
            {currentRestaurant?.name} · {currency}
          </p>
          <h1 className="mt-1 text-2xl font-bold tracking-tight text-ink">Menu Management</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Organize categories, dishes, pricing, dietary tags, variants, add-ons, and dish photos.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          <Link
            to={`/app/${restaurantId}/menu/preview`}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
          >
            <Eye className="h-4 w-4" />
            Preview menu
          </Link>
          <button
            type="button"
            onClick={() => setCategoryModalOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
          >
            <FolderKanban className="h-4 w-4" />
            Manage categories
          </button>
          <button
            type="button"
            disabled={activeCategories.length === 0}
            onClick={() => setEditorState({ open: true, item: null })}
            title={activeCategories.length === 0 ? 'Create a category first' : 'Add a new dish'}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
          >
            <Plus className="h-4 w-4" />
            Add dish
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {actionError && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {actionError}
        </div>
      )}
      {actionNotice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-900">
          {actionNotice}
        </div>
      )}

      {/* Genuine Menu Summary Strip */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
        {[
          { label: 'Active Dishes', val: summary ? summary.activeItemsCount : '—' },
          { label: 'Active Categories', val: summary ? summary.activeCategoriesCount : '—' },
          { label: 'Available', val: summary ? summary.availableItemsCount : '—' },
          { label: 'Unavailable', val: summary ? summary.unavailableItemsCount : '—' },
          { label: 'Archived', val: summary ? summary.archivedItemsCount : '—' },
        ].map((stat) => (
          <div key={stat.label} className="rounded-xl border border-stone-200 bg-white px-4 py-3">
            <p className="text-xs font-medium text-ink-muted">{stat.label}</p>
            <p className="mt-1 text-xl font-bold text-ink">{stat.val}</p>
          </div>
        ))}
      </div>

      {/* Empty State: No Categories Yet */}
      {!loading && activeCategories.length === 0 ? (
        <div className="flex flex-col items-center rounded-2xl border border-stone-200 bg-white px-6 py-10 text-center">
          <img
            src={menuCollectionIllustration}
            alt="Architectural restaurant menu folios on travertine tabletop"
            width={320}
            height={240}
            className="h-48 w-64 rounded-xl border border-stone-200 bg-[#F8F6F2] object-contain"
          />
          <h2 className="mt-5 text-lg font-semibold text-ink">
            Start by organizing your menu categories
          </h2>
          <p className="mt-1.5 max-w-md text-sm text-ink-secondary">
            Create sections like Starters, Mains, or Beverages first. Every dish belongs cleanly to a category.
          </p>
          <button
            type="button"
            onClick={() => setCategoryModalOpen(true)}
            className="mt-5 inline-flex items-center gap-2 rounded-xl bg-brand px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-hover"
          >
            <FolderKanban className="h-4 w-4" />
            Create first category
          </button>
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[240px_1fr]">
          {/* Category Navigation Rail */}
          <aside className="space-y-3">
            <div className="rounded-2xl border border-stone-200 bg-white p-3">
              <div className="mb-2 flex items-center justify-between px-2">
                <span className="text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Categories
                </span>
                <button
                  type="button"
                  onClick={() => setCategoryModalOpen(true)}
                  className="text-xs font-medium text-brand hover:underline"
                >
                  Edit
                </button>
              </div>
              <nav className="flex flex-wrap gap-1.5 lg:flex-col">
                <button
                  type="button"
                  onClick={() => {
                    setSelectedCategoryId('');
                    setPage(1);
                  }}
                  className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium ${
                    selectedCategoryId === ''
                      ? 'bg-brand-soft text-brand-hover'
                      : 'text-ink-secondary hover:bg-stone-50'
                  }`}
                >
                  <span>All categories</span>
                  <span className="text-[11px] text-ink-muted">{summary?.activeItemsCount ?? 0}</span>
                </button>
                {activeCategories.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      setSelectedCategoryId(cat.id);
                      setPage(1);
                    }}
                    className={`flex items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium ${
                      selectedCategoryId === cat.id
                        ? 'bg-brand-soft text-brand-hover'
                        : 'text-ink-secondary hover:bg-stone-50'
                    }`}
                  >
                    <span className="truncate">{cat.name}</span>
                    <span className="ml-2 text-[11px] text-ink-muted">{cat.activeItemCount ?? 0}</span>
                  </button>
                ))}
              </nav>
            </div>
          </aside>

          {/* Items Workspace */}
          <div className="space-y-4">
            {/* Search & Filters */}
            <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-stone-200 bg-white p-3">
              <div className="relative min-w-[200px] flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-muted" />
                <input
                  type="search"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="Search dishes by name…"
                  aria-label="Search dishes"
                  className="w-full rounded-lg border border-stone-200 py-1.5 pl-9 pr-3 text-sm focus:border-brand focus:outline-none"
                />
              </div>

              <select
                value={availabilityFilter}
                onChange={(e) => {
                  setAvailabilityFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by availability"
                className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-ink-secondary"
              >
                <option value="">All availability</option>
                <option value="available">Available</option>
                <option value="unavailable">Unavailable</option>
              </select>

              <select
                value={dietaryFilter}
                onChange={(e) => {
                  setDietaryFilter(e.target.value);
                  setPage(1);
                }}
                aria-label="Filter by dietary"
                className="rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-ink-secondary"
              >
                <option value="">All dietary</option>
                {DIETARY_OPTIONS.map((d) => (
                  <option key={d.value} value={d.value}>
                    {d.label}
                  </option>
                ))}
              </select>

              <div className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2 py-1">
                <SlidersHorizontal className="h-3.5 w-3.5 text-ink-muted" />
                <select
                  value={`${sortBy}:${sortDir}`}
                  onChange={(e) => {
                    const [sb, sd] = e.target.value.split(':');
                    setSortBy(sb);
                    setSortDir(sd);
                    setPage(1);
                  }}
                  aria-label="Sort dishes"
                  className="bg-transparent text-xs font-medium text-ink-secondary focus:outline-none"
                >
                  <option value="sort_order:asc">Menu order</option>
                  <option value="name:asc">Name (A–Z)</option>
                  <option value="base_price:asc">Price (Low–High)</option>
                  <option value="base_price:desc">Price (High–Low)</option>
                </select>
              </div>

              <button
                type="button"
                onClick={() => {
                  setShowArchivedTab((v) => !v);
                  setPage(1);
                }}
                className={`rounded-lg border px-2.5 py-1.5 text-xs font-medium ${
                  showArchivedTab
                    ? 'border-ink bg-ink text-white'
                    : 'border-stone-200 bg-white text-ink-secondary hover:bg-stone-50'
                }`}
              >
                {showArchivedTab ? 'Viewing Archived' : 'Archived'}
              </button>
            </div>

            {/* Bulk Toolbar */}
            {!showArchivedTab && selectedIds.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-brand-border bg-brand-soft/70 px-4 py-2.5">
                <span className="text-xs font-semibold text-brand-hover">
                  {selectedIds.length} dish(es) selected
                </span>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkAction('mark_available')}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    Mark available
                  </button>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => handleBulkAction('mark_unavailable')}
                    className="rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    Mark unavailable
                  </button>
                  <select
                    value={bulkMoveTarget}
                    disabled={bulkBusy}
                    onChange={(e) => {
                      const val = e.target.value;
                      if (val) handleBulkAction('move_category', val);
                    }}
                    aria-label="Move selected to category"
                    className="rounded-lg border border-stone-300 bg-white px-2 py-1 text-xs font-medium text-ink"
                  >
                    <option value="">Move to category…</option>
                    {activeCategories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    disabled={bulkBusy}
                    onClick={() => setConfirmState({ open: true, type: 'bulk_archive', payload: null })}
                    className="rounded-lg border border-red-200 bg-white px-2.5 py-1 text-xs font-medium text-red-700 hover:bg-red-50"
                  >
                    Archive selected
                  </button>
                </div>
              </div>
            )}

            {/* Empty Items State */}
            {!listLoading && items.length === 0 ? (
              <div className="flex flex-col items-center rounded-2xl border border-stone-200 bg-white px-6 py-10 text-center">
                <img
                  src={firstMenuItemIllustration}
                  alt="Handmade ceramic plate and cloche illustration"
                  width={260}
                  height={195}
                  className="h-40 w-52 rounded-xl border border-stone-200 bg-[#F8F6F2] object-contain"
                />
                <h2 className="mt-4 text-base font-semibold text-ink">
                  {debouncedSearch || selectedCategoryId || availabilityFilter || dietaryFilter || showArchivedTab
                    ? 'No dishes match these filters'
                    : 'Add your first menu dish'}
                </h2>
                <p className="mt-1 max-w-md text-xs text-ink-secondary">
                  {showArchivedTab
                    ? 'No archived dishes exist for this restaurant.'
                    : 'Configure pricing, dietary tags, optional variants, add-ons, and dish photos.'}
                </p>
                {!showArchivedTab && (
                  <button
                    type="button"
                    onClick={() => setEditorState({ open: true, item: null })}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
                  >
                    <Plus className="h-4 w-4" />
                    Create dish
                  </button>
                )}
              </div>
            ) : (
              <>
                {/* Desktop Operational Table */}
                <div className="hidden overflow-hidden rounded-2xl border border-stone-200 bg-white md:block">
                  <table className="w-full border-collapse text-left text-sm">
                    <thead className="border-b border-stone-200 bg-stone-50/80 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                      <tr>
                        {!showArchivedTab && (
                          <th className="w-10 px-4 py-3">
                            <input
                              type="checkbox"
                              checked={allChecked}
                              onChange={(e) =>
                                setSelectedIds(e.target.checked ? items.map((i) => i.id) : [])
                              }
                              aria-label="Select all dishes on page"
                            />
                          </th>
                        )}
                        <th className="px-4 py-3">Dish</th>
                        <th className="px-4 py-3">Category</th>
                        <th className="px-4 py-3">Price</th>
                        <th className="px-4 py-3">Availability</th>
                        <th className="px-4 py-3 text-right">Actions</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-stone-200">
                      {items.map((item) => (
                        <tr key={item.id} className="hover:bg-stone-50/50">
                          {!showArchivedTab && (
                            <td className="px-4 py-3">
                              <input
                                type="checkbox"
                                checked={selectedIds.includes(item.id)}
                                onChange={(e) =>
                                  setSelectedIds((prev) =>
                                    e.target.checked
                                      ? [...prev, item.id]
                                      : prev.filter((x) => x !== item.id)
                                  )
                                }
                                aria-label={`Select ${item.name}`}
                              />
                            </td>
                          )}
                          <td className="px-4 py-3">
                            <div className="flex items-center gap-3">
                              {item.imageUrl ? (
                                <img
                                  src={item.imageUrl}
                                  alt={item.name}
                                  loading="lazy"
                                  onError={handleSignedImageError}
                                  width={48}
                                  height={36}
                                  className="h-9 w-12 shrink-0 rounded-lg border border-stone-200 object-cover"
                                />
                              ) : (
                                <div className="flex h-9 w-12 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-ink-muted">
                                  <ImageIcon className="h-4 w-4" />
                                </div>
                              )}
                              <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                  <span className="truncate font-semibold text-ink">{item.name}</span>
                                  {!item.isVisible && (
                                    <span className="inline-flex items-center gap-0.5 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] text-ink-secondary">
                                      <EyeOff className="h-3 w-3" /> Hidden
                                    </span>
                                  )}
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                                  <span>{DIETARY_LABELS[item.dietaryType] || 'Unspecified'}</span>
                                  {item.variants?.length > 0 && <span>· {item.variants.length} variants</span>}
                                  {item.modifierGroups?.length > 0 && (
                                    <span>· {item.modifierGroups.length} add-ons</span>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>
                          <td className="px-4 py-3 text-xs font-medium text-ink-secondary">
                            {categoryNameById.get(item.categoryId) || '—'}
                          </td>
                          <td className="px-4 py-3 font-medium text-ink">
                            {formatMenuMoney(item.basePrice, currency)}
                          </td>
                          <td className="px-4 py-3">
                            {item.isArchived ? (
                              <span className="rounded-full bg-stone-100 px-2.5 py-1 text-xs font-medium text-ink-secondary">
                                Archived
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={Boolean(togglingIds[item.id])}
                                onClick={() => handleToggleAvailability(item)}
                                className={`rounded-full px-2.5 py-1 text-xs font-semibold transition-colors ${
                                  item.availabilityStatus === 'available'
                                    ? 'bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                                    : 'bg-amber-50 text-amber-800 hover:bg-amber-100'
                                }`}
                              >
                                {togglingIds[item.id]
                                  ? 'Updating…'
                                  : item.availabilityStatus === 'available'
                                    ? 'Available'
                                    : 'Unavailable'}
                              </button>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right">
                            <div className="inline-flex items-center gap-1">
                              {!item.isArchived ? (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => setEditorState({ open: true, item })}
                                    aria-label={`Edit ${item.name}`}
                                    className="rounded-lg p-1.5 text-ink-secondary hover:bg-stone-100"
                                  >
                                    <Pencil className="h-4 w-4" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setConfirmState({ open: true, type: 'archive_item', payload: item })
                                    }
                                    aria-label={`Archive ${item.name}`}
                                    className="rounded-lg p-1.5 text-ink-secondary hover:bg-red-50 hover:text-red-700"
                                  >
                                    <Archive className="h-4 w-4" />
                                  </button>
                                </>
                              ) : (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await service.restoreItem(item.id, item.version);
                                      setActionNotice(`Restored "${item.name}".`);
                                      await refreshAll();
                                    } catch (err) {
                                      setActionError(err?.response?.data?.error?.message || 'Restore failed.');
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1 text-xs font-medium text-ink hover:bg-stone-50"
                                >
                                  <RotateCcw className="h-3.5 w-3.5" /> Restore
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Mobile Responsive Cards (Zero Horizontal Scroll) */}
                <div className="space-y-3 md:hidden">
                  {items.map((item) => (
                    <div key={item.id} className="rounded-2xl border border-stone-200 bg-white p-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="flex items-center gap-2.5 min-w-0">
                          {!item.isArchived && (
                            <input
                              type="checkbox"
                              checked={selectedIds.includes(item.id)}
                              onChange={() => toggleSelect(item.id)}
                              aria-label={`Select ${item.name}`}
                              className="rounded border-stone-300 text-brand shrink-0"
                            />
                          )}
                          {item.imageUrl ? (
                            <img
                              src={item.imageUrl}
                              alt={item.name}
                              loading="lazy"
                              onError={handleSignedImageError}
                              width={56}
                              height={42}
                              className="h-11 w-14 shrink-0 rounded-lg border border-stone-200 object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-14 shrink-0 items-center justify-center rounded-lg border border-stone-200 bg-stone-50 text-ink-muted">
                              <ImageIcon className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                              <p className="truncate text-sm font-semibold text-ink">{item.name}</p>
                              {!item.isVisible && !item.isArchived && (
                                <span className="shrink-0 rounded bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-ink-secondary">
                                  Hidden
                                </span>
                              )}
                            </div>
                            <p className="text-xs text-ink-muted">
                              {categoryNameById.get(item.categoryId)} · {formatMenuMoney(item.basePrice, currency)}
                            </p>
                          </div>
                        </div>
                        {!item.isArchived && (
                          <div className="flex shrink-0 items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setEditorState({ open: true, item })}
                              className="rounded-lg border border-stone-200 px-2.5 py-1 text-xs font-medium text-ink"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setConfirmState({ open: true, type: 'archive_item', payload: item })
                              }
                              aria-label={`Archive ${item.name}`}
                              className="rounded-lg border border-stone-200 p-1.5 text-ink-secondary hover:bg-red-50 hover:text-red-700"
                            >
                              <Archive className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        )}
                      </div>
                      <div className="mt-3 flex items-center justify-between gap-2 border-t border-stone-100 pt-2.5">
                        <span className="text-xs text-ink-muted">
                          {DIETARY_LABELS[item.dietaryType]}
                        </span>
                        {!item.isArchived ? (
                          <button
                            type="button"
                            disabled={Boolean(togglingIds[item.id])}
                            onClick={() => handleToggleAvailability(item)}
                            className={`rounded-full px-2.5 py-1 text-xs font-semibold ${
                              item.availabilityStatus === 'available'
                                ? 'bg-emerald-50 text-emerald-800'
                                : 'bg-amber-50 text-amber-800'
                            }`}
                          >
                            {item.availabilityStatus === 'available' ? 'Available' : 'Unavailable'}
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await service.restoreItem(item.id, item.version);
                                setActionNotice(`Restored "${item.name}".`);
                                await refreshAll();
                              } catch (err) {
                                setActionError(
                                  err?.response?.data?.error?.message || 'Restore failed.'
                                );
                              }
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-brand"
                          >
                            <RotateCcw className="h-3.5 w-3.5" /> Restore
                          </button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>

                {/* Pagination */}
                {pagination.totalPages > 1 && (
                  <div className="flex items-center justify-between rounded-xl border border-stone-200 bg-white px-4 py-2.5 text-xs text-ink-secondary">
                    <span>
                      Page {pagination.page} of {pagination.totalPages} ({pagination.totalCount} items)
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        disabled={pagination.page <= 1}
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        className="rounded-lg border border-stone-300 px-3 py-1 font-medium disabled:opacity-40"
                      >
                        Previous
                      </button>
                      <button
                        type="button"
                        disabled={pagination.page >= pagination.totalPages}
                        onClick={() => setPage((p) => p + 1)}
                        className="rounded-lg border border-stone-300 px-3 py-1 font-medium disabled:opacity-40"
                      >
                        Next
                      </button>
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}

      <MenuCategoryModal
        isOpen={categoryModalOpen}
        onClose={() => setCategoryModalOpen(false)}
        categories={categories}
        onDirtyChange={setCategoryModalDirty}
        onCreateCategory={async (payload) => {
          await service.createCategory(payload);
          await refreshAll();
        }}
        onUpdateCategory={async (id, payload) => {
          await service.updateCategory(id, payload);
          await refreshAll();
        }}
        onReorderCategories={async (payload) => {
          await service.reorderCategories(payload);
          await refreshAll();
        }}
        onArchiveCategory={async (id, ver) => {
          await service.archiveCategory(id, ver);
          await refreshAll();
        }}
        onRestoreCategory={async (id, ver) => {
          await service.restoreCategory(id, ver);
          await refreshAll();
        }}
      />

      <MenuItemEditorModal
        isOpen={editorState.open}
        onClose={() => setEditorState({ open: false, item: null })}
        initialItem={editorState.item}
        categories={categories}
        currency={currency}
        onSaveItem={handleSaveItem}
        onFetchLatestItem={async (id) => {
          const res = await service.getItemDetail(id);
          return res.data.item;
        }}
        onUploadImage={async (id, file, ver) => {
          const res = await service.uploadItemImage(id, file, ver);
          await refreshAll();
          return res.data;
        }}
        onDeleteImage={async (id, ver) => {
          const res = await service.deleteItemImage(id, ver);
          await refreshAll();
          return res.data;
        }}
        onDirtyChange={setEditorDirty}
      />

      <ConfirmActionDialog
        open={navBlocker.state === 'blocked'}
        title="Discard unsaved menu changes?"
        description="You have unsaved changes in your menu editor. Leaving now will discard your unsaved draft."
        confirmLabel="Discard & leave"
        cancelLabel="Stay on menu"
        tone="danger"
        onCancel={() => navBlocker.reset?.()}
        onConfirm={() => {
          setEditorDirty(false);
          setCategoryModalDirty(false);
          setEditorState({ open: false, item: null });
          setCategoryModalOpen(false);
          navBlocker.proceed?.();
        }}
      />

      <ConfirmActionDialog
        open={confirmState.open}
        title={confirmState.type === 'bulk_archive' ? 'Archive selected dishes?' : 'Archive dish?'}
        description="Archived dishes are removed from active management and hidden from previews, but can be restored later."
        confirmLabel="Archive"
        tone="danger"
        onCancel={() => setConfirmState({ open: false, type: null, payload: null })}
        onConfirm={handleConfirmDialog}
      />
    </div>
  );
}
