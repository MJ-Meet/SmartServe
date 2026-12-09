import { Container } from '../common/Container';
import { Badge } from '../common/Badge';

const STEPS = [
  {
    step: '01',
    title: 'Guest Scans Table QR',
    detail:
      'Each QR encodes the restaurant and table identifier so guests land straight on the right live menu.',
  },
  {
    step: '02',
    title: 'Order Routes to Kitchen',
    detail:
      'Validated orders persist to Supabase PostgreSQL and emit immediately to the tenant-scoped Kitchen Display room.',
  },
  {
    step: '03',
    title: 'Waiter Delivers & Assists',
    detail:
      'Ready notifications and guest service calls reach floor staff immediately with table context.',
  },
  {
    step: '04',
    title: 'Owner Tracks Operations',
    detail:
      'Every order, preparation timestamp, and inventory movement feeds clean venue-level analytics.',
  },
];

export function WorkflowSection() {
  return (
    <section id="workflow" className="scroll-mt-20 border-y border-line bg-canvas-subtle/60 py-16 sm:py-20">
      <Container>
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div className="max-w-2xl">
            <Badge tone="brand">Connected Service Loop</Badge>
            <h2 className="mt-4 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
              From table scan to plated dish without manual handoffs.
            </h2>
          </div>
          <p className="max-w-sm text-sm text-ink-secondary">
            Designed around deterministic state transitions and event-driven room broadcasts.
          </p>
        </div>

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
          {STEPS.map((item) => (
            <div
              key={item.step}
              className="rounded-2xl border border-line bg-canvas-surface p-6 shadow-card"
            >
              <span className="font-mono text-xs font-semibold text-brand">STEP {item.step}</span>
              <h3 className="mt-3 text-base font-semibold text-ink">{item.title}</h3>
              <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{item.detail}</p>
            </div>
          ))}
        </div>
      </Container>
    </section>
  );
}
