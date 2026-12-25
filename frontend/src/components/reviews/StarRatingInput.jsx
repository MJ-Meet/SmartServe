import { Star } from 'lucide-react';
import { RATING_LABELS } from '../../utils/reviewsUtils';

export function StarRatingInput({
  label,
  value = 0,
  onChange,
  required = false,
  size = 'md',
}) {
  const starSize = size === 'sm' ? 'h-5 w-5' : 'h-7 w-7';

  const handleKeyDown = (e, star) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      onChange(Math.min(5, (value || 0) + 1));
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      onChange(Math.max(1, (value || 2) - 1));
    } else if (e.key === ' ' || e.key === 'Enter') {
      e.preventDefault();
      onChange(star);
    }
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between">
        <span className="text-xs font-semibold text-ink">
          {label}
          {required ? ' *' : ''}
        </span>
        <span className="text-xs font-medium text-ink-secondary">
          {value ? `${value}/5 · ${RATING_LABELS[value]}` : 'Tap to rate'}
        </span>
      </div>
      <div role="radiogroup" aria-label={label} className="flex items-center gap-1.5">
        {[1, 2, 3, 4, 5].map((star) => {
          const active = star <= value;
          return (
            <button
              key={star}
              type="button"
              role="radio"
              aria-checked={value === star}
              aria-label={`${star} star${star === 1 ? '' : 's'} — ${RATING_LABELS[star]}`}
              onClick={() => onChange(star)}
              onKeyDown={(e) => handleKeyDown(e, star)}
              className="rounded-lg p-1 transition-transform hover:scale-110 focus:outline-none focus:ring-2 focus:ring-brand"
            >
              <Star
                className={`${starSize} ${
                  active
                    ? 'fill-amber-400 text-amber-500'
                    : 'fill-transparent text-stone-300'
                }`}
              />
            </button>
          );
        })}
      </div>
    </div>
  );
}
