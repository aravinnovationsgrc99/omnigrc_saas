'use client';

import React, { useEffect, useState, useCallback } from 'react';
import {
  Database,
  Plus,
  Upload,
  Download,
  RefreshCw,
  ShieldAlert,
  CalendarClock,
  CheckCircle2,
  XCircle,
  AlertTriangle,
  FileCheck2,
  Globe2,
  Info,
  X,
  Trash2,
  GitBranch,
  Layers,
  Sparkles,
} from 'lucide-react';
import { useAuth } from '@/context/auth-context';
import { useToast } from '@/context/toast-context';
import { apiRequest, getApiBaseUrl, getStoredTokens } from '@/lib/api-client';
import { Role } from '@omnigrc/shared';

interface DataInventoryViewProps {
  initialTab?: string;
  initialCategory?: string;
  initialSensitivity?: string;
  initialAssetId?: string;
  initialFilter?: string;
  initialPurposeCode?: string;
  initialSubjectRef?: string;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

const CATEGORIES = ['IDENTITY', 'CONTACT', 'HEALTH', 'FINANCIAL', 'BIOMETRIC', 'CHILDREN', 'OTHER'] as const;
const SENSITIVITIES = ['PUBLIC', 'INTERNAL', 'CONFIDENTIAL', 'RESTRICTED'] as const;
const SOURCES = ['MANUAL', 'IMPORT', 'TOOL'] as const;
const TRIGGERS = ['COLLECTION', 'LAST_ACTIVITY', 'CONSENT_END', 'CONTRACT_END'] as const;
const ACTIONS = ['REVIEW', 'ARCHIVE', 'DELETE', 'ANONYMISE'] as const;

const SENSITIVITY_STYLES: Record<string, string> = {
  PUBLIC: 'bg-slate-100 text-slate-700 border-slate-200',
  INTERNAL: 'bg-blue-50 text-blue-700 border-blue-200',
  CONFIDENTIAL: 'bg-amber-50 text-amber-800 border-amber-200',
  RESTRICTED: 'bg-rose-50 text-rose-800 border-rose-200',
};

const CATEGORY_STYLES: Record<string, string> = {
  CHILDREN: 'bg-purple-50 text-purple-800 border-purple-200',
  HEALTH: 'bg-rose-50 text-rose-800 border-rose-200',
  BIOMETRIC: 'bg-orange-50 text-orange-800 border-orange-200',
  FINANCIAL: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  IDENTITY: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  CONTACT: 'bg-sky-50 text-sky-800 border-sky-200',
  OTHER: 'bg-slate-100 text-slate-700 border-slate-200',
};

const SAMPLE_CSV = `name,category,sensitivity,assetName,ownerEmail,purposeCodes,legalBasisNote,retentionScheduleName,retentionReferenceDate,crossBorder,crossBorderRegions,processorVendorNames,source,description
Discovered Payment Card Vault Token,FINANCIAL,RESTRICTED,,privacy@meridian.com,BILLING_PAYMENTS,Contractual payment settlement token,7-Year Financial Statutory Audit,2024-01-01,false,,TOOL,Discovered tokenised settlement record (no card numbers)
Child Immunization Registry Entry,CHILDREN,RESTRICTED,,privacy@meridian.com,CARE_COMMUNICATIONS,DPDP Sec. 9 verifiable guardian consent,Clinical 10-Year Paediatric Care,2024-06-01,false,,IMPORT,Paediatric immunisation record metadata`;

export function DataInventoryView({
  initialTab,
  initialCategory,
  initialSensitivity,
  initialAssetId,
  initialFilter,
  initialPurposeCode,
  initialSubjectRef,
  onNavigateToView,
}: DataInventoryViewProps) {
  const { user, hasCapability } = useAuth();
  const { addToast } = useToast();
  const isReadOnly = user?.role === Role.EXTERNAL_AUDITOR;

  const [tab, setTab] = useState<'elements' | 'schedules' | 'reviews' | 'reuse' | 'findings' | 'systems' | 'subject-map' | 'dpia' | 'sdf'>(
    (['elements', 'schedules', 'reviews', 'reuse', 'findings', 'systems', 'subject-map', 'dpia', 'sdf'].includes(initialTab || '')
      ? initialTab
      : 'elements') as any,
  );
  const [findings, setFindings] = useState<any[]>([]);
  const [findingsSummary, setFindingsSummary] = useState<any>(null);
  const [registeredSystems, setRegisteredSystems] = useState<any[]>([]);
  const [newSysName, setNewSysName] = useState('');
  const [newSysOwner, setNewSysOwner] = useState('');
  const [newSysType, setNewSysType] = useState('APPLICATION');
  const [newSysEnv, setNewSysEnv] = useState('PRODUCTION');
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState<any>(null);
  const [elements, setElements] = useState<any[]>([]);
  const [schedules, setSchedules] = useState<any[]>([]);
  const [reviews, setReviews] = useState<any[]>([]);
  const [reuseRequests, setReuseRequests] = useState<any[]>([]);

  // Filters
  const [search, setSearch] = useState('');
  const [filterCategory, setFilterCategory] = useState(initialCategory || '');
  const [filterSensitivity, setFilterSensitivity] = useState(initialSensitivity || '');
  const [filterAssetId, setFilterAssetId] = useState(initialAssetId || '');
  const [filterGap, setFilterGap] = useState(initialFilter || '');
  const [filterPurposeCode, setFilterPurposeCode] = useState(initialPurposeCode || '');
  const [filterSource, setFilterSource] = useState('');

  // Drawer & Modals
  const [selectedElement, setSelectedElement] = useState<any | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [showImportModal, setShowImportModal] = useState(false);
  const [showScheduleModal, setShowScheduleModal] = useState(false);
  const [completeReviewTarget, setCompleteReviewTarget] = useState<any | null>(null);

  // Create Element form
  const [newName, setNewName] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newCategory, setNewCategory] = useState<string>('IDENTITY');
  const [newSensitivity, setNewSensitivity] = useState<string>('CONFIDENTIAL');
  const [newAssetId, setNewAssetId] = useState('');
  const [newOwnerUserId, setNewOwnerUserId] = useState('');
  const [newPurposeCodesText, setNewPurposeCodesText] = useState('');
  const [newLegalBasisNote, setNewLegalBasisNote] = useState('');
  const [newScheduleId, setNewScheduleId] = useState('');
  const [newRefDate, setNewRefDate] = useState('');
  const [newCrossBorder, setNewCrossBorder] = useState(false);
  const [newCrossBorderRegions, setNewCrossBorderRegions] = useState('');
  const [newVendorIds, setNewVendorIds] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);

  // CSV Import state
  const [csvText, setCsvText] = useState(SAMPLE_CSV);
  const [dryRunResult, setDryRunResult] = useState<any | null>(null);
  const [showColumnsDoc, setShowColumnsDoc] = useState(false);

  // Create Schedule form
  const [schedName, setSchedName] = useState('');
  const [schedDays, setSchedDays] = useState('365');
  const [schedTrigger, setSchedTrigger] = useState<string>('COLLECTION');
  const [schedAction, setSchedAction] = useState<string>('REVIEW');
  const [schedLegalSource, setSchedLegalSource] = useState('');
  const [schedRequiresApproval, setSchedRequiresApproval] = useState(true);

  // Reuse Request form in Drawer
  const [reuseCode, setReuseCode] = useState('');
  const [reuseJustification, setReuseJustification] = useState('');

  // Complete Review Modal state
  const [reviewFile, setReviewFile] = useState<File | null>(null);
  const [reviewNotes, setReviewNotes] = useState('');

  // Phase I: I2 Subject Data Map, I4 DPIA Pack, I5 SDF Checklist state
  const [subjectMapRef, setSubjectMapRef] = useState(initialSubjectRef || '');
  const [subjectMapResult, setSubjectMapResult] = useState<any | null>(null);
  const [dpiaPurposeCode, setDpiaPurposeCode] = useState('');
  const [dpiaAssetId, setDpiaAssetId] = useState('');
  const [dpiaPack, setDpiaPack] = useState<any | null>(null);
  const [sdfChecklist, setSdfChecklist] = useState<any | null>(null);

  useEffect(() => {
    if (initialTab && ['elements', 'schedules', 'reviews', 'reuse', 'subject-map', 'dpia', 'sdf'].includes(initialTab)) {
      setTab(initialTab as any);
    }
    if (initialCategory !== undefined) setFilterCategory(initialCategory || '');
    if (initialSensitivity !== undefined) setFilterSensitivity(initialSensitivity || '');
    if (initialAssetId !== undefined) setFilterAssetId(initialAssetId || '');
    if (initialFilter !== undefined) setFilterGap(initialFilter || '');
    if (initialPurposeCode !== undefined) setFilterPurposeCode(initialPurposeCode || '');
    if (initialSubjectRef !== undefined && initialSubjectRef) {
      setSubjectMapRef(initialSubjectRef);
    }
  }, [initialTab, initialCategory, initialSensitivity, initialAssetId, initialFilter, initialPurposeCode, initialSubjectRef]);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (filterCategory) qs.set('category', filterCategory);
      if (filterSensitivity) qs.set('sensitivity', filterSensitivity);
      if (filterAssetId) qs.set('assetId', filterAssetId);
      if (filterGap) qs.set('filter', filterGap);
      if (filterPurposeCode.trim()) qs.set('purposeCode', filterPurposeCode.trim());
      if (filterSource) qs.set('source', filterSource);

      const [optsRes, elemRes, schedRes, revRes, reuseRes, findRes, sysRes] = await Promise.all([
        apiRequest('/data-inventory/options'),
        apiRequest(`/data-inventory/elements${qs.toString() ? `?${qs.toString()}` : ''}`),
        apiRequest('/data-inventory/retention-schedules'),
        apiRequest('/data-inventory/retention-reviews'),
        apiRequest('/data-inventory/reuse-requests'),
        apiRequest('/data-inventory/findings').catch(() => ({ items: [], summary: null })),
        apiRequest('/data-inventory/systems').catch(() => ({ registeredSystems: [] })),
      ]);

      setOptions(optsRes);
      const nextElements = elemRes?.items || [];
      setElements(nextElements);
      setSchedules(Array.isArray(schedRes) ? schedRes : []);
      setReviews(Array.isArray(revRes) ? revRes : []);
      setReuseRequests(Array.isArray(reuseRes) ? reuseRes : []);
      setFindings(Array.isArray(findRes?.items) ? findRes.items : []);
      setFindingsSummary(findRes?.summary || null);
      setRegisteredSystems(Array.isArray(sysRes?.registeredSystems) ? sysRes.registeredSystems : []);

      if (selectedElement) {
        const refreshed = nextElements.find((e: any) => e.id === selectedElement.id);
        if (refreshed) setSelectedElement(refreshed);
      }
    } catch (err: any) {
      addToast(err?.message || 'Failed to load Data Inventory', 'error');
    } finally {
      setLoading(false);
    }
  }, [
    search,
    filterCategory,
    filterSensitivity,
    filterAssetId,
    filterGap,
    filterPurposeCode,
    filterSource,
  ]);

  useEffect(() => {
    loadAll();
  }, [loadAll, tab]);

  const loadSubjectDataMap = useCallback(async (refToLoad: string) => {
    const clean = refToLoad.trim();
    if (!clean) return;
    try {
      const res = await apiRequest(`/data-inventory/subjects/${encodeURIComponent(clean)}/data-map`);
      setSubjectMapResult(res);
    } catch (err: any) {
      addToast(err?.message || 'Failed to load subject data map', 'error');
    }
  }, [addToast]);

  useEffect(() => {
    if (tab === 'subject-map' && subjectMapRef.trim()) {
      loadSubjectDataMap(subjectMapRef);
    } else if (tab === 'sdf') {
      apiRequest('/data-inventory/sdf-checklist').then(setSdfChecklist).catch(() => {});
    }
  }, [tab, subjectMapRef, loadSubjectDataMap]);

  async function handlePreviewDpiaPack() {
    const qs = new URLSearchParams({ format: 'json' });
    if (dpiaPurposeCode) qs.set('purposeCode', dpiaPurposeCode);
    if (dpiaAssetId) qs.set('assetId', dpiaAssetId);
    const res = await apiRequest(`/data-inventory/dpia-pack?${qs.toString()}`);
    setDpiaPack(res);
  }

  async function handleDownloadDpiaPack(format: 'csv' | 'pdf') {
    const qs = new URLSearchParams({ format });
    if (dpiaPurposeCode) qs.set('purposeCode', dpiaPurposeCode);
    if (dpiaAssetId) qs.set('assetId', dpiaAssetId);
    const { accessToken } = getStoredTokens();
    const res = await fetch(`${getApiBaseUrl()}/data-inventory/dpia-pack?${qs.toString()}`, {
      headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `dpia-input-pack.${format}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  async function openElementDrawer(elementId: string) {
    try {
      const detail = await apiRequest(`/data-inventory/elements/${elementId}`);
      setSelectedElement(detail);
    } catch (err: any) {
      addToast(err?.message || 'Failed to load data element details', 'error');
    }
  }

  async function handleCreateElement(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const purposeCodes = newPurposeCodesText
        .split(/[,;|]/)
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      await apiRequest('/data-inventory/elements', {
        method: 'POST',
        body: JSON.stringify({
          name: newName,
          description: newDescription || undefined,
          category: newCategory,
          sensitivity: newSensitivity,
          assetId: newAssetId || undefined,
          ownerUserId: newOwnerUserId || undefined,
          purposeCodes,
          legalBasisNote: newLegalBasisNote || undefined,
          retentionScheduleId: newScheduleId || undefined,
          retentionReferenceDate: newRefDate || undefined,
          crossBorder: newCrossBorder,
          crossBorderRegions: newCrossBorder ? newCrossBorderRegions || undefined : undefined,
          processorVendorIds: newVendorIds,
          source: 'MANUAL',
        }),
      });
      addToast('Data element added to inventory.', 'success');
      setShowCreateModal(false);
      setNewName('');
      setNewDescription('');
      setNewPurposeCodesText('');
      setNewLegalBasisNote('');
      setNewCrossBorder(false);
      setNewCrossBorderRegions('');
      setNewVendorIds([]);
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to create data element', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDeleteElement(id: string) {
    try {
      await apiRequest(`/data-inventory/elements/${id}`, { method: 'DELETE' });
      addToast('Data element removed.', 'success');
      if (selectedElement?.id === id) setSelectedElement(null);
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Delete failed', 'error');
    }
  }

  async function handleCsvDryRun() {
    setSubmitting(true);
    try {
      const res = await apiRequest('/data-inventory/elements/import', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText, dryRun: true }),
      });
      setDryRunResult(res);
      addToast(
        `Dry-run complete: ${res.validCount} valid, ${res.errorCount} error(s).`,
        res.errorCount > 0 ? 'warning' : 'success',
      );
    } catch (err: any) {
      addToast(err?.message || 'CSV dry-run failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCsvImportApply() {
    setSubmitting(true);
    try {
      const res = await apiRequest('/data-inventory/elements/import', {
        method: 'POST',
        body: JSON.stringify({ csv: csvText, dryRun: false }),
      });
      addToast(
        `Imported CSV: created ${res.createdCount}, updated ${res.updatedCount}.`,
        'success',
      );
      setShowImportModal(false);
      setDryRunResult(null);
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'CSV import failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleExportCsv() {
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (filterCategory) qs.set('category', filterCategory);
      if (filterSensitivity) qs.set('sensitivity', filterSensitivity);
      if (filterAssetId) qs.set('assetId', filterAssetId);
      if (filterGap) qs.set('filter', filterGap);
      if (filterPurposeCode.trim()) qs.set('purposeCode', filterPurposeCode.trim());
      if (filterSource) qs.set('source', filterSource);
      const { accessToken } = getStoredTokens();
      const res = await fetch(
        `${getApiBaseUrl()}/data-inventory/elements/export${qs.toString() ? `?${qs.toString()}` : ''}`,
        {
          headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
        },
      );
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `data-inventory-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      addToast('Exported Data Inventory CSV.', 'success');
    } catch (err: any) {
      addToast(err?.message || 'Export failed', 'error');
    }
  }

  async function handleApplyHealthcareTemplate() {
    setSubmitting(true);
    try {
      const res = await apiRequest('/data-inventory/templates/healthcare/apply', {
        method: 'POST',
      });
      addToast(
        `Healthcare pack applied: ${res.schedulesCreated} schedule(s), ${res.elementsCreated} element(s).`,
        'success',
      );
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to apply healthcare template pack', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateSchedule(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await apiRequest('/data-inventory/retention-schedules', {
        method: 'POST',
        body: JSON.stringify({
          name: schedName,
          periodDays: Number(schedDays),
          trigger: schedTrigger,
          action: schedAction,
          legalSource: schedLegalSource || undefined,
          requiresApproval: schedRequiresApproval,
        }),
      });
      addToast('Retention schedule created.', 'success');
      setShowScheduleModal(false);
      setSchedName('');
      setSchedLegalSource('');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to create schedule', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRunSweep() {
    setSubmitting(true);
    try {
      const res = await apiRequest('/data-inventory/retention-reviews/run-sweep', {
        method: 'POST',
      });
      addToast(
        `Retention sweep completed: ${res.reviewsCreated} review(s) and ${res.tasksCreated} Compliance Board task(s) created.`,
        'success',
      );
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Retention sweep failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCompleteReviewSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!completeReviewTarget || !reviewFile) {
      addToast('Attach scanned clean verification evidence file.', 'error');
      return;
    }
    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('file', reviewFile);
      if (reviewNotes.trim()) formData.append('notes', reviewNotes.trim());
      const res = await apiRequest(
        `/data-inventory/retention-reviews/${completeReviewTarget.id}/complete`,
        {
          method: 'POST',
          body: formData,
        },
      );
      addToast(
        res.requiresApproval
          ? 'Clean evidence attached; review submitted for approval.'
          : 'Retention review completed with clean scanned evidence.',
        'success',
      );
      setCompleteReviewTarget(null);
      setReviewFile(null);
      setReviewNotes('');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to complete retention review', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecideReview(reviewId: string, action: 'APPROVE' | 'REJECT') {
    setSubmitting(true);
    try {
      await apiRequest(`/data-inventory/retention-reviews/${reviewId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      addToast(`Retention review decision recorded: ${action}`, 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Review decision failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateReuseRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedElement) return;
    setSubmitting(true);
    try {
      await apiRequest(`/data-inventory/elements/${selectedElement.id}/reuse-requests`, {
        method: 'POST',
        body: JSON.stringify({
          newPurposeCode: reuseCode,
          justification: reuseJustification,
        }),
      });
      addToast('Purpose reuse request submitted to Approval Engine.', 'success');
      setReuseCode('');
      setReuseJustification('');
      await loadAll();
      await openElementDrawer(selectedElement.id);
    } catch (err: any) {
      addToast(err?.message || 'Failed to submit reuse request', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDecideReuse(requestId: string, action: 'APPROVE' | 'REJECT') {
    setSubmitting(true);
    try {
      await apiRequest(`/data-inventory/reuse-requests/${requestId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      addToast(`Purpose reuse request ${action.toLowerCase()}d.`, 'success');
      await loadAll();
      if (selectedElement) await openElementDrawer(selectedElement.id);
    } catch (err: any) {
      addToast(err?.message || 'Decision failed', 'error');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div data-testid="data-inventory-view" className="omni-fade-in w-full max-w-7xl mx-auto space-y-5">
      {/* Header */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 border-b border-slate-200 pb-4">
        <div>
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-lg bg-teal-50 border border-teal-200 flex items-center justify-center text-teal-700">
              <Database size={18} />
            </div>
            <div>
              <h1 className="text-xl font-bold text-slate-900">Data Inventory & Purpose Binding</h1>
              <p className="text-xs text-slate-600">
                Structural metadata catalog linking systems, retention schedules, processor vendors, and consent purposes.
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleExportCsv}
            className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
          >
            <Download size={14} /> Export CSV
          </button>
          {!isReadOnly && (
            <>
              <button
                type="button"
                data-testid="apply-healthcare-pack-btn"
                onClick={handleApplyHealthcareTemplate}
                disabled={submitting}
                className="px-3 py-1.5 rounded-lg border border-indigo-200 bg-indigo-50 hover:bg-indigo-100 text-xs font-semibold text-indigo-800 inline-flex items-center gap-1.5"
              >
                <Sparkles size={14} /> Load Healthcare Template Pack
              </button>
              <button
                type="button"
                data-testid="open-import-modal-btn"
                onClick={() => {
                  setDryRunResult(null);
                  setShowImportModal(true);
                }}
                className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 inline-flex items-center gap-1.5"
              >
                <Upload size={14} /> Import CSV / Tool Output
              </button>
              <button
                type="button"
                data-testid="open-create-element-btn"
                onClick={() => setShowCreateModal(true)}
                className="px-3.5 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold inline-flex items-center gap-1.5 shadow-2xs"
              >
                <Plus size={14} /> New Data Element
              </button>
            </>
          )}
        </div>
      </div>

      {/* Explicit H3 No Auto-Deletion Notice */}
      <div
        data-testid="no-auto-delete-notice"
        className="px-4 py-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-amber-900 text-xs flex items-center gap-2"
      >
        <Info size={15} className="shrink-0 text-amber-700" />
        <span>
          <strong>No automatic deletion:</strong> Retention schedules never purge systems automatically. Lapsed retention periods generate Retention Review items and Compliance Board tasks requiring scanned clean evidence (and approval where configured). Metadata-only inventory rejects personal data.
        </span>
      </div>

      {/* Privacy Overview Cards — 4-step story at a glance */}
      {(() => {
        const openReviewsCount = reviews.filter((r) => r.status !== 'COMPLETED').length;
        const pendingReuseCount = reuseRequests.filter((r) => r.outcome === 'PENDING').length;
        const pendingSuggestionsCount = findingsSummary?.pending ?? 0;
        const totalActionItems = openReviewsCount + pendingReuseCount + pendingSuggestionsCount;

        const groups = [
          {
            key: 'inventory',
            label: `1. Inventory (${elements.length})`,
            defaultTab: 'elements',
            subTabs: [
              { key: 'elements', label: `Data Catalog (${elements.length})` },
              { key: 'systems', label: `Systems (${registeredSystems.length})` },
            ],
          },
          {
            key: 'subject-map',
            label: '2. Where Is Data?',
            defaultTab: 'subject-map',
            subTabs: [{ key: 'subject-map', label: 'Where Is Data?' }],
          },
          {
            key: 'reviews',
            label: `3. Reviews & Approvals (${totalActionItems})`,
            defaultTab: 'reviews',
            subTabs: [
              { key: 'reviews', label: `Retention Reviews (${openReviewsCount} open)` },
              { key: 'schedules', label: `Retention Schedules (${schedules.length})` },
              { key: 'reuse', label: `Purpose Reuse (${pendingReuseCount} pending)` },
              { key: 'findings', label: `Review Suggestions (${pendingSuggestionsCount} pending)` },
            ],
          },
          {
            key: 'packs',
            label: '4. Compliance Packs',
            defaultTab: 'dpia',
            subTabs: [
              { key: 'dpia', label: 'DPIA Input Pack' },
              { key: 'sdf', label: 'Significant Data Fiduciary Checklist' },
            ],
          },
        ];

        const activeGroup = groups.find((g) => g.subTabs.some((s) => s.key === tab)) || groups[0];

        return (
          <div className="space-y-3">
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
              <button
                type="button"
                onClick={() => setTab('elements')}
                className="text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-teal-400 transition"
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Data Catalog</div>
                <div className="text-xl font-bold text-slate-900 mt-0.5">{elements.length}</div>
                <div className="text-[11px] text-teal-700 mt-0.5">{registeredSystems.length} systems linked →</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('reviews')}
                className="text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-teal-400 transition"
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Retention Reviews</div>
                <div className="text-xl font-bold text-slate-900 mt-0.5">{openReviewsCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">{schedules.length} schedules configured</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('reuse')}
                className="text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-teal-400 transition"
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Purpose Reuse</div>
                <div className="text-xl font-bold text-slate-900 mt-0.5">{pendingReuseCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Pending approval</div>
              </button>
              <button
                type="button"
                onClick={() => setTab('findings')}
                className="text-left p-3 rounded-xl bg-white border border-slate-200 hover:border-teal-400 transition"
              >
                <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wide">Review Suggestions</div>
                <div className="text-xl font-bold text-slate-900 mt-0.5">{pendingSuggestionsCount}</div>
                <div className="text-[11px] text-slate-500 mt-0.5">Awaiting human review</div>
              </button>
            </div>

            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200">
                <div className="flex flex-wrap items-center gap-1">
                  {groups.map((g) => {
                    const active = activeGroup.key === g.key;
                    const testId = g.subTabs.length === 1 ? `data-inv-tab-${g.subTabs[0].key}` : `data-inv-group-${g.key}`;
                    return (
                      <button
                        key={g.key}
                        type="button"
                        data-testid={testId}
                        onClick={() => setTab(g.defaultTab as any)}
                        className={`px-4 py-2.5 text-xs font-semibold border-b-2 transition ${
                          active
                            ? 'border-teal-700 text-teal-800 bg-teal-50/40'
                            : 'border-transparent text-slate-600 hover:text-slate-900'
                        }`}
                      >
                        {g.label}
                      </button>
                    );
                  })}
                </div>
                {onNavigateToView && hasCapability('CONSENT_MANAGEMENT') && (
                  <button
                    type="button"
                    onClick={() => onNavigateToView('consent', { tab: 'purposes' })}
                    className="mb-1 px-2.5 py-1 rounded-lg bg-teal-50 border border-teal-200 text-teal-800 text-xs font-semibold hover:bg-teal-100/70 transition"
                  >
                    Open Consent →
                  </button>
                )}
              </div>

              {activeGroup.subTabs.length > 1 && (
                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                  {activeGroup.subTabs.map((s) => (
                    <button
                      key={s.key}
                      type="button"
                      data-testid={`data-inv-tab-${s.key}`}
                      onClick={() => setTab(s.key as any)}
                      className={`px-3 py-1 rounded-full text-xs font-semibold border transition ${
                        tab === s.key
                          ? 'bg-teal-700 text-white border-teal-700'
                          : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        );
      })()}

      {/* ELEMENTS TAB */}
      {tab === 'elements' && (
        <div className="space-y-4">
          {/* Filters */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 bg-white p-3.5 rounded-xl border border-slate-200">
            <input
              type="text"
              placeholder="Search element, asset, note..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="col-span-2 px-3 py-1.5 text-xs rounded-lg border border-slate-300"
            />
            <select
              value={filterCategory}
              onChange={(e) => setFilterCategory(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Categories</option>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <select
              value={filterSensitivity}
              onChange={(e) => setFilterSensitivity(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Sensitivities</option>
              {SENSITIVITIES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
            <select
              value={filterAssetId}
              onChange={(e) => setFilterAssetId(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Holding Systems</option>
              {(options?.assets || []).map((a: any) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <select
              value={filterGap}
              onChange={(e) => setFilterGap(e.target.value)}
              className="px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Elements</option>
              <option value="NO_PURPOSE">Missing Purpose</option>
              <option value="NO_RETENTION">Missing Retention</option>
              <option value="CHILDREN">Children&apos;s Data</option>
            </select>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setFilterCategory('');
                setFilterSensitivity('');
                setFilterAssetId('');
                setFilterGap('');
                setFilterPurposeCode('');
                setFilterSource('');
              }}
              className="px-2.5 py-1.5 text-xs rounded-lg bg-slate-100 hover:bg-slate-200 font-semibold text-slate-700"
            >
              Clear Filters
            </button>
          </div>

          {/* Elements Table */}
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Data Element</th>
                  <th className="py-2.5 px-3">Category / Sensitivity</th>
                  <th className="py-2.5 px-3">Holding System</th>
                  <th className="py-2.5 px-3">Bound Purposes & Consent</th>
                  <th className="py-2.5 px-3">Retention & Next Review</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {loading && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      Loading Data Inventory...
                    </td>
                  </tr>
                )}
                {!loading && elements.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      No data elements match current filters.
                    </td>
                  </tr>
                )}
                {!loading &&
                  elements.map((el) => (
                    <tr
                      key={el.id}
                      data-testid={`data-element-row-${el.id}`}
                      className="hover:bg-slate-50/70 transition cursor-pointer"
                      onClick={() => openElementDrawer(el.id)}
                    >
                      <td className="py-2.5 px-3">
                        <div className="font-semibold text-slate-900">{el.name}</div>
                        <div className="flex items-center gap-1.5 mt-0.5 text-[10px] text-slate-500">
                          <span className="px-1.5 py-0.2 rounded bg-slate-100 border border-slate-200 font-medium">
                            {el.source}
                          </span>
                          {el.crossBorder && (
                            <span className="px-1.5 py-0.2 rounded bg-sky-50 border border-sky-200 text-sky-800 inline-flex items-center gap-0.5">
                              <Globe2 size={10} /> Cross-border
                            </span>
                          )}
                          {el.linkedDeviations?.length > 0 && (
                            <span className="px-1.5 py-0.2 rounded bg-rose-50 border border-rose-200 text-rose-800 font-semibold">
                              {el.linkedDeviations.length} deviation(s)
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-2.5 px-3 space-y-1">
                        <div>
                          <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${CATEGORY_STYLES[el.category] || CATEGORY_STYLES.OTHER}`}>
                            {el.category}
                          </span>
                        </div>
                        <div>
                          <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${SENSITIVITY_STYLES[el.sensitivity] || SENSITIVITY_STYLES.INTERNAL}`}>
                            {el.sensitivity}
                          </span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3">
                        <div className="font-medium text-slate-800">
                          {el.assetName || <span className="text-slate-400 italic">Unlinked Asset</span>}
                        </div>
                        {el.ownerName && (
                          <div className="text-[10px] text-slate-500">Owner: {el.ownerName}</div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {(!el.purposeCodes || el.purposeCodes.length === 0) ? (
                          <span className="px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                            No Purpose Bound
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {(el.consentSummary?.purposes || []).map((p: any) => (
                              <span
                                key={p.code}
                                className="px-1.5 py-0.5 rounded bg-teal-50 border border-teal-200 text-teal-900 text-[10px] font-medium"
                              >
                                {p.code}
                                {el.consentSummary?.licensed
                                  ? ` (${p.grantRatePct}% · ${p.grantedCount}/${p.totalSubjectsDecided})`
                                  : ''}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-3">
                        {el.retentionScheduleName ? (
                          <div>
                            <div className="font-medium text-slate-800">{el.retentionScheduleName}</div>
                            <div className="text-[10px] text-slate-500">
                              Next review: {el.nextReviewAt ? new Date(el.nextReviewAt).toLocaleDateString() : 'TBD'}
                            </div>
                          </div>
                        ) : (
                          <span className="px-2 py-0.5 rounded bg-rose-50 border border-rose-200 text-rose-800 text-[10px] font-semibold">
                            No Retention Schedule
                          </span>
                        )}
                      </td>
                      <td
                        className="py-2.5 px-3 text-right"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => openElementDrawer(el.id)}
                            className="px-2 py-1 rounded border border-slate-200 hover:bg-slate-100 text-[11px] font-semibold text-slate-700"
                          >
                            Drawer
                          </button>
                          {!isReadOnly && (
                            <button
                              type="button"
                              onClick={() => handleDeleteElement(el.id)}
                              className="p-1 rounded text-rose-600 hover:bg-rose-50"
                              title="Delete element"
                            >
                              <Trash2 size={13} />
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* SCHEDULES TAB */}
      {tab === 'schedules' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900">Retention Schedules</h2>
            {!isReadOnly && (
              <button
                type="button"
                data-testid="new-schedule-btn"
                onClick={() => setShowScheduleModal(true)}
                className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <Plus size={14} /> New Retention Schedule
              </button>
            )}
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Schedule Name</th>
                  <th className="py-2.5 px-3">Cadence</th>
                  <th className="py-2.5 px-3">Trigger & Action</th>
                  <th className="py-2.5 px-3">Legal Source</th>
                  <th className="py-2.5 px-3">Approval Required</th>
                  <th className="py-2.5 px-3">Elements</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {schedules.map((s) => (
                  <tr key={s.id}>
                    <td className="py-2.5 px-3 font-semibold text-slate-900">{s.name}</td>
                    <td className="py-2.5 px-3">{s.periodDays} days</td>
                    <td className="py-2.5 px-3">
                      <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 mr-1">{s.trigger}</span>
                      <span className="px-1.5 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800">{s.action}</span>
                    </td>
                    <td className="py-2.5 px-3 text-slate-600">{s.legalSource || 'Org policy'}</td>
                    <td className="py-2.5 px-3">
                      {s.requiresApproval ? (
                        <span className="px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-semibold">
                          Approval Required
                        </span>
                      ) : (
                        <span className="text-slate-500">Evidence only</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 font-semibold">{s._count?.dataElements ?? 0}</td>
                  </tr>
                ))}
                {schedules.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">No retention schedules configured.</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* RETENTION REVIEWS TAB */}
      {tab === 'reviews' && (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold text-slate-900">Retention Review Tasks</h2>
              <p className="text-[11px] text-slate-500">
                Each lapsed period opens a Compliance Board task. Completion requires a scanned clean proof file (no automatic deletion).
              </p>
            </div>
            {!isReadOnly && (
              <button
                type="button"
                data-testid="run-retention-sweep-btn"
                onClick={handleRunSweep}
                disabled={submitting}
                className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white text-xs font-semibold inline-flex items-center gap-1.5"
              >
                <CalendarClock size={14} /> Run Retention Review Sweep
              </button>
            )}
          </div>
          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                  <th className="py-2.5 px-3">Data Element</th>
                  <th className="py-2.5 px-3">Schedule</th>
                  <th className="py-2.5 px-3">Due</th>
                  <th className="py-2.5 px-3">Status & Board Task</th>
                  <th className="py-2.5 px-3">Evidence</th>
                  <th className="py-2.5 px-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {reviews.map((rev) => (
                  <tr key={rev.id} data-testid={`retention-review-row-${rev.id}`}>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-slate-900">{rev.element?.name}</div>
                      <div className="text-[10px] text-slate-500">{rev.element?.asset?.name || 'No asset'}</div>
                    </td>
                    <td className="py-2.5 px-3">
                      {rev.retentionSchedule?.name || 'Manual'}
                      {rev.retentionSchedule?.requiresApproval && (
                        <div className="text-[10px] text-amber-700 font-semibold">Requires Approval</div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">{new Date(rev.dueAt).toLocaleDateString()}</td>
                    <td className="py-2.5 px-3 space-y-1">
                      <div>
                        <span className="px-2 py-0.5 rounded bg-slate-100 border border-slate-200 font-semibold text-[10px]">
                          {rev.status}
                        </span>
                      </div>
                      {rev.complianceTask && (
                        <div className="text-[10px] text-slate-500">
                          Board Task: {rev.complianceTask.status}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3">
                      {rev.evidence ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                          {rev.evidence.fileName} ({rev.evidence.scanStatus})
                        </span>
                      ) : (
                        <span className="text-slate-400">None attached</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      {!isReadOnly && rev.status !== 'COMPLETED' && rev.status !== 'IN_REVIEW' && (
                        <button
                          type="button"
                          data-testid={`complete-review-btn-${rev.id}`}
                          onClick={() => {
                            setCompleteReviewTarget(rev);
                            setReviewFile(null);
                            setReviewNotes('');
                          }}
                          className="px-2.5 py-1 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold"
                        >
                          Attach Proof & Complete
                        </button>
                      )}
                      {!isReadOnly && rev.status === 'IN_REVIEW' && (
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            data-testid="approve-retention-review-btn"
                            onClick={() => handleDecideReview(rev.id, 'APPROVE')}
                            className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                          >
                            Approve
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDecideReview(rev.id, 'REJECT')}
                            className="px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold"
                          >
                            Reject
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
                {reviews.length === 0 && (
                  <tr>
                    <td colSpan={6} className="py-6 text-center text-slate-500">
                      No retention reviews open yet. Click Run Retention Review Sweep to evaluate schedules.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PURPOSE REUSE REQUESTS TAB */}
      {tab === 'reuse' && (
        <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                <th className="py-2.5 px-3">Data Element</th>
                <th className="py-2.5 px-3">Requested Purpose</th>
                <th className="py-2.5 px-3">Justification</th>
                <th className="py-2.5 px-3">Requester</th>
                <th className="py-2.5 px-3">Outcome</th>
                <th className="py-2.5 px-3 text-right">Approval Decision</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reuseRequests.map((rr) => (
                <tr key={rr.id} data-testid={`reuse-request-row-${rr.id}`}>
                  <td className="py-2.5 px-3 font-semibold text-slate-900">{rr.element?.name}</td>
                  <td className="py-2.5 px-3">
                    <span className="px-2 py-0.5 rounded bg-indigo-50 border border-indigo-200 text-indigo-800 font-mono text-[11px]">
                      {rr.newPurposeCode}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 max-w-xs">{rr.justification}</td>
                  <td className="py-2.5 px-3 text-slate-600">{rr.requester?.name || rr.requester?.email}</td>
                  <td className="py-2.5 px-3">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold border ${
                        rr.outcome === 'APPROVED'
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : rr.outcome === 'REJECTED'
                            ? 'bg-rose-50 text-rose-800 border-rose-200'
                            : 'bg-amber-50 text-amber-800 border-amber-200'
                      }`}
                    >
                      {rr.outcome}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    {!isReadOnly && rr.outcome === 'PENDING' && (
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`approve-reuse-btn-${rr.id}`}
                          onClick={() => handleDecideReuse(rr.id, 'APPROVE')}
                          className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDecideReuse(rr.id, 'REJECT')}
                          className="px-2.5 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {reuseRequests.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-6 text-center text-slate-500">
                    No purpose reuse requests submitted yet. Open any data element drawer to request purpose reuse.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {/* I2: WHERE IS DATA? PER-SUBJECT INVENTORY MAP */}
      {tab === 'subject-map' && (
        <div data-testid="subject-data-map-panel" className="space-y-4 text-xs">
          <div className="px-4 py-2.5 rounded-xl border border-indigo-200 bg-indigo-50 text-indigo-950 font-medium">
            <strong>Inventory-based (not scanned):</strong> Systems, processors, and retention review dates shown below are inferred from the Data Inventory and Consent ledger, not scanned from live datastores.
          </div>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              loadSubjectDataMap(subjectMapRef);
            }}
            className="flex items-center gap-2 bg-white p-3.5 rounded-xl border border-slate-200"
          >
            <input
              type="text"
              data-testid="subject-map-ref-input"
              placeholder="Enter subject externalRef (e.g. PAT-1001)..."
              value={subjectMapRef}
              onChange={(e) => setSubjectMapRef(e.target.value)}
              className="flex-1 px-3 py-1.5 rounded-lg border border-slate-300 text-xs"
            />
            <button
              type="submit"
              data-testid="subject-map-lookup-btn"
              className="px-3.5 py-1.5 rounded-lg bg-teal-600 text-white font-semibold text-xs"
            >
              Inspect Data Map
            </button>
          </form>

          {subjectMapResult && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="p-3 bg-white rounded-xl border border-slate-200">
                  <div className="font-bold text-slate-800 mb-1.5">Purposes (Consent States)</div>
                  {(subjectMapResult.purposes || []).length === 0 ? (
                    <div className="text-slate-500">No consent purpose records found for this reference.</div>
                  ) : (
                    <div className="space-y-1">
                      {subjectMapResult.purposes.map((p: any) => (
                        <div key={p.purposeCode} className="flex justify-between">
                          <span className="font-mono">{p.purposeCode}</span>
                          <span className="font-semibold">{p.consentStatus}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
                <div className="p-3 bg-white rounded-xl border border-slate-200">
                  <div className="font-bold text-slate-800 mb-1.5">Systems (Inventory-Indicated)</div>
                  {(subjectMapResult.systems || []).length === 0 ? (
                    <div className="text-slate-500">No systems mapped.</div>
                  ) : (
                    <ul className="space-y-1">
                      {subjectMapResult.systems.map((s: any) => (
                        <li key={s.assetId}>{s.assetName} ({s.elementsCount} elements)</li>
                      ))}
                    </ul>
                  )}
                </div>
                <div className="p-3 bg-white rounded-xl border border-slate-200">
                  <div className="font-bold text-slate-800 mb-1.5">Processors (Inventory-Indicated)</div>
                  {(subjectMapResult.processors || []).length === 0 ? (
                    <div className="text-slate-500">No external processors linked.</div>
                  ) : (
                    <ul className="space-y-1">
                      {subjectMapResult.processors.map((v: any) => (
                        <li key={v.id}>{v.name}</li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>

              <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-semibold">
                      <th className="py-2 px-3">Element</th>
                      <th className="py-2 px-3">System</th>
                      <th className="py-2 px-3">Purposes</th>
                      <th className="py-2 px-3">Retention &amp; Next Review</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(subjectMapResult.elements || []).map((el: any) => (
                      <tr key={el.id}>
                        <td className="py-2 px-3 font-semibold">{el.name}</td>
                        <td className="py-2 px-3">{el.asset?.name || 'Unlinked'}</td>
                        <td className="py-2 px-3 font-mono">{(el.purposeCodes || []).join(', ')}</td>
                        <td className="py-2 px-3">
                          {el.retentionSchedule?.name || 'None'} · {el.nextReviewAt ? new Date(el.nextReviewAt).toLocaleDateString() : 'TBD'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* I4: DPIA INPUT PACK */}
      {tab === 'dpia' && (
        <div data-testid="dpia-pack-panel" className="space-y-4 text-xs bg-white p-4 rounded-xl border border-slate-200">
          <div className="font-bold text-slate-900 text-sm">DPIA Input Pack Export (Structural Facts — No Legal Conclusions)</div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <select
              value={dpiaPurposeCode}
              onChange={(e) => setDpiaPurposeCode(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Purposes</option>
              {(options?.consentPurposes || []).map((p: any) => (
                <option key={p.code} value={p.code}>{p.code}</option>
              ))}
            </select>
            <select
              value={dpiaAssetId}
              onChange={(e) => setDpiaAssetId(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
            >
              <option value="">All Systems</option>
              {(options?.assets || []).map((a: any) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handlePreviewDpiaPack}
              className="px-3 py-1.5 rounded-lg bg-teal-600 text-white font-semibold"
            >
              Preview DPIA Input Pack
            </button>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => handleDownloadDpiaPack('pdf')}
                className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold"
              >
                PDF
              </button>
              <button
                type="button"
                onClick={() => handleDownloadDpiaPack('csv')}
                className="px-3 py-1.5 rounded-lg border border-slate-300 font-semibold"
              >
                CSV
              </button>
            </div>
          </div>
          {dpiaPack && (
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="font-semibold text-slate-800">{dpiaPack.notice}</div>
              <div>Elements: {dpiaPack.elements?.length || 0} · Processors: {dpiaPack.processors?.length || 0} · Linked Risks: {dpiaPack.linkedRisks?.length || 0} · Linked Controls: {dpiaPack.linkedControls?.length || 0}</div>
            </div>
          )}
        </div>
      )}

      {/* I5: SDF CHECKLIST */}
      {tab === 'sdf' && (
        <div data-testid="sdf-checklist-panel" className="space-y-3 text-xs">
          {sdfChecklist?.disclaimer && (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-slate-700">
              {sdfChecklist.disclaimer}
            </div>
          )}
          {(sdfChecklist?.items || []).map((item: any) => (
            <div key={item.key} className="p-4 rounded-xl bg-white border border-slate-200 flex items-center justify-between">
              <div>
                <div className="font-bold text-slate-900 text-sm">{item.title}</div>
                <div className="text-slate-500 mt-0.5">{item.summary}</div>
              </div>
              <span className={`px-2.5 py-1 rounded-full text-[11px] font-bold border ${item.status === 'EVIDENCED' ? 'bg-emerald-50 text-emerald-800 border-emerald-200' : item.status === 'IN_PROGRESS' ? 'bg-amber-50 text-amber-800 border-amber-200' : 'bg-slate-100 text-slate-600 border-slate-200'}`}>
                {item.status}
              </span>
            </div>
          ))}
        </div>
      )}

      {/* J1 & J2: FINDINGS REVIEW QUEUE */}
      {tab === 'findings' && (
        <div data-testid="findings-review-queue" className="space-y-4">
          <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-700">
            <strong>Human-in-the-loop hygiene:</strong> Classification suggestions never overwrite inventory records automatically. STALE_DATA creates ARCHIVE_REVIEW and DUPLICATE_COPY creates DEDUPE_REVIEW actions backed by the Approval Engine. OMNiGRC never deletes or moves data.
          </div>
          {findings.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-white">
              No discovery findings ingested yet. Send metadata findings via <code className="font-mono">POST /v1/data/findings</code> with a <code className="font-mono">data:write</code> API key.
            </div>
          ) : (
            <div className="space-y-2.5">
              {findings.map((f) => (
                <div key={f.id} data-testid={`finding-row-${f.id}`} className="p-4 rounded-xl border border-slate-200 bg-white text-xs space-y-2">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <span className="font-bold text-slate-900">{f.type}</span>
                      {f.actionType !== 'NONE' && (
                        <span className="ml-2 px-2 py-0.5 rounded bg-amber-50 text-amber-800 border border-amber-200 font-semibold text-[10px]">
                          {f.actionType}
                        </span>
                      )}
                      <span className="ml-2 px-2 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-bold">
                        {f.reviewStatus}
                      </span>
                      <div className="text-slate-600 mt-1">{f.detail}</div>
                      <div className="text-[11px] text-slate-400 mt-0.5">
                        System: {f.systemRef || '-'} · Element: {f.elementRef || '-'} · Evidence: {f.evidenceHash || 'none'}
                        {f.suggestedCategory ? ` · Suggested: ${f.suggestedCategory}/${f.suggestedSensitivity || '-'}` : ''}
                      </div>
                    </div>
                    {!isReadOnly && (
                      <div className="flex flex-wrap gap-1.5">
                        {f.reviewStatus === 'PENDING' && (
                          <>
                            <button
                              type="button"
                              data-testid={`finding-accept-${f.id}`}
                              onClick={async () => {
                                await apiRequest(`/data-inventory/findings/${f.id}/review`, {
                                  method: 'POST',
                                  body: JSON.stringify({ decision: 'ACCEPT', note: 'Accepted via review queue' }),
                                });
                                addToast('Finding accepted', 'success');
                                loadAll();
                              }}
                              className="px-2.5 py-1 rounded bg-emerald-600 text-white font-semibold"
                            >
                              Accept
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                const note = window.prompt('Rejection note:', 'Not applicable');
                                if (note === null) return;
                                await apiRequest(`/data-inventory/findings/${f.id}/review`, {
                                  method: 'POST',
                                  body: JSON.stringify({ decision: 'REJECT', note }),
                                });
                                addToast('Finding rejected', 'success');
                                loadAll();
                              }}
                              className="px-2.5 py-1 rounded bg-slate-200 text-slate-800 font-semibold"
                            >
                              Reject
                            </button>
                          </>
                        )}
                        {f.actionType !== 'NONE' && !f.approvalInstanceId && (
                          <button
                            type="button"
                            data-testid={`finding-request-approval-${f.id}`}
                            onClick={async () => {
                              await apiRequest(`/data-inventory/findings/${f.id}/request-approval`, {
                                method: 'POST',
                                body: JSON.stringify({ note: f.detail }),
                              });
                              addToast(`${f.actionType} sent to Approval Engine`, 'success');
                              loadAll();
                            }}
                            className="px-2.5 py-1 rounded bg-teal-600 text-white font-semibold"
                          >
                            Request Approval
                          </button>
                        )}
                        {f.approvalStatus === 'PENDING' && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await apiRequest(`/data-inventory/findings/${f.id}/decide-approval`, {
                                  method: 'POST',
                                  body: JSON.stringify({ action: 'APPROVE', comment: 'Approved hygiene review' }),
                                });
                                addToast('Finding action approved', 'success');
                                loadAll();
                              } catch (err: any) {
                                addToast(err?.message || 'Approval failed', 'error');
                              }
                            }}
                            className="px-2.5 py-1 rounded bg-indigo-600 text-white font-semibold"
                          >
                            Approve Action
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* J0.4: MINIMAL SYSTEM REGISTER */}
      {tab === 'systems' && (
        <div data-testid="registered-systems-panel" className="space-y-4">
          <div className="p-3 rounded-xl border border-slate-200 bg-slate-50 text-xs text-slate-700">
            Lightweight system register for standalone <strong>DATA_GOVERNANCE</strong> / <strong>CONSENT_MANAGEMENT</strong> tenants without <strong>GRC_CORE_ASSETS</strong>. Used by Data Inventory and DSR fan-out.
          </div>
          {!isReadOnly && (
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                try {
                  await apiRequest('/data-inventory/systems', {
                    method: 'POST',
                    body: JSON.stringify({
                      name: newSysName.trim(),
                      owner: newSysOwner.trim() || undefined,
                      type: newSysType,
                      environment: newSysEnv,
                    }),
                  });
                  setNewSysName('');
                  setNewSysOwner('');
                  addToast('System registered', 'success');
                  loadAll();
                } catch (err: any) {
                  addToast(err?.message || 'Failed to register system', 'error');
                }
              }}
              className="p-4 rounded-xl border border-slate-200 bg-white grid grid-cols-1 md:grid-cols-5 gap-2 text-xs"
            >
              <input
                type="text"
                required
                placeholder="System name"
                value={newSysName}
                onChange={(e) => setNewSysName(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
              <input
                type="text"
                placeholder="Owner"
                value={newSysOwner}
                onChange={(e) => setNewSysOwner(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
              <select value={newSysType} onChange={(e) => setNewSysType(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="APPLICATION">APPLICATION</option>
                <option value="DATABASE">DATABASE</option>
                <option value="STORAGE">STORAGE</option>
                <option value="SAAS">SAAS</option>
              </select>
              <select value={newSysEnv} onChange={(e) => setNewSysEnv(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="PRODUCTION">PRODUCTION</option>
                <option value="STAGING">STAGING</option>
                <option value="DEVELOPMENT">DEVELOPMENT</option>
              </select>
              <button type="submit" className="px-3 py-1.5 rounded-lg bg-teal-600 text-white font-semibold">
                Register System
              </button>
            </form>
          )}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            {registeredSystems.map((s) => (
              <div key={s.id} className="p-3.5 rounded-xl border border-slate-200 bg-white text-xs">
                <div className="font-bold text-slate-900">{s.name}</div>
                <div className="text-slate-500">{s.type} · {s.environment} · Owner: {s.owner || 'Unassigned'}</div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* DATA ELEMENT DRAWER */}
      {selectedElement && (
        <div
          data-testid="data-element-drawer"
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-[1px]"
          onClick={() => setSelectedElement(null)}
        >
          <div
            className="w-full max-w-2xl bg-white h-full overflow-y-auto p-6 shadow-2xl space-y-5"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-lg font-bold text-slate-900">{selectedElement.name}</h2>
                  <span className={`px-2 py-0.5 rounded-full border text-[10px] font-semibold ${CATEGORY_STYLES[selectedElement.category] || ''}`}>
                    {selectedElement.category}
                  </span>
                  <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${SENSITIVITY_STYLES[selectedElement.sensitivity] || ''}`}>
                    {selectedElement.sensitivity}
                  </span>
                </div>
                <p className="text-xs text-slate-500 mt-1">
                  {selectedElement.description || 'Structural data element record (zero personal data).'}
                </p>
              </div>
              <button
                type="button"
                data-testid="close-drawer-btn"
                onClick={() => setSelectedElement(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 text-slate-500"
              >
                <X size={18} />
              </button>
            </div>

            {/* Metadata Grid */}
            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-3.5 rounded-xl border border-slate-200">
              <div>
                <div className="text-slate-500">Holding System (Asset)</div>
                <div className="font-semibold text-slate-900">{selectedElement.assetName || 'Unassigned'}</div>
              </div>
              <div>
                <div className="text-slate-500">Data Owner</div>
                <div className="font-semibold text-slate-900">{selectedElement.ownerName || 'Unassigned'}</div>
              </div>
              <div>
                <div className="text-slate-500">Legal Basis Note</div>
                <div className="font-semibold text-slate-900">{selectedElement.legalBasisNote || 'Not specified'}</div>
              </div>
              <div>
                <div className="text-slate-500">Cross-Border Transfer</div>
                <div className="font-semibold text-slate-900">
                  {selectedElement.crossBorder ? `Yes (${selectedElement.crossBorderRegions || 'Specified'})` : 'No'}
                </div>
              </div>
              <div className="col-span-2">
                <div className="text-slate-500">Processor Vendors</div>
                <div className="font-semibold text-slate-900">
                  {selectedElement.processorVendors?.length > 0
                    ? selectedElement.processorVendors.map((v: any) => v.name).join(', ')
                    : 'None linked'}
                </div>
              </div>
            </div>

            {/* H5: Consent-Aware Purpose View */}
            <div className="space-y-2 border border-slate-200 rounded-xl p-4">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                  Bound Purposes & Live Consent Posture
                </h3>
                <span className="text-[11px] text-slate-500">
                  {selectedElement.consentSummary?.licensed
                    ? 'Connected to Consent Service'
                    : 'Standalone Mode (Consent unlicensed)'}
                </span>
              </div>
              {(selectedElement.consentSummary?.purposes || []).length === 0 ? (
                <div className="text-xs text-amber-800 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
                  No purposes bound yet. Submit a Purpose Reuse Request below to bind a purpose through the Approval Engine.
                </div>
              ) : (
                <div className="space-y-2">
                  {selectedElement.consentSummary.purposes.map((p: any) => (
                    <div
                      key={p.code}
                      className="flex items-center justify-between p-2.5 rounded-lg bg-slate-50 border border-slate-200 text-xs"
                    >
                      <div>
                        <div className="font-bold text-slate-900 font-mono">{p.code}</div>
                        <div className="text-[11px] text-slate-500">
                          {p.name || 'Purpose code'} {p.legalBasis ? `· ${p.legalBasis}` : ''}
                        </div>
                      </div>
                      {selectedElement.consentSummary.licensed && (
                        <div className="text-right">
                          <div className="font-bold text-teal-700">{p.grantRatePct}% granted</div>
                          <div className="text-[10px] text-slate-500">
                            {p.grantedCount} granted · {p.deniedCount} denied · {p.withdrawnCount} withdrawn
                          </div>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* H4: G4 Deviations Linked to Element */}
            {selectedElement.linkedDeviations?.length > 0 && (
              <div
                data-testid="drawer-linked-deviations"
                className="space-y-2 border border-rose-200 bg-rose-50/50 rounded-xl p-4"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-rose-900">
                  <ShieldAlert size={15} /> Purpose Deviations Detected (G4, Zero PII)
                </div>
                {selectedElement.linkedDeviations.map((dev: any) => (
                  <div
                    key={dev.id}
                    className="flex items-center justify-between p-2 bg-white rounded-lg border border-rose-200 text-xs"
                  >
                    <div>
                      <span className="font-mono font-bold text-rose-800">{dev.purposeCode}</span> on{' '}
                      <span className="font-semibold">{dev.systemName}</span> ({dev.reason})
                      <div className="text-[10px] text-slate-500">
                        Count: {dev.count} · First: {new Date(dev.firstSeenAt).toLocaleDateString()} · Last:{' '}
                        {new Date(dev.lastSeenAt).toLocaleDateString()}
                      </div>
                    </div>
                    {!isReadOnly && (
                      <button
                        type="button"
                        onClick={() => setReuseCode(dev.purposeCode)}
                        className="px-2 py-1 rounded bg-rose-600 text-white text-[10px] font-semibold"
                      >
                        Draft Reuse
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}

            {/* H5: Retention & Next Review */}
            <div className="space-y-2 border border-slate-200 rounded-xl p-4 text-xs">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Retention Schedule & Next Review
              </h3>
              {selectedElement.retentionSchedule ? (
                <div className="flex items-center justify-between">
                  <div>
                    <div className="font-semibold text-slate-900">{selectedElement.retentionSchedule.name}</div>
                    <div className="text-[11px] text-slate-500">
                      {selectedElement.retentionSchedule.periodDays}d since {selectedElement.retentionSchedule.trigger} · Action: {selectedElement.retentionSchedule.action} (manual, no auto-delete)
                    </div>
                  </div>
                  <div className="text-right">
                    <div className="font-bold text-slate-800">
                      Next: {selectedElement.nextReviewAt ? new Date(selectedElement.nextReviewAt).toLocaleDateString() : 'TBD'}
                    </div>
                    {selectedElement.nextReviewStatus && (
                      <div className="text-[10px] text-amber-700 font-semibold">{selectedElement.nextReviewStatus}</div>
                    )}
                  </div>
                </div>
              ) : (
                <div className="text-rose-700">No retention schedule assigned.</div>
              )}
            </div>

            {/* H4: Submit Purpose Reuse Request */}
            {!isReadOnly && (
              <form
                onSubmit={handleCreateReuseRequest}
                className="space-y-3 border border-indigo-200 bg-indigo-50/40 rounded-xl p-4 text-xs"
              >
                <div className="flex items-center gap-1.5 font-bold text-indigo-950">
                  <GitBranch size={14} /> Request New Purpose Binding (Approval Engine Enforced)
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">New Purpose Code</label>
                    {options?.consentLicensed && options?.consentPurposes?.length > 0 ? (
                      <select
                        data-testid="reuse-purpose-select"
                        value={reuseCode}
                        onChange={(e) => setReuseCode(e.target.value)}
                        required
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                      >
                        <option value="">Select Consent Purpose...</option>
                        {options.consentPurposes
                          .filter((p: any) => !(selectedElement.purposeCodes || []).includes(p.code))
                          .map((p: any) => (
                            <option key={p.code} value={p.code}>{p.code} — {p.name}</option>
                          ))}
                      </select>
                    ) : (
                      <input
                        type="text"
                        data-testid="reuse-purpose-input"
                        placeholder="e.g. ANALYTICS_REPORTING"
                        value={reuseCode}
                        onChange={(e) => setReuseCode(e.target.value.toUpperCase())}
                        required
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                      />
                    )}
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-slate-700 mb-1">Lawful Basis Justification</label>
                    <input
                      type="text"
                      data-testid="reuse-justification-input"
                      placeholder="Business & legal justification..."
                      value={reuseJustification}
                      onChange={(e) => setReuseJustification(e.target.value)}
                      required
                      minLength={5}
                      className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs"
                    />
                  </div>
                </div>
                <button
                  type="submit"
                  data-testid="submit-reuse-request-btn"
                  disabled={submitting}
                  className="px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold text-xs"
                >
                  Submit Purpose Reuse Request
                </button>
              </form>
            )}

            {/* Existing Reuse Requests for this element */}
            {selectedElement.reuseRequests?.length > 0 && (
              <div className="space-y-2 text-xs">
                <h4 className="font-bold text-slate-700">Purpose Reuse History</h4>
                {selectedElement.reuseRequests.map((rr: any) => (
                  <div
                    key={rr.id}
                    className="flex items-center justify-between p-2.5 rounded-lg border border-slate-200 bg-slate-50"
                  >
                    <div>
                      <span className="font-mono font-bold">{rr.newPurposeCode}</span> — {rr.outcome}
                      <div className="text-[11px] text-slate-500">{rr.justification}</div>
                    </div>
                    {!isReadOnly && rr.outcome === 'PENDING' && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleDecideReuse(rr.id, 'APPROVE')}
                          className="px-2 py-1 rounded bg-emerald-600 text-white text-[11px] font-semibold"
                        >
                          Approve
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDecideReuse(rr.id, 'REJECT')}
                          className="px-2 py-1 rounded bg-rose-50 border border-rose-200 text-rose-700 text-[11px] font-semibold"
                        >
                          Reject
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* CREATE DATA ELEMENT MODAL */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleCreateElement}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg p-5 space-y-3 max-h-[90vh] overflow-y-auto text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-bold text-slate-900">New Data Element (Metadata Only)</h3>
              <button type="button" onClick={() => setShowCreateModal(false)}><X size={16} /></button>
            </div>
            <input
              type="text"
              placeholder="Element name (e.g. Patient Diagnostic Report)"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              required
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="grid grid-cols-2 gap-2.5">
              <select value={newCategory} onChange={(e) => setNewCategory(e.target.value)} className="px-3 py-2 rounded-lg border border-slate-300">
                {CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
              <select value={newSensitivity} onChange={(e) => setNewSensitivity(e.target.value)} className="px-3 py-2 rounded-lg border border-slate-300">
                {SENSITIVITIES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2.5">
              <select value={newAssetId} onChange={(e) => setNewAssetId(e.target.value)} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="">Holding System (Optional)</option>
                {(options?.assets || []).map((a: any) => <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              <select value={newScheduleId} onChange={(e) => setNewScheduleId(e.target.value)} className="px-3 py-2 rounded-lg border border-slate-300">
                <option value="">Retention Schedule (Optional)</option>
                {(options?.schedules || []).map((s: any) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
            </div>
            <input
              type="text"
              placeholder="Initial purpose codes (comma separated, e.g. CARE_COMMUNICATIONS)"
              value={newPurposeCodesText}
              onChange={(e) => setNewPurposeCodesText(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <input
              type="text"
              placeholder="Legal basis note (e.g. DPDP Sec. 6 Explicit Consent)"
              value={newLegalBasisNote}
              onChange={(e) => setNewLegalBasisNote(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="grid grid-cols-2 gap-2.5 items-center">
              <label className="flex items-center gap-2 font-medium text-slate-700">
                <input type="checkbox" checked={newCrossBorder} onChange={(e) => setNewCrossBorder(e.target.checked)} />
                Cross-border transfer
              </label>
              <input
                type="date"
                value={newRefDate}
                onChange={(e) => setNewRefDate(e.target.value)}
                className="px-3 py-1.5 rounded-lg border border-slate-300"
                title="Retention reference date"
              />
            </div>
            {newCrossBorder && (
              <input
                type="text"
                placeholder="Cross-border regions (e.g. EU, Singapore)"
                value={newCrossBorderRegions}
                onChange={(e) => setNewCrossBorderRegions(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-300"
              />
            )}
            <textarea
              placeholder="Metadata description (do not enter personal data)"
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowCreateModal(false)} className="px-3 py-1.5 rounded-lg border border-slate-300">Cancel</button>
              <button type="submit" disabled={submitting} className="px-4 py-1.5 rounded-lg bg-teal-600 text-white font-semibold">Create</button>
            </div>
          </form>
        </div>
      )}

      {/* CSV IMPORT MODAL WITH DRY-RUN & DOCUMENTED COLUMNS */}
      {showImportModal && (
        <div
          data-testid="csv-import-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl p-5 space-y-3 max-h-[90vh] overflow-y-auto text-xs">
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-bold text-slate-900">Import Data Inventory CSV (Discovery Tool / Bulk)</h3>
              <button type="button" onClick={() => setShowImportModal(false)}><X size={16} /></button>
            </div>
            <div className="flex items-center justify-between bg-slate-50 border border-slate-200 rounded-lg p-2.5">
              <span>Strictly metadata only — rows with personal data or PII column headers are rejected.</span>
              <button
                type="button"
                onClick={() => setShowColumnsDoc((v) => !v)}
                className="text-teal-700 font-semibold underline shrink-0 ml-2"
              >
                {showColumnsDoc ? 'Hide Columns' : 'Documented Columns'}
              </button>
            </div>
            {showColumnsDoc && (
              <div className="bg-slate-900 text-slate-100 rounded-lg p-3 font-mono text-[11px] space-y-1">
                {(options?.documentedImportColumns || []).map((col: string) => (
                  <div key={col}>• {col}</div>
                ))}
              </div>
            )}
            <div>
              <input
                type="file"
                accept=".csv,text/csv"
                onChange={async (e) => {
                  const f = e.target.files?.[0];
                  if (f) setCsvText(await f.text());
                }}
                className="text-xs mb-2"
              />
              <textarea
                data-testid="csv-import-textarea"
                value={csvText}
                onChange={(e) => setCsvText(e.target.value)}
                rows={6}
                className="w-full p-2.5 rounded-lg border border-slate-300 font-mono text-[11px]"
              />
            </div>

            {dryRunResult && (
              <div
                data-testid="csv-dry-run-result"
                className="p-3 rounded-lg border border-slate-200 bg-slate-50 space-y-2"
              >
                <div className="font-bold text-slate-900">
                  Dry-Run Preview: {dryRunResult.totalRows} rows · {dryRunResult.validCount} valid (
                  {dryRunResult.willCreate} create, {dryRunResult.willUpdate} update) ·{' '}
                  {dryRunResult.errorCount} error(s)
                </div>
                {dryRunResult.errors?.map((er: any, idx: number) => (
                  <div key={idx} className="text-rose-700">Row {er.row}: {er.error}</div>
                ))}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowImportModal(false)} className="px-3 py-1.5 rounded-lg border border-slate-300">Cancel</button>
              <button
                type="button"
                data-testid="csv-dry-run-btn"
                onClick={handleCsvDryRun}
                disabled={submitting}
                className="px-3.5 py-1.5 rounded-lg border border-teal-600 text-teal-700 hover:bg-teal-50 font-semibold"
              >
                Run Dry-Run
              </button>
              <button
                type="button"
                data-testid="csv-apply-import-btn"
                onClick={handleCsvImportApply}
                disabled={submitting}
                className="px-4 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
              >
                Import Elements
              </button>
            </div>
          </div>
        </div>
      )}

      {/* CREATE RETENTION SCHEDULE MODAL */}
      {showScheduleModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4">
          <form
            onSubmit={handleCreateSchedule}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-bold text-slate-900">New Retention Schedule</h3>
              <button type="button" onClick={() => setShowScheduleModal(false)}><X size={16} /></button>
            </div>
            <input
              type="text"
              placeholder="Schedule name"
              value={schedName}
              onChange={(e) => setSchedName(e.target.value)}
              required
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="grid grid-cols-3 gap-2">
              <input
                type="number"
                min={1}
                value={schedDays}
                onChange={(e) => setSchedDays(e.target.value)}
                required
                className="px-3 py-2 rounded-lg border border-slate-300"
              />
              <select value={schedTrigger} onChange={(e) => setSchedTrigger(e.target.value)} className="px-2 py-2 rounded-lg border border-slate-300">
                {TRIGGERS.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
              <select value={schedAction} onChange={(e) => setSchedAction(e.target.value)} className="px-2 py-2 rounded-lg border border-slate-300">
                {ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
              </select>
            </div>
            <input
              type="text"
              placeholder="Legal / statutory source (e.g. RBI Master Direction)"
              value={schedLegalSource}
              onChange={(e) => setSchedLegalSource(e.target.value)}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <label className="flex items-center gap-2 font-medium text-slate-700">
              <input
                type="checkbox"
                checked={schedRequiresApproval}
                onChange={(e) => setSchedRequiresApproval(e.target.checked)}
              />
              Require approval before marking retention review complete
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowScheduleModal(false)} className="px-3 py-1.5 rounded-lg border border-slate-300">Cancel</button>
              <button type="submit" disabled={submitting} className="px-4 py-1.5 rounded-lg bg-teal-600 text-white font-semibold">Save Schedule</button>
            </div>
          </form>
        </div>
      )}

      {/* COMPLETE RETENTION REVIEW MODAL (EVIDENCE ATTACHMENT) */}
      {completeReviewTarget && (
        <div
          data-testid="complete-review-modal"
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 p-4"
        >
          <form
            onSubmit={handleCompleteReviewSubmit}
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-5 space-y-3 text-xs"
          >
            <div className="flex items-center justify-between border-b border-slate-200 pb-2.5">
              <h3 className="text-sm font-bold text-slate-900">Complete Retention Review</h3>
              <button type="button" onClick={() => setCompleteReviewTarget(null)}><X size={16} /></button>
            </div>
            <p className="text-slate-600">
              Element: <strong>{completeReviewTarget.element?.name}</strong>. Attach scanned clean proof (EICAR or unscanned files are blocked). No data is deleted automatically.
            </p>
            <div>
              <label className="block font-semibold text-slate-700 mb-1">Verification Proof File</label>
              <input
                type="file"
                data-testid="review-evidence-file-input"
                onChange={(e) => setReviewFile(e.target.files?.[0] || null)}
                required
                className="w-full text-xs"
              />
            </div>
            <textarea
              placeholder="Review notes (no personal data)..."
              value={reviewNotes}
              onChange={(e) => setReviewNotes(e.target.value)}
              rows={2}
              className="w-full px-3 py-2 rounded-lg border border-slate-300"
            />
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setCompleteReviewTarget(null)} className="px-3 py-1.5 rounded-lg border border-slate-300">Cancel</button>
              <button
                type="submit"
                data-testid="submit-review-complete-btn"
                disabled={submitting}
                className="px-4 py-1.5 rounded-lg bg-teal-600 text-white font-semibold"
              >
                Upload Scanned Proof & Submit
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
