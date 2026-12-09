import { cn } from '../../utils/formatters';

const DOT_STYLES = {
  online: 'bg-sage',
  degraded: 'bg-amber-500',
  offline: 'bg-red-500',
  loading: 'bg-ink-muted animate-pulse-soft',
};

export function StatusIndicator({ state = 'loading', label }) {
  return (
    <span className="inline-flex items-center gap-2 text-xs font-medium text-ink-secondary">
      <span
        className={cn('h-2 w-2 rounded-full', DOT_STYLES[state] || DOT_STYLES.loading)}
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}
