import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Copy,
  Download,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  ToggleLeft,
  ToggleRight,
  Users,
  X,
} from 'lucide-react';
import { useAppContext } from '../context/AppContext';
import { useAuth } from '../context/AuthContext';
import { createTablesService } from '../services/operationsService';
import { downloadQrSvg, generateQrSvgMarkup } from '../utils/qrCodeSvg';

const buildGuestQrUrl = (qrToken) => {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  return `${origin}/q/${encodeURIComponent(qrToken)}`;
};

const escapeHtml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

export function TablesQrPage() {
  const { activeRestaurant, activeWorkspace, activeRole, getTenantApiClient } = useAppContext();
  const { sessionEpoch } = useAuth();
  const restaurant = activeRestaurant || activeWorkspace?.restaurant || null;
  const role = activeRole || activeWorkspace?.membership?.role || activeWorkspace?.role || null;
  const isAdmin = role === 'owner' || role === 'manager';

  const service = useMemo(() => {
    if (!restaurant?.id) return null;
    const client = typeof getTenantApiClient === 'function' ? getTenantApiClient() : restaurant.id;
    return createTablesService(client);
  }, [restaurant?.id, getTenantApiClient, sessionEpoch]);

  const [tables, setTables] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busyId, setBusyId] = useState(null);

  // Create / Edit modal state
  const [formOpen, setFormOpen] = useState(false);
  const [editingTable, setEditingTable] = useState(null);
  const [tableNumber, setTableNumber] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [seatingCapacity, setSeatingCapacity] = useState('4');
  const [saving, setSaving] = useState(false);

  // QR Display modal (shown immediately after create or regenerate)
  const [qrModal, setQrModal] = useState(null); // { table, qrToken }
  const [copied, setCopied] = useState(false);

  const loadGenRef = useRef(0);

  const loadTables = useCallback(async () => {
    if (!service) return;
    const gen = ++loadGenRef.current;
    setLoading(true);
    setError('');
    try {
      const list = await service.listTables();
      if (gen !== loadGenRef.current) return;
      setTables(list);
    } catch (err) {
      if (gen !== loadGenRef.current) return;
      setError(err?.response?.data?.error?.message || 'Unable to load restaurant tables.');
    } finally {
      if (gen === loadGenRef.current) setLoading(false);
    }
  }, [service]);

  useEffect(() => {
    loadTables();
  }, [loadTables]);

  useEffect(() => {
    if (!formOpen && !qrModal) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (qrModal) setQrModal(null);
        else if (formOpen && !saving) setFormOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [formOpen, qrModal, saving]);

  const openCreateModal = () => {
    setEditingTable(null);
    setTableNumber('');
    setDisplayName('');
    setSeatingCapacity('4');
    setError('');
    setFormOpen(true);
  };

  const openEditModal = (t) => {
    setEditingTable(t);
    setTableNumber(t.tableNumber);
    setDisplayName(t.displayName || '');
    setSeatingCapacity(String(t.seatingCapacity || 4));
    setError('');
    setFormOpen(true);
  };

  const handleSaveTable = async (e) => {
    e.preventDefault();
    if (!service) return;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      if (editingTable) {
        await service.updateTable(editingTable.id, {
          version: editingTable.version,
          tableNumber: tableNumber.trim(),
          displayName: displayName.trim() || null,
          seatingCapacity: Number(seatingCapacity),
        });
        setNotice(`Updated table "${tableNumber.trim()}".`);
        setFormOpen(false);
      } else {
        const res = await service.createTable({
          tableNumber: tableNumber.trim(),
          displayName: displayName.trim() || null,
          seatingCapacity: Number(seatingCapacity),
        });
        setFormOpen(false);
        setNotice(`Created table "${res.table.tableNumber}". Save or print its QR code now.`);
        setQrModal({ table: res.table, qrToken: res.qrToken });
      }
      await loadTables();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to save table.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleActive = async (t) => {
    if (!service) return;
    setBusyId(t.id);
    setError('');
    setNotice('');
    try {
      await service.setTableActive(t.id, t.version, !t.isActive);
      setNotice(
        t.isActive
          ? `Deactivated Table ${t.tableNumber}. Active guest sessions on this table were closed.`
          : `Activated Table ${t.tableNumber}.`
      );
      await loadTables();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to update table status.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRegenerateQr = async (t) => {
    if (!service) return;
    setBusyId(t.id);
    setError('');
    setNotice('');
    try {
      const res = await service.regenerateQr(t.id, t.version);
      setNotice(
        `Rotated QR code for Table ${t.tableNumber} (v${res.table.qrVersion}). Previous QR codes are now invalid.`
      );
      setQrModal({ table: res.table, qrToken: res.qrToken });
      await loadTables();
    } catch (err) {
      setError(err?.response?.data?.error?.message || 'Unable to regenerate QR code.');
    } finally {
      setBusyId(null);
    }
  };

  const qrUrl = qrModal ? buildGuestQrUrl(qrModal.qrToken) : '';
  const qrSvg = useMemo(() => (qrUrl ? generateQrSvgMarkup(qrUrl, { pixelSize: 220 }) : ''), [qrUrl]);

  const handleCopyUrl = async () => {
    if (!qrUrl) return;
    try {
      await navigator.clipboard.writeText(qrUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handlePrintCard = () => {
    if (!qrModal || !qrSvg) return;
    const win = window.open('', '_blank', 'noopener,noreferrer,width=480,height=640');
    if (!win) return;
    const safeRestName = escapeHtml(restaurant?.name || 'SmartServe');
    const safeTableNum = escapeHtml(qrModal.table.tableNumber);
    const safeDisplay = qrModal.table.displayName
      ? ` &middot; ${escapeHtml(qrModal.table.displayName)}`
      : '';
    win.document.write(`<!doctype html><html><head><title>Table ${safeTableNum} QR</title>
      <style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;background:#fff;}
      .card{border:2px solid #18181b;border-radius:20px;padding:32px;text-align:center;max-width:340px;}
      h1{margin:0 0 4px;font-size:22px;}h2{margin:0 0 18px;font-size:15px;color:#57534e;font-weight:600;}
      p{margin:16px 0 0;font-size:12px;color:#57534e;}</style></head>
      <body><div class="card"><h1>${safeRestName}</h1>
      <h2>Table ${safeTableNum}${safeDisplay}</h2>
      ${qrSvg}<p>Scan to browse menu, order, or request service</p></div>
      <script>window.onload=function(){window.print();}</script></body></html>`);
    win.document.close();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-stone-200 bg-white px-6 py-5 shadow-sm">
        <div>
          <h1 className="text-xl font-bold text-ink">Tables & QR Codes</h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Manage dining tables, control active QR ordering status, and rotate table QR tokens securely.
          </p>
        </div>
        {isAdmin && (
          <button
            type="button"
            onClick={openCreateModal}
            className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2.5 text-sm font-semibold text-white hover:bg-brand-hover"
          >
            <Plus className="h-4 w-4" />
            Add Table
          </button>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      )}
      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
          {notice}
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-stone-200 bg-white p-10 text-center text-sm text-ink-muted">
          Loading dining tables…
        </div>
      ) : tables.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-stone-300 bg-white p-10 text-center">
          <QrCode className="mx-auto h-10 w-10 text-ink-muted" />
          <h2 className="mt-3 text-base font-semibold text-ink">No dining tables yet</h2>
          <p className="mt-1 text-sm text-ink-secondary">
            Create your first table to generate a scannable QR code for guest ordering.
          </p>
          {isAdmin && (
            <button
              type="button"
              onClick={openCreateModal}
              className="mt-4 inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
            >
              <Plus className="h-4 w-4" /> Create First Table
            </button>
          )}
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {tables.map((t) => (
            <div
              key={t.id}
              className={`flex flex-col justify-between rounded-2xl border bg-white p-5 shadow-sm ${
                t.isActive ? 'border-stone-200' : 'border-stone-200/70 opacity-75'
              }`}
            >
              <div>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-bold text-ink">Table {t.tableNumber}</h3>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                          t.isActive
                            ? 'bg-emerald-50 text-emerald-800'
                            : 'bg-stone-100 text-stone-600'
                        }`}
                      >
                        {t.isActive ? 'Active' : 'Inactive'}
                      </span>
                    </div>
                    {t.displayName && (
                      <p className="mt-0.5 text-xs text-ink-secondary">{t.displayName}</p>
                    )}
                  </div>
                  <span className="inline-flex items-center gap-1 rounded-lg bg-stone-100 px-2 py-1 text-xs font-medium text-ink-secondary">
                    <Users className="h-3.5 w-3.5" /> {t.seatingCapacity}
                  </span>
                </div>

                <div className="mt-3 flex flex-wrap gap-2 text-[11px] text-ink-muted">
                  <span className="rounded bg-stone-50 px-2 py-0.5">QR v{t.qrVersion}</span>
                  <span className="rounded bg-stone-50 px-2 py-0.5">
                    {t.activeSessionCount || 0} active session{(t.activeSessionCount || 0) === 1 ? '' : 's'}
                  </span>
                </div>
              </div>

              {isAdmin && (
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-stone-100 pt-3">
                  <button
                    type="button"
                    disabled={busyId === t.id}
                    onClick={() => openEditModal(t)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    <Pencil className="h-3.5 w-3.5" /> Edit
                  </button>
                  <button
                    type="button"
                    disabled={busyId === t.id}
                    onClick={() => handleRegenerateQr(t)}
                    className="inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-ink hover:bg-stone-50"
                  >
                    <RefreshCw className="h-3.5 w-3.5" /> Rotate & Show QR
                  </button>
                  <button
                    type="button"
                    disabled={busyId === t.id}
                    onClick={() => handleToggleActive(t)}
                    className="ml-auto inline-flex items-center gap-1 rounded-lg border border-stone-200 px-2.5 py-1.5 text-xs font-medium text-ink-secondary hover:bg-stone-50"
                  >
                    {t.isActive ? (
                      <>
                        <ToggleRight className="h-4 w-4 text-emerald-700" /> Disable
                      </>
                    ) : (
                      <>
                        <ToggleLeft className="h-4 w-4 text-stone-400" /> Enable
                      </>
                    )}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Create / Edit Table Modal */}
      {formOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/45 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-ink">
                {editingTable ? `Edit Table ${editingTable.tableNumber}` : 'Create Dining Table'}
              </h2>
              <button
                type="button"
                onClick={() => setFormOpen(false)}
                className="rounded-lg p-1 text-ink-muted hover:bg-stone-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <form onSubmit={handleSaveTable} className="mt-4 space-y-4">
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  Table number / code *
                </label>
                <input
                  type="text"
                  required
                  maxLength={30}
                  value={tableNumber}
                  onChange={(e) => setTableNumber(e.target.value)}
                  placeholder="e.g. T-01, Patio 4"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  Display label (optional)
                </label>
                <input
                  type="text"
                  maxLength={60}
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="e.g. Window Booth, Garden Terrace"
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                />
              </div>
              <div>
                <label className="mb-1 block text-xs font-medium text-ink-secondary">
                  Seating capacity *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  max={50}
                  value={seatingCapacity}
                  onChange={(e) => setSeatingCapacity(e.target.value)}
                  className="w-full rounded-lg border border-stone-300 px-3 py-2 text-sm focus:border-brand focus:outline-none"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setFormOpen(false)}
                  className="rounded-xl border border-stone-300 px-4 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover disabled:opacity-60"
                >
                  {saving ? 'Saving…' : editingTable ? 'Save Changes' : 'Create & Generate QR'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* One-Time QR Token & Printable Card Modal */}
      {qrModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/50 p-4 backdrop-blur-[2px]"
          role="dialog"
          aria-modal="true"
        >
          <div className="w-full max-w-md rounded-2xl border border-stone-200 bg-white p-6 shadow-xl">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-bold text-ink">
                  Table {qrModal.table.tableNumber} QR Code (v{qrModal.table.qrVersion})
                </h2>
                <p className="text-xs text-ink-secondary">
                  Raw QR tokens are only displayed once for security. Download or print this card now.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setQrModal(null)}
                className="rounded-lg p-1 text-ink-muted hover:bg-stone-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="mt-4 flex flex-col items-center rounded-2xl border border-stone-200 bg-stone-50 p-5">
              <div
                className="overflow-hidden rounded-xl bg-white p-2 shadow-sm"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
              <p className="mt-3 text-xs font-semibold text-ink">
                {restaurant?.name} · Table {qrModal.table.tableNumber}
              </p>
            </div>

            <div className="mt-4 flex items-center gap-2 rounded-xl border border-stone-200 bg-stone-50 px-3 py-2">
              <input
                type="text"
                readOnly
                value={qrUrl}
                className="w-full bg-transparent text-xs text-ink-secondary focus:outline-none"
              />
              <button
                type="button"
                onClick={handleCopyUrl}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2.5 py-1 text-xs font-semibold text-ink shadow-sm hover:bg-stone-100"
              >
                {copied ? <Check className="h-3.5 w-3.5 text-emerald-700" /> : <Copy className="h-3.5 w-3.5" />}
                {copied ? 'Copied' : 'Copy'}
              </button>
            </div>

            <div className="mt-4 flex flex-wrap justify-end gap-2">
              <button
                type="button"
                onClick={() =>
                  downloadQrSvg(qrUrl, `table-${qrModal.table.tableNumber}-qr-v${qrModal.table.qrVersion}.svg`)
                }
                className="inline-flex items-center gap-1.5 rounded-xl border border-stone-300 bg-white px-3.5 py-2 text-xs font-semibold text-ink hover:bg-stone-50"
              >
                <Download className="h-3.5 w-3.5" /> Download SVG
              </button>
              <button
                type="button"
                onClick={handlePrintCard}
                className="inline-flex items-center gap-1.5 rounded-xl bg-brand px-4 py-2 text-xs font-semibold text-white hover:bg-brand-hover"
              >
                <Printer className="h-3.5 w-3.5" /> Print Table Card
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
