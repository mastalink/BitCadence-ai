/** The website mark: an indigo tile, the baton, and one beat. */
export function Brand() {
  return (
    <div className="brand">
      <svg width="28" height="28" viewBox="0 0 100 100" aria-hidden="true">
        <rect className="brand-tile" width="100" height="100" rx="18" />
        <path className="brand-baton" d="M28 72 L72 28" strokeWidth="9" strokeLinecap="round" />
        <circle className="brand-beat" cx="72" cy="28" r="8" />
      </svg>
      BitCadence
    </div>
  );
}
