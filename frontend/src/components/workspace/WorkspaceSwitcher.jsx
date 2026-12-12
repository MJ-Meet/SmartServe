import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  Building2,
  Check,
  ChevronsUpDown,
  Grid2X2,
  PlusCircle,
} from 'lucide-react';
import {
  getActiveOperationalMemberships,
  getRestaurantInitials,
  getRoleMeta,
} from '../../utils/workspaceUtils';

export function WorkspaceSwitcher({
  activeRestaurant,
  activeRole,
  memberships = [],
  canCreateRestaurant = false,
  collapsed = false,
  onSelectWorkspace,
}) {
  const [open, setOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const containerRef = useRef(null);
  const triggerRef = useRef(null);
  const itemRefs = useRef([]);
  const menuId = useId();
  const navigate = useNavigate();

  const activeWorkspaces = useMemo(
    () => getActiveOperationalMemberships(memberships),
    [memberships]
  );

  const inactiveWorkspaces = useMemo(
    () =>
      (Array.isArray(memberships) ? memberships : []).filter(
        (m) => m && m.restaurant?.id && m.restaurant?.isActive !== true
      ),
    [memberships]
  );

  const currentId = activeRestaurant?.id || null;
  const initials = getRestaurantInitials(activeRestaurant?.name);
  const roleMeta = getRoleMeta(activeRole);

  useEffect(() => {
    if (!open) {
      setFocusedIndex(-1);
      return;
    }

    const handlePointerDown = (event) => {
      if (containerRef.current && !containerRef.current.contains(event.target)) {
        setOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open && focusedIndex >= 0) {
      itemRefs.current[focusedIndex]?.focus();
    }
  }, [open, focusedIndex]);

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown' || event.key === 'Enter' || event.key === ' ') {
      if (!open && event.key === 'ArrowDown') {
        event.preventDefault();
        setOpen(true);
        setFocusedIndex(0);
      }
    }
  };

  const handleMenuKeyDown = (event) => {
    const count = activeWorkspaces.length;
    if (count === 0) return;

    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setFocusedIndex((prev) => (prev + 1) % count);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setFocusedIndex((prev) => (prev <= 0 ? count - 1 : prev - 1));
    } else if (event.key === 'Home') {
      event.preventDefault();
      setFocusedIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      setFocusedIndex(count - 1);
    }
  };

  const handleSelect = (restaurantId) => {
    setOpen(false);
    if (typeof onSelectWorkspace === 'function') {
      onSelectWorkspace(restaurantId);
    }
    if (restaurantId !== currentId) {
      navigate(`/app/${restaurantId}/overview`);
    }
  };

  return (
    <div ref={containerRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={handleTriggerKeyDown}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={
          activeRestaurant?.name
            ? `Switch workspace, current workspace ${activeRestaurant.name}`
            : 'Switch workspace'
        }
        title={collapsed && activeRestaurant?.name ? activeRestaurant.name : undefined}
        className={`flex w-full items-center gap-2.5 rounded-xl border border-line bg-canvas-surface text-left transition-colors hover:border-line-strong hover:bg-canvas focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
          collapsed ? 'justify-center p-2' : 'px-3 py-2.5'
        }`}
      >
        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-ink text-xs font-bold tracking-wide text-canvas-surface">
          {initials}
        </span>
        {!collapsed && (
          <>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-semibold text-ink leading-tight">
                {activeRestaurant?.name || 'Select Workspace'}
              </span>
              <span className="mt-0.5 block truncate text-[11px] font-medium text-ink-secondary leading-tight">
                {roleMeta.label}
                {activeRestaurant?.slug ? ` · /r/${activeRestaurant.slug}` : ''}
              </span>
            </span>
            <ChevronsUpDown className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden="true" />
          </>
        )}
      </button>

      {open && (
        <div
          id={menuId}
          role="menu"
          aria-label="Restaurant workspaces"
          onKeyDown={handleMenuKeyDown}
          className={`absolute z-50 mt-2 w-72 rounded-2xl border border-line bg-canvas-surface p-2 shadow-xl ${
            collapsed ? 'left-0' : 'left-0 right-0 w-full min-w-[260px]'
          }`}
        >
          <div className="px-2.5 py-1.5">
            <p className="font-mono text-[11px] font-medium uppercase tracking-[0.12em] text-ink-muted">
              Active Workspaces ({activeWorkspaces.length})
            </p>
          </div>

          <div className="max-h-64 space-y-1 overflow-y-auto py-1">
            {activeWorkspaces.length === 0 ? (
              <p className="px-2.5 py-3 text-xs text-ink-secondary">
                No active restaurant workspaces available.
              </p>
            ) : (
              activeWorkspaces.map((m, idx) => {
                const rid = m.restaurantId || m.restaurant.id;
                const isCurrent = rid === currentId;
                const itemRole = getRoleMeta(m.role);
                return (
                  <button
                    key={m.id || rid}
                    ref={(el) => {
                      itemRefs.current[idx] = el;
                    }}
                    type="button"
                    role="menuitemradio"
                    aria-checked={isCurrent}
                    onClick={() => handleSelect(rid)}
                    className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40 ${
                      isCurrent
                        ? 'bg-canvas-subtle text-ink'
                        : 'text-ink-secondary hover:bg-canvas-subtle/70 hover:text-ink'
                    }`}
                  >
                    <span
                      className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-lg text-[11px] font-bold ${
                        isCurrent
                          ? 'bg-brand text-white'
                          : 'border border-line bg-canvas text-ink'
                      }`}
                    >
                      {getRestaurantInitials(m.restaurant?.name)}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-ink leading-tight">
                        {m.restaurant?.name}
                      </span>
                      <span className="mt-0.5 block truncate text-[11px] text-ink-secondary leading-tight">
                        {itemRole.label} · {m.restaurant?.slug}
                      </span>
                    </span>
                    {isCurrent && (
                      <Check className="h-4 w-4 shrink-0 text-brand" aria-hidden="true" />
                    )}
                  </button>
                );
              })
            )}
          </div>

          {inactiveWorkspaces.length > 0 && (
            <div className="mt-1 border-t border-line pt-1.5">
              <p className="px-2.5 py-1 font-mono text-[10px] uppercase tracking-[0.12em] text-ink-muted">
                Inactive ({inactiveWorkspaces.length})
              </p>
              {inactiveWorkspaces.slice(0, 3).map((m) => (
                <div
                  key={m.id || m.restaurant.id}
                  className="flex items-center gap-2 px-2.5 py-1.5 text-xs text-ink-muted"
                >
                  <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                  <span className="truncate">{m.restaurant?.name}</span>
                  <span className="ml-auto shrink-0 rounded-full border border-line px-1.5 py-0.5 text-[10px]">
                    Inactive
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="mt-1.5 space-y-1 border-t border-line pt-1.5">
            <Link
              to="/workspaces"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                if (typeof onSelectWorkspace === 'function') onSelectWorkspace(null);
              }}
              className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold text-ink-secondary transition-colors hover:bg-canvas-subtle hover:text-ink"
            >
              <Grid2X2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span>All workspaces</span>
            </Link>
            {canCreateRestaurant && (
              <Link
                to="/onboarding"
                role="menuitem"
                onClick={() => {
                  setOpen(false);
                  if (typeof onSelectWorkspace === 'function') onSelectWorkspace(null);
                }}
                className="flex w-full items-center gap-2 rounded-xl px-2.5 py-2 text-xs font-semibold text-brand-hover transition-colors hover:bg-brand-soft/60"
              >
                <PlusCircle className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Create another restaurant</span>
              </Link>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
