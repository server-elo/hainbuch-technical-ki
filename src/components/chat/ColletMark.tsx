import React, { useId } from 'react';

/** HAINBUCH hex collet mark — three precision segments around a hexagonal bore. Matches the app icon. */
export function ColletMark({ size = 16, className = '' }: { size?: number; className?: string }) {
  const maskId = useId();
  return (
    <svg viewBox="0 0 64 64" width={size} height={size} className={className} aria-hidden="true">
      <defs>
        <mask id={maskId}>
          <rect width="64" height="64" fill="white" />
          <polygon points="32,19.2 43.1,25.6 43.1,38.4 32,44.8 20.9,38.4 20.9,25.6" fill="black" />
          <rect x="30.2" y="2" width="3.6" height="24" fill="black" />
          <rect x="30.2" y="2" width="3.6" height="24" fill="black" transform="rotate(120 32 32)" />
          <rect x="30.2" y="2" width="3.6" height="24" fill="black" transform="rotate(240 32 32)" />
        </mask>
      </defs>
      <circle cx="32" cy="32" r="24" fill="currentColor" mask={`url(#${maskId})`} />
    </svg>
  );
}

export default ColletMark;
