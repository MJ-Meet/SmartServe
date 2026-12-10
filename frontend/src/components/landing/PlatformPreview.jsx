import { BellRing, ChefHat, Clock, QrCode, UtensilsCrossed } from 'lucide-react';
import { Badge } from '../common/Badge';

const SAMPLE_TICKETS = [
  {
    id: 'ORD-1042',
    table: 'Table 04',
    items: '2× Truffle Flatbread, 1× Cold Brew Tonic',
    status: 'Preparing',
    elapsed: '4m',
    tone: 'brand',
  },
  {
    id: 'ORD-1041',
    table: 'Table 11',
    items: '1× Harvest Grain Bowl, 1× Matcha Latte',
    status: 'Ready at Pass',
    elapsed: '9m',
    tone: 'success',
  },
];

export function PlatformPreview() {
  return (
    <div className="relative mx-auto w-full max-w-xl">
      <div className="surface-card overflow-hidden shadow-elevated">
        {/* Top bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-canvas-subtle/70 px-4 py-3.5 sm:px-5">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-ink text-canvas">
              <UtensilsCrossed className="h-3.5 w-3.5" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="truncate text-xs font-semibold text-ink">Atelier Roasters · Flagship</p>
              <p className="truncate font-mono text-[11px] text-ink-muted">tenant: atelier-flagship</p>
            </div>
          </div>
          <Badge tone="neutral">Architecture Preview</Badge>
        </div>

        <div className="space-y-4 p-4 sm:p-5">
          {/* Top operational metrics strip */}
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            <div className="min-w-0 rounded-xl border border-line bg-canvas p-2.5 sm:p-3">
              <p className="text-[11px] font-medium text-ink-muted">Active Tables</p>
              <p className="mt-1 font-mono text-base font-semibold text-ink sm:text-lg">14 / 22</p>
            </div>
            <div className="min-w-0 rounded-xl border border-line bg-canvas p-2.5 sm:p-3">
              <p className="text-[11px] font-medium text-ink-muted">Kitchen Queue</p>
              <p className="mt-1 font-mono text-base font-semibold text-brand sm:text-lg">06</p>
            </div>
            <div className="min-w-0 rounded-xl border border-line bg-canvas p-2.5 sm:p-3">
              <p className="text-[11px] font-medium text-ink-muted">Avg Prep Time</p>
              <p className="mt-1 font-mono text-base font-semibold text-sage sm:text-lg">7.5m</p>
            </div>
          </div>

          {/* Live Kitchen Stream Preview */}
          <div className="rounded-xl border border-line bg-canvas-surface">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-4 py-2.5">
              <div className="flex items-center gap-2 text-xs font-semibold text-ink">
                <ChefHat className="h-4 w-4 text-brand" aria-hidden="true" />
                <span>Kitchen Display Stream</span>
              </div>
              <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-sage">
                <span className="h-1.5 w-1.5 rounded-full bg-sage animate-pulse-soft" />
                Socket.IO Ready
              </span>
            </div>

            <div className="divide-y divide-line">
              {SAMPLE_TICKETS.map((ticket) => (
                <div key={ticket.id} className="flex items-start justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-ink">{ticket.id}</span>
                      <span className="text-xs font-medium text-ink-secondary">{ticket.table}</span>
                    </div>
                    <p className="mt-1 truncate text-xs text-ink-muted">{ticket.items}</p>
                  </div>
                  <div className="flex shrink-0 flex-col items-end gap-1">
                    <Badge tone={ticket.tone}>{ticket.status}</Badge>
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] text-ink-muted">
                      <Clock className="h-3 w-3" aria-hidden="true" />
                      {ticket.elapsed}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Bottom split: QR Dining & Waiter Assist */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex items-start gap-3 rounded-xl border border-line bg-canvas p-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-brand-soft text-brand">
                <QrCode className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-xs font-semibold text-ink">Table 04 QR Session</p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Direct browser menu, live cart &amp; order tracking.
                </p>
              </div>
            </div>

            <div className="flex items-start gap-3 rounded-xl border border-line bg-canvas p-3.5">
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-sage-soft text-sage">
                <BellRing className="h-4 w-4" aria-hidden="true" />
              </span>
              <div>
                <p className="text-xs font-semibold text-ink">Waiter Floor Alert</p>
                <p className="mt-0.5 text-xs text-ink-muted">
                  Table 07 requested water refill · Assigned in 12s.
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
