import { cn } from '../../utils/formatters';

const TONES = {
  neutral: 'bg-canvas-subtle text-ink-secondary border-line',
  brand: 'bg-brand-soft text-brand-hover border-brand-border',
  success: 'bg-sage-soft text-sage border-sage/20',
  warning: 'bg-amber-50 text-amber-800 border-amber-200',
  danger: 'bg-red-50 text-red-700 border-red-200',
};

export function Badge({ tone = 'neutral', className = '', children }) {
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium tracking-tight',
        TONES[tone],
        className
      )}
    >
      {children}
    </span>
  );
}
