'use client';

import React, { useEffect, useState } from 'react';
import { apiRequest } from '@/lib/api-client';
import { Database, ArrowRight, AlertTriangle, ShieldAlert, Baby } from 'lucide-react';

interface DataGovernanceDashboardPayload {
  totalElements: number;
  byCategory: Record<string, number>;
  bySensitivity: Record<string, number>;
  childrensDataCount: number;
  crossBorderCount: number;
  elementsWithoutPurposeCount: number;
  elementsWithoutRetentionCount: number;
  openRetentionReviewsCount: number;
  overdueRetentionReviewsCount: number;
  pendingReuseRequestsCount: number;
  consentLicensed: boolean;
  purposesWithNoElements: Array<{ code: string; name: string; legalBasis: string; status: string }>;
  consentCoverageGaps: Array<{
    purposeCode: string;
    elementCount: number;
    grantedCount: number;
    totalSubjectsDecided: number;
    grantRatePct: number;
    gapReason: string;
  }>;
  deviationsCount: number;
  highRiskRepositories: Array<{
    assetId: string;
    assetName: string;
    criticality: string;
    openRisksCount: number;
    sensitiveElementsCount: number;
    totalElementsCount: number;
    riskScore: number;
  }>;
  discoveryFindings?: {
    total: number;
    pending: number;
    archiveReviews: number;
    dedupeReviews: number;
    countsByType: Record<string, number>;
  };
}

