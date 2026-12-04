import React from 'react';
import type { FrameworkItemDto } from '@omnigrc/shared';

export const DEMO_FRAMEWORKS: FrameworkItemDto[] = [
  { id: 'fw-iso-27001', code: 'ISO27001', name: 'ISO/IEC 27001:2022 Information Security', clausesCount: 0, isSystem: true, version: '2022', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fw-soc-2', code: 'SOC2', name: 'SOC 2 Type II AICPA Trust Services Criteria', clausesCount: 0, isSystem: true, version: '2017', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fw-hipaa', code: 'HIPAA', name: 'Health Insurance Portability and Accountability Act (HIPAA)', clausesCount: 0, isSystem: true, version: '2013', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fw-dpdp', code: 'DPDP', name: 'Digital Personal Data Protection Act (India DPDP 2023)', clausesCount: 0, isSystem: true, version: '2023', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fw-gdpr', code: 'GDPR', name: 'General Data Protection Regulation (EU GDPR)', clausesCount: 0, isSystem: true, version: '2016', createdAt: '2026-01-01T00:00:00.000Z' },
  { id: 'fw-iso-42001', code: 'ISO42001', name: 'ISO/IEC 42001:2023 Artificial Intelligence Management', clausesCount: 0, isSystem: true, version: '2023', createdAt: '2026-01-01T00:00:00.000Z' },
];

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
