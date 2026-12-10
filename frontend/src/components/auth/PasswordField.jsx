import { useState } from 'react';
import { Eye, EyeOff, Check, Circle } from 'lucide-react';
import { cn } from '../../utils/formatters';
import { evaluatePassword } from '../../utils/authValidation';

export function PasswordField({
  id,
  label,
  value,
  onChange,
  onBlur,
  placeholder = '••••••••',
  autoComplete = 'current-password',
  error,
  disabled = false,
  required = false,
  rightLabel = null,
  showRequirements = false,
}) {
  const [visible, setVisible] = useState(false);
  const evaluation = showRequirements ? evaluatePassword(value) : null;
  const errorId = error ? `${id}-error` : undefined;
  const reqId = showRequirements ? `${id}-requirements` : undefined;
  const describedBy = [errorId, reqId].filter(Boolean).join(' ') || undefined;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium text-ink">
          {label}
        </label>
        {rightLabel}
      </div>

      <div className="relative">
        <input
          id={id}
          name={id}
          type={visible ? 'text' : 'password'}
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
            'block h-11 w-full rounded-xl border bg-canvas-surface pl-3.5 pr-11 text-sm text-ink placeholder:text-[#6E665E] transition-colors focus:outline-none focus:ring-2 focus:ring-offset-0 disabled:cursor-not-allowed disabled:bg-canvas-subtle disabled:opacity-70',
            error
              ? 'border-[#C94A38] focus:border-[#C94A38] focus:ring-[#C94A38]/20'
              : 'border-line-strong hover:border-ink-secondary/60 focus:border-brand focus:ring-brand/20'
          )}
        />
        <button
          type="button"
          onClick={() => setVisible((prev) => !prev)}
          disabled={disabled}
          aria-label={visible ? 'Hide password' : 'Show password'}
          aria-pressed={visible}
          className="absolute inset-y-0 right-0 flex w-11 items-center justify-center rounded-r-xl text-ink-secondary transition-colors hover:text-ink disabled:opacity-50"
        >
          {visible ? (
            <EyeOff className="h-4 w-4" aria-hidden="true" />
          ) : (
            <Eye className="h-4 w-4" aria-hidden="true" />
          )}
        </button>
      </div>

      {error && (
        <p id={errorId} role="alert" className="text-xs font-medium text-[#9A2C1B]">
          {error}
        </p>
      )}

      {showRequirements && evaluation && (
        <ul
          id={reqId}
          aria-label="Password requirements"
          className="mt-2 grid grid-cols-1 gap-1.5 rounded-xl border border-line bg-canvas px-3.5 py-2.5 sm:grid-cols-2"
        >
          {evaluation.checks.map((check) => (
            <li
              key={check.id}
              className={cn(
                'flex items-center gap-2 text-xs font-medium transition-colors',
                check.met ? 'text-[#145940]' : 'text-ink-secondary'
              )}
            >
              {check.met ? (
                <Check className="h-3.5 w-3.5 shrink-0 text-sage" aria-hidden="true" />
              ) : (
                <Circle className="h-3 w-3 shrink-0 text-line-strong" aria-hidden="true" />
              )}
              <span>{check.label}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
