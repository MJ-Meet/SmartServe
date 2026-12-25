import { useEffect, useRef, useState } from 'react';
import { ConfirmActionDialog } from '../team/ConfirmActionDialog';
import {
  AlertTriangle,
  Image as ImageIcon,
  Plus,
  RefreshCw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ALLERGEN_OPTIONS,
  DIETARY_OPTIONS,
  formatMenuMoney,
  validateImageFileSelection,
  validateMenuItemDraft,
} from '../../utils/menuValidation';

const emptyDraft = (defaultCategoryId = '') => ({
  categoryId: defaultCategoryId,
  name: '',
  description: '',
  basePrice: '',
  dietaryType: 'unspecified',
  allergens: [],
  prepTimeMinutes: '',
  itemNotes: '',
  availabilityStatus: 'available',
  isVisible: true,
  variants: [],
  modifierGroups: [],
});

const itemToDraft = (item) => ({
  categoryId: item.categoryId,
  name: item.name,
  description: item.description || '',
  basePrice: String(item.basePrice ?? ''),
  dietaryType: item.dietaryType || 'unspecified',
  allergens: Array.isArray(item.allergens) ? [...item.allergens] : [],
  prepTimeMinutes: item.prepTimeMinutes ?? '',
  itemNotes: item.itemNotes || '',
  availabilityStatus: item.availabilityStatus || 'available',
  isVisible: item.isVisible !== false,
  variants: (item.variants || []).map((v) => ({
    id: v.id,
    label: v.label,
    price: String(v.price ?? ''),
    isAvailable: v.isAvailable !== false,
  })),
  modifierGroups: (item.modifierGroups || []).map((g) => ({
    id: g.id,
    name: g.name,
    isRequired: Boolean(g.isRequired),
    minSelections: g.minSelections ?? (g.isRequired ? 1 : 0),
    maxSelections: g.maxSelections ?? 1,
    isAvailable: g.isAvailable !== false,
    options: (g.options || []).map((o) => ({
      id: o.id,
      name: o.name,
      additionalPrice: String(o.additionalPrice ?? '0'),
      isAvailable: o.isAvailable !== false,
    })),
  })),
});

