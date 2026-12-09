import { Activity, Database, Radio, RefreshCw, Server } from 'lucide-react';
import { Container } from '../common/Container';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import { useAppContext } from '../../context/AppContext';
import { formatTimestamp, formatUptime } from '../../utils/formatters';

const API_STATUS_DISPLAY = {
  reachable: { label: 'API Reachable', tone: 'success' },
  not_configured: { label: 'Awaiting Supabase Config', tone: 'neutral' },
  auth_rejected: { label: 'Invalid API Key', tone: 'danger' },
  degraded: { label: 'API Degraded', tone: 'warning' },
  unreachable: { label: 'API Unreachable', tone: 'danger' },
};

export function SystemHealthSection() {
  const { health, loading, error, lastCheckedAt, refresh } = useAppContext();

  const db = health?.database;
  const apiStatus = db?.apiStatus || (db?.configured ? 'unreachable' : 'not_configured');
  const statusMeta = API_STATUS_DISPLAY[apiStatus] || {
    label: 'Status Unknown',
    tone: 'neutral',
  };

  const schemaLabel =
    db?.schemaReady === true
      ? 'Schema: Ready'
      : db?.schemaReady === false
        ? 'Schema: Not Ready'
        : 'Schema: Not checked';

  const latencySuffix =
    typeof db?.latencyMs === 'number' ? ` · ${db.latencyMs}ms` : '';

  return (
    <section
      id="system-status"
      className="scroll-mt-20 border-t border-line bg-canvas-subtle/55 py-16 sm:py-20"
    >
      <Container>
        <div className="surface-card overflow-hidden">
          <div className="flex flex-col justify-between gap-4 border-b border-line bg-canvas-surface px-6 py-5 sm:flex-row sm:items-center sm:px-8">
            <div>
              <div className="flex items-center gap-2.5">
                <Activity className="h-4 w-4 text-brand" aria-hidden="true" />
                <span className="font-mono text-xs font-semibold uppercase tracking-wider text-ink-muted">
                  Live Backend Connectivity
                </span>
              </div>
              <h2 className="mt-1.5 text-2xl font-bold tracking-tight text-ink">
                API Health &amp; Runtime Telemetry
              </h2>
            </div>

            <div className="flex items-center gap-3">
              {error ? (
                <Badge tone="danger">Backend Unreachable</Badge>
              ) : loading ? (
                <Badge tone="neutral">Checking /api/health…</Badge>
              ) : (
                <Badge tone="success">GET /api/health · 200 OK</Badge>
              )}

              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={refresh}
                disabled={loading}
              >
                <RefreshCw
                  className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                Refresh
              </Button>
            </div>
          </div>

          <div className="p-6 sm:p-8">
            {error ? (
              <div className="rounded-xl border border-red-200 bg-red-50/70 p-4 text-sm text-red-800">
                <p className="font-semibold">Unable to reach SmartServe Backend API</p>
                <p className="mt-1 text-red-700/90">
                  {error}. Ensure the Express server is running on port 5000 and CORS allows this
                  origin.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <div className="rounded-xl border border-line bg-canvas p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    <Server className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                    <span>API Service</span>
                  </div>
                  <p className="mt-2.5 text-base font-semibold text-ink">
                    {health?.service || 'SmartServe API'}
                  </p>
                  <p className="mt-1 font-mono text-xs text-ink-muted">
                    v{health?.version || '—'} · {health?.environment || '—'}
                  </p>
                </div>

                <div className="rounded-xl border border-line bg-canvas p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    <Database className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                    <span>Supabase PostgreSQL</span>
                  </div>
                  <div className="mt-2.5">
                    <Badge tone={statusMeta.tone}>{statusMeta.label}</Badge>
                  </div>
                  <p className="mt-2 font-mono text-xs text-ink-muted">
                    {schemaLabel}
                    {latencySuffix}
                  </p>
                </div>

                <div className="rounded-xl border border-line bg-canvas p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    <Radio className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                    <span>Socket.IO Gateway</span>
                  </div>
                  <p className="mt-2.5 text-base font-semibold text-ink">
                    {health?.realtime?.initialized ? 'Initialized' : 'Standby'}
                  </p>
                  <p className="mt-1 font-mono text-xs text-ink-muted">
                    Tenant header: {health?.architecture?.tenantHeader || 'X-Restaurant-Id'}
                  </p>
                </div>

                <div className="rounded-xl border border-line bg-canvas p-4">
                  <div className="flex items-center gap-2 text-xs font-medium text-ink-muted">
                    <Activity className="h-4 w-4 text-ink-secondary" aria-hidden="true" />
                    <span>Server Uptime</span>
                  </div>
                  <p className="mt-2.5 font-mono text-base font-semibold text-ink">
                    {formatUptime(health?.uptimeSeconds)}
                  </p>
                  <p className="mt-1 font-mono text-xs text-ink-muted">
                    Checked {formatTimestamp(lastCheckedAt)}
                  </p>
                </div>
              </div>
            )}
          </div>
        </div>
      </Container>
    </section>
  );
}
