'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  UserCheck,
  Plus,
  Search,
  Download,
  ShieldCheck,
  ShieldAlert,
  FileText,
  Settings,
  CheckCircle2,
  X,
  RefreshCw,
  Trash2,
  Edit3,
  History,
} from 'lucide-react';
import { apiRequest, getStoredTokens, API_BASE_URL } from '@/lib/api-client';
import { useAuth } from '@/context/auth-context';
import { useToast } from '@/context/toast-context';
import { Role } from '@omnigrc/shared';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineErrorState } from '@/components/ui/inline-error-state';
import { StatusBadge, StatusBadgeVariant } from '@/components/ui/status-badge';
import { SkeletonTable } from '@/components/ui/skeleton';

type ConsentTab = 'purposes' | 'notices' | 'records' | 'settings';

interface PurposeItem {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  legalBasis: string;
  dataCategories: string[];
  retentionDays: number;
  required: boolean;
  processorVendorIds: string[];
  version: number;
  status: 'DRAFT' | 'ACTIVE' | 'RETIRED';
}

interface NoticeItem {
  id: string;
  title?: string | null;
  purposeIds: string[];
  language: string;
  text: string;
  version: number;
  status: 'DRAFT' | 'ACTIVE' | 'RETIRED';
  publishedAt?: string | null;
  updatedAt: string;
}

interface SubjectSummary {
  id: string;
  externalRef: string;
  language: string;
  identifierHashes: string[];
  guardianSubjectId?: string | null;
  states: Array<{
    id: string;
    purposeId: string;
    status: 'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE';
    noticeVersion: number;
    channel: string;
    updatedAt: string;
    purpose?: { id: string; code: string; name: string };
  }>;
  _count?: { events: number };
}

interface SubjectDetail {
  subject: SubjectSummary;
  states: SubjectSummary['states'];
  events: Array<{
    id: string;
    purposeId: string;
    noticeVersion: number;
    action: 'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE';
    channel: string;
    occurredAt: string;
    recordedAt: string;
    prevHash: string;
    hash: string;
    purpose?: { id: string; code: string; name: string };
  }>;
  chainVerification: {
    valid: boolean;
    eventCount: number;
    reason?: string;
    headHash?: string;
  };
}

function statusVariant(status: string): StatusBadgeVariant {
  switch (status) {
    case 'ACTIVE':
    case 'GRANT':
      return 'teal';
    case 'WITHDRAW':
    case 'DENY':
      return 'rose';
    case 'EXPIRE':
    case 'RETIRED':
      return 'slate';
    default:
      return 'amber';
  }
}

