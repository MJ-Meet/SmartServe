export const RATING_LABELS = Object.freeze({
  1: 'Poor',
  2: 'Fair',
  3: 'Good',
  4: 'Very Good',
  5: 'Excellent',
});

export const REVIEW_STATUS_META = Object.freeze({
  pending: { label: 'Pending', tone: 'bg-amber-50 text-amber-900 border-amber-200' },
  published: { label: 'Published', tone: 'bg-emerald-50 text-emerald-800 border-emerald-200' },
  hidden: { label: 'Hidden', tone: 'bg-stone-100 text-stone-700 border-stone-200' },
  flagged: { label: 'Flagged', tone: 'bg-red-50 text-red-800 border-red-200' },
});

export const isValidGoogleReviewUrl = (rawUrl) => {
  const trimmed = String(rawUrl ?? '').trim();
  if (!trimmed) return true; // Optional (empty clears the URL)
  if (trimmed.length < 12 || trimmed.length > 500) return false;
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      !parsed.username &&
      !parsed.password &&
      parsed.hostname.includes('.')
    );
  } catch {
    return false;
  }
};

export const validateReviewDraft = ({ overallRating, reviewTitle = '', reviewText = '' }) => {
  const rating = Number(overallRating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) {
    return { valid: false, error: 'Please select an overall star rating from 1 to 5.' };
  }
  if (String(reviewTitle).trim().length > 120) {
    return { valid: false, error: 'Review title cannot exceed 120 characters.' };
  }
  if (String(reviewText).trim().length > 1000) {
    return { valid: false, error: 'Written feedback cannot exceed 1000 characters.' };
  }
  return { valid: true, error: '' };
};

export const resolveReviewDatePreset = (preset, now = new Date()) => {
  const fmt = (d) => d.toISOString().slice(0, 10);
  const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const end = fmt(today);

  if (preset === 'today') return { startDate: end, endDate: end };
  if (preset === 'last_7_days') {
    const s = new Date(today);
    s.setUTCDate(s.getUTCDate() - 6);
    return { startDate: fmt(s), endDate: end };
  }
  if (preset === 'this_month') {
    const s = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    return { startDate: fmt(s), endDate: end };
  }
  if (preset === 'previous_month') {
    const s = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const e = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    return { startDate: fmt(s), endDate: fmt(e) };
  }
  // Default: last_30_days
  const s = new Date(today);
  s.setUTCDate(s.getUTCDate() - 29);
  return { startDate: fmt(s), endDate: end };
};

export const makeReviewUuid = () => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
};
