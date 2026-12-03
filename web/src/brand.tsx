/** The product's name and mark. Change BRAND here to rename the whole app. */
export const BRAND = 'HouzzLens';
export const TAGLINE = 'Every counter in the shop stays in step. A sale on one updates stock on all of them, and the owner sees it as it happens.';

/** A brass hex nut on a bottle-green tile: flat, two colours, reads at 16px. */
export function Logo({ size = 28, onDark }: { size?: number; onDark?: boolean }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ flex: 'none', display: 'block' }}>
      <rect width="32" height="32" rx="8" fill={onDark ? '#FFFFFF' : '#1F5640'} fillOpacity={onDark ? 0.12 : 1} />
      <path d="M16 6.5 24.2 11.25v9.5L16 25.5l-8.2-4.75v-9.5z" fill="#D4A43A" />
      <circle cx="16" cy="16" r="3.9" fill="#1F5640" />
    </svg>
  );
}
