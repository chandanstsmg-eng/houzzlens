/** The product's name and mark. Change BRAND here to rename the whole app. */
export const BRAND = 'Rivetra';
export const TAGLINE = 'Billing, stock and insight for the hardware counter.';

/** A rivet head seen from above: a ring and a centre pin, in the brand gradient. */
export function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden="true" style={{ flex: 'none' }}>
      <defs><linearGradient id="rv-g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stopColor="#14B88E" /><stop offset="1" stopColor="#2D5BD3" /></linearGradient></defs>
      <circle cx="16" cy="16" r="15" fill="url(#rv-g)" />
      <circle cx="16" cy="16" r="9.5" fill="none" stroke="#fff" strokeWidth="2.6" opacity=".95" />
      <circle cx="16" cy="16" r="3.4" fill="#fff" />
    </svg>
  );
}
