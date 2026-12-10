import { AlertCircle, CheckCircle2, Info, AlertTriangle } from 'lucide-react';
import { cn } from '../../utils/formatters';

const STYLES = {
  error: {
    container: 'border-[#F1C5BE] bg-[#FDF2F0] text-[#9A2C1B]',
    icon: AlertCircle,
    role: 'alert',
  },
  success: {
    container: 'border-[#B7E1D0] bg-[#E7F5EF] text-[#145940]',
    icon: CheckCircle2,
    role: 'status',
  },
  warning: {
    container: 'border-[#F0D39C] bg-[#FEF6E7] text-[#7C4209]',
    icon: AlertTriangle,
    role: 'status',
  },
  info: {
    container: 'border-line-strong bg-canvas-subtle text-ink',
    icon: Info,
    role: 'status',
  },
};

export function AuthAlert({ tone = 'error', title, children, className = '' }) {
  const cfg = STYLES[tone] || STYLES.error;
  const Icon = cfg.icon;

  return (
    <div
      role={cfg.role}
      aria-live={tone === 'error' ? 'assertive' : 'polite'}
      className={cn(
        'flex items-start gap-3 rounded-xl border px-4 py-3 text-sm leading-relaxed',
        cfg.container,
        className
      )}
    >
      <Icon className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {title && <p className="font-semibold">{title}</p>}
        <div className={title ? 'mt-0.5' : ''}>{children}</div>
      </div>
    </div>
  );
}
