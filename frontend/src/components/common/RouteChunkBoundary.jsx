import { Component } from 'react';
import { AlertTriangle, Loader2, RefreshCw } from 'lucide-react';
import smartserveBrandObjectImg from '../../assets/illustrations/dashboard/smartserve-brand-object.webp';
import { Button } from './Button';

/**
 * Calm, layout-stable Suspense loading fallback for lazy-loaded route chunks.
 * Avoids blank white screens, excessive skeleton flashing, and layout shift.
 */
export function RouteLoadingFallback({ label = 'Loading SmartServe view...' }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[55vh] items-center justify-center px-6 py-12"
    >
      <div className="flex flex-col items-center gap-3 text-center">
        <div className="h-14 w-14 overflow-hidden rounded-2xl border border-line bg-[#EFECE6] shadow-sm">
          <img
            src={smartserveBrandObjectImg}
            alt="SmartServe architectural hospitality emblem"
            width={1024}
            height={1024}
            decoding="async"
            className="h-full w-full object-cover"
          />
        </div>
        <div className="flex items-center gap-2">
          <Loader2 className="h-4 w-4 animate-spin text-brand motion-reduce:animate-none" aria-hidden="true" />
          <p className="text-sm font-medium text-ink-secondary">{label}</p>
        </div>
      </div>
    </div>
  );
}

/**
 * Error boundary that catches lazy route chunk load failures (e.g., network
 * interruption or stale deployment asset) and offers a clean recovery action.
 */
export class RouteChunkBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  handleReload = () => {
    if (typeof window !== 'undefined' && window.location?.reload) {
      window.location.reload();
    } else {
      this.setState({ hasError: false });
    }
  };

  render() {
    if (this.state.hasError) {
      return (
        <div className="flex min-h-[55vh] items-center justify-center px-6 py-12">
          <div className="surface-card w-full max-w-md space-y-4 p-6 text-center">
            <span className="mx-auto flex h-11 w-11 items-center justify-center rounded-xl border border-line bg-canvas text-brand-hover">
              <AlertTriangle className="h-5 w-5" aria-hidden="true" />
            </span>
            <div className="space-y-1">
              <h1 className="text-base font-bold text-ink">Unable to load this view</h1>
              <p className="text-sm text-ink-secondary">
                A network interruption or updated application bundle prevented this screen from
                loading. Reload to continue safely.
              </p>
            </div>
            <div className="flex justify-center gap-2.5 pt-1">
              <Button type="button" size="md" onClick={this.handleReload}>
                <RefreshCw className="h-4 w-4" aria-hidden="true" />
                <span>Reload page</span>
              </Button>
            </div>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
