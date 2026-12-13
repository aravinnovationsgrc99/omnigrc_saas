'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { AssetDto, PaginatedAssetsDto, AssetType, AssetCriticality } from '@omnigrc/shared';
import { apiRequest } from '@/lib/api-client';
import { useToast } from '@/context/toast-context';
import { SkeletonTable } from '@/components/ui/skeleton';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineErrorState } from '@/components/ui/inline-error-state';
import { AssetDrawer } from './asset-drawer';
import { Plus, Search, Filter, Boxes, Pencil } from 'lucide-react';
import { DEMO_ASSETS } from '@/lib/demo-data';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';


interface AssetListViewProps {
  onNavigateToRisk?: (assetId: string) => void;
  initialCriticality?: string;
  initialType?: string;
}

export function AssetListView({ onNavigateToRisk, initialCriticality, initialType }: AssetListViewProps = {}) {
  const { showToast } = useToast();
  const [assets, setAssets] = useState<AssetDto[]>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  // Filters & Search
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>(initialType || '');
  const [criticalityFilter, setCriticalityFilter] = useState<string>(initialCriticality || '');

  // Drawer state
  const [isDrawerOpen, setIsDrawerOpen] = useState(false);
  const [selectedAsset, setSelectedAsset] = useState<AssetDto | null>(null);

  const filterDemoAssets = useCallback(() => {
    return DEMO_ASSETS.filter((a) => {
      if (search.trim()) {
        const q = search.trim().toLowerCase();
        const matchesName = a.name.toLowerCase().includes(q);
        const matchesDesc = (a.description || '').toLowerCase().includes(q);
        const matchesOwner = (a.owner || '').toLowerCase().includes(q);
        if (!matchesName && !matchesDesc && !matchesOwner) return false;
      }
      if (typeFilter && a.type !== typeFilter) return false;
      if (criticalityFilter && a.criticality !== criticalityFilter) return false;
      return true;
    });
  }, [search, typeFilter, criticalityFilter]);

  const fetchAssets = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (search.trim()) params.set('search', search.trim());
      if (typeFilter) params.set('type', typeFilter);
      if (criticalityFilter) params.set('criticality', criticalityFilter);

      const queryString = params.toString() ? `?${params.toString()}` : '';
      const data = await apiRequest<PaginatedAssetsDto>(`/assets${queryString}`);
      if (data && data.items && data.items.length > 0) {
        setAssets(data.items);
        setTotalCount(data.total);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        const fallback = filterDemoAssets();
        setAssets(fallback);
        setTotalCount(fallback.length);
        setUsingSampleData(true);
      } else {
        setAssets([]);
        setTotalCount(0);
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        const fallback = filterDemoAssets();
        setAssets(fallback);
        setTotalCount(fallback.length);
        setUsingSampleData(true);
      } else {
        setAssets([]);
        setTotalCount(0);
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load assets.');
      }
    } finally {
      setLoading(false);
    }
  }, [search, typeFilter, criticalityFilter, filterDemoAssets]);

  useEffect(() => {
    if (initialCriticality !== undefined) {
      setCriticalityFilter(initialCriticality);
    }
  }, [initialCriticality]);

  useEffect(() => {
    if (initialType !== undefined) {
      setTypeFilter(initialType);
    }
  }, [initialType]);

  useEffect(() => {
    fetchAssets();
  }, [fetchAssets]);

  const handleOpenCreate = () => {
    setSelectedAsset(null);
    setIsDrawerOpen(true);
  };

  const handleOpenEdit = (asset: AssetDto) => {
    setSelectedAsset(asset);
    setIsDrawerOpen(true);
  };

  const getCriticalityBadgeClass = (criticality: AssetCriticality) => {
    switch (criticality) {
      case AssetCriticality.CRITICAL:
      case AssetCriticality.HIGH:
        return 'omni-badge-rose';
      case AssetCriticality.MEDIUM:
        return 'omni-badge-amber';
      case AssetCriticality.LOW:
      default:
        return 'omni-badge-teal';
    }
  };

  return (
    <div className="omni-fade-in w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-8 overflow-x-hidden">
      {/* Top Header */}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-3 mb-5">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Asset & Inventory</h1>
            {usingSampleData && <SampleDataBanner />}
          </div>
          <p className="text-xs sm:text-sm text-slate-500 mt-1">
            Track software, hardware, vendors, and data stores across your organization.
          </p>
        </div>
        <button
          onClick={handleOpenCreate}
          className="omni-btn-primary w-full md:w-auto justify-center shrink-0 flex items-center gap-1.5"
        >
          <Plus size={15} /> New Asset
        </button>
      </div>

      {/* Filter Strip */}
      <div className="flex flex-col md:flex-row gap-2.5 sm:gap-3 items-stretch md:items-center mb-5 bg-white p-3.5 border border-slate-200 rounded-xl shadow-sm w-full max-w-full overflow-hidden">
        {/* Search */}
        <div className="relative flex-1 w-full">
          <Search size={15} color="#8B95A1" className="absolute left-2.5 top-3" />
          <input
            className="omni-input w-full"
            placeholder="Search assets by name, owner, vendor..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ paddingLeft: 32 }}
            aria-label="Search assets"
          />
        </div>

        {/* Type Filter */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <Filter size={14} color="#5B6672" className="shrink-0 hidden md:inline" />
          <select
            className="omni-input w-full md:w-36"
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value)}
            aria-label="Filter by asset type"
          >
            <option value="">All Types</option>
            <option value={AssetType.SOFTWARE}>SOFTWARE</option>
            <option value={AssetType.HARDWARE}>HARDWARE</option>
            <option value={AssetType.VENDOR}>VENDOR</option>
            <option value={AssetType.DATA_STORE}>DATA STORE</option>
            <option value={AssetType.OTHER}>OTHER</option>
          </select>
        </div>

        {/* Criticality Filter */}
        <div className="flex items-center gap-2 w-full md:w-auto">
          <select
            className="omni-input w-full md:w-36"
            value={criticalityFilter}
            onChange={(e) => setCriticalityFilter(e.target.value)}
            aria-label="Filter by criticality"
          >
            <option value="">All Criticality</option>
            <option value={AssetCriticality.CRITICAL}>CRITICAL</option>
            <option value={AssetCriticality.HIGH}>HIGH</option>
            <option value={AssetCriticality.MEDIUM}>MEDIUM</option>
            <option value={AssetCriticality.LOW}>LOW</option>
          </select>
        </div>
      </div>

      {/* Error state */}
      {error && (
        <InlineErrorState
          title="Failed to fetch assets"
          message={error}
          onRetry={fetchAssets}
        />
      )}

      {/* Loading Skeleton / Table / Empty State */}
      {loading ? (
        <SkeletonTable rows={5} cols={6} />
      ) : assets.length === 0 && !error ? (
        <EmptyState
          icon={Boxes}
          title="No assets tracked yet"
          description={
            search || typeFilter || criticalityFilter
              ? 'No assets match your search or filter criteria. Clear filters or add a new asset.'
              : 'Add your infrastructure, software applications, data stores, and vendors to establish your GRC asset inventory.'
          }
          actionLabel="New Asset"
          onAction={handleOpenCreate}
        />
      ) : !error ? (
        <div style={{
          background: '#FFFFFF', border: '1px solid #E2E6E4', borderRadius: 10,
          overflow: 'hidden', boxShadow: '0 1px 3px rgba(0,0,0,0.02)',
        }} className="overflow-x-auto">
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left', fontSize: 13 }}>
            <thead>
              <tr style={{ background: '#F6F7F6', borderBottom: '1px solid #E2E6E4', color: '#5B6672' }}>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Asset Name</th>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Type & Env</th>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Criticality</th>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Treatment Owner</th>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Vendor</th>
                <th style={{ padding: '12px 16px', fontWeight: 600 }}>Updated</th>
                <th style={{ padding: '12px 16px', fontWeight: 600, textAlign: 'right' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((asset, index) => {
                const badgeClass = getCriticalityBadgeClass(asset.criticality);
                const isLast = index === assets.length - 1;
                const env = (asset as any).environment;
                const isManaged = (asset as any).isManaged;

                return (
                  <tr
                    key={asset.id}
                    onClick={() => handleOpenEdit(asset)}
                    tabIndex={0}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') handleOpenEdit(asset); }}
                    style={{
                      borderBottom: isLast ? 'none' : '1px solid #EDEFED',
                    }}
                    className="omni-table-row focus:outline-none group cursor-pointer"
                  >
                    <td style={{ padding: '14px 16px', fontWeight: 600, color: '#1B2430' }}>
                      <div className="flex items-center gap-2">
                        <span>{asset.name}</span>
                        {isManaged === false && (
                          <span className="text-[10px] px-1.5 py-0.2 rounded bg-amber-50 text-amber-700 border border-amber-200 font-normal">
                            Unmanaged
                          </span>
                        )}
                      </div>
                      {asset.dataResidencyRegion && (
                        <div style={{ fontSize: 11, fontWeight: 400, color: '#8B95A1', marginTop: 2 }}>
                          📍 {asset.dataResidencyRegion}
                        </div>
                      )}
                    </td>
                    <td style={{ padding: '14px 16px', color: '#5B6672' }}>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="omni-mono" style={{ fontSize: 11.5, background: '#EDEFED', padding: '3px 8px', borderRadius: 4 }}>
                          {asset.type}
                        </span>
                        {env && (
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium border border-slate-200">
                            {env}
                          </span>
                        )}
                      </div>
                    </td>
                    <td style={{ padding: '14px 16px' }}>
                      <span className={badgeClass}>
                        {asset.criticality}
                      </span>
                    </td>
                    <td style={{ padding: '14px 16px', color: '#1B2430' }}>
                      <span className="font-medium text-slate-800">{asset.owner}</span>
                    </td>
                    <td style={{ padding: '14px 16px', color: '#5B6672' }}>{asset.vendorName || '—'}</td>
                    <td style={{ padding: '14px 16px', color: '#8B95A1', fontSize: 12 }}>
                      {new Date(asset.updatedAt).toLocaleDateString()}
                    </td>
                    <td style={{ padding: '14px 16px', textAlign: 'right' }}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenEdit(asset);
                        }}
                        className="omni-btn-ghost text-xs px-2.5 py-1 inline-flex items-center gap-1 text-teal-700 hover:text-teal-800 border-teal-200 hover:border-teal-400"
                        title="Edit Asset"
                        aria-label={`Edit ${asset.name}`}
                      >
                        <Pencil size={12} /> Edit
                      </button>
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
            <span>Showing {assets.length} of {totalCount} assets</span>
            <span>Tenant scoped</span>
          </div>
        </div>
      ) : null}

      {/* Slide-over Drawer */}
      <AssetDrawer
        asset={selectedAsset}
        isOpen={isDrawerOpen}
        onClose={() => setIsDrawerOpen(false)}
        onNavigateToRisk={onNavigateToRisk}
        onSuccess={() => {
          fetchAssets();
        }}
      />
    </div>
  );
}

