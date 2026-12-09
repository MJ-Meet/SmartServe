export function BrandMark({ className = 'h-8 w-8' }) {
  return (
    <svg
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="#181512" />
      <rect x="7" y="7" width="8" height="8" rx="2" fill="#FAF8F5" />
      <rect x="21" y="7" width="8" height="8" rx="2" fill="#C65327" />
      <rect x="7" y="21" width="8" height="8" rx="2" fill="#FAF8F5" />
      <rect x="21" y="21" width="3.5" height="3.5" rx="0.75" fill="#FAF8F5" />
      <rect x="25.5" y="21" width="3.5" height="3.5" rx="0.75" fill="#FAF8F5" />
      <rect x="21" y="25.5" width="8" height="3.5" rx="0.75" fill="#FAF8F5" />
    </svg>
  );
}
