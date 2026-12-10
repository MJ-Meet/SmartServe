import { ArrowRight, CheckCircle2, QrCode, Layers } from 'lucide-react';
import { Container } from '../common/Container';
import { Button } from '../common/Button';
import { Badge } from '../common/Badge';
import { PlatformPreview } from './PlatformPreview';

const HIGHLIGHTS = [
  'Zero-app table QR ordering',
  'Real-time kitchen & waiter sync',
  'Built for multi-restaurant scale',
];

export function HeroSection() {
  return (
    <section className="relative overflow-hidden border-b border-line bg-canvas">
      <div className="pointer-events-none absolute inset-0 grid-backdrop opacity-50" aria-hidden="true" />
      <div
        className="pointer-events-none absolute inset-x-0 top-0 h-64 bg-gradient-to-b from-brand-soft/45 to-transparent"
        aria-hidden="true"
      />

      <Container className="relative py-16 sm:py-20 lg:py-24">
        <div className="grid items-center gap-12 lg:grid-cols-12 lg:gap-10">
          <div className="min-w-0 animate-fade-up lg:col-span-6">
            <Badge tone="brand">
              <QrCode className="h-3.5 w-3.5" aria-hidden="true" />
              Smart QR Restaurant Operating System
            </Badge>

            <h1 className="mt-6 text-4xl font-bold tracking-tight text-ink sm:text-5xl lg:text-[3.25rem] lg:leading-[1.08]">
              Every table, kitchen pass, and dining floor{' '}
              <span className="font-serif font-medium italic text-brand">in effortless sync.</span>
            </h1>

            <p className="mt-5 max-w-xl text-base leading-relaxed text-ink-secondary sm:text-lg">
              SmartServe unifies guest QR ordering, live kitchen ticket displays, waiter table
              service, and multi-venue restaurant management into one fast, reliable hospitality
              platform.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Button as="a" href="#interfaces" size="lg">
                View Four Interfaces
                <ArrowRight className="h-4 w-4" aria-hidden="true" />
              </Button>
              <Button as="a" href="#system-status" variant="secondary" size="lg">
                <Layers className="h-4 w-4" aria-hidden="true" />
                Inspect Live API Health
              </Button>
            </div>

            <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2.5">
              {HIGHLIGHTS.map((item) => (
                <li
                  key={item}
                  className="inline-flex items-center gap-2 text-sm font-medium text-ink-secondary"
                >
                  <CheckCircle2 className="h-4 w-4 shrink-0 text-sage" aria-hidden="true" />
                  <span>{item}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="min-w-0 lg:col-span-6">
            <PlatformPreview />
          </div>
        </div>
      </Container>
    </section>
  );
}
