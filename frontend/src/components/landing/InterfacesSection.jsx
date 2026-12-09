import { BellRing, ChefHat, LayoutDashboard, Smartphone } from 'lucide-react';
import { Container } from '../common/Container';
import { Badge } from '../common/Badge';

const INTERFACES = [
  {
    role: 'Customer Interface',
    tag: 'Guest Web App',
    icon: Smartphone,
    description:
      'Frictionless table-side dining directly in the mobile browser—no app downloads or sign-up hurdles.',
    capabilities: [
      'Scan table QR to open venue-specific menu',
      'Browse categories, modifiers, and add to cart',
      'Track live kitchen progress and view table bill',
    ],
  },
  {
    role: 'Owner Console',
    tag: 'Management Suite',
    icon: LayoutDashboard,
    description:
      'Central command center engineered for independent cafés and multi-location restaurant groups.',
    capabilities: [
      'Manage restaurants, menus, tables, and QR codes',
      'Coordinate staff roles, inventory, and active orders',
      'Inspect service speed, item demand, and daily revenue',
    ],
  },
  {
    role: 'Kitchen Display',
    tag: 'Real-Time KDS',
    icon: ChefHat,
    description:
      'Focused, glanceable ticket queues engineered to keep line cooks synchronized during peak rush.',
    capabilities: [
      'Receive incoming orders instantaneously via Socket.IO',
      'Advance tickets through pending, preparing, and ready',
      'Highlight elapsed prep times and special dietary notes',
    ],
  },
  {
    role: 'Waiter Console',
    tag: 'Floor Operations',
    icon: BellRing,
    description:
      'Real-time hospitality coordination so staff respond faster to every table without hovering.',
    capabilities: [
      'Receive table assistance and bill-ready requests live',
      'See ready-to-serve kitchen passes by table section',
      'Acknowledge and resolve floor requests cleanly',
    ],
  },
];

export function InterfacesSection() {
  return (
    <section id="interfaces" className="scroll-mt-20 py-16 sm:py-20 lg:py-24">
      <Container>
        <div className="max-w-2xl">
          <Badge tone="neutral">Four Dedicated Workspaces</Badge>
          <h2 className="mt-4 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
            Purpose-built interfaces for every person in the restaurant.
          </h2>
          <p className="mt-3 text-base leading-relaxed text-ink-secondary">
            SmartServe separates diner convenience, kitchen velocity, floor attentiveness, and
            owner oversight into tailored surfaces backed by one unified data model.
          </p>
        </div>

        <div className="mt-12 grid gap-6 md:grid-cols-2">
          {INTERFACES.map((item) => {
            const Icon = item.icon;
            return (
              <article
                key={item.role}
                className="surface-card group flex flex-col justify-between p-6 transition-all duration-200 hover:-translate-y-0.5 hover:border-line-strong hover:shadow-elevated sm:p-7"
              >
                <div>
                  <div className="flex items-center justify-between gap-4">
                    <span className="flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-canvas text-ink transition-colors group-hover:border-brand-border group-hover:bg-brand-soft group-hover:text-brand">
                      <Icon className="h-5 w-5" aria-hidden="true" />
                    </span>
                    <Badge tone="neutral">{item.tag}</Badge>
                  </div>

                  <h3 className="mt-5 text-xl font-semibold tracking-tight text-ink">
                    {item.role}
                  </h3>
                  <p className="mt-2 text-sm leading-relaxed text-ink-secondary">
                    {item.description}
                  </p>
                </div>

                <ul className="mt-6 space-y-2.5 border-t border-line pt-5">
                  {item.capabilities.map((capability) => (
                    <li
                      key={capability}
                      className="flex items-start gap-2.5 text-sm text-ink-secondary"
                    >
                      <span
                        className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand"
                        aria-hidden="true"
                      />
                      <span>{capability}</span>
                    </li>
                  ))}
                </ul>
              </article>
            );
          })}
        </div>
      </Container>
    </section>
  );
}
