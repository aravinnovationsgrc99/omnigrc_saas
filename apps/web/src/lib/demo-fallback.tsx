import React from 'react';

/**
 * Static demo fallback data is strictly disabled when NODE_ENV === 'production'.
 */
export const isStaticFallbackAllowed = (): boolean =>
  process.env.NODE_ENV !== 'production';

export function SampleDataBanner({ label = 'Sample data' }: { label?: string }) {
  return (
    <span
      data-testid="sample-data-badge"
      className="inline-flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-800"
    >
      {label}
    </span>
  );
}