export function ConsentView() {
  const { user, capabilities } = useAuth();
  const { showToast } = useToast();
  const canManage = user?.role !== Role.EXTERNAL_AUDITOR;

  const [tab, setTab] = useState<ConsentTab>('purposes');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [purposes, setPurposes] = useState<PurposeItem[]>([]);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [subjects, setSubjects] = useState<SubjectSummary[]>([]);
  const [subjectSearch, setSubjectSearch] = useState('');

  // Drawer / Modal state
  const [purposeModalOpen, setPurposeModalOpen] = useState(false);
  const [editingPurpose, setEditingPurpose] = useState<PurposeItem | null>(null);
  const [pCode, setPCode] = useState('');
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pBasis, setPBasis] = useState('CONSENT');
  const [pCategories, setPCategories] = useState('identity, contact');
  const [pRetention, setPRetention] = useState(365);
  const [pRequired, setPRequired] = useState(false);

  const [noticeModalOpen, setNoticeModalOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [nTitle, setNTitle] = useState('');
  const [nLang, setNLang] = useState('en');
  const [nText, setNText] = useState('');
  const [nStatus, setNStatus] = useState<'DRAFT' | 'ACTIVE' | 'RETIRED'>('DRAFT');
  const [nPurposeIds, setNPurposeIds] = useState<string[]>([]);

  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [eSubjectRef, setESubjectRef] = useState('');
  const [ePurposeId, setEPurposeId] = useState('');
  const [eAction, setEAction] = useState<'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE'>('GRANT');
  const [eChannel, setEChannel] = useState('WEB');

  const [selectedSubject, setSelectedSubject] = useState<SubjectDetail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  const loadAll = useCallback(async (searchQuery?: string) => {
    setLoading(true);
    setError(null);
    try {
      const qs = searchQuery && searchQuery.trim()
        ? `?search=${encodeURIComponent(searchQuery.trim())}`
        : '';
      const [pList, nList, sList] = await Promise.all([
        apiRequest<PurposeItem[]>('/consent/purposes'),
        apiRequest<NoticeItem[]>('/consent/notices'),
        apiRequest<SubjectSummary[]>(`/consent/subjects${qs}`),
      ]);
      setPurposes(Array.isArray(pList) ? pList : []);
      setNotices(Array.isArray(nList) ? nList : []);
      setSubjects(Array.isArray(sList) ? sList : []);
    } catch (err: any) {
      setError(err?.message || 'Unable to load Consent Management data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const openSubjectDrawer = async (ref: string) => {
    setDrawerLoading(true);
    try {
      const detail = await apiRequest<SubjectDetail>(
        `/consent/subjects/${encodeURIComponent(ref)}/state`,
      );
      setSelectedSubject(detail);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load subject consent state.', 'error');
    } finally {
      setDrawerLoading(false);
    }
  };

  const verifySubjectChain = async (ref: string) => {
    try {
      const res = await apiRequest<SubjectDetail['chainVerification']>(
        `/consent/subjects/${encodeURIComponent(ref)}/verify`,
      );
      setSelectedSubject((prev) => (prev ? { ...prev, chainVerification: res } : prev));
      showToast(
        res.valid
          ? `Hash chain verified (${res.eventCount} events intact).`
          : `Chain tamper detected: ${res.reason}`,
        res.valid ? 'success' : 'error',
      );
    } catch (err: any) {
      showToast(err?.message || 'Verification failed.', 'error');
    }
  };

  const downloadSubjectCsv = async (ref: string) => {
    try {
      const tokens = getStoredTokens();
      const res = await fetch(
        `${API_BASE_URL}/consent/subjects/${encodeURIComponent(ref)}/export`,
        {
          headers: tokens?.accessToken
            ? { Authorization: `Bearer ${tokens.accessToken}` }
            : {},
        },
      );
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `consent-${ref.replace(/[^a-zA-Z0-9._-]/g, '_')}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast('Exported subject consent ledger CSV.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Export failed.', 'error');
    }
  };

  const handleSavePurpose = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const dataCategories = pCategories
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      if (editingPurpose) {
        await apiRequest(`/consent/purposes/${editingPurpose.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: pName,
            description: pDesc,
            legalBasis: pBasis,
            dataCategories,
            retentionDays: Number(pRetention),
            required: pRequired,
          }),
        });
        showToast('Purpose updated.', 'success');
      } else {
        await apiRequest('/consent/purposes', {
          method: 'POST',
          body: JSON.stringify({
            code: pCode,
            name: pName,
            description: pDesc,
            legalBasis: pBasis,
            dataCategories,
            retentionDays: Number(pRetention),
            required: pRequired,
          }),
        });
        showToast('Purpose created.', 'success');
      }
      setPurposeModalOpen(false);
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save purpose.', 'error');
    }
  };

  const handleDeletePurpose = async (p: PurposeItem) => {
    try {
      await apiRequest(`/consent/purposes/${p.id}`, { method: 'DELETE' });
      showToast('Purpose deleted or retired.', 'success');
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to remove purpose.', 'error');
    }
  };

  const handleSaveNotice = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingNotice) {
        await apiRequest(`/consent/notices/${editingNotice.id}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: nTitle,
            language: nLang,
            text: nText,
            status: nStatus,
            purposeIds: nPurposeIds,
          }),
        });
        showToast('Notice updated.', 'success');
      } else {
        await apiRequest('/consent/notices', {
          method: 'POST',
          body: JSON.stringify({
            title: nTitle,
            language: nLang,
            text: nText,
            status: nStatus,
            purposeIds: nPurposeIds,
          }),
        });
        showToast('Notice created.', 'success');
      }
      setNoticeModalOpen(false);
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save notice.', 'error');
    }
  };

  const handleQuickEvent = async (
    subjectExternalRef: string,
    purposeId: string,
    action: 'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE',
    channel = 'ADMIN_PORTAL',
  ) => {
    try {
      await apiRequest('/consent/events', {
        method: 'POST',
        body: JSON.stringify({
          subjectExternalRef,
          purposeId,
          action,
          channel,
          idempotencyKey: `ui-${subjectExternalRef}-${purposeId}-${action}-${Date.now()}`,
        }),
      });
      showToast(`Recorded ${action} event.`, 'success');
      await loadAll(subjectSearch);
      if (selectedSubject?.subject.externalRef === subjectExternalRef) {
        await openSubjectDrawer(subjectExternalRef);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to record consent event.', 'error');
    }
  };

  const handleRecordEventSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await handleQuickEvent(eSubjectRef, ePurposeId || purposes[0]?.id, eAction, eChannel);
    setEventModalOpen(false);
  };

  const openCreatePurpose = () => {
    setEditingPurpose(null);
    setPCode('');
    setPName('');
    setPDesc('');
    setPBasis('CONSENT');
    setPCategories('identity, contact');
    setPRetention(365);
    setPRequired(false);
    setPurposeModalOpen(true);
  };

  const openEditPurpose = (p: PurposeItem) => {
    setEditingPurpose(p);
    setPCode(p.code);
    setPName(p.name);
    setPDesc(p.description || '');
    setPBasis(p.legalBasis);
    setPCategories((p.dataCategories || []).join(', '));
    setPRetention(p.retentionDays);
    setPRequired(p.required);
    setPurposeModalOpen(true);
  };

  const openCreateNotice = () => {
    setEditingNotice(null);
    setNTitle('');
    setNLang('en');
    setNText('');
    setNStatus('DRAFT');
    setNPurposeIds(purposes.map((p) => p.id));
    setNoticeModalOpen(true);
  };

  return (
    <div className="space-y-6">
      {/* Header with one-line helper text */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <UserCheck className="w-5 h-5 text-teal-700" />
            Consent Management
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Manage data-processing purposes, versioned privacy notices, and tamper-evident subject consent records.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {canManage && tab === 'purposes' && (
            <button className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5" onClick={openCreatePurpose}>
              <Plus size={14} /> New Purpose
            </button>
          )}
          {canManage && tab === 'notices' && (
            <button className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5" onClick={openCreateNotice}>
              <Plus size={14} /> New Notice
            </button>
          )}
          {canManage && tab === 'records' && (
            <button
              className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
              onClick={() => {
                setESubjectRef('');
                setEPurposeId(purposes[0]?.id || '');
                setEAction('GRANT');
                setEChannel('WEB');
                setEventModalOpen(true);
              }}
            >
              <Plus size={14} /> Record Event
            </button>
          )}
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 border-b border-slate-200">
        {(
          [
            { key: 'purposes', label: `Purposes (${purposes.length})`, icon: ShieldCheck },
            { key: 'notices', label: `Notices (${notices.length})`, icon: FileText },
            { key: 'records', label: `Records (${subjects.length})`, icon: History },
            { key: 'settings', label: 'Settings', icon: Settings },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors ${
                active
                  ? 'border-teal-700 text-teal-800 bg-teal-50/40'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon size={14} />
              {t.label}
            </button>
          );
        })}
      </div>

      {error && <InlineErrorState message={error} onRetry={() => loadAll(subjectSearch)} />}
      {loading && <SkeletonTable rows={5} cols={5} />}

      {/* TAB 1: PURPOSES */}
      {!loading && !error && tab === 'purposes' && (
        purposes.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title="No consent purposes configured"
            description="Next step: define at least one data-processing purpose (for example, Billing or Marketing) before publishing notices or collecting consent."
            actionLabel={canManage ? 'Create First Purpose' : undefined}
            onAction={canManage ? openCreatePurpose : undefined}
          />
        ) : (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Code &amp; Name</th>
                  <th className="py-3 px-4">Legal Basis</th>
                  <th className="py-3 px-4">Categories</th>
                  <th className="py-3 px-4">Retention</th>
                  <th className="py-3 px-4">Status</th>
                  {canManage && <th className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {purposes.map((p) => {
                  return (
                    <tr key={p.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4">
                        <div className="font-mono text-[11px] font-bold text-teal-800">{p.code} · v{p.version}</div>
                        <div className="font-semibold text-slate-900 mt-0.5">{p.name}</div>
                        {p.description && <div className="text-[11px] text-slate-500 mt-0.5">{p.description}</div>}
                      </td>
                      <td className="py-3 px-4 text-slate-700">
                        {p.legalBasis} {p.required ? <span className="ml-1 text-[10px] font-semibold text-amber-700">(Required)</span> : null}
                      </td>
                      <td className="py-3 px-4 text-slate-600">{(p.dataCategories || []).join(', ') || '—'}</td>
                      <td className="py-3 px-4 text-slate-700">{p.retentionDays} days</td>
                      <td className="py-3 px-4"><StatusBadge label={p.status} variant={statusVariant(p.status)} /></td>
                      {canManage && (
                        <td className="py-3 px-4 text-right space-x-2">
                          <button className="text-slate-600 hover:text-teal-700" title="Edit purpose" onClick={() => openEditPurpose(p)}>
                            <Edit3 size={14} />
                          </button>
                          <button className="text-slate-500 hover:text-red-600" title="Delete or retire purpose" onClick={() => handleDeletePurpose(p)}>
                            <Trash2 size={14} />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* TAB 2: NOTICES */}
      {!loading && !error && tab === 'notices' && (
        notices.length === 0 ? (
          <EmptyState
            icon={FileText}
            title="No privacy notices created"
            description="Next step: author a consent notice linking one or more active purposes and set its status to ACTIVE."
            actionLabel={canManage ? 'Create First Notice' : undefined}
            onAction={canManage ? openCreateNotice : undefined}
          />
        ) : (
          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                  <th className="py-3 px-4">Notice</th>
                  <th className="py-3 px-4">Language / Version</th>
                  <th className="py-3 px-4">Linked Purposes</th>
                  <th className="py-3 px-4">Status</th>
                  {canManage && <th className="py-3 px-4 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {notices.map((n) => {
                  return (
                    <tr key={n.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 max-w-md">
                        <div className="font-semibold text-slate-900">{n.title || `Privacy Notice v${n.version}`}</div>
                        <div className="text-[11px] text-slate-600 mt-0.5 line-clamp-2">{n.text}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-slate-700">{n.language.toUpperCase()} · v{n.version}</td>
                      <td className="py-3 px-4 text-slate-700">{n.purposeIds.length} purposes</td>
                      <td className="py-3 px-4"><StatusBadge label={n.status} variant={statusVariant(n.status)} /></td>
                      {canManage && (
                        <td className="py-3 px-4 text-right space-x-2">
                          <button
                            className="text-slate-600 hover:text-teal-700"
                            onClick={() => {
                              setEditingNotice(n);
                              setNTitle(n.title || '');
                              setNLang(n.language);
                              setNText(n.text);
                              setNStatus(n.status);
                              setNPurposeIds(n.purposeIds);
                              setNoticeModalOpen(true);
                            }}
                          >
                            <Edit3 size={14} />
                          </button>
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* TAB 3: RECORDS (Search by Subject) */}
      {!loading && !error && tab === 'records' && (
        <div className="space-y-4">
          <div className="flex items-center gap-2">
            <div className="relative flex-1 max-w-sm">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={subjectSearch}
                onChange={(e) => setSubjectSearch(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && loadAll(subjectSearch)}
                placeholder="Search by subject externalRef (e.g. SUBJ-0001)..."
                className="w-full pl-8 pr-3 py-2 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:border-teal-700"
              />
            </div>
            <button
              type="button"
              className="omni-btn-secondary text-xs px-3 py-2"
              onClick={() => loadAll(subjectSearch)}
            >
              Search
            </button>
          </div>

          {subjects.length === 0 ? (
            <EmptyState
              icon={History}
              title="No subject consent records found"
              description="Next step: record a subject consent event (GRANT, DENY, or WITHDRAW) or clear your search filter."
              actionLabel={subjectSearch ? 'Clear Search' : canManage ? 'Record Consent Event' : undefined}
              onAction={() => {
                if (subjectSearch) {
                  setSubjectSearch('');
                  loadAll('');
                } else if (canManage) {
                  setEventModalOpen(true);
                }
              }}
            />
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Subject External Ref</th>
                    <th className="py-3 px-4">Language</th>
                    <th className="py-3 px-4">Current States</th>
                    <th className="py-3 px-4">Events</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {subjects.map((s) => (
                    <tr key={s.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900">{s.externalRef}</td>
                      <td className="py-3 px-4 text-slate-600 uppercase">{s.language}</td>
                      <td className="py-3 px-4">
                        <div className="flex flex-wrap gap-1">
                          {s.states.map((st) => (
                            <StatusBadge
                              key={st.id}
                              label={`${st.purpose?.code || 'PURPOSE'}: ${st.status}`}
                              variant={statusVariant(st.status)}
                            />
                          ))}
                        </div>
                      </td>
                      <td className="py-3 px-4 text-slate-700">{s._count?.events ?? 0}</td>
                      <td className="py-3 px-4 text-right space-x-2">
                        <button
                          className="omni-btn-secondary text-[11px] px-2.5 py-1"
                          onClick={() => openSubjectDrawer(s.externalRef)}
                        >
                          Inspect State &amp; Chain
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SETTINGS */}
      {!loading && !error && tab === 'settings' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Module Licensing &amp; Isolation</div>
            <div className="text-sm font-semibold text-slate-900">
              Capability <code>CONSENT_MANAGEMENT</code>: {capabilities?.CONSENT_MANAGEMENT?.isAvailable ? 'ACTIVE' : 'DISABLED'}
            </div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Stored in an isolated Prisma client (<code>@prisma/consent-client</code> / <code>CONSENT_DATABASE_URL</code>) with Postgres Row-Level Security enforced per tenant via <code>app.current_tenant</code>.
            </p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Tamper-Evident Ledger</div>
            <div className="text-sm font-semibold text-slate-900">Append-Only SHA-256 Event Chain</div>
            <p className="text-xs text-slate-600 leading-relaxed">
              Every <code>GRANT</code>, <code>DENY</code>, <code>WITHDRAW</code>, and <code>EXPIRE</code> event links to the previous event hash for that subject and is idempotent by key. Audit logs record metadata only.
            </p>
          </div>
        </div>
      )}

      {/* Subject State & Hash Chain Drawer */}
      {selectedSubject && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40">
          <div className="bg-white w-full max-w-2xl h-full overflow-y-auto p-6 shadow-2xl space-y-5">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <div className="text-[11px] font-semibold uppercase tracking-wider text-teal-700">Subject Consent Ledger</div>
                <h2 className="text-lg font-bold text-slate-900 font-mono mt-0.5">{selectedSubject.subject.externalRef}</h2>
              </div>
              <button onClick={() => setSelectedSubject(null)} className="text-slate-400 hover:text-slate-700">
                <X size={20} />
              </button>
            </div>

            {drawerLoading ? (
              <SkeletonTable rows={4} cols={3} />
            ) : (
              <>
                <div className={`p-3.5 rounded-lg border flex items-center justify-between ${
                  selectedSubject.chainVerification.valid
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    : 'bg-red-50 border-red-200 text-red-900'
                }`}>
                  <div className="flex items-center gap-2 text-xs font-semibold">
                    {selectedSubject.chainVerification.valid ? <CheckCircle2 size={16} /> : <ShieldAlert size={16} />}
                    <span>
                      {selectedSubject.chainVerification.valid
                        ? `Hash Chain Verified (${selectedSubject.chainVerification.eventCount} events)`
                        : `Chain Verification Failed: ${selectedSubject.chainVerification.reason}`}
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      className="omni-btn-secondary text-[11px] px-2.5 py-1 flex items-center gap-1"
                      onClick={() => verifySubjectChain(selectedSubject.subject.externalRef)}
                    >
                      <RefreshCw size={12} /> Verify
                    </button>
                    <button
                      className="omni-btn-secondary text-[11px] px-2.5 py-1 flex items-center gap-1"
                      onClick={() => downloadSubjectCsv(selectedSubject.subject.externalRef)}
                    >
                      <Download size={12} /> Export CSV
                    </button>
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Current Consent State</h3>
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100">
                    {selectedSubject.states.map((st) => {
                      return (
                        <div key={st.id} className="p-3 flex items-center justify-between text-xs">
                          <div>
                            <div className="font-semibold text-slate-900">{st.purpose?.name || st.purposeId}</div>
                            <div className="text-[11px] text-slate-500 font-mono">{st.purpose?.code} · Notice v{st.noticeVersion} · {st.channel}</div>
                          </div>
                          <div className="flex items-center gap-2">
                            <StatusBadge label={st.status} variant={statusVariant(st.status)} />
                            {canManage && st.status === 'GRANT' && (
                              <button
                                className="omni-btn-secondary text-[11px] px-2 py-1 text-red-700"
                                onClick={() => handleQuickEvent(selectedSubject.subject.externalRef, st.purposeId, 'WITHDRAW')}
                              >
                                Withdraw
                              </button>
                            )}
                            {canManage && st.status !== 'GRANT' && (
                              <button
                                className="omni-btn-secondary text-[11px] px-2 py-1 text-teal-700"
                                onClick={() => handleQuickEvent(selectedSubject.subject.externalRef, st.purposeId, 'GRANT')}
                              >
                                Grant
                              </button>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>

                <div>
                  <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">Append-Only Event History</h3>
                  <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                    {selectedSubject.events.map((ev) => {
                      return (
                        <div key={ev.id} className="p-3 space-y-1">
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <StatusBadge label={ev.action} variant={statusVariant(ev.action)} />
                              <span className="font-semibold text-slate-900">{ev.purpose?.code || ev.purposeId}</span>
                              <span className="text-slate-500">via {ev.channel} (v{ev.noticeVersion})</span>
                            </div>
                            <span className="text-[11px] text-slate-500">{new Date(ev.occurredAt).toLocaleString()}</span>
                          </div>
                          <div className="font-mono text-[10px] text-slate-500 truncate">
                            prev: {ev.prevHash.slice(0, 12)} → hash: {ev.hash.slice(0, 16)}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            )}
          </div>
        </div>
      )}

      {/* Purpose Create/Edit Modal */}
      {purposeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleSavePurpose} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">{editingPurpose ? 'Edit Purpose' : 'New Consent Purpose'}</h3>
              <button type="button" onClick={() => setPurposeModalOpen(false)}><X size={18} /></button>
            </div>
            {!editingPurpose && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Code</label>
                <input required value={pCode} onChange={(e) => setPCode(e.target.value)} placeholder="CARE_COMMUNICATIONS" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Name</label>
              <input required value={pName} onChange={(e) => setPName(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
              <textarea value={pDesc} onChange={(e) => setPDesc(e.target.value)} rows={2} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Legal Basis</label>
                <input required value={pBasis} onChange={(e) => setPBasis(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Retention (Days)</label>
                <input type="number" min={1} value={pRetention} onChange={(e) => setPRetention(Number(e.target.value))} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Data Categories (comma-separated)</label>
              <input value={pCategories} onChange={(e) => setPCategories(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={pRequired} onChange={(e) => setPRequired(e.target.checked)} />
              Required purpose
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setPurposeModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Save</button>
            </div>
          </form>
        </div>
      )}

      {/* Notice Create/Edit Modal */}
      {noticeModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleSaveNotice} className="bg-white rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">{editingNotice ? 'Edit Notice' : 'New Consent Notice'}</h3>
              <button type="button" onClick={() => setNoticeModalOpen(false)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Title</label>
              <input value={nTitle} onChange={(e) => setNTitle(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Language</label>
                <input required value={nLang} onChange={(e) => setNLang(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                <select value={nStatus} onChange={(e) => setNStatus(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                  <option value="DRAFT">DRAFT</option>
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="RETIRED">RETIRED</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notice Text</label>
              <textarea required rows={4} value={nText} onChange={(e) => setNText(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setNoticeModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Save</button>
            </div>
          </form>
        </div>
      )}

      {/* Record Event Modal */}
      {eventModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleRecordEventSubmit} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Record Consent Event</h3>
              <button type="button" onClick={() => setEventModalOpen(false)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subject External Ref</label>
              <input required value={eSubjectRef} onChange={(e) => setESubjectRef(e.target.value)} placeholder="SUBJ-0026" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Purpose</label>
              <select value={ePurposeId} onChange={(e) => setEPurposeId(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                {purposes.map((p) => (
                  <option key={p.id} value={p.id}>{p.code} — {p.name}</option>
                ))}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Action</label>
                <select value={eAction} onChange={(e) => setEAction(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                  <option value="GRANT">GRANT</option>
                  <option value="DENY">DENY</option>
                  <option value="WITHDRAW">WITHDRAW</option>
                  <option value="EXPIRE">EXPIRE</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Channel</label>
                <input required value={eChannel} onChange={(e) => setEChannel(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setEventModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Append Event</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