interface DataGovernanceWidgetProps {
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function DataGovernanceWidget({ onNavigateToView }: DataGovernanceWidgetProps) {
  const [data, setData] = useState<DataGovernanceDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    apiRequest<DataGovernanceDashboardPayload>('/data-inventory/dashboard')
      .then((res) => {
        if (active) setData(res);
      })
      .catch((err: any) => {
        if (active) setErrMsg(err?.message || 'Unable to load Data Governance dashboard');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section
      data-testid="data-governance-widget"
      className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4"
    >
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-50 border border-indigo-200 flex items-center justify-center text-indigo-700">
            <Database size={17} />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-900">Data Governance & Purpose Binding</h2>
            <p className="text-[11px] text-slate-500">
              Data categories, sensitivity posture, children&apos;s data, retention gaps, consent coverage, and high-risk repositories.
            </p>
          </div>
        </div>
        {onNavigateToView && (
          <button
            type="button"
            data-testid="data-gov-open-inventory-btn"
            onClick={() => onNavigateToView('data-inventory', { initialTab: 'elements' })}
            className="px-3 py-1.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-800 text-xs font-semibold inline-flex items-center gap-1 transition"
          >
            Open Data Inventory <ArrowRight size={13} />
          </button>
        )}
      </div>

      {loading && <div className="text-xs text-slate-500 py-4">Loading Data Governance metrics...</div>}
      {!loading && errMsg && (
        <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg p-3">
          {errMsg}
        </div>
      )}

      {!loading && data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <button
              type="button"
              data-testid="data-gov-total-elements"
              onClick={() => onNavigateToView?.('data-inventory', { initialTab: 'elements' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Data Elements</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">{data.totalElements}</div>
              <div className="text-[10px] text-slate-500">Cross-border: {data.crossBorderCount}</div>
            </button>

            <button
              type="button"
              data-testid="data-gov-childrens-data"
              onClick={() =>
                onNavigateToView?.('data-inventory', {
                  initialTab: 'elements',
                  initialCategory: 'CHILDREN',
                })
              }
              className="text-left p-3 rounded-lg bg-purple-50 hover:bg-purple-100 border border-purple-200 transition"
            >
              <div className="text-[11px] text-purple-800 font-medium inline-flex items-center gap-1">
                <Baby size={12} /> Children&apos;s Data
              </div>
              <div className="text-lg font-bold text-purple-900 mt-0.5">{data.childrensDataCount}</div>
              <div className="text-[10px] text-purple-700">Verifiable consent scope</div>
            </button>

            <button
              type="button"
              data-testid="data-gov-no-purpose"
              onClick={() =>
                onNavigateToView?.('data-inventory', {
                  initialTab: 'elements',
                  initialFilter: 'NO_PURPOSE',
                })
              }
              className="text-left p-3 rounded-lg bg-amber-50 hover:bg-amber-100 border border-amber-200 transition"
            >
              <div className="text-[11px] text-amber-800 font-medium">No Purpose Bound</div>
              <div className="text-lg font-bold text-amber-900 mt-0.5">{data.elementsWithoutPurposeCount}</div>
              <div className="text-[10px] text-amber-700">Requires purpose reuse</div>
            </button>

            <button
              type="button"
              data-testid="data-gov-no-retention"
              onClick={() =>
                onNavigateToView?.('data-inventory', {
                  initialTab: 'elements',
                  initialFilter: 'NO_RETENTION',
                })
              }
              className="text-left p-3 rounded-lg bg-rose-50 hover:bg-rose-100 border border-rose-200 transition"
            >
              <div className="text-[11px] text-rose-800 font-medium">No Retention</div>
              <div className="text-lg font-bold text-rose-900 mt-0.5">{data.elementsWithoutRetentionCount}</div>
              <div className="text-[10px] text-rose-700">Unscheduled elements</div>
            </button>

            <button
              type="button"
              data-testid="data-gov-open-reviews"
              onClick={() => onNavigateToView?.('data-inventory', { initialTab: 'reviews' })}
              className="text-left p-3 rounded-lg bg-slate-50 hover:bg-slate-100 border border-slate-200 transition"
            >
              <div className="text-[11px] text-slate-500 font-medium">Retention Reviews</div>
              <div className="text-lg font-bold text-slate-900 mt-0.5">{data.openRetentionReviewsCount}</div>
              <div className="text-[10px] text-rose-600">Overdue: {data.overdueRetentionReviewsCount}</div>
            </button>

            {data.discoveryFindings && (
              <button
                type="button"
                data-testid="data-gov-findings-tile"
                onClick={() => onNavigateToView?.('data-inventory', { initialTab: 'findings' })}
                className="text-left p-3 rounded-lg bg-teal-50 hover:bg-teal-100 border border-teal-200 transition"
              >
                <div className="text-[11px] text-teal-800 font-medium">Discovery Findings</div>
                <div className="text-lg font-bold text-teal-900 mt-0.5">{data.discoveryFindings.pending}</div>
                <div className="text-[10px] text-teal-700">
                  Archive: {data.discoveryFindings.archiveReviews} · Dedupe: {data.discoveryFindings.dedupeReviews}
                </div>
              </button>
            )}

            <button
              type="button"
              data-testid="data-gov-pending-reuse"
              onClick={() => onNavigateToView?.('data-inventory', { initialTab: 'reuse' })}
              className="text-left p-3 rounded-lg bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 transition"
            >
              <div className="text-[11px] text-indigo-800 font-medium">Pending Reuse</div>
              <div className="text-lg font-bold text-indigo-900 mt-0.5">{data.pendingReuseRequestsCount}</div>
              <div className="text-[10px] text-indigo-700">Approval queue</div>
            </button>
          </div>

          {/* Category & Sensitivity Pills */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
            <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="font-bold text-slate-700">By Category & Sensitivity (Click to Filter)</div>
              <div className="flex flex-wrap gap-1.5">
                {Object.entries(data.byCategory || {}).map(([cat, count]) => (
                  <button
                    key={cat}
                    type="button"
                    onClick={() =>
                      onNavigateToView?.('data-inventory', {
                        initialTab: 'elements',
                        initialCategory: cat,
                      })
                    }
                    className="px-2 py-0.5 rounded-full bg-white hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-800"
                  >
                    {cat}: <strong>{count}</strong>
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap gap-1.5 pt-1 border-t border-slate-200">
                {Object.entries(data.bySensitivity || {}).map(([sens, count]) => (
                  <button
                    key={sens}
                    type="button"
                    onClick={() =>
                      onNavigateToView?.('data-inventory', {
                        initialTab: 'elements',
                        initialSensitivity: sens,
                      })
                    }
                    className="px-2 py-0.5 rounded bg-white hover:bg-slate-100 border border-slate-200 text-[11px] font-medium text-slate-700"
                  >
                    {sens}: <strong>{count}</strong>
                  </button>
                ))}
              </div>
            </div>

            {/* Consent Coverage & Unused Purposes */}
            <div className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
              <div className="font-bold text-slate-700">
                Consent Coverage Gaps & Unbound Purposes
              </div>
              {!data.consentLicensed ? (
                <div className="text-[11px] text-slate-500">
                  Consent Management is not licensed; consent coverage gap analysis activates when paired with Consent Management.
                </div>
              ) : (
                <div className="space-y-1.5 text-[11px]">
                  <div>
                    <span className="font-semibold text-slate-800">Purposes with no data elements:</span>{' '}
                    {data.purposesWithNoElements.length === 0
                      ? 'None (all active consent purposes mapped)'
                      : data.purposesWithNoElements.map((p) => p.code).join(', ')}
                  </div>
                  <div>
                    <span className="font-semibold text-slate-800">Consent coverage gaps:</span>{' '}
                    {data.consentCoverageGaps.length === 0
                      ? 'None'
                      : data.consentCoverageGaps
                          .map((g) => `${g.purposeCode} (${g.gapReason})`)
                          .join(', ')}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* High-Risk Repositories (Criticality x Open Risks x Sensitive Elements) */}
          {data.highRiskRepositories?.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 border-b border-slate-200 flex items-center gap-1.5 text-xs font-bold text-slate-800">
                <ShieldAlert size={14} className="text-rose-600" /> High-Risk Data Repositories (Asset Criticality × Open Risks × Sensitive Elements)
              </div>
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 text-[11px] text-slate-500">
                    <th className="py-1.5 px-3">Repository (Asset)</th>
                    <th className="py-1.5 px-3">Criticality</th>
                    <th className="py-1.5 px-3">Open Risks</th>
                    <th className="py-1.5 px-3">Sensitive Elements</th>
                    <th className="py-1.5 px-3 text-right">Composite Score</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.highRiskRepositories.slice(0, 5).map((repo) => (
                    <tr
                      key={repo.assetId}
                      data-testid={`high-risk-repo-${repo.assetId}`}
                      onClick={() =>
                        onNavigateToView?.('data-inventory', {
                          initialTab: 'elements',
                          initialAssetId: repo.assetId,
                        })
                      }
                      className="hover:bg-slate-50 cursor-pointer"
                    >
                      <td className="py-1.5 px-3 font-semibold text-teal-800 underline decoration-dotted">
                        {repo.assetName}
                      </td>
                      <td className="py-1.5 px-3">{repo.criticality}</td>
                      <td className="py-1.5 px-3">{repo.openRisksCount}</td>
                      <td className="py-1.5 px-3">
                        {repo.sensitiveElementsCount} / {repo.totalElementsCount}
                      </td>
                      <td className="py-1.5 px-3 text-right font-bold text-rose-700">{repo.riskScore}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </section>
  );
}
