import { Building2, Database, Radio, ShieldCheck } from 'lucide-react';
import { Container } from '../common/Container';
import { Badge } from '../common/Badge';

const PILLARS = [
  {
    icon: Building2,
    title: 'Multi-Restaurant Isolation',
    description:
      'Every tenant-scoped collection uses an indexed restaurantId boundary and shared Mongoose plugin so multiple cafés or branches coexist safely.',
  },
  {
    icon: Radio,
    title: 'Scoped Socket.IO Channels',
    description:
      'Dedicated restaurant, kitchen, waiter, and table rooms keep live order updates fast while preventing cross-venue event leakage.',
  },
  {
    icon: Database,
    title: 'Clean Modular Backend',
    description:
      'Strict separation across routes, controllers, services, models, middleware, and sockets ensures maintainability as phases expand.',
  },
  {
    icon: ShieldCheck,
    title: 'Predictable Error & Config Layer',
    description:
      'Centralized error normalization, environment-only secrets, and strict CORS policies establish production-grade hygiene from Day 1.',
  },
];

export function ArchitectureSection() {
  return (
    <section id="architecture" className="scroll-mt-20 py-16 sm:py-20 lg:py-24">
      <Container>
        <div className="max-w-2xl">
          <Badge tone="neutral">Engineering Foundation</Badge>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            Architected for multi-venue scale before feature one.
          </h2>
          <p className="mt-3 text-base leading-relaxed text-ink-secondary">
            Phase 1 establishes the monorepo, API contracts, database connection layer, and reusable
            UI system so upcoming authentication, QR ordering, and KDS features plug in cleanly.
          </p>
        </div>

        <div className="mt-12 grid gap-6 sm:grid-cols-2">
          {PILLARS.map((pillar) => {
            const Icon = pillar.icon;
            return (
              <div key={pillar.title} className="surface-card flex gap-4 p-6">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-canvas-subtle text-ink">
                  <Icon className="h-5 w-5" aria-hidden="true" />
                </span>
                <div>
                  <h3 className="text-base font-semibold text-ink">{pillar.title}</h3>
                  <p className="mt-1.5 text-sm leading-relaxed text-ink-secondary">
                    {pillar.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </Container>
    </section>
  );
}
