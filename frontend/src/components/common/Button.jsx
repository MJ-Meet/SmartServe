import { forwardRef } from 'react';
import { cn } from '../../utils/formatters';

const VARIANTS = {
  primary:
    'bg-ink text-canvas hover:bg-brand focus-visible:ring-brand shadow-sm transition-colors duration-200',
  secondary:
    'bg-canvas-surface text-ink border border-line hover:border-line-strong hover:bg-canvas-subtle transition-colors duration-200',
  ghost: 'text-ink-secondary hover:text-ink hover:bg-canvas-subtle transition-colors duration-200',
};

const SIZES = {
  sm: 'h-9 px-3.5 text-sm',
  md: 'h-11 px-5 text-sm',
  lg: 'h-12 px-6 text-base',
};

export const Button = forwardRef(function Button(
  {
    as = 'button',
    variant = 'primary',
    size = 'md',
    className = '',
    children,
    ...props
  },
  ref
) {
  const Component = as;

  return (
    <Component
      ref={ref}
      className={cn(
        'inline-flex items-center justify-center gap-2 rounded-xl font-medium whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50',
        VARIANTS[variant],
        SIZES[size],
        className
      )}
      {...props}
    >
      {children}
    </Component>
  );
});
