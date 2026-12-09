import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { Container } from '../components/common/Container';
import { Button } from '../components/common/Button';

export function NotFoundPage() {
  return (
    <section className="py-24 sm:py-32">
      <Container className="max-w-lg text-center">
        <p className="font-mono text-sm font-semibold text-brand">404</p>
        <h1 className="mt-3 text-3xl font-bold tracking-tight text-ink sm:text-4xl">
          Page not found
        </h1>
        <p className="mt-3 text-sm leading-relaxed text-ink-secondary sm:text-base">
          The SmartServe route you requested does not exist in Phase 1. Return to the main overview
          page.
        </p>
        <div className="mt-8 flex justify-center">
          <Button as={Link} to="/">
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            Back to SmartServe Home
          </Button>
        </div>
      </Container>
    </section>
  );
}
