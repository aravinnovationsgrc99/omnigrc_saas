'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { RiskDto, PaginatedRisksDto, RiskStatus, RiskScoreBand } from '@omnigrc/shared';
import { apiRequest } from '@/lib/api-client';
import { useToast } from '@/context/toast-context';
import { SkeletonTable } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineErrorState } from '@/components/ui/inline-error-state';
import { RiskHeatmap } from './risk-heatmap';
import { RiskDrawer } from './risk-drawer';
import { Plus, List, LayoutGrid, Search, X, ShieldAlert } from 'lucide-react';
import { ComplianceScopeFilter } from '@/components/ui/compliance-scope-filter';
import { RagStatusBadge, getRiskRag } from '@/components/ui/rag-status-badge';
import { DEMO_RISKS } from '@/lib/demo-data';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';

interface RiskListViewProps {
  initialAssetId?: string;
  initialScoreBand?: string;
  initialStatus?: string;
  onClearAssetFilter?: () => void;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function RiskListView({
  initialAssetId,
  initialScoreBand,
  initialStatus,
  onClearAssetFilter,
  onNavigateToView,
}: RiskListViewProps = {}) {
  const { showToast } = useToast();
  const [risks, setRisks] = useState<RiskDto[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  // Tab State
  const [activeTab, setActiveTab] = useState<'list' | 'heatmap'>('list');

  // Filters & Search
  const [search, setSearch] = useState('');
  const [categoryFilter, setCategoryFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>(initialStatus || '');
  const [scoreBandFilter, setScoreBandFilter] = useState<string>(initialScoreBand || '');
  const [frameworkFilter, setFrameworkFilter] = useState<string>('');
  const [cellLikelihood, setCellLikelihood] = useState<number | null>(null);
  const [cellImpact, setCellImpact] = useState<number | null>(null);
  const [assetIdFilter, setAssetIdFilter] = useState<string | null>(initialAssetId || null);

  useEffect(() => {
    if (initialAssetId !== undefined) {
      setAssetIdFilter(initialAssetId || null);
    }
  }, [initialAssetId]);

  useEffect(() => {
    if (initialScoreBand !== undefined) {
      setScoreBandFilter(initialScoreBand);
    }
  }, [initialScoreBand]);

  useEffect(() => {
    if (initialStatus !== undefined) {
      setStatusFilter(initialStatus);
    }
  }, [initialStatus]);

  // Drawer state
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedRisk, setSelectedRisk] = useState<RiskDto | null>(null);

  const filterDemoRisks = useCallback(() => {
    return DEMO_RISKS.filter((r) => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const matchesTitle = r.title.toLowerCase().includes(q);
        const matchesDesc = (r.description || '').toLowerCase().includes(q);
        const matchesOwner = (r.owner || '').toLowerCase().includes(q);
        if (!matchesTitle && !matchesDesc && !matchesOwner) return false;
      }
      if (categoryFilter && r.category !== categoryFilter) return false;
      if (statusFilter && r.status !== statusFilter) return false;
      if (scoreBandFilter && r.scoreBand !== scoreBandFilter) return false;
      if (cellLikelihood && r.likelihood !== cellLikelihood) return false;
      if (cellImpact && r.impact !== cellImpact) return false;
      if (assetIdFilter && r.assetId !== assetIdFilter) return false;
      if (frameworkFilter && r.frameworkId !== frameworkFilter && r.frameworkCode !== frameworkFilter) return false;
      return true;
    });
  }, [search, categoryFilter, statusFilter, scoreBandFilter, cellLikelihood, cellImpact, assetIdFilter, frameworkFilter]);

  const fetchRisks = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (categoryFilter) params.set('category', categoryFilter);
      if (statusFilter) params.set('status', statusFilter);
      if (scoreBandFilter) params.set('scoreBand', scoreBandFilter);
      if (cellLikelihood) params.set('likelihood', cellLikelihood.toString());
      if (cellImpact) params.set('impact', cellImpact.toString());
      if (assetIdFilter) params.set('assetId', assetIdFilter);
      if (frameworkFilter) params.set('frameworkId', frameworkFilter);

