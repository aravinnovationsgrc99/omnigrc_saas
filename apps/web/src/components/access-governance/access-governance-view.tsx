'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  KeyRound,
  ShieldCheck,
  Users,
  CalendarClock,
  UserMinus,
  Plus,
  Download,
  RefreshCw,
  Info,
  CheckCircle2,
  XCircle,
} from 'lucide-react';
import { useAuth } from '@/context/auth-context';
import { useToast } from '@/context/toast-context';
import { apiRequest, getApiBaseUrl, getStoredTokens } from '@/lib/api-client';
import { Role } from '@omnigrc/shared';

type AccessTab = 'requests' | 'approvals' | 'grants' | 'campaigns' | 'leavers' | 'resources';

export function AccessGovernanceView() {
  const { user } = useAuth();
  const { addToast } = useToast();
  const isReadOnly = user?.role === Role.EXTERNAL_AUDITOR;
  const isManager =
    user?.role === Role.ADMIN ||
    user?.role === Role.ANALYST ||
    user?.role === Role.MSSP_ADMIN ||
    user?.role === Role.MSSP_ANALYST;

  const [tab, setTab] = useState<AccessTab>('requests');
  const [loading, setLoading] = useState(true);
  const [options, setOptions] = useState<any>(null);
  const [resources, setResources] = useState<any[]>([]);
  const [requests, setRequests] = useState<any[]>([]);
  const [grants, setGrants] = useState<any[]>([]);
  const [campaigns, setCampaigns] = useState<any[]>([]);
  const [leavers, setLeavers] = useState<any[]>([]);

  // Resource form
  const [resName, setResName] = useState('');
  const [resType, setResType] = useState<'APP' | 'DATA' | 'GROUP'>('APP');
  const [resOwnerId, setResOwnerId] = useState('');
  const [resSensitivity, setResSensitivity] = useState<'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED'>('INTERNAL');

  // Request form
  const [reqResourceId, setReqResourceId] = useState('');
  const [reqJustification, setReqJustification] = useState('');
  const [reqPermanent, setReqPermanent] = useState(false);
  const [reqEndsAt, setReqEndsAt] = useState('');

  // Campaign form
  const [campName, setCampName] = useState('');
  const [campCadence, setCampCadence] = useState<'MONTHLY' | 'QUARTERLY' | 'ANNUAL'>('QUARTERLY');
  const [campDueDays, setCampDueDays] = useState(30);

  // Leavers CSV import
  const [leaversCsv, setLeaversCsv] = useState('userId,emailHash,leaveDate\n');

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [optRes, rsrcRes, reqRes, gntRes, cmpRes, lvRes] = await Promise.all([
        apiRequest('/access-governance/options'),
        apiRequest('/access-governance/resources'),
        apiRequest('/access-governance/requests'),
        apiRequest('/access-governance/grants'),
        apiRequest('/access-governance/campaigns'),
        apiRequest('/access-governance/leavers'),
      ]);
      setOptions(optRes);
      setResources(Array.isArray(rsrcRes) ? rsrcRes : []);
      setRequests(Array.isArray(reqRes) ? reqRes : []);
      setGrants(Array.isArray(gntRes) ? gntRes : []);
      setCampaigns(Array.isArray(cmpRes) ? cmpRes : []);
      setLeavers(Array.isArray(lvRes) ? lvRes : []);
    } catch (err: any) {
      addToast(err?.message || 'Failed to load Access Governance data', 'error');
    } finally {
      setLoading(false);
    }
  }, [addToast]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleCreateResource = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/access-governance/resources', {
        method: 'POST',
        body: JSON.stringify({
          name: resName.trim(),
          type: resType,
          ownerUserId: resOwnerId || user?.id,
          sensitivity: resSensitivity,
        }),
      });
      setResName('');
      addToast('Access resource registered', 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to create resource', 'error');
    }
  };

  const handleCreateRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/access-governance/requests', {
        method: 'POST',
        body: JSON.stringify({
          resourceId: reqResourceId,
          justification: reqJustification.trim(),
          isPermanent: reqPermanent,
          ...(reqPermanent ? {} : { endsAt: reqEndsAt ? new Date(reqEndsAt).toISOString() : undefined }),
        }),
      });
      setReqJustification('');
      addToast('Access request submitted to Approval Engine', 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to submit access request', 'error');
    }
  };

  const handleDecideRequest = async (reqId: string, action: 'APPROVE' | 'REJECT') => {
    const comment = window.prompt(`${action} note (required for ADMIN override):`, `${action}d after review`);
    if (comment === null) return;
    try {
      await apiRequest(`/access-governance/requests/${reqId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ action, comment }),
      });
      addToast(`Access request ${action.toLowerCase()}d`, 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to decide access request', 'error');
    }
  };

  const handleRevokeGrant = async (grantId: string) => {
    const reason = window.prompt('Reason for manual revocation:', 'No longer required');
    if (reason === null) return;
    try {
      await apiRequest(`/access-governance/grants/${grantId}/revoke`, {
        method: 'POST',
        body: JSON.stringify({ reason }),
      });
      addToast('Grant revoked and signed event emitted', 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to revoke grant', 'error');
    }
  };

  const handleCreateCampaign = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/access-governance/campaigns', {
        method: 'POST',
        body: JSON.stringify({
          name: campName.trim(),
          cadence: campCadence,
          dueDays: campDueDays,
        }),
      });
      setCampName('');
      addToast('Certification campaign created', 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to create campaign', 'error');
    }
  };

  const handleDecideCampaignItem = async (
    campaignId: string,
    itemId: string,
    decision: 'CERTIFY' | 'REVOKE',
  ) => {
    const note = window.prompt(`Decision note for ${decision}:`, decision === 'CERTIFY' ? 'Confirmed active need' : 'Revoke stale grant');
    if (!note || !note.trim()) return;
    try {
      await apiRequest(`/access-governance/campaigns/${campaignId}/items/${itemId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision, note }),
      });
      addToast(`Review item marked ${decision}`, 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to decide item', 'error');
    }
  };

  const downloadCampaignReport = async (campaignId: string, fmt: 'csv' | 'pdf') => {
    try {
      const tokens = getStoredTokens();
      const res = await fetch(
        `${getApiBaseUrl()}/access-governance/campaigns/${campaignId}/report?format=${fmt}`,
        { headers: tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {} },
      );
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `access-campaign-${campaignId.slice(0, 8)}.${fmt}`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      addToast(err?.message || 'Report download failed', 'error');
    }
  };

  const handleImportLeavers = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<{ imported: number }>('/access-governance/leavers/import', {
        method: 'POST',
        body: JSON.stringify({ csv: leaversCsv }),
      });
      addToast(`Imported ${res.imported} leaver row(s) and flagged active grants`, 'success');
      await loadAll();
    } catch (err: any) {
      addToast(err?.message || 'Failed to import leavers', 'error');
    }
  };

  const pendingApprovals = requests.filter((r) => r.status === 'PENDING');

  return (
    <div className="space-y-5 max-w-[1400px] mx-auto">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <KeyRound className="w-5 h-5 text-teal-600" />
            Access Governance
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            Approval-backed access requests, time-bound JIT grants, periodic certifications, and leaver revocation tracking.
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 inline-flex items-center gap-1.5"
        >
          <RefreshCw size={13} /> Refresh
        </button>
      </div>

      {/* Explicit J6 Non-Provisioning Disclaimer */}
      <div
        data-testid="access-non-provisioning-notice"
        className="px-4 py-2.5 rounded-xl border border-amber-200 bg-amber-50/70 text-amber-900 text-xs flex items-center gap-2"
      >
        <Info size={15} className="shrink-0 text-amber-700" />
        <span>
          <strong>Record, approve &amp; track only:</strong> OMNiGRC does not provision or deprovision accounts in external systems and does not delete or move data. Signed events (`access.granted`, `access.revoked`, `access.expired`) and MANUAL tasks notify downstream owners.
        </span>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { key: 'requests', label: `Requests (${requests.length})`, icon: KeyRound },
          { key: 'approvals', label: `My Approvals (${pendingApprovals.length})`, icon: ShieldCheck },
          { key: 'grants', label: `Grants (${grants.filter((g) => g.status === 'ACTIVE').length} active)`, icon: CheckCircle2 },
          { key: 'campaigns', label: `Campaigns (${campaigns.length})`, icon: CalendarClock },
          { key: 'leavers', label: `Leavers (${leavers.length})`, icon: UserMinus },
          { key: 'resources', label: `Resources (${resources.length})`, icon: Users },
        ].map((t) => (
          <button
            key={t.key}
            type="button"
            data-testid={`access-tab-${t.key}`}
            onClick={() => setTab(t.key as AccessTab)}
            className={`px-3 py-1.5 rounded-lg text-xs font-semibold inline-flex items-center gap-1.5 transition ${
              tab === t.key ? 'bg-teal-600 text-white' : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
            }`}
          >
            <t.icon size={13} /> {t.label}
          </button>
        ))}
      </div>

      {loading ? (
        <div className="text-xs text-slate-500 py-8 text-center">Loading Access Governance...</div>
      ) : null}

      {/* REQUESTS TAB */}
      {!loading && tab === 'requests' && (
        <div className="space-y-4">
          {!isReadOnly && (
            <form onSubmit={handleCreateRequest} className="p-4 rounded-xl border border-slate-200 bg-white space-y-3">
              <div className="text-xs font-bold text-slate-800">Submit Access Request (Approval Engine + Separation of Duties)</div>
              {resources.length === 0 ? (
                <div className="text-xs text-amber-800 bg-amber-50 p-3 rounded-lg border border-amber-200 flex items-center justify-between">
                  <span>No governed access resources registered yet. Register a resource first.</span>
                  <button type="button" onClick={() => setTab('resources')} className="underline font-semibold">Go to Resources →</button>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
                  <select
                    required
                    data-testid="access-req-resource"
                    value={reqResourceId}
                    onChange={(e) => setReqResourceId(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
                  >
                    <option value="">Select resource...</option>
                    {resources.map((r) => (
                      <option key={r.id} value={r.id}>{r.name} ({r.type})</option>
                    ))}
                  </select>
                  <input
                    type="text"
                    required
                    data-testid="access-req-justification"
                    placeholder="Business justification..."
                    value={reqJustification}
                    onChange={(e) => setReqJustification(e.target.value)}
                    className="px-2.5 py-1.5 rounded-lg border border-slate-300"
                  />
                  <div className="flex items-center gap-2">
                    <label className="inline-flex items-center gap-1 whitespace-nowrap">
                      <input type="checkbox" checked={reqPermanent} onChange={(e) => setReqPermanent(e.target.checked)} />
                      Permanent
                    </label>
                    {!reqPermanent && (
                      <input
                        type="datetime-local"
                        required
                        data-testid="access-req-ends-at"
                        value={reqEndsAt}
                        onChange={(e) => setReqEndsAt(e.target.value)}
                        className="px-2 py-1.5 rounded-lg border border-slate-300 w-full"
                      />
                    )}
                  </div>
                  <button
                    type="submit"
                    data-testid="access-req-submit"
                    className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
                  >
                    Submit Request
                  </button>
                </div>
              )}
            </form>
          )}

          {requests.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No access requests yet. Submit a permanent or time-bound (just-in-time) request above.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-3">Resource</th>
                    <th className="p-3">Requester</th>
                    <th className="p-3">Window</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Justification</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {requests.map((r) => (
                    <tr key={r.id}>
                      <td className="p-3 font-semibold text-slate-900">{r.resource?.name}</td>
                      <td className="p-3">{r.requesterName}</td>
                      <td className="p-3">{r.isPermanent ? 'Permanent' : `Until ${r.endsAt ? new Date(r.endsAt).toLocaleString() : '-'}`}</td>
                      <td className="p-3">
                        <span className="px-2 py-0.5 rounded-full border text-[10px] font-bold bg-slate-50">
                          {r.status}{r.adminOverride ? ' (ADMIN OVERRIDE)' : ''}
                        </span>
                      </td>
                      <td className="p-3 text-slate-600">{r.justification}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* MY APPROVALS TAB */}
      {!loading && tab === 'approvals' && (
        <div className="space-y-3">
          {pendingApprovals.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No pending access approvals. Submit a request in the Requests tab to route through the Approval Engine.
            </div>
          ) : (
            pendingApprovals.map((r) => (
              <div key={r.id} data-testid={`access-approval-row-${r.id}`} className="p-4 rounded-xl border border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3 text-xs">
                <div>
                  <div className="font-bold text-slate-900">{r.resource?.name} — requested by {r.requesterName}</div>
                  <div className="text-slate-500 mt-0.5">
                    Owner: {r.ownerName} · {r.isPermanent ? 'Permanent' : `JIT until ${r.endsAt ? new Date(r.endsAt).toLocaleString() : '-'}`} · {r.justification}
                  </div>
                </div>
                {!isReadOnly && (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      data-testid={`access-approve-${r.id}`}
                      onClick={() => handleDecideRequest(r.id, 'APPROVE')}
                      className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold inline-flex items-center gap-1"
                    >
                      <CheckCircle2 size={13} /> Approve
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDecideRequest(r.id, 'REJECT')}
                      className="px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-semibold inline-flex items-center gap-1"
                    >
                      <XCircle size={13} /> Reject
                    </button>
                  </div>
                )}
              </div>
            ))
          )}
        </div>
      )}

      {/* GRANTS TAB */}
      {!loading && tab === 'grants' && (
        <div className="space-y-3">
          {grants.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No access grants yet. Approved requests automatically create tracked grants here.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-3">Resource</th>
                    <th className="p-3">User</th>
                    <th className="p-3">Status</th>
                    <th className="p-3">Expires</th>
                    <th className="p-3">Leaver Flag</th>
                    <th className="p-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {grants.map((g) => (
                    <tr key={g.id}>
                      <td className="p-3 font-semibold text-slate-900">{g.resource?.name}</td>
                      <td className="p-3">{g.userName}</td>
                      <td className="p-3 font-bold">{g.status}</td>
                      <td className="p-3">{g.expiresAt ? new Date(g.expiresAt).toLocaleString() : 'Never'}</td>
                      <td className="p-3">{g.leaverFlaggedAt ? <span className="text-rose-700 font-bold">FLAGGED</span> : '-'}</td>
                      <td className="p-3">
                        {!isReadOnly && g.status === 'ACTIVE' && (
                          <button
                            type="button"
                            data-testid={`access-revoke-grant-${g.id}`}
                            onClick={() => handleRevokeGrant(g.id)}
                            className="px-2.5 py-1 rounded bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 font-semibold"
                          >
                            Revoke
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

      {/* CAMPAIGNS TAB */}
      {!loading && tab === 'campaigns' && (
        <div className="space-y-4">
          {!isReadOnly && isManager && (
            <form onSubmit={handleCreateCampaign} className="p-4 rounded-xl border border-slate-200 bg-white grid grid-cols-1 md:grid-cols-4 gap-2 text-xs">
              <input
                type="text"
                required
                data-testid="access-campaign-name"
                placeholder="Campaign name (e.g. Q1 Privileged Review)"
                value={campName}
                onChange={(e) => setCampName(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
              <select
                value={campCadence}
                onChange={(e) => setCampCadence(e.target.value as any)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white"
              >
                <option value="MONTHLY">MONTHLY</option>
                <option value="QUARTERLY">QUARTERLY</option>
                <option value="ANNUAL">ANNUAL</option>
              </select>
              <input
                type="number"
                min={1}
                max={365}
                value={campDueDays}
                onChange={(e) => setCampDueDays(Number(e.target.value))}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
              <button
                type="submit"
                data-testid="access-campaign-submit"
                className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold"
              >
                Launch Campaign
              </button>
            </form>
          )}

          {campaigns.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No certification campaigns yet. Launch a campaign above to generate one review item per active grant.
            </div>
          ) : (
            campaigns.map((c) => (
              <div key={c.id} className="p-4 rounded-xl border border-slate-200 bg-white space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-bold text-slate-900">{c.name} ({c.cadence})</div>
                    <div className="text-slate-500">Status: {c.status} · Due: {new Date(c.dueAt).toLocaleDateString()} · Items: {c.items.length}</div>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => downloadCampaignReport(c.id, 'csv')} className="px-2.5 py-1 rounded border border-slate-300 inline-flex items-center gap-1"><Download size={12} /> CSV</button>
                    <button type="button" onClick={() => downloadCampaignReport(c.id, 'pdf')} className="px-2.5 py-1 rounded border border-slate-300 inline-flex items-center gap-1"><Download size={12} /> PDF</button>
                  </div>
                </div>
                {c.items.map((it: any) => (
                  <div key={it.id} className="flex flex-wrap items-center justify-between gap-2 p-2.5 rounded-lg bg-slate-50 border border-slate-200">
                    <div>
                      <span className="font-semibold">{it.grant?.resource?.name}</span> · Grantee: {it.granteeName} · Owner: {it.ownerName} · <strong>{it.decision}</strong>
                      {it.note && <div className="text-slate-500">Note: {it.note}</div>}
                    </div>
                    {!isReadOnly && it.decision === 'PENDING' && (
                      <div className="flex gap-1.5">
                        <button type="button" onClick={() => handleDecideCampaignItem(c.id, it.id, 'CERTIFY')} className="px-2 py-1 rounded bg-emerald-600 text-white font-semibold">Certify</button>
                        <button type="button" onClick={() => handleDecideCampaignItem(c.id, it.id, 'REVOKE')} className="px-2 py-1 rounded bg-rose-600 text-white font-semibold">Revoke</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>
      )}

      {/* LEAVERS TAB */}
      {!loading && tab === 'leavers' && (
        <div className="space-y-4">
          {!isReadOnly && isManager && (
            <form onSubmit={handleImportLeavers} className="p-4 rounded-xl border border-slate-200 bg-white space-y-2 text-xs">
              <div className="font-bold text-slate-800">Import Leavers List (userId or SHA-256 emailHash + leaveDate only — raw email rejected)</div>
              <textarea
                rows={3}
                data-testid="access-leavers-csv"
                value={leaversCsv}
                onChange={(e) => setLeaversCsv(e.target.value)}
                className="w-full p-2 rounded-lg border border-slate-300 font-mono text-[11px]"
              />
              <button
                type="submit"
                data-testid="access-leavers-submit"
                className="px-3 py-1.5 rounded-lg bg-slate-900 text-white font-semibold"
              >
                Import Leavers &amp; Flag Grants
              </button>
            </form>
          )}
          {leavers.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No leavers imported yet. Import a CSV of departing user IDs or email hashes above to flag active grants.
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-xl bg-white">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="p-3">User ID / Email Hash</th>
                    <th className="p-3">Leave Date</th>
                    <th className="p-3">Flagged Grants</th>
                    <th className="p-3">Revocation Tasks</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {leavers.map((l) => (
                    <tr key={l.id}>
                      <td className="p-3 font-mono text-[11px]">{l.userId || l.emailHash}</td>
                      <td className="p-3">{new Date(l.leaveDate).toLocaleDateString()}</td>
                      <td className="p-3">{(l.flaggedGrantIds || []).length}</td>
                      <td className="p-3">{(l.createdTaskIds || []).length}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* RESOURCES TAB */}
      {!loading && tab === 'resources' && (
        <div className="space-y-4">
          {!isReadOnly && isManager && (
            <form onSubmit={handleCreateResource} className="p-4 rounded-xl border border-slate-200 bg-white grid grid-cols-1 md:grid-cols-5 gap-2 text-xs">
              <input
                type="text"
                required
                data-testid="access-resource-name"
                placeholder="Resource name (e.g. Core Banking Admin)"
                value={resName}
                onChange={(e) => setResName(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300"
              />
              <select value={resType} onChange={(e) => setResType(e.target.value as any)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="APP">APP</option>
                <option value="DATA">DATA</option>
                <option value="GROUP">GROUP</option>
              </select>
              <select value={resSensitivity} onChange={(e) => setResSensitivity(e.target.value as any)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="PUBLIC">PUBLIC</option>
                <option value="INTERNAL">INTERNAL</option>
                <option value="CONFIDENTIAL">CONFIDENTIAL</option>
                <option value="RESTRICTED">RESTRICTED</option>
              </select>
              <select value={resOwnerId} onChange={(e) => setResOwnerId(e.target.value)} className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white">
                <option value="">Owner (default: me)</option>
                {(options?.users || []).map((u: any) => (
                  <option key={u.id} value={u.id}>{u.name || u.email}</option>
                ))}
              </select>
              <button
                type="submit"
                data-testid="access-resource-submit"
                className="px-3 py-1.5 rounded-lg bg-teal-600 hover:bg-teal-700 text-white font-semibold inline-flex items-center justify-center gap-1"
              >
                <Plus size={13} /> Add Resource
              </button>
            </form>
          )}
          {resources.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-500 border border-dashed border-slate-300 rounded-xl bg-slate-50">
              No access resources yet. Add an APP, DATA, or GROUP resource above to enable access requests.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              {resources.map((r) => (
                <div key={r.id} className="p-3.5 rounded-xl border border-slate-200 bg-white text-xs space-y-1">
                  <div className="font-bold text-slate-900">{r.name}</div>
                  <div className="text-slate-500">{r.type} · {r.sensitivity} · Owner: {r.ownerName}</div>
                  <div className="text-[11px] text-slate-400">Grants: {r._count?.grants ?? 0} · Requests: {r._count?.requests ?? 0}</div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
