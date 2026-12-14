'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  FrameworkItemDto,
  FrameworkVersionDto,
  FrameworkReferenceDto,
  FrameworkVersionDiffDto,
  MappingReviewQueueItemDto,
  MappingStatus,
} from '@omnigrc/shared';
import {
  Library,
  Search,
  Shield,
  ShieldCheck,
  Filter,
  GitCompare,
  ExternalLink,
  Clock,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  RefreshCw,
} from 'lucide-react';
import { FrameworkCoverageView } from './framework-coverage-view';
import { PageHeader } from '@/components/layout/page-header';
import { StatusBadge } from '@/components/ui/status-badge';
import { apiRequest } from '@/lib/api-client';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';

const DEMO_CLAUSES: Record<string, FrameworkReferenceDto[]> = {
  ISO27001: [
    { id: 'c-1', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.5.1', title: 'Policies for information security', description: 'Information security policy and topic-specific policies shall be defined, approved by management, published, communicated to and acknowledged by relevant personnel.', normativeText: null, sortOrder: 1, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-2', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.5.15', title: 'Access control', description: 'Rules to control physical and logical access to information and other associated assets shall be established and implemented based on business and information security requirements.', normativeText: null, sortOrder: 2, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-3', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.8.24', title: 'Use of cryptography', description: 'Rules for the effective use of cryptography, including cryptographic key management, shall be defined and implemented.', normativeText: null, sortOrder: 3, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-4', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.8.16', title: 'Monitoring activities', description: 'Networks, systems and applications shall be monitored for anomalous behavior and appropriate actions taken to evaluate potential information security incidents.', normativeText: null, sortOrder: 4, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-5', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.5.23', title: 'Information security for use of cloud services', description: 'Processes for acquisition, use, management and exit from cloud services shall be established in accordance with the organization’s information security requirements.', normativeText: null, sortOrder: 5, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-6', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.8.7', title: 'Protection against malware', description: 'Protection against malware shall be implemented and supported by appropriate user awareness.', normativeText: null, sortOrder: 6, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'c-7', frameworkVersionId: 'v-2022', parentRefId: null, type: 'CLAUSE' as any, identifier: 'A.8.12', title: 'Data leakage prevention', description: 'Data leakage prevention measures shall be applied to systems, networks and any other devices that process, store or transmit sensitive information.', normativeText: null, sortOrder: 7, createdAt: new Date() as any, updatedAt: new Date() as any },
  ],
  SOC2: [
    { id: 's-1', frameworkVersionId: 'v-2017', parentRefId: null, type: 'CRITERIA' as any, identifier: 'CC6.1', title: 'Logical Access Security', description: 'The entity implements logical access security software, infrastructure, and architectures over protected information assets to protect them from security events to meet the entity’s objectives.', normativeText: null, sortOrder: 1, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 's-2', frameworkVersionId: 'v-2017', parentRefId: null, type: 'CRITERIA' as any, identifier: 'CC6.7', title: 'Transmission & Data Protection', description: 'The entity restricts the transmission, movement, and removal of information to authorized internal and external users and processes.', normativeText: null, sortOrder: 2, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 's-3', frameworkVersionId: 'v-2017', parentRefId: null, type: 'CRITERIA' as any, identifier: 'CC7.2', title: 'System Monitoring & Anomalies', description: 'The entity monitors system components and the operation of controls for anomalies that are indicative of malicious acts, natural disasters, and errors.', normativeText: null, sortOrder: 3, createdAt: new Date() as any, updatedAt: new Date() as any },
  ],
  DPDP: [
    { id: 'd-1', frameworkVersionId: 'v-2023', parentRefId: null, type: 'SECTION' as any, identifier: 'Sec. 6', title: 'Consent & Notice Requirements', description: 'Data Principal shall be given an itemised notice containing clear information on personal data sought and specified purpose of processing.', normativeText: null, sortOrder: 1, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'd-2', frameworkVersionId: 'v-2023', parentRefId: null, type: 'SECTION' as any, identifier: 'Sec. 8', title: 'Obligations of Data Fiduciary (Security Safeguards & Breach Notification)', description: 'A Data Fiduciary shall protect personal data in its possession or under its control by taking reasonable security safeguards to prevent personal data breach.', normativeText: null, sortOrder: 2, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'd-3', frameworkVersionId: 'v-2023', parentRefId: null, type: 'SECTION' as any, identifier: 'Sec. 10', title: 'Additional Obligations of Significant Data Fiduciary', description: 'Significant Data Fiduciary shall appoint a Data Protection Officer based in India and conduct periodic Data Protection Impact Assessments (DPIA).', normativeText: null, sortOrder: 3, createdAt: new Date() as any, updatedAt: new Date() as any },
  ],
  HIPAA: [
    { id: 'h-1', frameworkVersionId: 'v-2013', parentRefId: null, type: 'SPECIFICATION' as any, identifier: '§ 164.312(a)(1)', title: 'Access Control Requirements', description: 'Implement technical policies and procedures for electronic information systems that maintain electronic protected health information to allow access only to those persons or software programs that have been granted access rights.', normativeText: null, sortOrder: 1, createdAt: new Date() as any, updatedAt: new Date() as any },
    { id: 'h-2', frameworkVersionId: 'v-2013', parentRefId: null, type: 'SPECIFICATION' as any, identifier: '§ 164.312(e)(1)', title: 'Transmission Security & Cryptography', description: 'Implement technical security measures to guard against unauthorized access to electronic protected health information that is being transmitted over an electronic communications network.', normativeText: null, sortOrder: 2, createdAt: new Date() as any, updatedAt: new Date() as any },
  ],
};

function formatVerificationStatus(verifiedAt?: string | null): { verified: boolean; label: string } {
  if (!verifiedAt) {
    return { verified: false, label: 'Not yet verified' };
  }
  const parsed = new Date(verifiedAt);
  if (Number.isNaN(parsed.getTime())) {
    return { verified: false, label: 'Not yet verified' };
  }
  const diffDays = Math.max(0, Math.floor((Date.now() - parsed.getTime()) / (1000 * 60 * 60 * 24)));
  return {
    verified: true,
    label: diffDays === 0 ? 'Verified 0 days ago' : diffDays === 1 ? 'Verified 1 day ago' : `Verified ${diffDays} days ago`,
  };
}

interface FrameworkLibraryViewProps {
  initialTab?: string;
  initialFrameworkCode?: string;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function FrameworkLibraryView({
  initialTab,
  initialFrameworkCode,
  onNavigateToView,
}: FrameworkLibraryViewProps = {}) {
  const [activeTab, setActiveTab] = useState<'catalog' | 'coverage' | 'review-queue'>(
    initialTab === 'coverage' || initialTab === 'review-queue' ? initialTab : 'catalog',
  );
  const [frameworks, setFrameworks] = useState<FrameworkItemDto[]>([]);
  const [selectedFramework, setSelectedFramework] = useState<FrameworkItemDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  // Versioning state
  const [versions, setVersions] = useState<FrameworkVersionDto[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState<string>('');
  const [loadingVersions, setLoadingVersions] = useState(false);

  // Diff panel state
  const [diffBaseVersionId, setDiffBaseVersionId] = useState<string>('');
  const [diffTargetVersionId, setDiffTargetVersionId] = useState<string>('');
  const [diffResult, setDiffResult] = useState<FrameworkVersionDiffDto | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [diffError, setDiffError] = useState<string | null>(null);

  // Clauses/References state for active version
  const [clauses, setClauses] = useState<FrameworkReferenceDto[]>([]);
  const [loadingClauses, setLoadingClauses] = useState(false);
  const [clausesError, setClausesError] = useState<string | null>(null);

  // Filters & Search
  const [searchClause, setSearchClause] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [includeWithdrawn, setIncludeWithdrawn] = useState(false);

  // Mapping Review Queue state
  const [reviewQueue, setReviewQueue] = useState<MappingReviewQueueItemDto[]>([]);
  const [reviewLoading, setReviewLoading] = useState(false);
  const [reviewError, setReviewError] = useState<string | null>(null);
  const [reviewStatusFilter, setReviewStatusFilter] = useState<string>('NEEDS_REVIEW');
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [remapTargetId, setRemapTargetId] = useState<Record<string, string>>({});
  const [remapCandidates, setRemapCandidates] = useState<Record<string, FrameworkReferenceDto[]>>({});
  const [reviewNote, setReviewNote] = useState<Record<string, string>>({});

  const fetchReviewQueue = useCallback(async (statusFilterVal?: string) => {
    setReviewLoading(true);
    setReviewError(null);
    try {
      const qs = statusFilterVal ? `?status=${encodeURIComponent(statusFilterVal)}` : '';
      const data = await apiRequest<MappingReviewQueueItemDto[]>(`/frameworks/mappings/review-queue${qs}`);
      setReviewQueue(Array.isArray(data) ? data : []);
    } catch (err: any) {
      setReviewError(err?.message || 'Unable to load mapping review queue.');
      setReviewQueue([]);
    } finally {
      setReviewLoading(false);
    }
  }, []);

  const loadRemapOptions = async (item: MappingReviewQueueItemDto) => {
    if (!item.frameworkCode || !item.activeVersionId) return;
    const cacheKey = `${item.frameworkCode}:${item.activeVersionId}`;
    if (remapCandidates[cacheKey]) return;
    try {
      const refs = await apiRequest<FrameworkReferenceDto[]>(
        `/frameworks/${item.frameworkCode}/versions/${item.activeVersionId}/clauses`,
      );
      if (Array.isArray(refs)) {
        setRemapCandidates((prev) => ({ ...prev, [cacheKey]: refs }));
      }
    } catch {
      // Non-blocking: operator can still enter a reference ID or confirm/reject
    }
  };

  const handleResolveReview = async (
    mappingId: string,
    action: 'CONFIRM' | 'REMAP' | 'REJECT',
  ) => {
    setResolvingId(mappingId);
    setReviewError(null);
    try {
      const targetId = remapTargetId[mappingId]?.trim();
      if (action === 'REMAP' && !targetId) {
        setReviewError('Please choose or enter a target framework reference before re-mapping.');
        setResolvingId(null);
        return;
      }
      await apiRequest(`/frameworks/mappings/review-queue/${mappingId}/resolve`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          newFrameworkReferenceId: action === 'REMAP' ? targetId : undefined,
          note: reviewNote[mappingId]?.trim() || undefined,
        }),
      });
      await fetchReviewQueue(reviewStatusFilter);
    } catch (err: any) {
      setReviewError(err?.message || 'Failed to resolve mapping review.');
    } finally {
      setResolvingId(null);
    }
  };

  const fetchFrameworks = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiRequest<FrameworkItemDto[]>('/frameworks');
      if (list && list.length > 0) {
        setFrameworks(list);
        setUsingSampleData(false);
        if (!selectedFramework) {
          const preferred = initialFrameworkCode
            ? list.find((f) => f.code === initialFrameworkCode || f.id === initialFrameworkCode)
            : undefined;
          handleSelectFramework(preferred || list[0]);
        }
      } else {
        setFrameworks([]);
        setUsingSampleData(false);
      }
    } catch (err: any) {
      setFrameworks([]);
      setUsingSampleData(false);
      setError(err?.message || 'Unable to load frameworks.');
    } finally {
      setLoading(false);
    }
  };

  const loadVersionClauses = async (frameworkIdOrCode: string, versionId: string, showWithdrawn = includeWithdrawn) => {
    setLoadingClauses(true);
    setClausesError(null);
    try {
      const data = await apiRequest<FrameworkReferenceDto[]>(
        `/frameworks/${frameworkIdOrCode}/versions/${versionId}/clauses?includeWithdrawn=${showWithdrawn ? 'true' : 'false'}`,
      );
      if (data && data.length > 0) {
        setClauses(data);
      } else if (isStaticFallbackAllowed()) {
        const fallback = DEMO_CLAUSES[frameworkIdOrCode] || DEMO_CLAUSES.ISO27001;
        setClauses(fallback);
        setUsingSampleData(true);
      } else {
        setClauses([]);
      }
    } catch {
      if (isStaticFallbackAllowed()) {
        const fallback = DEMO_CLAUSES[frameworkIdOrCode] || DEMO_CLAUSES.ISO27001;
        setClauses(fallback);
        setUsingSampleData(true);
      } else {
        setClauses([]);
      }
    } finally {
      setLoadingClauses(false);
    }
  };

  const applyVersionFallback = (fw: FrameworkItemDto) => {
    if (!isStaticFallbackAllowed()) {
      setVersions([]);
      setClauses([]);
      return;
    }
    const defaultVersions: FrameworkVersionDto[] = [
      {
        id: 'v-active',
        frameworkId: fw.id,
        version: fw.version || '2022',
        name: `${fw.code} Active Standard`,
        status: 'ACTIVE' as any,
        sourceUrl: null,
        retrievedAt: null,
        verifiedById: null,
        verifiedAt: null,
        checksum: null,
        supersedesVersionId: null,
        effectiveDate: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ];
    setVersions(defaultVersions);
    setSelectedVersionId(defaultVersions[0].id);
    setDiffBaseVersionId(defaultVersions[0].id);
    setDiffTargetVersionId(defaultVersions[0].id);
    setClauses(DEMO_CLAUSES[fw.code] || DEMO_CLAUSES.ISO27001);
    setUsingSampleData(true);
  };

  const handleSelectFramework = async (fw: FrameworkItemDto) => {
    setSelectedFramework(fw);
    setSelectedVersionId('');
    setClauses([]);
    setDiffResult(null);
    setDiffError(null);
    setSearchClause('');
    setTypeFilter('');
    setLoadingVersions(true);

    try {
      const versionList = await apiRequest<FrameworkVersionDto[]>(`/frameworks/${fw.code || fw.id}/versions`);
      if (versionList && versionList.length > 0) {
        setVersions(versionList);
        const activeVer = versionList.find((v) => v.status === 'ACTIVE') || versionList[0];
        const previousVer =
          versionList.find((v) => v.id === activeVer.supersedesVersionId) ||
          versionList.find((v) => v.id !== activeVer.id) ||
          activeVer;
        setSelectedVersionId(activeVer.id);
        setDiffBaseVersionId(previousVer.id);
        setDiffTargetVersionId(activeVer.id);
        loadVersionClauses(fw.code || fw.id, activeVer.id);
      } else {
        applyVersionFallback(fw);
      }
    } catch {
      applyVersionFallback(fw);
    } finally {
      setLoadingVersions(false);
    }
  };

  const handleVersionChange = (newVersionId: string) => {
    setSelectedVersionId(newVersionId);
    setSearchClause('');
    if (selectedFramework && newVersionId) {
      loadVersionClauses(selectedFramework.code || selectedFramework.id, newVersionId);
    }
  };

  const handleCompareVersions = async () => {
    if (!selectedFramework || !diffBaseVersionId || !diffTargetVersionId) return;
    setDiffLoading(true);
    setDiffError(null);
    try {
      const diff = await apiRequest<FrameworkVersionDiffDto>(
        `/frameworks/${selectedFramework.code || selectedFramework.id}/versions/${diffBaseVersionId}/diff/${diffTargetVersionId}`,
      );
      setDiffResult(diff);
    } catch (err: any) {
      setDiffError(err?.message || 'Unable to compute version diff.');
      setDiffResult(null);
    } finally {
      setDiffLoading(false);
    }
  };

  useEffect(() => {
    fetchFrameworks();
    fetchReviewQueue('NEEDS_REVIEW');
  }, []);

  useEffect(() => {
    if (activeTab === 'review-queue') {
      fetchReviewQueue(reviewStatusFilter);
    }
  }, [activeTab, reviewStatusFilter, fetchReviewQueue]);

  // Distinct types available in current clauses
  const availableTypes = Array.from(new Set(clauses.map((c) => c.type).filter(Boolean)));

  const filteredClauses = clauses.filter((c) => {
    const q = searchClause.toLowerCase();
    const matchesSearch =
      (c.identifier || '').toLowerCase().includes(q) ||
      (c.title || '').toLowerCase().includes(q) ||
      (c.description ? c.description.toLowerCase().includes(q) : false);
    const matchesType = !typeFilter || c.type === typeFilter;
    return matchesSearch && matchesType;
  });

  const activeVersion = versions.find((v) => v.id === selectedVersionId);
  const verification = formatVerificationStatus(activeVersion?.verifiedAt);
  const supersededVersion = activeVersion?.supersedesVersionId
    ? versions.find((v) => v.id === activeVersion.supersedesVersionId)
    : undefined;
  const pendingReviewCount = reviewQueue.filter((item) => item.status === MappingStatus.NEEDS_REVIEW).length;

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 omni-fade-in space-y-6">
      {/* Standardized Page Header */}
      <PageHeader
        title="Compliance Frameworks"
        description="Authoritative regulatory baselines, versioned clause hierarchies, source provenance, and change impact review."
        icon={Library}
        currentView="frameworks"
      />

      {usingSampleData && (
        <div className="flex items-center gap-2">
          <SampleDataBanner />
        </div>
      )}

      {/* Tab Navigation */}
      <div className="flex border-b border-slate-200 gap-4 sm:gap-6 overflow-x-auto omni-scroll no-scrollbar">
        <button
          type="button"
          onClick={() => setActiveTab('catalog')}
          className={`pb-3 text-sm font-bold border-b-2 transition flex items-center gap-2 ${activeTab === 'catalog'
            ? 'border-teal-700 text-teal-800'
            : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
        >
          <Library className="w-4 h-4" /> Framework Catalog & Clauses
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('coverage')}
          className={`pb-3 text-sm font-bold border-b-2 transition flex items-center gap-2 ${activeTab === 'coverage'
            ? 'border-teal-700 text-teal-800'
            : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
        >
          <ShieldCheck className="w-4 h-4" /> Coverage & Gap Analysis
        </button>
        <button
          type="button"
          onClick={() => setActiveTab('review-queue')}
          className={`pb-3 text-sm font-bold border-b-2 transition flex items-center gap-2 ${activeTab === 'review-queue'
            ? 'border-teal-700 text-teal-800'
            : 'border-transparent text-slate-500 hover:text-slate-800'
            }`}
        >
          <AlertTriangle className="w-4 h-4" /> Mapping Review Queue
          {pendingReviewCount > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded-full bg-amber-100 text-amber-800 border border-amber-200">
              {pendingReviewCount}
            </span>
          )}
        </button>
      </div>

      {activeTab === 'coverage' ? (
        <FrameworkCoverageView
          initialFrameworkId={initialFrameworkCode || selectedFramework?.id}
          onNavigateToView={onNavigateToView}
        />
      ) : activeTab === 'review-queue' ? (
        <div className="space-y-4">
          <div className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">Control Mapping Re-Review Queue</h2>
              <p className="text-xs text-slate-600 mt-0.5">
                Mappings automatically flagged as NEEDS_REVIEW when a framework update modifies or removes referenced clauses. Confirm, re-map to the active version, or reject.
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <select
                value={reviewStatusFilter}
                onChange={(e) => setReviewStatusFilter(e.target.value)}
                className="text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5"
                aria-label="Filter review queue by status"
              >
                <option value="NEEDS_REVIEW">Needs Review</option>
                <option value="APPROVED">Approved</option>
                <option value="OVERRIDDEN">Overridden</option>
                <option value="REJECTED">Rejected</option>
              </select>
              <button
                type="button"
                onClick={() => fetchReviewQueue(reviewStatusFilter)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700"
              >
                <RefreshCw className="w-3.5 h-3.5" /> Refresh
              </button>
            </div>
          </div>

          {reviewError && (
            <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs font-medium">
              {reviewError}
            </div>
          )}

          {reviewLoading ? (
            <div className="py-12 text-center text-slate-500 text-sm font-medium">Loading mapping review queue...</div>
          ) : reviewQueue.length === 0 ? (
            <div className="p-10 text-center rounded-2xl bg-white border border-slate-200 text-slate-500 text-sm font-medium">
              No control mappings currently match filter "{reviewStatusFilter || 'ALL'}".
            </div>
          ) : (
            <div className="space-y-3">
              {reviewQueue.map((item) => {
                const candidateKey = `${item.frameworkCode}:${item.activeVersionId}`;
                const candidates = remapCandidates[candidateKey] || [];
                return (
                  <div
                    key={item.id}
                    className="p-4 rounded-xl bg-white border border-slate-200 shadow-sm space-y-3"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-slate-100 text-slate-800 border border-slate-200">
                            {item.frameworkCode || 'FRAMEWORK'} {item.frameworkVersion ? `v${item.frameworkVersion}` : ''}
                          </span>
                          <span className="font-mono text-xs font-bold px-2 py-0.5 rounded bg-teal-50 text-teal-900 border border-teal-200">
                            {item.referenceIdentifier || 'Ref'}
                          </span>
                          <StatusBadge
                            label={item.status}
                            variant={item.status === MappingStatus.NEEDS_REVIEW ? 'amber' : item.status === MappingStatus.REJECTED ? 'rose' : 'teal'}
                            size="sm"
                          />
                        </div>
                        <div className="text-sm font-bold text-slate-900">
                          Control: {item.controlName}
                          {item.referenceTitle ? ` — ${item.referenceTitle}` : ''}
                        </div>
                        {item.reviewReason && (
                          <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                            {item.reviewReason}
                          </div>
                        )}
                      </div>
                      {item.reviewFlaggedAt && (
                        <div className="text-[11px] text-slate-500 shrink-0 font-mono flex flex-col items-end gap-1">
                          <span>Flagged {new Date(item.reviewFlaggedAt).toLocaleDateString()}</span>
                          {onNavigateToView && (item.controlId || item.controlName) && (
                            <button
                              type="button"
                              onClick={() => onNavigateToView('controls', { controlId: item.controlId })}
                              className="font-sans text-[11px] font-semibold text-teal-700 hover:underline"
                            >
                              Open Control Mapping →
                            </button>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-12 gap-2 pt-2 border-t border-slate-100 items-center">
                      <div className="md:col-span-4">
                        <input
                          type="text"
                          placeholder="Reviewer note (optional)..."
                          value={reviewNote[item.id] || ''}
                          onChange={(e) => setReviewNote((prev) => ({ ...prev, [item.id]: e.target.value }))}
                          className="w-full text-xs px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-800"
                        />
                      </div>

                      <div className="md:col-span-4 flex items-center gap-1.5">
                        {candidates.length > 0 ? (
                          <select
                            value={remapTargetId[item.id] || ''}
                            onChange={(e) => setRemapTargetId((prev) => ({ ...prev, [item.id]: e.target.value }))}
                            className="w-full text-xs px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-800"
                          >
                            <option value="">Select target ref in {item.activeVersion ? `v${item.activeVersion}` : 'active version'}...</option>
                            {candidates.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.identifier} — {c.title}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <div className="flex items-center gap-1.5 w-full">
                            <input
                              type="text"
                              placeholder="Target Reference ID for Re-map..."
                              value={remapTargetId[item.id] || ''}
                              onChange={(e) => setRemapTargetId((prev) => ({ ...prev, [item.id]: e.target.value }))}
                              onFocus={() => loadRemapOptions(item)}
                              className="w-full text-xs px-2.5 py-1.5 border border-slate-300 rounded-lg bg-white text-slate-800"
                            />
                            {item.activeVersionId && (
                              <button
                                type="button"
                                onClick={() => loadRemapOptions(item)}
                                className="px-2 py-1.5 text-[11px] font-semibold border border-slate-300 rounded-lg bg-slate-50 hover:bg-slate-100 text-slate-700 shrink-0"
                              >
                                Load
                              </button>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="md:col-span-4 flex flex-wrap justify-end gap-1.5">
                        <button
                          type="button"
                          disabled={resolvingId === item.id}
                          onClick={() => handleResolveReview(item.id, 'CONFIRM')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white disabled:opacity-50"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" /> Confirm
                        </button>
                        <button
                          type="button"
                          disabled={resolvingId === item.id}
                          onClick={() => handleResolveReview(item.id, 'REMAP')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-900 text-white disabled:opacity-50"
                        >
                          <GitCompare className="w-3.5 h-3.5" /> Re-map
                        </button>
                        <button
                          type="button"
                          disabled={resolvingId === item.id}
                          onClick={() => handleResolveReview(item.id, 'REJECT')}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-semibold rounded-lg bg-red-600 hover:bg-red-700 text-white disabled:opacity-50"
                        >
                          <XCircle className="w-3.5 h-3.5" /> Reject
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : loading ? (
        <div className="py-16 text-center text-slate-500 font-medium">Loading framework catalog...</div>
      ) : error ? (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 text-sm font-medium">{error}</div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
          {/* Framework List Sidebar */}
          <div className="lg:col-span-4 space-y-3">
            <div className="flex items-center justify-between px-1">
              <h3 className="text-xs font-bold text-slate-600 uppercase tracking-wider">Entitled Frameworks</h3>
              <span className="text-[11px] font-semibold text-slate-400">{frameworks.length} available</span>
            </div>

            <div className="space-y-2">
              {frameworks.map((fw) => {
                const isSelected = selectedFramework?.id === fw.id || selectedFramework?.code === fw.code;
                return (
                  <button
                    key={fw.id}
                    type="button"
                    onClick={() => handleSelectFramework(fw)}
                    className={`w-full text-left p-4 rounded-xl border transition shadow-sm cursor-pointer ${isSelected
                      ? 'bg-white border-2 border-teal-700 text-slate-900 shadow-md ring-2 ring-teal-600/10'
                      : 'bg-white border-slate-200 text-slate-800 hover:bg-slate-50'
                      }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="font-bold text-base flex items-center gap-2 text-slate-900 min-w-0">
                        <Shield className={`w-4 h-4 shrink-0 ${isSelected ? 'text-teal-700' : 'text-slate-400'}`} />
                        <span className="truncate">{fw.code}</span>
                      </div>
                      {!usingSampleData && typeof fw.clausesCount === 'number' && fw.clausesCount > 0 ? (
                        <span className="text-xs font-semibold px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-800 border border-slate-200 shrink-0 font-mono">
                          {fw.clausesCount} items
                        </span>
                      ) : usingSampleData ? (
                        <SampleDataBanner />
                      ) : null}
                    </div>
                    <div className="text-xs text-slate-600 font-medium mt-1 line-clamp-1">{fw.name}</div>
                    {(fw.version || fw.code === 'NIST_AI_RMF') && (
                      <div className="text-[10px] text-teal-800 font-mono mt-1 font-semibold">
                        {fw.code === 'NIST_AI_RMF' ? 'AI RMF 1.0 (dataset 1.1.0)' : `Version ${fw.version} · Active`}
                      </div>
                    )}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Clause Details Viewer */}
          <div className="lg:col-span-8 space-y-4">
            {selectedFramework ? (
              <div className="p-6 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-5">
                {/* Framework & Version Header */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-200 pb-4">
                  <div>
                    <div className="flex items-center gap-2">
                      <StatusBadge
                        label={selectedFramework.isSystem ? 'Authoritative Standard' : 'Custom Framework'}
                        variant={selectedFramework.isSystem ? 'teal' : 'purple'}
                        size="sm"
                      />
                      {activeVersion?.status && (
                        <StatusBadge
                          label={activeVersion.status}
                          variant={activeVersion.status === 'ACTIVE' ? 'teal' : 'amber'}
                          size="sm"
                          dot
                        />
                      )}
                    </div>
                    <h2 className="text-xl font-bold text-slate-900 mt-1">
                      {selectedFramework.code} — {selectedFramework.name}
                    </h2>
                  </div>

                  {/* Version Selector Dropdown */}
                  {versions.length > 0 && (
                    <div className="flex items-center gap-2 shrink-0">
                      <label htmlFor="framework-version-select" className="text-xs font-semibold text-slate-500 whitespace-nowrap">
                        Version:
                      </label>
                      <select
                        id="framework-version-select"
                        value={selectedVersionId}
                        onChange={(e) => handleVersionChange(e.target.value)}
                        disabled={loadingVersions}
                        className="text-xs font-bold text-slate-800 bg-slate-50 border border-slate-300 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-2 focus:ring-teal-600"
                      >
                        {versions.map((v) => (
                          <option key={v.id} value={v.id}>
                            v{v.version} ({v.name || v.version}) — {v.status}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0 select-none">
                    <input
                      type="checkbox"
                      checked={includeWithdrawn}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setIncludeWithdrawn(next);
                        if (selectedFramework && selectedVersionId) {
                          loadVersionClauses(selectedFramework.id, selectedVersionId, next);
                        }
                      }}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                    Include withdrawn
                  </label>
                </div>

                {/* Source and freshness panel */}
                {activeVersion && (
                  <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-800 uppercase tracking-wider">
                        <Clock className="w-3.5 h-3.5 text-teal-700" />
                        Source & Freshness
                      </div>
                      <StatusBadge
                        label={verification.label}
                        variant={verification.verified ? 'teal' : 'amber'}
                        size="sm"
                      />
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
                      <div>
                        <span className="text-slate-500 block text-[11px]">Authoritative Source URL</span>
                        {activeVersion.sourceUrl ? (
                          <a
                            href={activeVersion.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 font-medium text-teal-800 hover:underline break-all"
                          >
                            {activeVersion.sourceUrl}
                            <ExternalLink className="w-3 h-3 shrink-0" />
                          </a>
                        ) : (
                          <span className="font-medium text-slate-500">Not set</span>
                        )}
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">Retrieved / Effective</span>
                        <span className="font-medium text-slate-800">
                          {activeVersion.retrievedAt
                            ? `Retrieved ${new Date(activeVersion.retrievedAt).toLocaleDateString()}`
                            : 'Retrieved: Not set'}
                          {activeVersion.effectiveDate
                            ? ` · Effective ${new Date(activeVersion.effectiveDate).toLocaleDateString()}`
                            : ''}
                        </span>
                      </div>
                      <div>
                        <span className="text-slate-500 block text-[11px]">Checksum / Supersedes</span>
                        <span className="font-mono text-[11px] text-slate-700">
                          {activeVersion.checksum ? `${activeVersion.checksum.slice(0, 14)}…` : 'Checksum: Not set'}
                          {supersededVersion ? ` · Supersedes v${supersededVersion.version}` : ''}
                        </span>
                      </div>
                    </div>
                  </div>
                )}

                {/* Version Diff Panel */}
                {versions.length >= 2 && (
                  <div className="p-3.5 rounded-xl bg-white border border-slate-200 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div className="flex items-center gap-2 text-xs font-bold text-slate-800 uppercase tracking-wider">
                        <GitCompare className="w-3.5 h-3.5 text-teal-700" />
                        Compare Versions
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <select
                          value={diffBaseVersionId}
                          onChange={(e) => setDiffBaseVersionId(e.target.value)}
                          className="text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-300 rounded-lg px-2 py-1"
                          aria-label="Base version"
                        >
                          {versions.map((v) => (
                            <option key={v.id} value={v.id}>
                              From v{v.version}
                            </option>
                          ))}
                        </select>
                        <span className="text-xs text-slate-400 font-bold">→</span>
                        <select
                          value={diffTargetVersionId}
                          onChange={(e) => setDiffTargetVersionId(e.target.value)}
                          className="text-xs font-semibold text-slate-700 bg-slate-50 border border-slate-300 rounded-lg px-2 py-1"
                          aria-label="Target version"
                        >
                          {versions.map((v) => (
                            <option key={v.id} value={v.id}>
                              To v{v.version}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          onClick={handleCompareVersions}
                          disabled={diffLoading || !diffBaseVersionId || !diffTargetVersionId}
                          className="px-3 py-1 text-xs font-semibold rounded-lg bg-slate-800 hover:bg-slate-900 text-white disabled:opacity-50"
                        >
                          {diffLoading ? 'Comparing...' : 'Diff'}
                        </button>
                      </div>
                    </div>

                    {diffError && (
                      <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-2.5 py-1.5">
                        {diffError}
                      </div>
                    )}

                    {diffResult && (
                      <div className="space-y-3 pt-2 border-t border-slate-100">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                          <div className="p-2 rounded-lg bg-emerald-50 border border-emerald-200">
                            <div className="text-[11px] font-semibold text-emerald-700">Added</div>
                            <div className="text-base font-bold text-emerald-900">{diffResult.counts.added}</div>
                          </div>
                          <div className="p-2 rounded-lg bg-rose-50 border border-rose-200">
                            <div className="text-[11px] font-semibold text-rose-700">Removed</div>
                            <div className="text-base font-bold text-rose-900">{diffResult.counts.removed}</div>
                          </div>
                          <div className="p-2 rounded-lg bg-amber-50 border border-amber-200">
                            <div className="text-[11px] font-semibold text-amber-700">Changed</div>
                            <div className="text-base font-bold text-amber-900">{diffResult.counts.changed}</div>
                          </div>
                          <div className="p-2 rounded-lg bg-slate-50 border border-slate-200">
                            <div className="text-[11px] font-semibold text-slate-600">Unchanged</div>
                            <div className="text-base font-bold text-slate-900">{diffResult.counts.unchanged}</div>
                          </div>
                        </div>

                        {diffResult.added.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] font-bold text-emerald-800 uppercase">Added References</div>
                            <div className="space-y-1 max-h-32 overflow-y-auto omni-scroll">
                              {diffResult.added.map((item) => (
                                <div key={`add-${item.identifier}`} className="text-xs px-2.5 py-1 rounded bg-emerald-50/70 border border-emerald-200 flex items-center justify-between gap-2">
                                  <span><strong className="font-mono">{item.identifier}</strong> — {item.title}</span>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {diffResult.changed.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] font-bold text-amber-800 uppercase">Changed References</div>
                            <div className="space-y-1 max-h-32 overflow-y-auto omni-scroll">
                              {diffResult.changed.map((item) => (
                                <div key={`chg-${item.identifier}`} className="text-xs px-2.5 py-1 rounded bg-amber-50/70 border border-amber-200">
                                  <strong className="font-mono">{item.identifier}</strong> — {item.title}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {diffResult.removed.length > 0 && (
                          <div className="space-y-1">
                            <div className="text-[11px] font-bold text-rose-800 uppercase">Removed References</div>
                            <div className="space-y-1 max-h-32 overflow-y-auto omni-scroll">
                              {diffResult.removed.map((item) => (
                                <div key={`rem-${item.identifier}`} className="text-xs px-2.5 py-1 rounded bg-rose-50/70 border border-rose-200">
                                  <strong className="font-mono">{item.identifier}</strong> — {item.title}
                                </div>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {/* Search & Filter Bar */}
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2.5">
                  <div className="relative flex-1">
                    <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                    <input
                      type="text"
                      placeholder="Search clause identifier, title, or requirements..."
                      value={searchClause}
                      onChange={(e) => setSearchClause(e.target.value)}
                      className="w-full pl-9 pr-4 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600 transition"
                    />
                  </div>

                  {availableTypes.length > 1 && (
                    <div className="flex items-center gap-1.5 shrink-0">
                      <Filter size={14} className="text-slate-400" />
                      <select
                        value={typeFilter}
                        onChange={(e) => setTypeFilter(e.target.value)}
                        className="text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg px-2.5 py-2 focus:outline-none focus:ring-1 focus:ring-teal-600"
                      >
                        <option value="">All Types ({clauses.length})</option>
                        {availableTypes.map((t) => (
                          <option key={t} value={t}>
                            {t}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}

                  <label className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 cursor-pointer shrink-0 select-none">
                    <input
                      type="checkbox"
                      checked={includeWithdrawn}
                      onChange={(e) => {
                        const next = e.target.checked;
                        setIncludeWithdrawn(next);
                        if (selectedFramework && selectedVersionId) {
                          loadVersionClauses(selectedFramework.id, selectedVersionId, next);
                        }
                      }}
                      className="rounded border-slate-300 text-teal-700 focus:ring-teal-600"
                    />
                    Include withdrawn
                  </label>
                </div>

                {/* Clauses List */}
                {loadingClauses ? (
                  <div className="py-12 text-center text-slate-500 text-xs font-medium">Loading version clauses...</div>
                ) : clausesError ? (
                  <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs">{clausesError}</div>
                ) : (
                  <div className="space-y-2.5 max-h-[540px] overflow-y-auto pr-1 omni-scroll">
                    {filteredClauses.length > 0 ? (
                      filteredClauses.map((clause) => (
                        <div
                          key={clause.id}
                          className="p-3.5 rounded-lg bg-slate-50/80 border border-slate-200 hover:border-slate-300 hover:bg-white transition"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-mono text-xs font-bold text-teal-900 bg-teal-100/80 px-2 py-0.5 rounded border border-teal-200 shrink-0">
                              {clause.identifier}
                            </span>
                            {clause.type && (
                              <span className="text-[10px] font-mono uppercase tracking-wider text-slate-500 bg-white px-1.5 py-0.5 rounded border border-slate-200">
                                {clause.type}
                              </span>
                            )}
                          </div>
                          <div className="font-semibold text-sm text-slate-900 mt-1.5">{clause.title}</div>
                          {clause.description && clause.description !== clause.title && (
                            <p className="text-xs text-slate-600 mt-1 line-clamp-2 leading-relaxed">
                              {clause.description}
                            </p>
                          )}
                        </div>
                      ))
                    ) : (
                      <div className="py-12 text-center text-slate-500 text-xs font-medium">
                        No clauses found matching your filter criteria.
                      </div>
                    )}
                  </div>
                )}
              </div>
            ) : (
              <div className="p-12 text-center rounded-2xl bg-white border border-slate-200 shadow-sm text-slate-500 font-medium">
                Select a framework from the catalog to inspect clauses.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
