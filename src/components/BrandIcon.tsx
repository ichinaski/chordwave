// Same glyph as public/favicon.svg. The outer bars take currentColor so they follow the toolbar text colour.
export function BrandIcon({ size = 16 }: { size?: number }) {
  return (
    <svg className="brand-icon" width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
      <rect x="2" y="12" width="3.6" height="8" rx="1.8" fill="currentColor" />
      <rect x="8.1" y="7" width="3.6" height="18" rx="1.8" fill="currentColor" />
      <rect x="14.2" y="2" width="3.6" height="28" rx="1.8" fill="#E8452C" />
      <rect x="20.3" y="6" width="3.6" height="20" rx="1.8" fill="currentColor" />
      <rect x="26.4" y="11" width="3.6" height="10" rx="1.8" fill="currentColor" />
    </svg>
  );
}