export function MenuItemEditorModal({
  isOpen,
  onClose,
  initialItem,
  categories = [],
  currency = 'INR',
  onSaveItem,
  onFetchLatestItem,
  onUploadImage,
  onDeleteImage,
  onDirtyChange,
}) {
  const activeCategories = categories.filter((c) => !c.isArchived);
  const [persistedItem, setPersistedItem] = useState(null);
  const activeItem = persistedItem || initialItem || null;
  const isEditing = Boolean(activeItem?.id);

  const [draft, setDraft] = useState(() =>
    initialItem ? itemToDraft(initialItem) : emptyDraft(activeCategories[0]?.id || '')
  );
  const [baselineJson, setBaselineJson] = useState('');
  const [draftBaseVersion, setDraftBaseVersion] = useState(initialItem?.version ?? 1);
  const [conflictState, setConflictState] = useState(null);
  const [partialUploadFailed, setPartialUploadFailed] = useState(false);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [imagePreviewUrl, setImagePreviewUrl] = useState(initialItem?.imageUrl || null);
  const [pendingFile, setPendingFile] = useState(null);
  const [pendingFilePreview, setPendingFilePreview] = useState(null);
  const [saving, setSaving] = useState(false);
  const [imageBusy, setImageBusy] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [error, setError] = useState('');
  const [fieldErrors, setFieldErrors] = useState({});
  const fileInputRef = useRef(null);
  const editorGenRef = useRef(0);

  useEffect(() => {
    editorGenRef.current += 1;
    if (!isOpen) {
      setPersistedItem(null);
      setPartialUploadFailed(false);
      setConfirmDiscardOpen(false);
      return;
    }
    const nextDraft = initialItem
      ? itemToDraft(initialItem)
      : emptyDraft(activeCategories[0]?.id || '');
    setPersistedItem(null);
    setPartialUploadFailed(false);
    setConfirmDiscardOpen(false);
    setDraft(nextDraft);
    setBaselineJson(JSON.stringify(nextDraft));
    setDraftBaseVersion(initialItem?.version ?? 1);
    setConflictState(null);
    setImagePreviewUrl(initialItem?.imageUrl || null);
    setPendingFile(null);
    setPendingFilePreview(null);
    setError('');
    setFieldErrors({});
  }, [isOpen, initialItem]);

  useEffect(() => {
    return () => {
      if (pendingFilePreview) URL.revokeObjectURL(pendingFilePreview);
    };
  }, [pendingFilePreview]);

  const isDirty = Boolean(
    isOpen && (JSON.stringify(draft) !== baselineJson || Boolean(pendingFile))
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
    return () => onDirtyChange?.(false);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    if (!isOpen || confirmDiscardOpen) return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        if (saving || imageBusy) return;
        if (isDirty) {
          setConfirmDiscardOpen(true);
        } else {
          onClose();
        }
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, confirmDiscardOpen, saving, imageBusy, isDirty, onClose]);

  if (!isOpen) return null;

  const handleRequestClose = () => {
    if (saving || imageBusy) return;
    if (isDirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const processSelectedImageFile = async (file) => {
    if (!file || imageBusy) return;
    const fileErr = validateImageFileSelection(file);
    if (fileErr) {
      setError(fileErr);
      return;
    }
    setError('');
    if (isEditing && onUploadImage) {
      const gen = editorGenRef.current;
      setImageBusy(true);
      try {
        const res = await onUploadImage(activeItem.id, file, draftBaseVersion);
        if (gen !== editorGenRef.current) return;
        if (res?.itemVersion) {
          setDraftBaseVersion(res.itemVersion);
        }
        if (res?.media?.signedUrl) {
          setImagePreviewUrl(res.media.signedUrl);
        }
        if (pendingFilePreview) URL.revokeObjectURL(pendingFilePreview);
        setPendingFile(null);
        setPendingFilePreview(null);
        setPartialUploadFailed(false);
      } catch (err) {
        if (gen !== editorGenRef.current) return;
        setError(err?.response?.data?.error?.message || err?.message || 'Image upload failed.');
      } finally {
        if (gen === editorGenRef.current) {
          setImageBusy(false);
        }
      }
    } else {
      if (pendingFilePreview) URL.revokeObjectURL(pendingFilePreview);
      setPendingFile(file);
      setPendingFilePreview(URL.createObjectURL(file));
    }
  };

  const handleFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    await processSelectedImageFile(file);
    e.target.value = '';
  };

  const handleImageDragOver = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (!imageBusy && !isDragOver) {
      setIsDragOver(true);
    }
  };

  const handleImageDragLeave = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (e.currentTarget.contains(e.relatedTarget)) return;
    setIsDragOver(false);
  };

  const handleImageDrop = async (e) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    if (imageBusy) return;
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    await processSelectedImageFile(file);
  };

  const handleRemoveImage = async () => {
    if (!isEditing || partialUploadFailed) {
      if (pendingFilePreview) URL.revokeObjectURL(pendingFilePreview);
      setPendingFile(null);
      setPendingFilePreview(null);
      setPartialUploadFailed(false);
      return;
    }
    const gen = editorGenRef.current;
    setImageBusy(true);
    setError('');
    try {
      const res = await onDeleteImage(activeItem.id, draftBaseVersion);
      if (gen !== editorGenRef.current) return;
      if (res?.itemVersion) {
        setDraftBaseVersion(res.itemVersion);
      }
      setImagePreviewUrl(null);
    } catch (err) {
      if (gen !== editorGenRef.current) return;
      setError(err?.response?.data?.error?.message || err?.message || 'Unable to remove image.');
    } finally {
      if (gen === editorGenRef.current) {
        setImageBusy(false);
      }
    }
  };

  const buildPayload = (versionToUse) => ({
    ...(isEditing ? { version: versionToUse } : {}),
    categoryId: draft.categoryId,
    name: draft.name.trim(),
    description: draft.description.trim() || null,
    basePrice: Number(draft.basePrice),
    dietaryType: draft.dietaryType,
    allergens: draft.allergens,
    prepTimeMinutes: draft.prepTimeMinutes === '' ? null : Number(draft.prepTimeMinutes),
    itemNotes: draft.itemNotes.trim() || null,
    availabilityStatus: draft.availabilityStatus,
    isVisible: draft.isVisible,
    variants: draft.variants.map((v) => ({
      ...(v.id ? { id: v.id } : {}),
      label: v.label.trim(),
      price: Number(v.price),
      isAvailable: v.isAvailable,
    })),
    modifierGroups: draft.modifierGroups.map((g) => ({
      ...(g.id ? { id: g.id } : {}),
      name: g.name.trim(),
      isRequired: g.isRequired,
      minSelections: g.isRequired ? Math.max(1, Number(g.minSelections || 1)) : 0,
      maxSelections: Number(g.maxSelections || 1),
      isAvailable: g.isAvailable,
      options: g.options.map((o) => ({
        ...(o.id ? { id: o.id } : {}),
        name: o.name.trim(),
        additionalPrice: Number(o.additionalPrice || 0),
        isAvailable: o.isAvailable,
      })),
    })),
  });

  const handleRetryPartialUpload = async () => {
    if (!activeItem?.id || !pendingFile || !onUploadImage) return;
    const gen = editorGenRef.current;
    setImageBusy(true);
    setError('');
    try {
      const res = await onUploadImage(activeItem.id, pendingFile, draftBaseVersion);
      if (gen !== editorGenRef.current) return;
      if (pendingFilePreview) URL.revokeObjectURL(pendingFilePreview);
      setPendingFile(null);
      setPendingFilePreview(null);
      setPartialUploadFailed(false);
      setConflictState(null);
      onClose({
        ...activeItem,
        version: res?.itemVersion ?? draftBaseVersion,
        imageUrl: res?.media?.signedUrl ?? activeItem.imageUrl ?? null,
      });
    } catch (err) {
      if (gen !== editorGenRef.current) return;
      setError(
        `Dish "${activeItem.name}" is saved, but photo retry failed: ${
          err?.response?.data?.error?.message || err?.message || 'Upload failed.'
        }`
      );
    } finally {
      if (gen === editorGenRef.current) {
        setImageBusy(false);
      }
    }
  };

  const submitWithVersion = async (versionToUse) => {
    if (partialUploadFailed && activeItem?.id && pendingFile) {
      await handleRetryPartialUpload();
      return;
    }
    const errs = validateMenuItemDraft(draft, currency);
    if (Object.keys(errs).length > 0) {
      setFieldErrors(errs);
      return;
    }
    const gen = editorGenRef.current;
    setSaving(true);
    setError('');
    setFieldErrors({});
    try {
      const saved = await onSaveItem({
        itemId: activeItem?.id || null,
        payload: buildPayload(versionToUse),
        pendingFile: !isEditing ? pendingFile : null,
      });
      if (gen !== editorGenRef.current) return;
      setConflictState(null);
      setPartialUploadFailed(false);
      onClose(saved);
    } catch (err) {
      if (gen !== editorGenRef.current) return;
      if (err?.code === 'PARTIAL_IMAGE_UPLOAD_FAILED' && err.createdItem?.id) {
        const created = err.createdItem;
        setPersistedItem(created);
        setDraftBaseVersion(created.version ?? 1);
        setBaselineJson(JSON.stringify(itemToDraft(created)));
        setPartialUploadFailed(true);
        setError(
          `Dish "${created.name}" was created, but photo upload failed: ${
            err?.response?.data?.error?.message || err?.message || 'Upload failed.'
          } Retry photo upload below without duplicating the dish.`
        );
        return;
      }
      const code = err?.response?.data?.error?.code;
      if (isEditing && code === 'MENU_VERSION_CONFLICT' && onFetchLatestItem) {
        try {
          const latest = await onFetchLatestItem(activeItem.id);
          if (gen !== editorGenRef.current) return;
          setConflictState({
            latestItem: latest,
            latestVersion: latest.version,
          });
        } catch {
          if (gen !== editorGenRef.current) return;
          setConflictState({ latestItem: null, latestVersion: null, refreshFailed: true });
        }
        setError(
          'This dish was updated in another session. Review the latest server state before saving.'
        );
      } else {
        setError(err?.response?.data?.error?.message || err?.message || 'Unable to save dish.');
      }
    } finally {
      if (gen === editorGenRef.current) {
        setSaving(false);
      }
    }
  };

  const handleFormSubmit = async (e) => {
    e.preventDefault();
    if (conflictState) return; // Prevent Enter-key bypass during unresolved conflict
    await submitWithVersion(draftBaseVersion);
  };

  const handleLoadLatest = () => {
    if (!conflictState?.latestItem) return;
    const fresh = itemToDraft(conflictState.latestItem);
    setDraft(fresh);
    setBaselineJson(JSON.stringify(fresh));
    setDraftBaseVersion(conflictState.latestItem.version);
    setImagePreviewUrl(conflictState.latestItem.imageUrl || null);
    setConflictState(null);
    setError('');
  };

  const toggleAllergen = (a) => {
    setDraft((prev) => ({
      ...prev,
      allergens: prev.allergens.includes(a)
        ? prev.allergens.filter((x) => x !== a)
        : [...prev.allergens, a],
    }));
  };

  const activePreviewSrc = pendingFilePreview || imagePreviewUrl;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-labelledby="item-editor-title"
    >
      <div className="flex max-h-[92vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-stone-200 bg-white shadow-xl">
        <div className="flex items-center justify-between border-b border-stone-200 bg-stone-50/70 px-6 py-4">
          <div>
            <h2 id="item-editor-title" className="text-base font-semibold text-ink">
              {isEditing ? `Edit Dish · ${activeItem.name}` : 'Create Menu Dish'}
            </h2>
            <p className="text-xs text-ink-secondary">
              {isEditing
                ? `Pricing uses ${currency}. Photo uploads and removals apply immediately to this dish and update its version.`
                : `Pricing uses restaurant currency (${currency}). Images are optional and validated server-side.`}
            </p>
          </div>
          <button
            type="button"
            onClick={handleRequestClose}
            aria-label="Close dish editor"
            className="rounded-lg p-1.5 text-ink-muted hover:bg-stone-200/60"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <form onSubmit={handleFormSubmit} className="flex flex-1 flex-col overflow-hidden">
          <div className="flex-1 space-y-6 overflow-y-auto p-6">
            {error && (
              <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
                {error}
              </div>
            )}

            {conflictState && (
              <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950">
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-700" />
                  <div className="flex-1 space-y-2">
                    <p className="font-semibold">
                      Version conflict detected (Draft base v{draftBaseVersion}
                      {conflictState.latestVersion ? ` vs Server v${conflictState.latestVersion}` : ''})
                    </p>
                    {conflictState.latestItem && (
                      <p className="text-xs text-amber-900">
                        Latest server values: <strong>{conflictState.latestItem.name}</strong> ·{' '}
                        {formatMenuMoney(conflictState.latestItem.basePrice, currency)} ·{' '}
                        {conflictState.latestItem.availabilityStatus}
                      </p>
                    )}
                    <div className="flex flex-wrap gap-2 pt-1">
                      {conflictState.latestItem && (
                        <>
                          <button
                            type="button"
                            onClick={handleLoadLatest}
                            className="inline-flex items-center gap-1 rounded-lg border border-amber-400 bg-white px-3 py-1.5 text-xs font-semibold text-amber-950 hover:bg-amber-100"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            Load latest server values
                          </button>
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => submitWithVersion(conflictState.latestVersion)}
                            className="inline-flex items-center gap-1 rounded-lg bg-brand px-3 py-1.5 text-xs font-semibold text-white hover:bg-brand-hover"
                          >
                            Save my draft over v{conflictState.latestVersion}
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )}

            <fieldset disabled={saving} className="space-y-6">
              {/* Basic Information & Image */}
              <div className="grid gap-6 md:grid-cols-3">
                <div className="space-y-4 md:col-span-2">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <div>
                      <label htmlFor="item-name" className="mb-1 block text-xs font-medium text-ink-secondary">
                        Dish name *
                      </label>
                      <input
                        id="item-name"
                        type="text"
                        value={draft.name}
                        onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                        placeholder="e.g. Charred Heirloom Burrata"
                        className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                      />
                      {fieldErrors.name && <p className="mt-1 text-xs text-red-700">{fieldErrors.name}</p>}
                    </div>

                    <div>
                      <label htmlFor="item-cat" className="mb-1 block text-xs font-medium text-ink-secondary">
                        Category *
                      </label>
                      <select
                        id="item-cat"
                        value={draft.categoryId}
                        onChange={(e) => setDraft({ ...draft, categoryId: e.target.value })}
                        className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-brand focus:outline-none"
                      >
                        <option value="">Select category…</option>
                        {activeCategories.map((c) => (
                          <option key={c.id} value={c.id}>
                            {c.name}
                          </option>
                        ))}
                      </select>
                      {fieldErrors.categoryId && (
                        <p className="mt-1 text-xs text-red-700">{fieldErrors.categoryId}</p>
                      )}
                    </div>
                  </div>

                  <div>
                    <label htmlFor="item-desc" className="mb-1 block text-xs font-medium text-ink-secondary">
                      Description (optional)
                    </label>
                    <textarea
                      id="item-desc"
                      rows={2}
                      value={draft.description}
                      onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                      placeholder="Ingredients, preparation style, or tasting notes"
                      className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                    />
                    {fieldErrors.description && (
                      <p className="mt-1 text-xs text-red-700">{fieldErrors.description}</p>
                    )}
                  </div>

                  <div className="grid gap-4 sm:grid-cols-3">
                    <div>
                      <label htmlFor="item-price" className="mb-1 block text-xs font-medium text-ink-secondary">
                        Base price ({currency}) *
                      </label>
                      <input
                        id="item-price"
                        type="number"
                        step="any"
                        min="0"
                        value={draft.basePrice}
                        onChange={(e) => setDraft({ ...draft, basePrice: e.target.value })}
                        placeholder="0.00"
                        className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                      />
                      {fieldErrors.basePrice && (
                        <p className="mt-1 text-xs text-red-700">{fieldErrors.basePrice}</p>
                      )}
                    </div>

                    <div>
                      <label htmlFor="item-dietary" className="mb-1 block text-xs font-medium text-ink-secondary">
                        Dietary
                      </label>
                      <select
                        id="item-dietary"
                        value={draft.dietaryType}
                        onChange={(e) => setDraft({ ...draft, dietaryType: e.target.value })}
                        className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm focus:border-brand focus:outline-none"
                      >
                        {DIETARY_OPTIONS.map((opt) => (
                          <option key={opt.value} value={opt.value}>
                            {opt.label}
                          </option>
                        ))}
                      </select>
                    </div>

                    <div>
                      <label htmlFor="item-prep" className="mb-1 block text-xs font-medium text-ink-secondary">
                        Prep time (min)
                      </label>
                      <input
                        id="item-prep"
                        type="number"
                        min="1"
                        max="240"
                        value={draft.prepTimeMinutes}
                        onChange={(e) => setDraft({ ...draft, prepTimeMinutes: e.target.value })}
                        placeholder="e.g. 15"
                        className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                      />
                      {fieldErrors.prepTimeMinutes && (
                        <p className="mt-1 text-xs text-red-700">{fieldErrors.prepTimeMinutes}</p>
                      )}
                    </div>
                  </div>
                </div>

                {/* Dish Image Panel (Drag & Drop + Click to Browse) */}
                <div className="flex flex-col justify-between rounded-xl border border-stone-200 bg-stone-50/70 p-3.5">
                  <div>
                    <span className="mb-2 block text-xs font-semibold text-ink">
                      Dish photo (optional)
                    </span>
                    <div
                      role="button"
                      tabIndex={imageBusy ? -1 : 0}
                      aria-label="Drag and drop dish photo or click to browse"
                      onClick={() => !imageBusy && fileInputRef.current?.click()}
                      onKeyDown={(e) => {
                        if (!imageBusy && (e.key === 'Enter' || e.key === ' ')) {
                          e.preventDefault();
                          fileInputRef.current?.click();
                        }
                      }}
                      onDragEnter={handleImageDragOver}
                      onDragOver={handleImageDragOver}
                      onDragLeave={handleImageDragLeave}
                      onDrop={handleImageDrop}
                      className={`relative flex aspect-[4/3] cursor-pointer items-center justify-center overflow-hidden rounded-lg border-2 border-dashed transition-colors ${
                        isDragOver
                          ? 'border-brand bg-brand/5'
                          : 'border-stone-300 bg-white hover:border-brand/60'
                      } ${imageBusy ? 'pointer-events-none opacity-60' : ''}`}
                    >
                      {activePreviewSrc ? (
                        <img
                          src={activePreviewSrc}
                          alt={draft.name || 'Dish preview'}
                          className="h-full w-full object-cover"
                        />
                      ) : (
                        <div className="flex flex-col items-center gap-1 px-3 text-center text-ink-muted">
                          <ImageIcon className="h-7 w-7" />
                          <span className="text-[11px] font-medium text-ink-secondary">
                            Drag &amp; drop photo here
                          </span>
                          <span className="text-[10px]">
                            or click to browse (JPG, PNG, WebP)
                          </span>
                        </div>
                      )}
                      {isDragOver && (
                        <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 bg-brand/85 text-white backdrop-blur-[1px]">
                          <Upload className="h-6 w-6" />
                          <span className="text-xs font-semibold">Drop food photo here</span>
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="image/jpeg,image/png,image/webp"
                      onChange={handleFileChange}
                      className="hidden"
                    />
                    <button
                      type="button"
                      disabled={imageBusy}
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-medium text-ink hover:bg-stone-100 disabled:opacity-60"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      {imageBusy ? 'Uploading…' : activePreviewSrc ? 'Replace' : 'Upload'}
                    </button>
                    {activePreviewSrc && (
                      <button
                        type="button"
                        disabled={imageBusy}
                        onClick={handleRemoveImage}
                        aria-label="Remove dish photo"
                        className="inline-flex items-center justify-center rounded-lg border border-red-200 bg-white px-2.5 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Availability, Visibility & Notes */}
              <div className="grid gap-4 rounded-xl border border-stone-200 bg-stone-50/50 p-4 sm:grid-cols-3">
                <div>
                  <label htmlFor="item-avail" className="mb-1 block text-xs font-medium text-ink-secondary">
                    Availability
                  </label>
                  <select
                    id="item-avail"
                    value={draft.availabilityStatus}
                    onChange={(e) => setDraft({ ...draft, availabilityStatus: e.target.value })}
                    className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                  >
                    <option value="available">Available</option>
                    <option value="unavailable">Temporarily unavailable</option>
                  </select>
                </div>
                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2 text-xs font-medium text-ink">
                    <input
                      type="checkbox"
                      checked={draft.isVisible}
                      onChange={(e) => setDraft({ ...draft, isVisible: e.target.checked })}
                      className="rounded border-stone-300 text-brand"
                    />
                    Visible in digital menu preview
                  </label>
                </div>
                <div>
                  <label htmlFor="item-notes" className="mb-1 block text-xs font-medium text-ink-secondary">
                    Chef / kitchen note (optional)
                  </label>
                  <input
                    id="item-notes"
                    type="text"
                    value={draft.itemNotes}
                    onChange={(e) => setDraft({ ...draft, itemNotes: e.target.value })}
                    placeholder="e.g. Served warm"
                    className="w-full rounded-lg border border-stone-300 bg-white px-3 py-2 text-sm"
                  />
                  {fieldErrors.itemNotes && (
                    <p className="mt-1 text-xs text-red-700">{fieldErrors.itemNotes}</p>
                  )}
                </div>
              </div>

              {/* Allergens */}
              <div>
                <span className="mb-2 block text-xs font-semibold text-ink">Allergens</span>
                <div className="flex flex-wrap gap-1.5">
                  {ALLERGEN_OPTIONS.map((a) => {
                    const active = draft.allergens.includes(a);
                    return (
                      <button
                        key={a}
                        type="button"
                        onClick={() => toggleAllergen(a)}
                        className={`rounded-full border px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                          active
                            ? 'border-brand bg-brand-soft text-brand-hover'
                            : 'border-stone-200 bg-white text-ink-secondary hover:bg-stone-50'
                        }`}
                      >
                        {a}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Variants (Explicit Price Model) */}
              <div className="space-y-3 rounded-xl border border-stone-200 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Portion Variants (optional)</h3>
                    <p className="text-xs text-ink-muted">
                      Each variant specifies its own explicit selling price in {currency}.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        variants: [...draft.variants, { label: '', price: draft.basePrice || '0', isAvailable: true }],
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add variant
                  </button>
                </div>
                {fieldErrors.variants && <p className="text-xs text-red-700">{fieldErrors.variants}</p>}
                {draft.variants.map((v, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      aria-label={`Variant ${idx + 1} label`}
                      value={v.label}
                      onChange={(e) => {
                        const next = [...draft.variants];
                        next[idx] = { ...next[idx], label: e.target.value };
                        setDraft({ ...draft, variants: next });
                      }}
                      placeholder="e.g. Regular / Large"
                      className="min-w-[140px] flex-1 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
                    />
                    <input
                      type="number"
                      aria-label={`Variant ${idx + 1} price`}
                      step="any"
                      min="0"
                      value={v.price}
                      onChange={(e) => {
                        const next = [...draft.variants];
                        next[idx] = { ...next[idx], price: e.target.value };
                        setDraft({ ...draft, variants: next });
                      }}
                      placeholder="Price"
                      className="w-28 rounded-lg border border-stone-300 px-3 py-1.5 text-sm"
                    />
                    <label className="inline-flex items-center gap-1.5 text-xs text-ink-secondary">
                      <input
                        type="checkbox"
                        checked={v.isAvailable}
                        onChange={(e) => {
                          const next = [...draft.variants];
                          next[idx] = { ...next[idx], isAvailable: e.target.checked };
                          setDraft({ ...draft, variants: next });
                        }}
                      />
                      Available
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        setDraft({ ...draft, variants: draft.variants.filter((_, i) => i !== idx) })
                      }
                      aria-label="Remove variant"
                      className="rounded p-1.5 text-ink-muted hover:bg-red-50 hover:text-red-700"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                ))}
              </div>

              {/* Add-on / Modifier Groups */}
              <div className="space-y-3 rounded-xl border border-stone-200 p-4">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-ink">Add-on Groups (optional)</h3>
                    <p className="text-xs text-ink-muted">
                      Configure optional or required customization choices and extra pricing.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        ...draft,
                        modifierGroups: [
                          ...draft.modifierGroups,
                          {
                            name: '',
                            isRequired: false,
                            minSelections: 0,
                            maxSelections: 1,
                            isAvailable: true,
                            options: [{ name: '', additionalPrice: '0', isAvailable: true }],
                          },
                        ],
                      })
                    }
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-300 px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    <Plus className="h-3.5 w-3.5" /> Add group
                  </button>
                </div>
                {fieldErrors.modifierGroups && (
                  <p className="text-xs text-red-700">{fieldErrors.modifierGroups}</p>
                )}
                {draft.modifierGroups.map((g, gIdx) => (
                  <div key={gIdx} className="space-y-2.5 rounded-lg border border-stone-200 bg-stone-50/50 p-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        aria-label={`Add-on group ${gIdx + 1} name`}
                        value={g.name}
                        onChange={(e) => {
                          const next = [...draft.modifierGroups];
                          next[gIdx] = { ...next[gIdx], name: e.target.value };
                          setDraft({ ...draft, modifierGroups: next });
                        }}
                        placeholder="Group name (e.g. Choice of Sauce)"
                        className="min-w-[160px] flex-1 rounded-lg border border-stone-300 bg-white px-2.5 py-1.5 text-sm"
                      />
                      <label className="inline-flex items-center gap-1 text-xs text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={g.isAvailable !== false}
                          onChange={(e) => {
                            const next = [...draft.modifierGroups];
                            next[gIdx] = { ...next[gIdx], isAvailable: e.target.checked };
                            setDraft({ ...draft, modifierGroups: next });
                          }}
                        />
                        Available
                      </label>
                      <label className="inline-flex items-center gap-1 text-xs text-ink-secondary">
                        <input
                          type="checkbox"
                          checked={g.isRequired}
                          onChange={(e) => {
                            const req = e.target.checked;
                            const next = [...draft.modifierGroups];
                            next[gIdx] = {
                              ...next[gIdx],
                              isRequired: req,
                              minSelections: req ? Math.max(1, Number(next[gIdx].minSelections || 1)) : 0,
                            };
                            setDraft({ ...draft, modifierGroups: next });
                          }}
                        />
                        Required
                      </label>
                      <label className="inline-flex items-center gap-1 text-xs text-ink-secondary">
                        Max:
                        <input
                          type="number"
                          aria-label={`Add-on group ${gIdx + 1} max selections`}
                          min="1"
                          max="20"
                          value={g.maxSelections}
                          onChange={(e) => {
                            const next = [...draft.modifierGroups];
                            next[gIdx] = { ...next[gIdx], maxSelections: Number(e.target.value || 1) };
                            setDraft({ ...draft, modifierGroups: next });
                          }}
                          className="w-14 rounded border border-stone-300 bg-white px-2 py-1 text-xs"
                        />
                      </label>
                      <button
                        type="button"
                        onClick={() =>
                          setDraft({
                            ...draft,
                            modifierGroups: draft.modifierGroups.filter((_, i) => i !== gIdx),
                          })
                        }
                        aria-label="Remove modifier group"
                        className="rounded p-1 text-ink-muted hover:bg-red-50 hover:text-red-700"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>

                    <div className="space-y-1.5 pl-2">
                      {g.options.map((o, oIdx) => (
                        <div key={oIdx} className="flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            aria-label={`Group ${gIdx + 1} option ${oIdx + 1} name`}
                            value={o.name}
                            onChange={(e) => {
                              const next = [...draft.modifierGroups];
                              const opts = [...next[gIdx].options];
                              opts[oIdx] = { ...opts[oIdx], name: e.target.value };
                              next[gIdx] = { ...next[gIdx], options: opts };
                              setDraft({ ...draft, modifierGroups: next });
                            }}
                            placeholder="Option name"
                            className="min-w-[130px] flex-1 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs"
                          />
                          <input
                            type="number"
                            aria-label={`Group ${gIdx + 1} option ${oIdx + 1} extra price`}
                            step="any"
                            min="0"
                            value={o.additionalPrice}
                            onChange={(e) => {
                              const next = [...draft.modifierGroups];
                              const opts = [...next[gIdx].options];
                              opts[oIdx] = { ...opts[oIdx], additionalPrice: e.target.value };
                              next[gIdx] = { ...next[gIdx], options: opts };
                              setDraft({ ...draft, modifierGroups: next });
                            }}
                            placeholder="Extra price"
                            className="w-24 rounded border border-stone-300 bg-white px-2.5 py-1 text-xs"
                          />
                          <label className="inline-flex items-center gap-1 text-xs text-ink-secondary">
                            <input
                              type="checkbox"
                              checked={o.isAvailable !== false}
                              onChange={(e) => {
                                const next = [...draft.modifierGroups];
                                const opts = [...next[gIdx].options];
                                opts[oIdx] = { ...opts[oIdx], isAvailable: e.target.checked };
                                next[gIdx] = { ...next[gIdx], options: opts };
                                setDraft({ ...draft, modifierGroups: next });
                              }}
                            />
                            Available
                          </label>
                          <button
                            type="button"
                            onClick={() => {
                              const next = [...draft.modifierGroups];
                              next[gIdx] = {
                                ...next[gIdx],
                                options: next[gIdx].options.filter((_, i) => i !== oIdx),
                              };
                              setDraft({ ...draft, modifierGroups: next });
                            }}
                            disabled={g.options.length <= 1}
                            aria-label="Remove modifier option"
                            className="rounded p-1 text-ink-muted hover:text-red-700 disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                      <button
                        type="button"
                        onClick={() => {
                          const next = [...draft.modifierGroups];
                          next[gIdx] = {
                            ...next[gIdx],
                            options: [...next[gIdx].options, { name: '', additionalPrice: '0', isAvailable: true }],
                          };
                          setDraft({ ...draft, modifierGroups: next });
                        }}
                        className="text-xs font-medium text-brand hover:underline"
                      >
                        + Add option
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </fieldset>
          </div>

          <div className="flex items-center justify-between gap-3 border-t border-stone-200 bg-stone-50/70 px-6 py-4">
            <span className="text-xs text-ink-muted">
              {isEditing ? `Version v${draftBaseVersion}` : 'New menu dish'}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleRequestClose}
                disabled={saving || imageBusy}
                className="rounded-xl border border-stone-300 bg-white px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-100"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving || imageBusy || Boolean(conflictState)}
                className="rounded-xl bg-brand px-5 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-50"
              >
                {saving || imageBusy
                  ? 'Saving…'
                  : partialUploadFailed
                    ? 'Retry photo upload'
                    : isEditing
                      ? 'Save changes'
                      : 'Create dish'}
              </button>
            </div>
          </div>
        </form>
      </div>

      <ConfirmActionDialog
        open={confirmDiscardOpen}
        title="Discard unsaved dish changes?"
        description={
          isEditing
            ? 'Closing will discard your unsaved text edits. Any completed photo upload or removal already saved to this dish remains intact.'
            : 'Closing will discard your unsaved dish draft.'
        }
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