      const queryString = params.toString() ? `?${params.toString()}` : '';
      const data = await apiRequest<PaginatedRisksDto>(`/risks${queryString}`);
      if (data && data.items && data.items.length > 0) {
        setRisks(data.items);
        setTotalCount(data.total);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        const fallback = filterDemoRisks();
        setRisks(fallback);
        setTotalCount(fallback.length);
        setUsingSampleData(true);
      } else {
        setRisks([]);
        setTotalCount(0);
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        const fallback = filterDemoRisks();
        setRisks(fallback);
        setTotalCount(fallback.length);
        setUsingSampleData(true);
      } else {
        setRisks([]);
        setTotalCount(0);
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load risks.');
      }
    } finally {
      setLoading(false);
    }
  }, [search, categoryFilter, statusFilter, scoreBandFilter, frameworkFilter, cellLikelihood, cellImpact, assetIdFilter, filterDemoRisks]);

  useEffect(() => {
    fetchRisks();
  }, [fetchRisks]);

  const handleHeatmapCellSelect = (likelihood: number, impact: number) => {
    setCellLikelihood(likelihood);
    setCellImpact(impact);
    setActiveTab('list'); // Automatically switch to list view filtered by this cell
  };

  const clearCellFilter = () => {
    setCellLikelihood(null);
    setCellImpact(null);
  };

  const handleOpenCreate = () => {
    setSelectedRisk(null);
    setIsDrawerOpen(true);
  };

  const handleOpenEdit = (risk: RiskDto) => {
    setSelectedRisk(risk);
    setIsDrawerOpen(true);
  };

  const getScoreBadgeClass = (scoreBand: RiskScoreBand) => {
    switch (scoreBand) {
      case RiskScoreBand.HIGH:
        return 'omni-badge-rose';
      case RiskScoreBand.MEDIUM:
        return 'omni-badge-amber';
      case RiskScoreBand.LOW:
      default:
        return 'omni-badge-teal';
    }
  };

  const getStatusBadgeClass = (status: RiskStatus) => {
    switch (status) {
      case RiskStatus.OPEN:
        return 'omni-badge-rose';
      case RiskStatus.IN_TREATMENT:
        return 'omni-badge-amber';
      case RiskStatus.ACCEPTED:
        return 'omni-badge-teal';
      case RiskStatus.CLOSED:
      default:
        return 'omni-badge-teal';
    }
  };

  return (
    <div className="omni-fade-in w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-8 overflow-x-hidden">
      {/* Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 mb-5">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Risk Register</h1>
            {usingSampleData && <SampleDataBanner />}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Identify, assess likelihood × impact, track treatment plans, and accept organizational risks.
          </p>
        </div>
        <button
          onClick={handleOpenCreate}
          className="omni-btn-primary w-full md:w-auto justify-center shrink-0 flex items-center gap-1.5"
        >
          <Plus size={15} /> New Risk
        </button>
      </div>

      {/* Tabs & Filters Control Bar */}
      <div className="flex flex-col md:flex-row gap-3 items-stretch md:items-center justify-between mb-5 bg-white p-3.5 border border-slate-200 rounded-xl shadow-sm w-full max-w-full overflow-hidden">
        {/* Tab Buttons */}
        <div className="flex bg-slate-100 p-1 rounded-lg gap-1 shrink-0 w-full md:w-auto">
          <button
            onClick={() => setActiveTab('list')}
            style={{
              padding: '6px 14px', borderRadius: 6, border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
              background: activeTab === 'list' ? '#FFFFFF' : 'transparent',
              color: activeTab === 'list' ? '#1B2430' : '#5B6672',
              boxShadow: activeTab === 'list' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              display: 'flex', alignItems: 'center', gap: 6, flex: 1, justifyContent: 'center',
            }}
          >
            <List size={14} /> List View
          </button>
          <button
            onClick={() => setActiveTab('heatmap')}
            style={{
              padding: '6px 14px', borderRadius: 6, border: 'none', fontSize: 13, fontWeight: 600, cursor: 'pointer',
              background: activeTab === 'heatmap' ? '#FFFFFF' : 'transparent',
              color: activeTab === 'heatmap' ? '#1B2430' : '#5B6672',
              boxShadow: activeTab === 'heatmap' ? '0 1px 3px rgba(0,0,0,0.08)' : 'none',
              display: 'flex', alignItems: 'center', gap: 6, flex: 1, justifyContent: 'center',
            }}
          >
            <LayoutGrid size={14} /> Heatmap View
          </button>
        </div>

        {/* Filters */}
        <div className="grid grid-cols-1 sm:grid-cols-2 md:flex md:flex-row gap-2.5 items-stretch md:items-center w-full md:w-auto flex-1 md:justify-end">
          {/* Search */}
          <div className="relative w-full sm:col-span-2 md:w-52">
            <Search size={15} color="#8B95A1" className="absolute left-2.5 top-3" />
            <input
              className="omni-input w-full"
              placeholder="Search risk title, owner..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              style={{ paddingLeft: 32 }}
              aria-label="Search risks"
            />
          </div>

          {/* Category Filter */}
          <select
            className="omni-input w-full md:w-36"
            value={categoryFilter}
            onChange={(e) => setCategoryFilter(e.target.value)}
            aria-label="Filter by category"
          >
            <option value="">All Categories</option>
            <option value="Information Security">Information Security</option>
            <option value="Compliance">Compliance</option>
            <option value="Operational">Operational</option>
            <option value="Financial">Financial</option>
            <option value="Third Party">Third Party</option>
            <option value="Reputational">Reputational</option>
            <option value="Strategic">Strategic</option>
          </select>

          {/* Status Filter */}
          <select
            className="omni-input w-full md:w-32"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            aria-label="Filter by risk status"
          >
            <option value="">All Statuses</option>
            <option value={RiskStatus.OPEN}>OPEN</option>
            <option value={RiskStatus.IN_TREATMENT}>IN TREATMENT</option>
            <option value={RiskStatus.ACCEPTED}>ACCEPTED</option>
            <option value={RiskStatus.CLOSED}>CLOSED</option>
          </select>

          {/* Score Band Filter */}
          <select
            className="omni-input w-full md:w-36"
            value={scoreBandFilter}
            onChange={(e) => setScoreBandFilter(e.target.value)}
            aria-label="Filter by severity band"
          >
            <option value="">All Severities</option>
            <option value={RiskScoreBand.HIGH}>HIGH (15–25)</option>
            <option value={RiskScoreBand.MEDIUM}>MEDIUM (8–12)</option>
            <option value={RiskScoreBand.LOW}>LOW (1–6)</option>
          </select>

          {/* Compliance Framework Filter */}
          <div className="w-full sm:col-span-2 md:col-span-1 md:w-auto">
            <ComplianceScopeFilter
              selectedFrameworkId={frameworkFilter}
              onFrameworkChange={(fwId) => setFrameworkFilter(fwId)}
              allOptionLabel="All Frameworks"
            />
          </div>
        </div>
      </div>

      {/* Heatmap Matrix View */}
      {activeTab === 'heatmap' && (
        <RiskHeatmap
          onCellSelect={handleHeatmapCellSelect}
          selectedLikelihood={cellLikelihood}
          selectedImpact={cellImpact}
        />
      )}

      {/* Cell Filter Pill Indicator */}
      {cellLikelihood && cellImpact && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, padding: '8px 14px',
          background: '#E4F1F0', border: '1px solid #BEE3E0', borderRadius: 6, fontSize: 12.5, color: '#0F6E6A',
        }}>
          <span>Filtered by Heatmap Cell: Likelihood {cellLikelihood} × Impact {cellImpact} (Score {cellLikelihood * cellImpact})</span>
          <button
            onClick={clearCellFilter}
            style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#0F6E6A', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <X size={14} /> Clear filter
          </button>
        </div>
      )}

      {/* Asset Filter Pill Indicator */}
      {assetIdFilter && (
        <div style={{
          display: 'flex', alignItems: 'center', gap: 8, marginBottom: 16, padding: '8px 14px',
          background: '#E0F2FE', border: '1px solid #BAE6FD', borderRadius: 6, fontSize: 12.5, color: '#0369A1',
        }}>
          <span>Filtered by Asset: <strong>{risks.find((r) => r.assetId === assetIdFilter)?.assetName || assetIdFilter}</strong></span>
          <button
            onClick={() => {
              setAssetIdFilter(null);
              if (onClearAssetFilter) onClearAssetFilter();
            }}
            style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#0369A1', fontWeight: 600, display: 'flex', alignItems: 'center', gap: 4 }}
          >
            <X size={14} /> Clear asset filter
          </button>
        </div>
      )}

      {/* Error State */}
      {error && (
        <InlineErrorState
          title="Failed to fetch risks"
          message={error}
          onRetry={fetchRisks}
        />
      )}

      {/* List Table / Skeleton / Empty State */}
      {loading ? (
        <SkeletonTable rows={5} cols={6} />
      ) : risks.length === 0 && !error ? (
        <EmptyState
          icon={ShieldAlert}
          title="No risks recorded"
          description={
            search || statusFilter || scoreBandFilter || cellLikelihood
              ? 'No risks match your search or filter criteria. Clear filters or record a new risk.'
              : 'Establish your risk log by logging security, operational, compliance, or vendor risks.'
          }
          actionLabel="New Risk"
          onAction={handleOpenCreate}
        />
      ) : !error ? (
        <div style={{
          background: '#FFFFFF', border: '1px solid #E2E6E4', borderRadius: 10,
          overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
        }} className="overflow-x-auto w-full omni-scroll">
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#F6F7F6', borderBottom: '1px solid #E2E6E4', color: '#5B6672' }}>
                <th style={{ padding: '12px 14px', fontWeight: 600 }}>Risk Title & Category</th>
                <th style={{ padding: '12px 12px', fontWeight: 600 }}>Inherent Score</th>
                <th style={{ padding: '12px 12px', fontWeight: 600 }}>Residual Score</th>
                <th style={{ padding: '12px 12px', fontWeight: 600 }}>Status</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }} className="hidden sm:table-cell">Owner & Treatment</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }} className="hidden md:table-cell">Framework / Reference</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }} className="hidden lg:table-cell">Linked Asset</th>
                <th style={{ padding: '12px 14px', fontWeight: 600 }} className="hidden sm:table-cell">Updated</th>
              </tr>
            </thead>
            <tbody>
              {risks.map((risk: RiskDto, index: number) => {
                const scoreBadgeClass = getScoreBadgeClass(risk.scoreBand);
                const statusBadgeClass = getStatusBadgeClass(risk.status);
                const isLast = index === risks.length - 1;
                const isOverdue = risk.treatmentDueDate &&
                  new Date(risk.treatmentDueDate) < new Date() &&
                  risk.treatmentStatus !== 'COMPLETED' &&
                  risk.treatmentStatus !== 'CLOSED';

                return (
                  <tr
                    key={risk.id}
                    onClick={() => handleOpenEdit(risk)}
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleOpenEdit(risk); }}
                    style={{
                      borderBottom: isLast ? 'none' : '1px solid #EDEFED',
                    }}
                    className="omni-table-row focus:outline-none"
                  >
                    <td style={{ padding: '12px 14px', fontWeight: 600, color: '#1B2430' }}>
                      <div className="flex items-center gap-2 flex-wrap">
                        <span>{risk.title}</span>
                        {risk.category && (
                          <span style={{ fontSize: 10.5, background: '#EDEFED', color: '#4A5568', padding: '1px 6px', borderRadius: 4, fontWeight: 500 }}>
                            {risk.category}
                          </span>
                        )}
                      </div>
                      {risk.treatmentPlan && (
                        <div style={{ fontSize: 11.5, fontWeight: 400, color: '#5B6672', marginTop: 2, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 380 }}>
                          📋 {risk.treatmentPlan}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 12px' }}>
                      <RagStatusBadge
                        status={getRiskRag(risk.score).status}
                        label={`${risk.scoreBand} (${risk.score})`}
                        detail={`Likelihood ${risk.likelihood} × Impact ${risk.impact}`}
                        size="sm"
                      />
                    </td>
                    <td style={{ padding: '12px 12px' }}>
                      {risk.residualScore ? (
                        <RagStatusBadge
                          status={getRiskRag(risk.residualScore).status}
                          label={`${risk.residualScoreBand || ''} (${risk.residualScore})`}
                          detail={`Residual L:${risk.residualLikelihood} × I:${risk.residualImpact}`}
                          size="sm"
                        />
                      ) : (
                        <span style={{ fontSize: 11, color: '#8B95A1' }}>—</span>
                      )}
                    </td>
                    <td style={{ padding: '12px 12px' }}>
                      <span className={statusBadgeClass}>
                        {risk.status}
                      </span>
                    </td>
                    <td style={{ padding: '12px 14px', color: '#1B2430' }} className="hidden sm:table-cell">
                      <div style={{ fontWeight: 600 }}>{risk.owner}</div>
                      {(risk.treatmentStrategy || risk.treatmentOwner || isOverdue) && (
                        <div className="flex items-center gap-1.5 mt-1" style={{ fontSize: 11, color: '#5B6672' }}>
                          {risk.treatmentStrategy && (
                            <span style={{ background: '#E0E7FF', color: '#3730A3', padding: '1px 5px', borderRadius: 3, fontWeight: 600, fontSize: 10 }}>
                              {risk.treatmentStrategy}
                            </span>
                          )}
                          {isOverdue && (
                            <span className="px-1.5 py-0.2 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                              OVERDUE
                            </span>
                          )}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#0F6E6A', fontWeight: 600 }} className="hidden md:table-cell">
                      {risk.frameworkCode ? (
                        <span style={{ background: '#E4F1F0', padding: '2px 8px', borderRadius: 4, fontSize: 11.5 }}>
                          {risk.frameworkCode} {risk.referenceIdentifier ? `(${risk.referenceIdentifier})` : ''}
                        </span>
                      ) : (
                        <span style={{ color: '#8B95A1' }}>—</span>
                      )}
                    </td>
                    <td style={{ padding: '12px 14px', color: '#5B6672' }} className="hidden lg:table-cell">{risk.assetName || '—'}</td>
                    <td style={{ padding: '12px 14px', color: '#8B95A1', fontSize: 12 }} className="hidden sm:table-cell">
                      {new Date(risk.updatedAt).toLocaleDateString()}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div style={{
            padding: '12px 16px', background: '#F6F7F6', borderTop: '1px solid #E2E6E4',
            fontSize: 12, color: '#5B6672', display: 'flex', justifyContent: 'space-between',
          }}>
            <span>Showing {risks.length} of {totalCount} risks</span>
            <span>Tenant scoped</span>
          </div>
        </div>
      ) : null}

      {/* Slide-over Drawer */}
      <RiskDrawer
        risk={selectedRisk}
        isOpen={isDrawerOpen}
        defaultAssetId={assetIdFilter || undefined}
        onClose={() => setIsDrawerOpen(false)}
        onSuccess={() => {
          fetchRisks();
        }}
        onNavigateToView={onNavigateToView}
      />
    </div>
  );
}

