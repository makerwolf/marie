/** The MARIE mark: an "M" above a ledger rule. Same drawing as public/mark.svg, which the icons are built from. */
export function Mark({ size = 32 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true" focusable="false">
      <rect width="64" height="64" rx="14" fill="var(--accent)" />
      <path d="M17 42V17l15 17 15-17v25" fill="none" stroke="var(--on-accent)" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M17 51h30" fill="none" stroke="var(--on-accent)" strokeWidth="3" strokeLinecap="round" opacity="0.7" />
    </svg>
  );
}
