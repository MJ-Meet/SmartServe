import { cn } from '../../utils/formatters';

export function FormField({
  id,
  label,
  type = 'text',
  value,
  onChange,
  onBlur,
  placeholder,
  autoComplete,
  error,
  hint,
  disabled = false,
  required = false,
  rightLabel = null,
  inputProps = {},
}) {
  const errorId = error ? `${id}-error` : undefined;
  const hintId = !error && hint ? `${id}-hint` : undefined;
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium text-ink">
          {label}
        </label>
        {rightLabel}
      </div>

      <input
        id={id}
        name={id}
        type={type}
        value={value}
        onChange={onChange}
        onBlur={onBlur}
        placeholder={placeholder}
        autoComplete={autoComplete}
        disabled={disabled}
        required={required}
        aria-invalid={Boolean(error)}
        aria-describedby={describedBy}
        className={cn(
          'block h-11 w-full rounded-xl border bg-canvas-surface px-3.5 text-sm text-ink placeholder:text-[#6E665E] transition-colors focus:outline-none focus:ring-2 focus:ring-offset-0 disabled:cursor-not-allowed disabled:bg-canvas-subtle disabled:opacity-70',
          error
            ? 'border-[#C94A38] focus:border-[#C94A38] focus:ring-[#C94A38]/20'
            : 'border-line-strong hover:border-ink-secondary/60 focus:border-brand focus:ring-brand/20'
        )}
        {...inputProps}
      />

      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-[#9A2C1B]">
          {error}
        </p>
      )}
      {!error && hint && (
        <p id={hintId} className="text-xs text-ink-secondary">
          {hint}
        </p>
      )}
    </div>
  );
}
