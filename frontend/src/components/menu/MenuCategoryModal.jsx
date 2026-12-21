import { useEffect, useState } from 'react';
import { ConfirmActionDialog } from '../team/ConfirmActionDialog';
import {
  Archive,
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  Pencil,
  Plus,
  RotateCcw,
  X,
} from 'lucide-react';
import menuOrgIllustration from '../../assets/illustrations/menu/menu-organization.webp';
import { validateMenuCategoryDraft } from '../../utils/menuValidation';

export function MenuCategoryModal({
  isOpen,
  onClose,
  categories = [],
  onCreateCategory,
  onUpdateCategory,
  onReorderCategories,
  onArchiveCategory,
  onRestoreCategory,
  onDirtyChange,
}) {
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isVisible, setIsVisible] = useState(true);
  const [editingCat, setEditingCat] = useState(null);
  const [showArchived, setShowArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const [draggedId, setDraggedId] = useState(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);

  const activeCategories = categories.filter((c) => !c.isArchived);
  const archivedCategories = categories.filter((c) => c.isArchived);

  const isDirty = Boolean(
    isOpen &&
      (editingCat
        ? name.trim() !== (editingCat.name || '') ||
          description.trim() !== (editingCat.description || '') ||
          isVisible !== Boolean(editingCat.isVisible)
        : name.trim() !== '' || description.trim() !== '')
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!isOpen) {
      setName('');
      setDescription('');
      setIsVisible(true);
      setEditingCat(null);
      setError('');
      setFieldErrors({});
      setConfirmDiscardOpen(false);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || confirmDiscardOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (busy) return;
        if (isDirty) {
          setConfirmDiscardOpen(true);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, confirmDiscardOpen, busy, isDirty, onClose]);

  if (!isOpen) return null;

  const handleRequestClose = () => {
    if (busy) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const startEdit = (cat) => {
    setEditingCat(cat);
    setName(cat.name);
    setDescription(cat.description || '');
    setIsVisible(cat.isVisible);
    setError('');
    setFieldErrors({});
  };

  const resetForm = () => {
    setEditingCat(null);
    setName('');
    setDescription('');
    setIsVisible(true);
    setError('');
    setFieldErrors({});
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    const errs = validateMenuCategoryDraft({ name, description });
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    setBusy(true);
    setError('');
    setFieldErrors({});
    try {
      if (editingCat) {
        await onUpdateCategory(editingCat.id, {
          name: name.trim(),
          description: description.trim() || null,
          isVisible,
          version: editingCat.version,
        });
      } else {
        await onCreateCategory({
          name: name.trim(),
          description: description.trim() || null,
          isVisible,
        });
      }
      resetForm();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to save category.');
    } finally {
      setBusy(false);
    }
  };

  const applyReorder = async (newOrdered) => {
    setBusy(true);
    setError('');
    try {
      const expectedVersions = {};
      for (const c of activeCategories) {
        expectedVersions[c.id] = c.version;
      }
      await onReorderCategories({
        orderedCategoryIds: newOrdered.map((c) => c.id),
        expectedVersions,
      });
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to reorder categories.');
    } finally {
      setBusy(false);
    }
  };

  const moveByOffset = async (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= activeCategories.length) return;
    const copy = [...activeCategories];
    const [item] = copy.splice(index, 1);
    copy.splice(target, 0, item);
    await applyReorder(copy);
  };

  const handleDrop = async (targetId) => {
    if (!draggedId || draggedId === targetId) {
      setDraggedId(null);
      return;
    }
    const fromIdx = activeCategories.findIndex((c) => c.id === draggedId);
    const toIdx = activeCategories.findIndex((c) => c.id === targetId);
    setDraggedId(null);
    if (fromIdx < 0 || toIdx < 0) return;
    const copy = [...activeCategories];
    const [moved] = copy.splice(fromIdx, 1);
    copy.splice(toIdx, 0, moved);
    await applyReorder(copy);
  };

  const handleArchive = async (cat) => {
    setBusy(true);
    setError('');
    try {
      await onArchiveCategory(cat.id, cat.version);
      if (editingCat?.id === cat.id) resetForm();
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to archive category.');
    } finally {
      setBusy(false);
    }
  };

  const handleRestore = async (cat) => {
    setBusy(true);
    setError('');
    try {
      await onRestoreCategory(cat.id, cat.version);
    } catch (err) {
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to restore category.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="category-modal-title"
    >
      <div className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between gap-4 border-b border-stone-200 bg-stone-50/70 px-6 py-4">
          <div className="flex items-center gap-4">
            <img
              src={menuOrgIllustration}
              alt="Sculptural menu category organizer"
              width={64}
              height={40}
              className="hidden h-10 w-16 rounded-lg border border-stone-200 bg-[#F8F6F2] object-cover sm:block"
            />
            <div>
              <h2 id="category-modal-title" className="text-base font-semibold text-ink">
                Manage Menu Categories
              </h2>
              <p className="text-xs text-ink-secondary">
                Organize sections, reorder display sequence, or archive empty categories.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label="Close category manager"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-stone-200/60 hover:text-ink"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto p-6">
          {error && (
            <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="rounded-xl border border-stone-200 bg-stone-50/60 p-4">
            <div className="mb-3 flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-ink-secondary">
                {editingCat ? `Editing "${editingCat.name}"` : 'New Category'}
              </span>
              {editingCat && (
                <button
                  type="button"
                  onClick={resetForm}
                  className="text-xs font-medium text-ink-secondary hover:text-ink"
                >
                  Cancel edit
                </button>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div>
                <label htmlFor="cat-name" className="mb-1 block text-xs font-medium text-ink-secondary">
                  Category name *
                </label>
                <input
                  id="cat-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Starters, Wood-Fired Mains"
                  disabled={busy}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                />
                {fieldErrors.name && <p className="mt-1 text-xs text-red-700">{fieldErrors.name}</p>}
              </div>
              <div>
                <label htmlFor="cat-desc" className="mb-1 block text-xs font-medium text-ink-secondary">
                  Description (optional)
                </label>
                <input
                  id="cat-desc"
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Short section note for guests"
                  disabled={busy}
                  className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
                />
                {fieldErrors.description && (
                  <p className="mt-1 text-xs text-red-700">{fieldErrors.description}</p>
                )}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink-secondary">
                <input
                  type="checkbox"
                  checked={isVisible}
                  onChange={(e) => setIsVisible(e.target.checked)}
                  disabled={busy}
                  className="rounded border-stone-300 text-brand focus:ring-brand"
                />
                Visible in digital menu preview
              </label>
              <button
                type="submit"
                disabled={busy}
                className="inline-flex items-center gap-1.5 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
              >
                {editingCat ? <Pencil className="h-3.5 w-3.5" /> : <Plus className="h-3.5 w-3.5" />}
                {editingCat ? 'Save Category' : 'Create Category'}
              </button>
            </div>
          </form>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-ink">
                Active Categories ({activeCategories.length})
              </h3>
              {archivedCategories.length > 0 && (
                <button
                  type="button"
                  onClick={() => setShowArchived((v) => !v)}
                  className="text-xs font-medium text-brand hover:underline"
                >
                  {showArchived ? 'Hide archived' : `Show archived (${archivedCategories.length})`}
                </button>
              )}
            </div>

            {activeCategories.length === 0 ? (
              <p className="rounded-xl border border-dashed border-stone-300 px-4 py-6 text-center text-sm text-ink-muted">
                No active categories yet. Create your first category above.
              </p>
            ) : (
              <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
                {activeCategories.map((cat, idx) => (
                  <li
                    key={cat.id}
                    draggable={!busy}
                    onDragStart={() => setDraggedId(cat.id)}
                    onDragOver={(e) => e.preventDefault()}
                    onDrop={() => handleDrop(cat.id)}
                    className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-stone-50/70"
                  >
                    <div className="flex min-w-0 items-center gap-2.5">
                      <GripVertical className="h-4 w-4 shrink-0 cursor-grab text-ink-muted" />
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-medium text-ink">{cat.name}</span>
                          {!cat.isVisible && (
                            <span className="inline-flex items-center gap-1 rounded bg-stone-100 px-1.5 py-0.5 text-[11px] text-ink-secondary">
                              <EyeOff className="h-3 w-3" /> Hidden
                            </span>
                          )}
                          <span className="rounded bg-stone-100 px-1.5 py-0.5 text-[11px] text-ink-secondary">
                            {cat.activeItemCount ?? 0} items
                          </span>
                        </div>
                        {cat.description && (
                          <p className="truncate text-xs text-ink-muted">{cat.description}</p>
                        )}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => moveByOffset(idx, -1)}
                        disabled={busy || idx === 0}
                        aria-label={`Move ${cat.name} up`}
                        className="rounded p-1.5 text-ink-muted hover:bg-stone-200/70 disabled:opacity-30"
                      >
                        <ArrowUp className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => moveByOffset(idx, 1)}
                        disabled={busy || idx === activeCategories.length - 1}
                        aria-label={`Move ${cat.name} down`}
                        className="rounded p-1.5 text-ink-muted hover:bg-stone-200/70 disabled:opacity-30"
                      >
                        <ArrowDown className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => startEdit(cat)}
                        disabled={busy}
                        aria-label={`Edit ${cat.name}`}
                        className="rounded p-1.5 text-ink-secondary hover:bg-stone-200/70"
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleArchive(cat)}
                        disabled={busy}
                        aria-label={`Archive ${cat.name}`}
                        title={
                          (cat.activeItemCount ?? 0) > 0
                            ? 'Move or archive active items first'
                            : 'Archive empty category'
                        }
                        className="rounded p-1.5 text-ink-secondary hover:bg-red-50 hover:text-red-700"
                      >
                        <Archive className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}

            {showArchived && archivedCategories.length > 0 && (
              <div className="mt-4">
                <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Archived Categories
                </h4>
                <ul className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-stone-50/50">
                  {archivedCategories.map((cat) => (
                    <li key={cat.id} className="flex items-center justify-between gap-3 px-3 py-2">
                      <div className="flex items-center gap-2">
                        <Eye className="h-3.5 w-3.5 text-ink-muted" />
                        <span className="text-sm text-ink-secondary">{cat.name}</span>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleRestore(cat)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-ink hover:bg-stone-100"
                      >
                        <RotateCcw className="h-3 w-3" />
                        Restore
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        </div>
      </div>

      <ConfirmActionDialog
        open={confirmDiscardOpen}
        title="Discard unsaved category draft?"
        description="You have unsaved category changes. Closing now will discard your draft."
        confirmLabel="Discard"
        cancelLabel="Keep editing"
        tone="danger"
        onCancel={() => setConfirmDiscardOpen(false)}
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          onClose();
        }}
      />
    </div>
  );
}
