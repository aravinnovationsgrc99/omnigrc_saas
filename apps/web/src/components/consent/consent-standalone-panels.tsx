'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  Upload,
  Download,
  Link2,
  QrCode,
  ClipboardCheck,
  FileSpreadsheet,
  Printer,
  Ban,
  Copy,
  RefreshCw,
} from 'lucide-react';
import { apiRequest, getStoredTokens, API_BASE_URL } from '@/lib/api-client';
import { useToast } from '@/context/toast-context';
import { StatusBadge } from '@/components/ui/status-badge';
import { renderQrSvgDataUrl } from '@/lib/qr-svg';

interface PurposeLite {
  id: string;
  code: string;
  name: string;
  status: string;
}

interface NoticeLite {
  id: string;
  title?: string | null;
  language: string;
  text: string;
  version: number;
  status: string;
  purposeIds: string[];
}

interface SubjectLite {
  id: string;
  externalRef: string;
  language: string;
  isMinor?: boolean;
}

async function fetchAuthedBlobDownload(path: string, fallbackName: string) {
  const tokens = getStoredTokens();
  const res = await fetch(`${API_BASE_URL}${path}`, {
    headers: tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {},
  });
  if (!res.ok) {
    const errJson = await res.json().catch(() => ({}));
    throw new Error(errJson.message || `Download failed (${res.status})`);
  }
  const blob = await res.blob();
  const disposition = res.headers.get('content-disposition') || '';
  const match = disposition.match(/filename="?([^"]+)"?/i);
  const filename = match?.[1] || fallbackName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export function StandaloneOperationsPanel({
  isAdmin,
  canManage,
  purposes,
  notices,
  subjects,
  onDataChanged,
}: {
  isAdmin: boolean;
  canManage: boolean;
  purposes: PurposeLite[];
  notices: NoticeLite[];
  subjects: SubjectLite[];
  onDataChanged: () => Promise<void>;
}) {
  const { showToast } = useToast();
  const [subTab, setSubTab] = useState<'import' | 'links' | 'staff' | 'legacy'>('import');

  // B2: Subject Import state
  const [subjCsv, setSubjCsv] = useState('');
  const [subjPreview, setSubjPreview] = useState<any | null>(null);
  const [subjBusy, setSubjBusy] = useState(false);

  // B3: Preference Links & QR state
  const [linkRefsText, setLinkRefsText] = useState('');
  const [linkTtlDays, setLinkTtlDays] = useState(7);
  const [linkGuardianRef, setLinkGuardianRef] = useState('');
  const [generatedLinks, setGeneratedLinks] = useState<
    Array<{ externalRef: string; link: string; expiresAt: string; tokenVersion: number; issuedById?: string }>
  >([]);
  const [linkBusy, setLinkBusy] = useState(false);
  const [qrModalItem, setQrModalItem] = useState<{
    externalRef: string;
    link: string;
    expiresAt: string;
    svgUrl: string;
  } | null>(null);

  // B4: Staff-Assisted Capture state
  const [staffRef, setStaffRef] = useState('');
  const [staffLang, setStaffLang] = useState('en');
  const [staffChannel, setStaffChannel] = useState<'IN_PERSON' | 'PAPER' | 'PHONE'>('IN_PERSON');
  const [staffConfirmed, setStaffConfirmed] = useState(false);
  const [staffNote, setStaffNote] = useState('');
  const [staffFile, setStaffFile] = useState<File | null>(null);
  const [staffActions, setStaffActions] = useState<Record<string, 'GRANT' | 'DENY' | 'WITHDRAW' | ''>>({});
  const [staffBusy, setStaffBusy] = useState(false);

  // B5: Legacy Import state
  const [legacyCsv, setLegacyCsv] = useState('');
  const [legacyPreview, setLegacyPreview] = useState<any | null>(null);
  const [legacyBusy, setLegacyBusy] = useState(false);

  const activeNotices = notices.filter((n) => n.status === 'ACTIVE');
  const selectedNotice =
    activeNotices.find((n) => n.language.toLowerCase() === staffLang.toLowerCase()) ||
    activeNotices[0] ||
    null;
  const availableLangs = Array.from(new Set(activeNotices.map((n) => n.language)));

  const handleFileRead = (file: File | undefined, setter: (v: string) => void, reset: () => void) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      setter(String(reader.result || ''));
      reset();
    };
    reader.readAsText(file);
  };

  const runSubjectImport = async (dryRun: boolean) => {
    if (!subjCsv.trim()) {
      showToast('Paste CSV content or upload a CSV file first.', 'error');
      return;
    }
    setSubjBusy(true);
    try {
      const res = await apiRequest<any>('/consent/subjects/import', {
        method: 'POST',
        body: JSON.stringify({ csv: subjCsv, dryRun }),
      });
      setSubjPreview(res);
      if (dryRun) {
        showToast(`Dry-run complete: ${res.validRows} valid, ${res.errorRows} errors.`, res.errorRows > 0 ? 'error' : 'success');
      } else {
        showToast(`Imported subjects: ${res.createdCount} created, ${res.updatedCount} updated.`, 'success');
        await onDataChanged();
      }
    } catch (err: any) {
      showToast(err?.message || 'Subject import failed.', 'error');
    } finally {
      setSubjBusy(false);
    }
  };

  const runGenerateLinks = async () => {
    const refs = linkRefsText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (refs.length === 0) {
      showToast('Enter at least one externalRef.', 'error');
      return;
    }
    setLinkBusy(true);
    try {
      const res = await apiRequest<any>('/consent/links/generate', {
        method: 'POST',
        body: JSON.stringify({
          subjectRefs: refs,
          ttlSeconds: Math.max(60, Math.round(linkTtlDays * 86400)),
          guardianRef: linkGuardianRef.trim() || undefined,
          format: 'json',
        }),
      });
      setGeneratedLinks(res.links || []);
      showToast(`Generated ${res.count} preference link(s). Deliver via your own channel.`, 'success');
      await onDataChanged();
    } catch (err: any) {
      showToast(err?.message || 'Failed to generate preference links.', 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const downloadLinksCsv = () => {
    if (generatedLinks.length === 0) return;
    const rows = ['externalRef,link,expiresAt'];
    for (const item of generatedLinks) {
      rows.push(`"${item.externalRef.replace(/"/g, '""')}","${item.link.replace(/"/g, '""')}","${item.expiresAt}"`);
    }
    const blob = new Blob([rows.join('\n')], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `consent-preference-links-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const openQr = (item: { externalRef: string; link: string; expiresAt: string }) => {
    try {
      setQrModalItem({ ...item, svgUrl: renderQrSvgDataUrl(item.link) });
    } catch (err: any) {
      showToast(err?.message || 'Could not generate QR code.', 'error');
    }
  };

  const handleRevokeLinks = async (externalRef: string) => {
    try {
      await apiRequest(`/consent/subjects/${encodeURIComponent(externalRef)}/revoke-links`, {
        method: 'POST',
      });
      showToast(`All prior preference links revoked for ${externalRef}.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to revoke links.', 'error');
    }
  };

  const handleBulkRevoke = async (all: boolean) => {
    const refs = linkRefsText
      .split(/[\n,;]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!all && refs.length === 0) {
      showToast('Enter at least one externalRef for bulk revoke.', 'error');
      return;
    }
    setLinkBusy(true);
    try {
      const res = await apiRequest<any>('/consent/links/revoke-bulk', {
        method: 'POST',
        body: JSON.stringify(all ? { all: true } : { subjectRefs: refs }),
      });
      showToast(`Revoked prior links for ${res.revokedCount} subject(s).`, 'success');
      await onDataChanged();
    } catch (err: any) {
      showToast(err?.message || 'Bulk revoke failed.', 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleReissueLink = async (externalRef: string) => {
    setLinkBusy(true);
    try {
      const res = await apiRequest<any>(`/consent/subjects/${encodeURIComponent(externalRef)}/reissue-link`, {
        method: 'POST',
        body: JSON.stringify({
          ttlSeconds: Math.max(60, Math.round(linkTtlDays * 86400)),
          guardianRef: linkGuardianRef.trim() || undefined,
        }),
      });
      setGeneratedLinks((prev) => [
        {
          externalRef: res.externalRef,
          link: res.link,
          expiresAt: res.expiresAt,
          tokenVersion: res.tokenVersion,
          issuedById: res.issuedById,
        },
        ...prev.filter((item) => item.externalRef !== res.externalRef),
      ]);
      showToast(`Re-issued link for ${externalRef} (v${res.tokenVersion}); prior links revoked.`, 'success');
      await onDataChanged();
    } catch (err: any) {
      showToast(err?.message || 'Failed to re-issue link.', 'error');
    } finally {
      setLinkBusy(false);
    }
  };

  const handleStaffCapture = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosen = Object.entries(staffActions)
      .filter(([, act]) => act !== '')
      .map(([code, action]) => ({ code, action }));
    if (!staffRef.trim()) {
      showToast('Subject externalRef is required.', 'error');
      return;
    }
    if (chosen.length === 0) {
      showToast('Select at least one purpose action.', 'error');
      return;
    }
    if (!staffConfirmed) {
      showToast('Please confirm the person was shown this notice.', 'error');
      return;
    }

    setStaffBusy(true);
    try {
      const formData = new FormData();
      formData.append('subjectExternalRef', staffRef.trim());
      formData.append('channel', staffChannel);
      formData.append('language', selectedNotice?.language || staffLang);
      if (selectedNotice?.id) formData.append('noticeId', selectedNotice.id);
      if (selectedNotice?.version) formData.append('noticeVersion', String(selectedNotice.version));
      formData.append('purposes', JSON.stringify(chosen));
      formData.append('confirmedNoticeShown', 'true');
      if (staffNote.trim()) formData.append('note', staffNote.trim());
      if (staffFile) formData.append('file', staffFile);

      const tokens = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/consent/staff-capture`, {
        method: 'POST',
        headers: tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {},
        body: formData,
      });
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || `Staff capture failed (${res.status})`);
      }
      const data = await res.json();
      showToast(
        `Recorded ${data.recorded?.length || 0} staff-assisted decision(s) for ${data.subjectRef}${data.evidence ? ' with scanned form proof.' : '.'}`,
        'success',
      );
      setStaffConfirmed(false);
      setStaffNote('');
      setStaffFile(null);
      setStaffActions({});
      await onDataChanged();
    } catch (err: any) {
      showToast(err?.message || 'Staff-assisted capture failed.', 'error');
    } finally {
      setStaffBusy(false);
    }
  };

  const runLegacyImport = async (dryRun: boolean) => {
    if (!legacyCsv.trim()) {
      showToast('Paste legacy CSV content or upload a file first.', 'error');
      return;
    }
    setLegacyBusy(true);
    try {
      const res = await apiRequest<any>('/consent/events/import', {
        method: 'POST',
        body: JSON.stringify({ csv: legacyCsv, dryRun }),
      });
      setLegacyPreview(res);
      if (dryRun) {
        showToast(`Legacy dry-run: ${res.validRows} valid, ${res.errorRows} errors.`, res.errorRows > 0 ? 'error' : 'success');
      } else {
        showToast(`Legacy batch ${res.batchId}: ${res.importedCount} events imported.`, 'success');
        await onDataChanged();
      }
    } catch (err: any) {
      showToast(err?.message || 'Legacy import failed.', 'error');
    } finally {
      setLegacyBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        {[
          { key: 'import', label: 'Subject Import', icon: Upload },
          { key: 'links', label: 'Preference Links & QR', icon: Link2 },
          { key: 'staff', label: 'Staff-Assisted Capture', icon: ClipboardCheck },
          { key: 'legacy', label: 'Legacy Event Import', icon: FileSpreadsheet },
        ].map((item) => {
          const Icon = item.icon;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => setSubTab(item.key as any)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border flex items-center gap-1.5 ${
                subTab === item.key
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon size={13} />
              {item.label}
            </button>
          );
        })}
      </div>

      {/* B2: Subject Import */}
      {subTab === 'import' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Subject CSV Import (No Personal Data)</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Allowed columns only: <code>externalRef, language, isMinor, guardianRef</code>. Files containing names, emails, phone numbers, or other personal data columns are rejected. ADMIN only.
              </p>
            </div>
            <button
              type="button"
              className="omni-btn-secondary text-xs px-3 py-1.5 flex items-center gap-1.5"
              onClick={() =>
                fetchAuthedBlobDownload('/consent/subjects/import/template', 'consent-subjects-template.csv').catch(
                  (err) => showToast(err.message, 'error'),
                )
              }
            >
              <Download size={13} /> Download Template
            </button>
          </div>
          {!isAdmin && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              Subject CSV import is restricted to ADMIN users.
            </div>
          )}
          <div className="space-y-2">
            <input
              type="file"
              accept=".csv,text/csv"
              disabled={!isAdmin}
              aria-label="Upload subjects CSV file"
              onChange={(e) => handleFileRead(e.target.files?.[0], setSubjCsv, () => setSubjPreview(null))}
              className="text-xs"
            />
            <textarea
              rows={5}
              disabled={!isAdmin}
              value={subjCsv}
              onChange={(e) => {
                setSubjCsv(e.target.value);
                setSubjPreview(null);
              }}
              placeholder={'externalRef,language,isMinor,guardianRef\nSUBJ-1001,en,false,\nSUBJ-CHILD-1,en,true,SUBJ-1001'}
              className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
            />
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!isAdmin || subjBusy}
              onClick={() => runSubjectImport(true)}
              className="omni-btn-secondary text-xs px-3 py-2"
            >
              Dry-Run Preview
            </button>
            <button
              type="button"
              disabled={!isAdmin || subjBusy || !subjPreview || subjPreview.errorRows > 0}
              onClick={() => runSubjectImport(false)}
              className="omni-btn-primary text-xs px-4 py-2"
            >
              Commit Subject Import
            </button>
          </div>
          {subjPreview && (
            <div className="border border-slate-200 rounded-lg p-3 space-y-2 text-xs" data-testid="subject-import-preview">
              <div className="flex flex-wrap gap-4 font-semibold text-slate-800">
                <span>Total: {subjPreview.totalRows}</span>
                <span>Valid: {subjPreview.validRows ?? subjPreview.totalRows}</span>
                <span className={subjPreview.errorRows > 0 ? 'text-rose-700' : 'text-teal-700'}>
                  Errors: {subjPreview.errorRows}
                </span>
                {subjPreview.dryRun ? (
                  <>
                    <span>Would create: {subjPreview.wouldCreate}</span>
                    <span>Would update: {subjPreview.wouldUpdate}</span>
                  </>
                ) : (
                  <>
                    <span>Created: {subjPreview.createdCount}</span>
                    <span>Updated: {subjPreview.updatedCount}</span>
                  </>
                )}
              </div>
              {Array.isArray(subjPreview.errors) && subjPreview.errors.length > 0 && (
                <div className="text-rose-700 space-y-1">
                  {subjPreview.errors.map((err: any, idx: number) => (
                    <div key={idx} className="font-mono text-[11px]">
                      Row {err.row} ({err.externalRef || 'blank'}): {err.error}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* B3: Preference Links & QR */}
      {subTab === 'links' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Signed, Expiring, Revocable Preference Links &amp; QR</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              OMNiGRC sends <strong>no SMS or email</strong> to subjects. Generate links as CSV or printable QR codes and distribute them via your own channel.
            </p>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <div className="md:col-span-2">
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Subject External Refs (one per line or comma-separated)
              </label>
              <textarea
                rows={3}
                disabled={!canManage}
                value={linkRefsText}
                onChange={(e) => setLinkRefsText(e.target.value)}
                placeholder={'SUBJ-1001\nSUBJ-1002'}
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
            <div className="space-y-2">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Expiry (Days, 1–365)</label>
                <input
                  type="number"
                  min={1}
                  max={365}
                  disabled={!canManage}
                  value={linkTtlDays}
                  onChange={(e) => setLinkTtlDays(Math.min(365, Math.max(1, Number(e.target.value) || 1)))}
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
                />
                {linkTtlDays > 30 && (
                  <p
                    role="alert"
                    data-testid="link-ttl-warning"
                    className="mt-1 text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-1"
                  >
                    Warning: links valid for {linkTtlDays} days (&gt;30d) increase exposure if forwarded or leaked.
                  </p>
                )}
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Guardian Ref (Optional)</label>
                <input
                  disabled={!canManage}
                  value={linkGuardianRef}
                  onChange={(e) => setLinkGuardianRef(e.target.value)}
                  placeholder="PARENT-01"
                  className="w-full px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                />
              </div>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={!canManage || linkBusy}
              onClick={runGenerateLinks}
              className="omni-btn-primary text-xs px-4 py-2 flex items-center gap-1.5"
            >
              <Link2 size={13} /> Generate Links
            </button>
            {isAdmin && (
              <>
                <button
                  type="button"
                  disabled={linkBusy}
                  onClick={() => handleBulkRevoke(false)}
                  className="omni-btn-secondary text-xs px-3 py-2 text-rose-700 flex items-center gap-1.5"
                >
                  <Ban size={13} /> Bulk Revoke Listed
                </button>
                <button
                  type="button"
                  disabled={linkBusy}
                  onClick={() => handleBulkRevoke(true)}
                  className="omni-btn-secondary text-xs px-3 py-2 text-rose-800 flex items-center gap-1.5"
                >
                  <Ban size={13} /> Revoke All Tenant Links
                </button>
              </>
            )}
            {generatedLinks.length > 0 && (
              <button
                type="button"
                onClick={downloadLinksCsv}
                className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1.5"
              >
                <Download size={13} /> Download CSV
              </button>
            )}
          </div>
          {generatedLinks.length > 0 && (
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                    <th className="py-2.5 px-3">externalRef</th>
                    <th className="py-2.5 px-3">Preference Link</th>
                    <th className="py-2.5 px-3">Expires</th>
                    <th className="py-2.5 px-3 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {generatedLinks.map((item) => (
                    <tr key={item.externalRef}>
                      <td className="py-2.5 px-3 font-mono font-semibold">{item.externalRef}</td>
                      <td className="py-2.5 px-3 font-mono text-[11px] max-w-xs truncate">{item.link}</td>
                      <td className="py-2.5 px-3 text-slate-600">
                        {new Date(item.expiresAt).toLocaleString()}
                        <div className="text-[10px] text-slate-500">v{item.tokenVersion}{item.issuedById ? ` · by ${item.issuedById.slice(0, 8)}` : ''}</div>
                      </td>
                      <td className="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          className="omni-btn-secondary text-[11px] px-2 py-1 inline-flex items-center gap-1"
                          onClick={() => {
                            navigator.clipboard?.writeText(item.link);
                            showToast('Link copied.', 'success');
                          }}
                        >
                          <Copy size={12} /> Copy
                        </button>
                        <button
                          type="button"
                          className="omni-btn-secondary text-[11px] px-2 py-1 inline-flex items-center gap-1"
                          onClick={() => openQr(item)}
                        >
                          <QrCode size={12} /> QR
                        </button>
                        {canManage && (
                          <button
                            type="button"
                            disabled={linkBusy}
                            className="omni-btn-secondary text-[11px] px-2 py-1 inline-flex items-center gap-1"
                            onClick={() => handleReissueLink(item.externalRef)}
                          >
                            Re-issue
                          </button>
                        )}
                        {isAdmin && (
                          <button
                            type="button"
                            className="omni-btn-secondary text-[11px] px-2 py-1 text-rose-700 inline-flex items-center gap-1"
                            onClick={() => handleRevokeLinks(item.externalRef)}
                          >
                            <Ban size={12} /> Revoke
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* B4: Staff-Assisted Capture */}
      {subTab === 'staff' && (
        <form onSubmit={handleStaffCapture} className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div>
            <h3 className="text-sm font-bold text-slate-900">Staff-Assisted Consent Capture</h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Record consent gathered in person, on paper, or by phone. Records <code>actorType: STAFF</code> with your staff user ID and optional scanned form evidence.
            </p>
          </div>
          {!canManage && (
            <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              Read-only role (EXTERNAL_AUDITOR cannot record staff-assisted consent).
            </div>
          )}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subject externalRef</label>
              <input
                required
                disabled={!canManage}
                list="staff-subject-refs"
                value={staffRef}
                onChange={(e) => setStaffRef(e.target.value)}
                placeholder="SUBJ-1001"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
              <datalist id="staff-subject-refs">
                {subjects.map((s) => (
                  <option key={s.id} value={s.externalRef} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Channel</label>
              <select
                disabled={!canManage}
                value={staffChannel}
                onChange={(e) => setStaffChannel(e.target.value as any)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                <option value="IN_PERSON">IN_PERSON</option>
                <option value="PAPER">PAPER</option>
                <option value="PHONE">PHONE</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Notice Language</label>
              <select
                disabled={!canManage}
                value={selectedNotice?.language || staffLang}
                onChange={(e) => setStaffLang(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
              >
                {(availableLangs.length > 0 ? availableLangs : ['en']).map((l) => (
                  <option key={l} value={l}>
                    {l.toUpperCase()}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {selectedNotice && (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
              <div className="text-[11px] font-bold uppercase text-slate-500">
                Active Notice: {selectedNotice.title || 'Privacy Notice'} (v{selectedNotice.version} · {selectedNotice.language.toUpperCase()})
              </div>
              <p className="text-xs text-slate-700 whitespace-pre-wrap">{selectedNotice.text}</p>
            </div>
          )}

          <div className="space-y-2">
            <div className="text-xs font-semibold text-slate-700">Purpose Decisions</div>
            <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
              {purposes.filter((p) => p.status === 'ACTIVE').map((p) => (
                <div key={p.id} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-slate-900">{p.name}</span>{' '}
                    <span className="font-mono text-[11px] text-slate-500">({p.code})</span>
                  </div>
                  <select
                    aria-label={`Staff capture decision for ${p.code}`}
                    disabled={!canManage}
                    value={staffActions[p.code] || ''}
                    onChange={(e) => setStaffActions((prev) => ({ ...prev, [p.code]: e.target.value as any }))}
                    className="border border-slate-300 rounded px-2 py-1 text-xs bg-white"
                  >
                    <option value="">No change</option>
                    <option value="GRANT">GRANT</option>
                    <option value="DENY">DENY</option>
                    <option value="WITHDRAW">WITHDRAW</option>
                  </select>
                </div>
              ))}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Optional Scanned Form / Proof Attachment (scanned via Evidence Vault)
              </label>
              <input
                type="file"
                disabled={!canManage}
                aria-label="Scanned consent form attachment"
                onChange={(e) => setStaffFile(e.target.files?.[0] || null)}
                className="text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Optional Note (No PII)</label>
              <input
                disabled={!canManage}
                value={staffNote}
                onChange={(e) => setStaffNote(e.target.value)}
                placeholder="Paper form desk ref #12"
                className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs font-semibold text-slate-800">
            <input
              type="checkbox"
              disabled={!canManage}
              checked={staffConfirmed}
              onChange={(e) => setStaffConfirmed(e.target.checked)}
            />
            I confirm the person was shown this notice
          </label>

          <button type="submit" disabled={!canManage || staffBusy} className="omni-btn-primary text-xs px-4 py-2">
            {staffBusy ? 'Recording...' : 'Record Staff-Assisted Consent'}
          </button>
        </form>
      )}

      {/* B5: Legacy Import */}
      {subTab === 'legacy' && (
        <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">Legacy Consent Event CSV Import</h3>
              <p className="text-xs text-slate-600 mt-0.5">
                Columns: <code>externalRef, purposeCode, action, occurredAt, sourceLabel</code>. Creates <code>IMPORTED</code> events tagged with a <code>batchId</code>; hash chain binds both <code>occurredAt</code> and <code>recordedAt</code>. Rejects unknown purposes and future dates. ADMIN only.
              </p>
            </div>
            <button
              type="button"
              className="omni-btn-secondary text-xs px-3 py-1.5 flex items-center gap-1.5"
              onClick={() =>
                fetchAuthedBlobDownload('/consent/events/import/template', 'consent-legacy-events-template.csv').catch(
                  (err) => showToast(err.message, 'error'),
                )
              }
            >
              <Download size={13} /> Download Template
            </button>
          </div>
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={!isAdmin}
            aria-label="Upload legacy events CSV file"
            onChange={(e) => handleFileRead(e.target.files?.[0], setLegacyCsv, () => setLegacyPreview(null))}
            className="text-xs"
          />
          <textarea
            rows={5}
            disabled={!isAdmin}
            value={legacyCsv}
            onChange={(e) => {
              setLegacyCsv(e.target.value);
              setLegacyPreview(null);
            }}
            placeholder={'externalRef,purposeCode,action,occurredAt,sourceLabel\nSUBJ-1001,CARE_COMMS,GRANT,2026-01-15T10:00:00Z,LegacyBinder'}
            className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
          />
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={!isAdmin || legacyBusy}
              onClick={() => runLegacyImport(true)}
              className="omni-btn-secondary text-xs px-3 py-2"
            >
              Dry-Run Legacy Preview
            </button>
            <button
              type="button"
              disabled={!isAdmin || legacyBusy || !legacyPreview || legacyPreview.errorRows > 0}
              onClick={() => runLegacyImport(false)}
              className="omni-btn-primary text-xs px-4 py-2"
            >
              Commit Legacy Import
            </button>
          </div>
          {legacyPreview && (
            <div className="border border-slate-200 rounded-lg p-3 space-y-2 text-xs" data-testid="legacy-import-preview">
              <div className="flex flex-wrap gap-4 font-semibold text-slate-800">
                <span>Total: {legacyPreview.totalRows}</span>
                <span>Valid: {legacyPreview.validRows ?? legacyPreview.totalRows}</span>
                <span className={legacyPreview.errorRows > 0 ? 'text-rose-700' : 'text-teal-700'}>
                  Errors: {legacyPreview.errorRows}
                </span>
                {legacyPreview.batchId && <span className="font-mono">Batch: {legacyPreview.batchId}</span>}
              </div>
              {Array.isArray(legacyPreview.errors) && legacyPreview.errors.length > 0 && (
                <div className="text-rose-700 space-y-1">
                  {legacyPreview.errors.map((err: any, idx: number) => (
                    <div key={idx} className="font-mono text-[11px]">
                      Row {err.row} ({err.externalRef || 'blank'}): {err.error}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Printable QR Modal */}
      {qrModalItem && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <div className="bg-white rounded-xl max-w-sm w-full p-6 space-y-4 text-center shadow-xl">
            <h3 className="text-base font-bold text-slate-900">Preference Link QR</h3>
            <p className="text-xs font-mono text-slate-600">{qrModalItem.externalRef}</p>
            <img
              src={qrModalItem.svgUrl}
              alt={`QR code for ${qrModalItem.externalRef}`}
              className="mx-auto w-56 h-56 border border-slate-200 rounded-lg p-2 bg-white"
            />
            <p className="text-[11px] text-slate-500">
              Expires: {new Date(qrModalItem.expiresAt).toLocaleString()}
            </p>
            <div className="flex justify-center gap-2">
              <button
                type="button"
                className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1"
                onClick={() => window.print()}
              >
                <Printer size={13} /> Print
              </button>
              <button
                type="button"
                className="omni-btn-primary text-xs px-4 py-2"
                onClick={() => setQrModalItem(null)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export function ConsentExportsPanel({
  canManage,
  purposes,
}: {
  canManage: boolean;
  purposes: PurposeLite[];
}) {
  const { showToast } = useToast();
  const [exportsList, setExportsList] = useState<any[]>([]);
  const [exportType, setExportType] = useState<'DO_NOT_PROCESS' | 'CHANGES_SINCE' | 'NEEDS_RECONSENT'>('DO_NOT_PROCESS');
  const [format, setFormat] = useState<'CSV' | 'JSON'>('CSV');
  const [purposeCode, setPurposeCode] = useState(purposes[0]?.code || '');
  const [sinceIso, setSinceIso] = useState('');
  const [cursorVal, setCursorVal] = useState('');
  const [busy, setBusy] = useState(false);

  const loadExports = useCallback(async () => {
    if (!canManage) return;
    try {
      const list = await apiRequest<any[]>('/consent/exports');
      setExportsList(Array.isArray(list) ? list : []);
    } catch {
      setExportsList([]);
    }
  }, [canManage]);

  useEffect(() => {
    loadExports();
  }, [loadExports]);

  useEffect(() => {
    if (!purposeCode && purposes.length > 0) setPurposeCode(purposes[0].code);
  }, [purposes, purposeCode]);

  const handleGenerate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body: Record<string, any> = { exportType, format };
      if (exportType === 'DO_NOT_PROCESS') body.purposeCode = purposeCode;
      if (exportType === 'NEEDS_RECONSENT' && purposeCode) body.purposeCode = purposeCode;
      if (exportType === 'CHANGES_SINCE') {
        if (purposeCode) body.purposeCode = purposeCode;
        if (cursorVal.trim() !== '') body.cursor = Number(cursorVal);
        if (sinceIso.trim() !== '') body.since = new Date(sinceIso).toISOString();
      }
      const res = await apiRequest<any>('/consent/exports', {
        method: 'POST',
        body: JSON.stringify(body),
      });
      showToast(`Export generated (${res.export.rowCount} rows). Download link expires automatically.`, 'success');
      await loadExports();
    } catch (err: any) {
      showToast(err?.message || 'Export failed.', 'error');
    } finally {
      setBusy(false);
    }
  };

  if (!canManage) {
    return (
      <div className="bg-white rounded-xl border border-slate-200 p-6 text-xs text-slate-600">
        Exports are restricted to ADMIN and ANALYST users.
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-xl border border-slate-200 p-5 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Consent Compliance Audit Report (PDF &amp; CSV)</h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Generates a dated compliance report covering purposes, notice versions, grants, withdrawals, expiries, SLA stats, DSR stats, chain verification, and checkpoints. Stored with SHA-256 and audited.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {(['PDF', 'CSV'] as const).map((fmt) => (
            <button
              key={fmt}
              type="button"
              disabled={busy}
              className="omni-btn-secondary text-xs px-3 py-1.5 inline-flex items-center gap-1.5"
              onClick={async () => {
                setBusy(true);
                try {
                  const res = await apiRequest<any>('/consent/reports/compliance', {
                    method: 'POST',
                    body: JSON.stringify({ format: fmt }),
                  });
                  showToast(`Generated ${fmt} report (SHA-256 ${String(res.sha256).slice(0, 12)}...).`, 'success');
                  await loadExports();
                } catch (err: any) {
                  showToast(err?.message || `Failed to generate ${fmt} report.`, 'error');
                } finally {
                  setBusy(false);
                }
              }}
            >
              <Download size={13} /> Generate {fmt} Report
            </button>
          ))}
        </div>
      </div>

      <form onSubmit={handleGenerate} className="bg-white rounded-xl border border-slate-200 p-5 space-y-4">
        <div>
          <h3 className="text-sm font-bold text-slate-900">Suppression &amp; Changes Exports</h3>
          <p className="text-xs text-slate-600 mt-0.5">
            Generate per-purpose <strong>do-not-process</strong> lists (<code>externalRef, state, since</code>) or <strong>changes since cursor/time</strong>. Every export writes an audited <code>ConsentExport</code> record with SHA-256 and an expiring download link. Files are never emailed.
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Export Type</label>
            <select
              value={exportType}
              onChange={(e) => setExportType(e.target.value as any)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="DO_NOT_PROCESS">Do-Not-Process</option>
              <option value="NEEDS_RECONSENT">Needs Re-Consent</option>
              <option value="CHANGES_SINCE">Changes Since</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">Format</label>
            <select
              value={format}
              onChange={(e) => setFormat(e.target.value as any)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              <option value="CSV">CSV</option>
              <option value="JSON">JSON</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-700 mb-1">
              Purpose {exportType === 'DO_NOT_PROCESS' ? '(Required)' : '(Optional)'}
            </label>
            <select
              required={exportType === 'DO_NOT_PROCESS'}
              value={purposeCode}
              onChange={(e) => setPurposeCode(e.target.value)}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
            >
              {exportType !== 'DO_NOT_PROCESS' && <option value="">All purposes</option>}
              {purposes.map((p) => (
                <option key={p.id} value={p.code}>
                  {p.code}
                </option>
              ))}
            </select>
          </div>
          {exportType === 'CHANGES_SINCE' && (
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Since Cursor / Date</label>
              <input
                value={cursorVal}
                onChange={(e) => setCursorVal(e.target.value)}
                placeholder="Cursor (e.g. 0)"
                className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
              />
            </div>
          )}
        </div>
        {exportType === 'CHANGES_SINCE' && (
          <div className="max-w-xs">
            <label className="block text-xs font-semibold text-slate-700 mb-1">Or Since Timestamp (ISO)</label>
            <input
              type="datetime-local"
              value={sinceIso}
              onChange={(e) => setSinceIso(e.target.value)}
              className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg"
            />
          </div>
        )}
        <div className="flex items-center gap-2">
          <button type="submit" disabled={busy} className="omni-btn-primary text-xs px-4 py-2">
            {busy ? 'Generating...' : 'Generate Export'}
          </button>
          <button
            type="button"
            onClick={loadExports}
            className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1"
          >
            <RefreshCw size={13} /> Refresh
          </button>
        </div>
      </form>

      <div className="bg-white rounded-xl border border-slate-200 overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 text-xs font-bold text-slate-900">
          Export History ({exportsList.length})
        </div>
        {exportsList.length === 0 ? (
          <div className="p-6 text-xs text-slate-500">No exports generated yet.</div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase">
                <th className="py-2.5 px-3">File / Type</th>
                <th className="py-2.5 px-3">Rows</th>
                <th className="py-2.5 px-3">SHA-256</th>
                <th className="py-2.5 px-3">Expires</th>
                <th className="py-2.5 px-3 text-right">Download</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {exportsList.map((ex) => {
                const expired = new Date(ex.expiresAt).getTime() <= Date.now();
                return (
                  <tr key={ex.id}>
                    <td className="py-2.5 px-3">
                      <div className="font-mono font-semibold text-slate-900">{ex.filename}</div>
                      <div className="text-[11px] text-slate-500">{ex.exportType} · {ex.format}</div>
                    </td>
                    <td className="py-2.5 px-3 font-mono">{ex.rowCount}</td>
                    <td className="py-2.5 px-3 font-mono text-[11px]" title={ex.sha256}>
                      {ex.sha256.slice(0, 12)}
                    </td>
                    <td className="py-2.5 px-3">
                      <StatusBadge
                        label={expired ? 'EXPIRED' : 'ACTIVE'}
                        variant={expired ? 'rose' : 'teal'}
                      />
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <button
                        type="button"
                        disabled={expired}
                        className="omni-btn-secondary text-[11px] px-2.5 py-1 inline-flex items-center gap-1 disabled:opacity-40"
                        onClick={() =>
                          fetchAuthedBlobDownload(`/consent/exports/${ex.id}/download`, ex.filename).catch(
                            (err) => showToast(err.message, 'error'),
                          )
                        }
                      >
                        <Download size={12} /> Download
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}
