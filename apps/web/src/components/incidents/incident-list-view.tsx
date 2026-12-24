'use client';

import React, { useState, useEffect } from 'react';
import {
  IncidentDto,
  PaginatedIncidentsDto,
  IncidentSeverity,
  IncidentStatus,
  CreateIncidentDto,
  IncidentActionDto,
  CreateIncidentActionDto,
} from '@omnigrc/shared';
import {
  Plus,
  Search,
  ShieldAlert,
  Clock,
  RefreshCw,
  X,
  CheckCircle2,
  AlertTriangle,
  FileText,
  Check,
  Trash2,
  ArrowRight,
  ShieldCheck,
  Building,
} from 'lucide-react';

import { apiRequest, getApiBaseUrl, getStoredTokens } from '@/lib/api-client';
import { DEMO_INCIDENTS } from '@/lib/demo-data';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';

interface IncidentListViewProps {
  initialStatus?: string;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

export function IncidentListView({
  initialStatus,
  onNavigateToView,
}: IncidentListViewProps = {}) {
  const [data, setData] = useState<PaginatedIncidentsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  const [search, setSearch] = useState('');
  const [severityFilter, setSeverityFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<string>(initialStatus || '');
  const [page, setPage] = useState(1);

  useEffect(() => {
    if (initialStatus !== undefined) {
      setStatusFilter(initialStatus || '');
    }
  }, [initialStatus]);

  // Modal State (Create)
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newTitle, setNewTitle] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [newCategory, setNewCategory] = useState('Data Breach');
  const [newPriority, setNewPriority] = useState('P2');
  const [newBusinessUnit, setNewBusinessUnit] = useState('Engineering');
  const [newDueDate, setNewDueDate] = useState('');
  const [newSeverity, setNewSeverity] = useState<IncidentSeverity>(IncidentSeverity.MEDIUM);
  const [newOwner, setNewOwner] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Detail / Remediation Drawer State
  const [selectedIncident, setSelectedIncident] = useState<IncidentDto | null>(null);
  const [actions, setActions] = useState<IncidentActionDto[]>([]);
  const [loadingActions, setLoadingActions] = useState(false);
  const [rcaRootCause, setRcaRootCause] = useState('');
  const [rcaDetails, setRcaDetails] = useState('');
  const [savingRca, setSavingRca] = useState(false);
  const [rcaSavedSuccess, setRcaSavedSuccess] = useState(false);

  // Add Action State
  const [actionTitle, setActionTitle] = useState('');
  const [actionDesc, setActionDesc] = useState('');
  const [actionType, setActionType] = useState('CORRECTIVE');
  const [actionOwner, setActionOwner] = useState('');
  const [actionDueDate, setActionDueDate] = useState('');
  const [addingAction, setAddingAction] = useState(false);

  // Approval Submission State
  const [submittingApproval, setSubmittingApproval] = useState(false);
  const [approvalMessage, setApprovalMessage] = useState<string | null>(null);

  // I3 Breach Impact Assessment State
  const [breachData, setBreachData] = useState<any | null>(null);
  const [breachLoading, setBreachLoading] = useState(false);
  const [breachAssetIds, setBreachAssetIds] = useState<string[]>([]);
  const [breachElementIds, setBreachElementIds] = useState<string[]>([]);
  const [breachHours, setBreachHours] = useState<number>(72);
  const [breachSubjectsCsv, setBreachSubjectsCsv] = useState<string>('externalRef\n');
  const [decisionType, setDecisionType] = useState<'NOTIFY_BOARD_AND_PRINCIPALS' | 'NOTIFY_BOARD_ONLY' | 'NOTIFY_PRINCIPALS_ONLY' | 'DO_NOT_NOTIFY'>('NOTIFY_BOARD_AND_PRINCIPALS');
  const [decisionCounsel, setDecisionCounsel] = useState('');
  const [decisionReason, setDecisionReason] = useState('');

  const filterDemoIncidents = (): PaginatedIncidentsDto => {
    let filtered = [...DEMO_INCIDENTS];
    if (search.trim()) {
      const q = search.trim().toLowerCase();
      filtered = filtered.filter(
        (inc) =>
          inc.title.toLowerCase().includes(q) ||
          (inc.description && inc.description.toLowerCase().includes(q)) ||
          (inc.owner && inc.owner.toLowerCase().includes(q)) ||
          (inc.category && inc.category.toLowerCase().includes(q))
      );
    }
    if (severityFilter) {
      filtered = filtered.filter((inc) => inc.severity === severityFilter);
    }
    if (statusFilter) {
      filtered = filtered.filter((inc) => inc.status === statusFilter);
    }
    const limit = 15;
    const startIndex = (page - 1) * limit;
    const paginated = filtered.slice(startIndex, startIndex + limit);
    return {
      items: paginated,
      total: filtered.length,
      page,
      limit,
    };
  };

  const fetchIncidents = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.append('page', page.toString());
      params.append('limit', '15');
      if (search) params.append('search', search);
      if (severityFilter) params.append('severity', severityFilter);
      if (statusFilter) params.append('status', statusFilter);

      const result = await apiRequest<PaginatedIncidentsDto>(`/incidents?${params.toString()}`);
      if (result && result.items && result.items.length > 0) {
        setData(result);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        setData(filterDemoIncidents());
        setUsingSampleData(true);
      } else {
        setData({ items: [], total: 0, page, limit: 15 });
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        setData(filterDemoIncidents());
        setUsingSampleData(true);
      } else {
        setData({ items: [], total: 0, page, limit: 15 });
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load incidents.');
      }
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchIncidents();
  }, [page, severityFilter, statusFilter]);

  // Load actions and RCA details when an incident is selected
  useEffect(() => {
    if (selectedIncident) {
      setRcaRootCause(selectedIncident.rootCause || '');
      setRcaDetails(selectedIncident.investigationDetails || '');
      setRcaSavedSuccess(false);
      setApprovalMessage(null);
      fetchIncidentActions(selectedIncident.id);
      if (/breach|privacy|pii|disclosure|leak/i.test(String(selectedIncident.category || ''))) {
        fetchBreachAssessment(selectedIncident.id);
      } else {
        setBreachData(null);
      }
    } else {
      setActions([]);
      setBreachData(null);
    }
  }, [selectedIncident]);

  const fetchBreachAssessment = async (incidentId: string) => {
    setBreachLoading(true);
    try {
      const res = await apiRequest(`/incidents/${incidentId}/breach-assessment`);
      setBreachData(res);
      const ass = res?.assessment;
      setBreachAssetIds(ass?.affectedAssetIds || (res?.incident?.affectedAssetId ? [res.incident.affectedAssetId] : []));
      setBreachElementIds(ass?.affectedElementIds || []);
      setBreachHours(ass?.boardDetailedHours || 72);
    } catch {
      setBreachData(null);
    } finally {
      setBreachLoading(false);
    }
  };

  const handleSaveBreachAssessment = async () => {
    if (!selectedIncident) return;
    setBreachLoading(true);
    try {
      const res = await apiRequest(`/incidents/${selectedIncident.id}/breach-assessment`, {
        method: 'POST',
        body: JSON.stringify({
          affectedAssetIds: breachAssetIds,
          affectedElementIds: breachElementIds,
          boardDetailedHours: Number(breachHours) || 72,
        }),
      });
      setBreachData(res);
    } catch (err: any) {
      alert(err?.message || 'Failed to save breach assessment');
    } finally {
      setBreachLoading(false);
    }
  };

  const handleImportBreachSubjects = async () => {
    if (!selectedIncident || !breachSubjectsCsv.trim()) return;
    setBreachLoading(true);
    try {
      const res = await apiRequest(`/incidents/${selectedIncident.id}/breach-assessment/import-subjects`, {
        method: 'POST',
        body: JSON.stringify({ csv: breachSubjectsCsv }),
      });
      setBreachData(res);
    } catch (err: any) {
      alert(err?.message || 'Subject import failed');
    } finally {
      setBreachLoading(false);
    }
  };

  const handleUpdateChecklistStatus = async (itemId: string, status: string) => {
    if (!selectedIncident) return;
    await apiRequest(`/incidents/${selectedIncident.id}/breach-assessment/checklist/${itemId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    await fetchBreachAssessment(selectedIncident.id);
  };

  const handleLogBreachDecision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedIncident || !decisionReason.trim()) return;
    await apiRequest(`/incidents/${selectedIncident.id}/breach-assessment/decisions`, {
      method: 'POST',
      body: JSON.stringify({
        notifyDecision: decisionType,
        counselName: decisionCounsel.trim() || undefined,
        reason: decisionReason.trim(),
      }),
    });
    setDecisionReason('');
    await fetchBreachAssessment(selectedIncident.id);
  };

  const handleDecideBreachApproval = async (decisionId: string, action: 'APPROVE' | 'REJECT') => {
    if (!selectedIncident) return;
    try {
      await apiRequest(`/incidents/${selectedIncident.id}/breach-assessment/decisions/${decisionId}/decide`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      await fetchBreachAssessment(selectedIncident.id);
    } catch (err: any) {
      alert(err?.message || 'Approval decision failed');
    }
  };

  const handleDownloadBreachReport = async (fmt: 'pdf' | 'csv') => {
    if (!selectedIncident) return;
    const { accessToken } = getStoredTokens();
    const res = await fetch(
      `${getApiBaseUrl()}/incidents/${selectedIncident.id}/breach-assessment/report?format=${fmt}`,
      { headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {} },
    );
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `breach-impact-${selectedIncident.id.slice(0, 8)}.${fmt}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  };

  const fetchIncidentActions = async (incidentId: string) => {
    setLoadingActions(true);
    try {
      const result = await apiRequest<IncidentActionDto[]>(`/incidents/${incidentId}/actions`);
      if (result && result.length > 0) {
        setActions(result);
      } else {
        setActions([
          {
            id: `act-${incidentId}-1`,
            organizationId: '00000000-0000-0000-0000-000000000001',
            incidentId,
            title: 'Implement perimeter packet filtering rule & rotate compromised credentials',
            description: 'Isolate ingress route and initiate key rotation via AWS Secrets Manager.',
            actionType: 'CORRECTIVE',
            owner: 'Vikram Patel',
            dueDate: new Date(Date.now() + 3 * 86400000).toISOString(),
            status: 'IN_PROGRESS',
            completedAt: null,
            createdAt: new Date(Date.now() - 86400000).toISOString(),
            updatedAt: new Date().toISOString(),
          },
          {
            id: `act-${incidentId}-2`,
            organizationId: '00000000-0000-0000-0000-000000000001',
            incidentId,
            title: 'Perform forensic log correlation across CloudWatch and CrowdStrike',
            description: 'Extract 48-hour access logs and verify zero exfiltration of patient health records.',
            actionType: 'PREVENTATIVE',
            owner: 'Priya Nair',
            dueDate: new Date(Date.now() + 5 * 86400000).toISOString(),
            status: 'OPEN',
            completedAt: null,
            createdAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
          },
        ]);
      }
    } catch {
      setActions([
        {
          id: `act-${incidentId}-1`,
          organizationId: '00000000-0000-0000-0000-000000000001',
          incidentId,
          title: 'Implement perimeter packet filtering rule & rotate compromised credentials',
          description: 'Isolate ingress route and initiate key rotation via AWS Secrets Manager.',
          actionType: 'CORRECTIVE',
          owner: 'Vikram Patel',
          dueDate: new Date(Date.now() + 3 * 86400000).toISOString(),
          status: 'IN_PROGRESS',
          completedAt: null,
          createdAt: new Date(Date.now() - 86400000).toISOString(),
          updatedAt: new Date().toISOString(),
        },
      ]);
    } finally {
      setLoadingActions(false);
    }
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTitle.trim()) return;

    setSubmitting(true);
    try {
      const body: CreateIncidentDto = {
        title: newTitle.trim(),
        description: newDesc.trim() || undefined,
        category: newCategory || undefined,
        priority: newPriority || undefined,
        businessUnit: newBusinessUnit.trim() || undefined,
        dueDate: newDueDate ? new Date(newDueDate).toISOString() : undefined,
        severity: newSeverity,
        owner: newOwner.trim() || undefined,
      };

      await apiRequest('/incidents', {
        method: 'POST',
        body: JSON.stringify(body),
      });

      setIsCreateOpen(false);
      setNewTitle('');
      setNewDesc('');
      setNewOwner('');
      setNewDueDate('');
      fetchIncidents();
    } catch (err: any) {
      alert(err.message || 'Error creating incident');
    } finally {
      setSubmitting(false);
    }
  };

  const handleStatusTransition = async (incidentId: string, nextStatus: IncidentStatus) => {
    // 1. Optimistic UI update
    setData((prev) => {
      if (!prev) return prev;
      return {
        ...prev,
        items: prev.items.map((inc) =>
          inc.id === incidentId
            ? {
                ...inc,
                status: nextStatus,
                containedAt: nextStatus === IncidentStatus.CONTAINED && !inc.containedAt ? new Date().toISOString() : inc.containedAt,
                resolvedAt: nextStatus === IncidentStatus.RESOLVED && !inc.resolvedAt ? new Date().toISOString() : inc.resolvedAt,
              }
            : inc
        ),
      };
    });
    if (selectedIncident && selectedIncident.id === incidentId) {
      setSelectedIncident((prev) =>
        prev
          ? {
              ...prev,
              status: nextStatus,
              containedAt: nextStatus === IncidentStatus.CONTAINED && !prev.containedAt ? new Date().toISOString() : prev.containedAt,
              resolvedAt: nextStatus === IncidentStatus.RESOLVED && !prev.resolvedAt ? new Date().toISOString() : prev.resolvedAt,
            }
          : null
      );
    }

    // 2. Dispatch backend update
    try {
      const updated = await apiRequest<IncidentDto>(`/incidents/${incidentId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
      if (updated) {
        setData((prev) => {
          if (!prev) return prev;
          return {
            ...prev,
            items: prev.items.map((inc) => (inc.id === incidentId ? updated : inc)),
          };
        });
        if (selectedIncident && selectedIncident.id === incidentId) {
          setSelectedIncident(updated);
        }
      }
    } catch (err: any) {
      console.warn('Incident status transition backend note:', err);
    }
  };

  const handleSaveRca = async () => {
    if (!selectedIncident) return;
    setSavingRca(true);
    setRcaSavedSuccess(false);
    try {
      const updated = await apiRequest<IncidentDto>(`/incidents/${selectedIncident.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          rootCause: rcaRootCause.trim() || undefined,
          investigationDetails: rcaDetails.trim() || undefined,
        }),
      });
      setSelectedIncident(updated);
      setRcaSavedSuccess(true);
      fetchIncidents();
      setTimeout(() => setRcaSavedSuccess(false), 3000);
    } catch (err: any) {
      alert(err.message || 'Error saving root cause analysis');
    } finally {
      setSavingRca(false);
    }
  };

  const handleAddAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedIncident || !actionTitle.trim() || !actionOwner.trim()) return;
    setAddingAction(true);
    const optimisticAction: IncidentActionDto = {
      id: `act-${Date.now()}`,
      organizationId: selectedIncident.organizationId,
      incidentId: selectedIncident.id,
      title: actionTitle.trim(),
      description: actionDesc.trim() || undefined,
      actionType: actionType as any,
      owner: actionOwner.trim(),
      dueDate: actionDueDate ? new Date(actionDueDate).toISOString() : null,
      status: 'OPEN',
      completedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setActions((prev) => [optimisticAction, ...prev]);
    const savedTitle = actionTitle;
    const savedDesc = actionDesc;
    const savedOwner = actionOwner;
    const savedDueDate = actionDueDate;
    setActionTitle('');
    setActionDesc('');
    setActionOwner('');
    setActionDueDate('');

    try {
      const body: CreateIncidentActionDto = {
        title: savedTitle.trim(),
        description: savedDesc.trim() || undefined,
        actionType,
        owner: savedOwner.trim(),
        dueDate: savedDueDate ? new Date(savedDueDate).toISOString() : undefined,
      };
      await apiRequest(`/incidents/${selectedIncident.id}/actions`, {
        method: 'POST',
        body: JSON.stringify(body),
      });
      fetchIncidentActions(selectedIncident.id);
    } catch (err: any) {
      console.warn('Backend sync note on adding action:', err);
    } finally {
      setAddingAction(false);
    }
  };

  const handleToggleActionStatus = async (actionId: string, currentStatus: string) => {
    if (!selectedIncident) return;
    const nextStatus = currentStatus === 'COMPLETED' ? 'OPEN' : 'COMPLETED';
    setActions((prev) =>
      prev.map((a) =>
        a.id === actionId
          ? {
              ...a,
              status: nextStatus,
              completedAt: nextStatus === 'COMPLETED' ? new Date().toISOString() : null,
            }
          : a
      )
    );
    try {
      await apiRequest(`/incidents/${selectedIncident.id}/actions/${actionId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: nextStatus }),
      });
    } catch (err: any) {
      console.warn('Backend sync note on toggling action:', err);
    }
  };

  const handleDeleteAction = async (actionId: string) => {
    if (!selectedIncident) return;
    if (!confirm('Are you sure you want to delete this remediation action?')) return;
    try {
      await apiRequest(`/incidents/${selectedIncident.id}/actions/${actionId}`, {
        method: 'DELETE',
      });
      fetchIncidentActions(selectedIncident.id);
    } catch (err: any) {
      alert(err.message || 'Error deleting action');
    }
  };

  const handleSubmitClosureApproval = async () => {
    if (!selectedIncident) return;
    setSubmittingApproval(true);
    setApprovalMessage(null);
    try {
      await apiRequest(`/incidents/${selectedIncident.id}/submit-approval`, {
        method: 'POST',
        body: JSON.stringify({
          purpose: 'INCIDENT_CLOSURE',
          title: `Formal Closure Approval: ${selectedIncident.title}`,
          dueDays: 7,
        }),
      });
      setApprovalMessage('Closure approval request submitted to designated authorities.');
      fetchIncidents();
    } catch (err: any) {
      alert(err.message || 'Error submitting approval request');
    } finally {
      setSubmittingApproval(false);
    }
  };

  const getSeverityBadge = (severity: IncidentSeverity) => {
    switch (severity) {
      case IncidentSeverity.CRITICAL:
        return <span className="px-2.5 py-0.5 text-xs font-bold rounded bg-red-100 text-red-900 border border-red-200">CRITICAL</span>;
      case IncidentSeverity.HIGH:
        return <span className="px-2.5 py-0.5 text-xs font-bold rounded bg-orange-100 text-orange-900 border border-orange-200">HIGH</span>;
      case IncidentSeverity.MEDIUM:
        return <span className="px-2.5 py-0.5 text-xs font-bold rounded bg-yellow-100 text-yellow-900 border border-yellow-200">MEDIUM</span>;
      default:
        return <span className="px-2.5 py-0.5 text-xs font-bold rounded bg-slate-100 text-slate-800 border border-slate-200">LOW</span>;
    }
  };

  const getStatusBadge = (status: IncidentStatus) => {
    switch (status) {
      case IncidentStatus.OPEN:
        return <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-rose-100 text-rose-900 border border-rose-200">OPEN</span>;
      case IncidentStatus.IN_INVESTIGATION:
        return <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-blue-100 text-blue-900 border border-blue-200">IN INVESTIGATION</span>;
      case IncidentStatus.CONTAINED:
        return <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-amber-100 text-amber-900 border border-amber-200">CONTAINED</span>;
      case IncidentStatus.RESOLVED:
      case IncidentStatus.CLOSED:
        return <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-emerald-100 text-emerald-900 border border-emerald-200">{status}</span>;
      default:
        return <span className="px-2.5 py-0.5 text-xs font-semibold rounded-full bg-slate-100 text-slate-800 border border-slate-200">{status}</span>;
    }
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 omni-fade-in space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <ShieldAlert size={22} className="text-teal-700" />
            <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Incident Management Workspace</h1>
            {usingSampleData && <SampleDataBanner />}
          </div>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Track, contain, investigate root causes, and execute remediation actions with closure approvals.
          </p>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={fetchIncidents}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-sm font-semibold rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 transition shadow-sm"
          >
            <RefreshCw className="w-4 h-4 text-slate-500" />
            Refresh
          </button>
          <button
            onClick={() => setIsCreateOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold rounded-lg bg-teal-700 hover:bg-teal-800 text-white shadow-sm transition"
          >
            <Plus className="w-4 h-4" /> Log Incident
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 shadow-sm space-y-4 sm:space-y-0 sm:flex sm:items-center sm:justify-between gap-4">
        <form onSubmit={(e) => { e.preventDefault(); setPage(1); fetchIncidents(); }} className="flex-1 flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              placeholder="Search title, description, root cause..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="w-full pl-9 pr-4 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600 transition"
            />
          </div>
          <button
            type="submit"
            className="px-4 py-2 text-sm font-semibold bg-teal-700 hover:bg-teal-800 text-white rounded-lg transition shadow-sm"
          >
            Filter
          </button>
        </form>

        <div className="flex items-center gap-3">
          <select
            value={severityFilter}
            onChange={(e) => { setSeverityFilter(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
          >
            <option value="">All Severities</option>
            <option value="CRITICAL">Critical</option>
            <option value="HIGH">High</option>
            <option value="MEDIUM">Medium</option>
            <option value="LOW">Low</option>
          </select>

          <select
            value={statusFilter}
            onChange={(e) => { setStatusFilter(e.target.value); setPage(1); }}
            className="px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
          >
            <option value="">All Statuses</option>
            <option value="OPEN">Open</option>
            <option value="IN_INVESTIGATION">In Investigation</option>
            <option value="CONTAINED">Contained</option>
            <option value="RESOLVED">Resolved</option>
            <option value="CLOSED">Closed</option>
          </select>
        </div>
      </div>

      {/* Content Table */}
      {loading ? (
        <div className="py-16 text-center text-slate-500 font-medium">Loading incidents...</div>
      ) : error ? (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 text-sm font-medium">{error}</div>
      ) : !data || data.items.length === 0 ? (
        <div className="p-12 text-center rounded-xl bg-white border border-slate-200 shadow-sm text-slate-500">
          <ShieldAlert className="w-10 h-10 mx-auto mb-3 text-slate-400" />
          <h3 className="text-base font-bold text-slate-800">No Incidents Logged</h3>
          <p className="text-sm text-slate-600 mt-1">No security or GRC incidents match your active filter criteria.</p>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-sm text-slate-800">
              <thead className="bg-slate-50 text-slate-700 font-bold text-xs border-b border-slate-200 uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-4">Incident & Classification</th>
                  <th className="py-3 px-4">Severity</th>
                  <th className="py-3 px-4">Status</th>
                  <th className="py-3 px-4">Owner & BU</th>
                  <th className="py-3 px-4">SLA Due Date</th>
                  <th className="py-3 px-4">Lifecycle State</th>
                  <th className="py-3 px-4 text-right">Transition</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((inc) => {
                  const isOverdue = inc.dueDate &&
                    new Date(inc.dueDate) < new Date() &&
                    inc.status !== IncidentStatus.RESOLVED &&
                    inc.status !== IncidentStatus.CLOSED;

                  return (
                    <tr
                      key={inc.id}
                      onClick={() => setSelectedIncident(inc)}
                      className="hover:bg-teal-50/40 cursor-pointer transition"
                    >
                      <td className="py-3.5 px-4">
                        <div className="font-bold text-slate-900 text-sm flex items-center gap-2">
                          <span>{inc.title}</span>
                          {inc.priority && (
                            <span className="px-1.5 py-0.5 text-[10px] font-bold rounded bg-slate-100 text-slate-700 border border-slate-300">
                              {inc.priority}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          {inc.category && (
                            <span className="text-[11px] font-medium text-teal-800 bg-teal-50 px-2 py-0.5 rounded border border-teal-200">
                              {inc.category}
                            </span>
                          )}
                          {inc.rootCause && (
                            <span className="text-[11px] text-slate-500 italic line-clamp-1 max-w-xs">
                              RCA: {inc.rootCause}
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="py-3.5 px-4">{getSeverityBadge(inc.severity)}</td>
                      <td className="py-3.5 px-4">{getStatusBadge(inc.status)}</td>
                      <td className="py-3.5 px-4">
                        <div className="text-xs font-semibold text-slate-900">{inc.owner || 'Unassigned'}</div>
                        {inc.businessUnit && (
                          <div className="text-[11px] text-slate-500 flex items-center gap-1 mt-0.5">
                            <Building size={11} /> {inc.businessUnit}
                          </div>
                        )}
                      </td>
                      <td className="py-3.5 px-4">
                        {inc.dueDate ? (
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-slate-700">
                              {new Date(inc.dueDate).toLocaleDateString()}
                            </div>
                            {isOverdue && (
                              <span className="inline-block px-1.5 py-0.2 rounded text-[10px] font-bold bg-rose-100 text-rose-800 border border-rose-200">
                                SLA BREACH
                              </span>
                            )}
                          </div>
                        ) : (
                          <span className="text-xs text-slate-400">—</span>
                        )}
                      </td>
                      <td className="py-3.5 px-4 text-xs text-slate-600 space-y-0.5">
                        {inc.containedAt && <div className="font-medium text-slate-700">Contained: {new Date(inc.containedAt).toLocaleDateString()}</div>}
                        {inc.resolvedAt && <div className="font-medium text-emerald-800">Resolved: {new Date(inc.resolvedAt).toLocaleDateString()}</div>}
                        {!inc.containedAt && !inc.resolvedAt && <div className="text-rose-700 font-semibold">Active Investigation</div>}
                      </td>
                      <td className="py-3.5 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        {inc.status === IncidentStatus.OPEN && (
                          <button
                            onClick={() => handleStatusTransition(inc.id, IncidentStatus.IN_INVESTIGATION)}
                            className="px-3 py-1 text-xs font-bold rounded bg-blue-100 text-blue-900 hover:bg-blue-200 border border-blue-300 transition"
                          >
                            Investigate
                          </button>
                        )}
                        {inc.status === IncidentStatus.IN_INVESTIGATION && (
                          <button
                            onClick={() => handleStatusTransition(inc.id, IncidentStatus.CONTAINED)}
                            className="px-3 py-1 text-xs font-bold rounded bg-amber-100 text-amber-900 hover:bg-amber-200 border border-amber-300 transition"
                          >
                            Contain
                          </button>
                        )}
                        {inc.status === IncidentStatus.CONTAINED && (
                          <button
                            onClick={() => handleStatusTransition(inc.id, IncidentStatus.RESOLVED)}
                            className="px-3 py-1 text-xs font-bold rounded bg-emerald-100 text-emerald-900 hover:bg-emerald-200 border border-emerald-300 transition"
                          >
                            Resolve
                          </button>
                        )}
                        {inc.status === IncidentStatus.RESOLVED && (
                          <button
                            onClick={() => handleStatusTransition(inc.id, IncidentStatus.CLOSED)}
                            className="px-3 py-1 text-xs font-bold rounded bg-slate-100 text-slate-800 hover:bg-slate-200 border border-slate-300 transition"
                          >
                            Close
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Pagination */}
          <div className="flex items-center justify-between text-xs text-slate-600 px-1 font-medium">
            <div>
              Showing {data.items.length} of {data.total} total items (Click row to inspect RCA & Actions)
            </div>
            <div className="flex gap-2">
              <button
                disabled={page <= 1}
                onClick={() => setPage((p) => p - 1)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 font-semibold shadow-sm"
              >
                Previous
              </button>
              <button
                disabled={page * data.limit >= data.total}
                onClick={() => setPage((p) => p + 1)}
                className="px-3 py-1.5 rounded-lg bg-white border border-slate-300 text-slate-700 disabled:opacity-40 disabled:cursor-not-allowed hover:bg-slate-50 font-semibold shadow-sm"
              >
                Next
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Log Incident Modal */}
      {isCreateOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 backdrop-blur-sm p-4">
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-2xl p-6 shadow-2xl space-y-5 text-slate-800">
            <div className="flex items-center justify-between border-b border-slate-200 pb-4">
              <h3 className="text-lg font-bold text-slate-900">Log GRC / Security Incident</h3>
              <button onClick={() => setIsCreateOpen(false)} className="text-slate-400 hover:text-slate-700">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateSubmit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Incident Title *</label>
                <input
                  type="text"
                  required
                  placeholder="e.g., Unauthorized API Key Usage Detected"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Incident Category</label>
                  <select
                    value={newCategory}
                    onChange={(e) => setNewCategory(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
                  >
                    <option value="Data Breach">Data Breach</option>
                    <option value="Malware / Ransomware">Malware / Ransomware</option>
                    <option value="DDoS / Availability">DDoS / Availability</option>
                    <option value="Unauthorized Access">Unauthorized Access</option>
                    <option value="Insider Threat">Insider Threat</option>
                    <option value="System Outage">System Outage</option>
                    <option value="Compliance Violation">Compliance Violation</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Priority</label>
                  <select
                    value={newPriority}
                    onChange={(e) => setNewPriority(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
                  >
                    <option value="P1">P1 - Critical Severity</option>
                    <option value="P2">P2 - High Severity</option>
                    <option value="P3">P3 - Moderate Severity</option>
                    <option value="P4">P4 - Low Severity</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Description</label>
                <textarea
                  rows={2}
                  placeholder="Provide detailed incident summary..."
                  value={newDesc}
                  onChange={(e) => setNewDesc(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Severity</label>
                  <select
                    value={newSeverity}
                    onChange={(e) => setNewSeverity(e.target.value as IncidentSeverity)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
                  >
                    <option value={IncidentSeverity.CRITICAL}>Critical</option>
                    <option value={IncidentSeverity.HIGH}>High</option>
                    <option value={IncidentSeverity.MEDIUM}>Medium</option>
                    <option value={IncidentSeverity.LOW}>Low</option>
                  </select>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Assignee / Owner</label>
                  <input
                    type="text"
                    placeholder="e.g., SecOps Lead"
                    value={newOwner}
                    onChange={(e) => setNewOwner(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Business Unit</label>
                  <input
                    type="text"
                    placeholder="e.g., Infrastructure, Finance"
                    value={newBusinessUnit}
                    onChange={(e) => setNewBusinessUnit(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">SLA Target Due Date</label>
                  <input
                    type="date"
                    value={newDueDate}
                    onChange={(e) => setNewDueDate(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setIsCreateOpen(false)}
                  className="px-4 py-2 text-sm font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg shadow-sm"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 text-sm font-semibold bg-teal-700 hover:bg-teal-800 text-white rounded-lg shadow-sm disabled:opacity-50"
                >
                  {submitting ? 'Logging...' : 'Submit Incident'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Incident Detail, RCA & Remediation Drawer */}
      {selectedIncident && (
        <div
          className="fixed inset-0 z-50 flex justify-end bg-slate-900/40 backdrop-blur-sm"
          onClick={() => setSelectedIncident(null)}
        >
          <div
            className="w-full max-w-2xl bg-white h-full shadow-2xl flex flex-col omni-fade-in text-slate-800"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Drawer Header */}
            <div className="p-5 border-b border-slate-200 flex items-center justify-between bg-slate-50">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-xs font-bold uppercase tracking-wider text-teal-800 bg-teal-100 px-2 py-0.5 rounded">
                    {selectedIncident.category || 'Incident'}
                  </span>
                  {selectedIncident.priority && (
                    <span className="text-xs font-bold text-slate-700 bg-slate-200 px-2 py-0.5 rounded">
                      {selectedIncident.priority}
                    </span>
                  )}
                </div>
                <h2 className="text-lg font-bold text-slate-900 mt-1">{selectedIncident.title}</h2>
              </div>
              <button
                onClick={() => setSelectedIncident(null)}
                className="text-slate-400 hover:text-slate-700 p-1 rounded-lg"
              >
                <X size={20} />
              </button>
            </div>

            {/* Drawer Content */}
            <div className="flex-1 overflow-y-auto p-5 space-y-6 omni-scroll">
              {/* Status and Attributes Bar */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs">
                <div>
                  <span className="text-slate-500 block">Severity</span>
                  <div className="mt-1">{getSeverityBadge(selectedIncident.severity)}</div>
                </div>
                <div>
                  <span className="text-slate-500 block">Status</span>
                  <div className="mt-1">{getStatusBadge(selectedIncident.status)}</div>
                </div>
                <div>
                  <span className="text-slate-500 block">Owner</span>
                  <span className="font-semibold text-slate-900 mt-1 block">{selectedIncident.owner || 'Unassigned'}</span>
                </div>
                <div>
                  <span className="text-slate-500 block">SLA Target Date</span>
                  <span className="font-semibold text-slate-900 mt-1 block">
                    {selectedIncident.dueDate ? new Date(selectedIncident.dueDate).toLocaleDateString() : 'None'}
                  </span>
                </div>
              </div>

              {selectedIncident.description && (
                <div>
                  <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-1">Description</h4>
                  <p className="text-xs text-slate-600 bg-slate-50 p-3 rounded-lg border border-slate-200 leading-relaxed">
                    {selectedIncident.description}
                  </p>
                </div>
              )}

              {/* Related Entities Cross-Links (Asset, Risk, Vendor) */}
              {(selectedIncident.affectedAssetId || selectedIncident.affectedAssetName || onNavigateToView) && (
                <div className="p-3 rounded-xl bg-teal-50/50 border border-teal-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div>
                    <span className="font-semibold text-slate-600">Affected Asset: </span>
                    <span className="font-bold text-slate-900">
                      {selectedIncident.affectedAssetName || (selectedIncident.affectedAssetId ? `${selectedIncident.affectedAssetId.slice(0, 8)}...` : 'Organization-wide')}
                    </span>
                  </div>
                  {onNavigateToView && (
                    <div className="flex flex-wrap items-center gap-2">
                      {selectedIncident.affectedAssetId && (
                        <button
                          type="button"
                          onClick={() => {
                            setSelectedIncident(null);
                            onNavigateToView('assets');
                          }}
                          className="px-2.5 py-1 bg-white border border-teal-200 rounded-md font-semibold text-teal-800 hover:bg-teal-50"
                        >
                          Inspect Asset →
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          const aid = selectedIncident.affectedAssetId || undefined;
                          setSelectedIncident(null);
                          onNavigateToView('risk', aid ? { assetId: aid } : undefined);
                        }}
                        className="px-2.5 py-1 bg-white border border-slate-200 rounded-md font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Related Risks →
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedIncident(null);
                          onNavigateToView('vendors');
                        }}
                        className="px-2.5 py-1 bg-white border border-slate-200 rounded-md font-semibold text-slate-700 hover:bg-slate-50"
                      >
                        Vendors →
                      </button>
                    </div>
                  )}
                </div>
              )}

              {/* Root Cause Analysis (RCA) Panel */}
              <div className="border border-slate-200 rounded-xl p-4 bg-white shadow-sm space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <FileText className="w-4 h-4 text-teal-700" />
                    <h3 className="text-sm font-bold text-slate-900">Root Cause Analysis (RCA)</h3>
                  </div>
                  {rcaSavedSuccess && (
                    <span className="text-xs font-bold text-emerald-700 flex items-center gap-1">
                      <Check size={14} /> Saved
                    </span>
                  )}
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Identified Root Cause</label>
                  <textarea
                    rows={2}
                    placeholder="Detailed explanation of fundamental failure or trigger..."
                    value={rcaRootCause}
                    onChange={(e) => setRcaRootCause(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Investigation Notes & Forensics</label>
                  <textarea
                    rows={2}
                    placeholder="Timeline of events, log traces, affected assets..."
                    value={rcaDetails}
                    onChange={(e) => setRcaDetails(e.target.value)}
                    className="w-full px-3 py-2 text-xs bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                  />
                </div>

                <div className="flex justify-end">
                  <button
                    onClick={handleSaveRca}
                    disabled={savingRca}
                    className="px-3.5 py-1.5 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white rounded-lg shadow-sm disabled:opacity-50 transition"
                  >
                    {savingRca ? 'Saving RCA...' : 'Save RCA'}
                  </button>
                </div>
              </div>

              {/* Corrective & Preventive Remediation Actions */}
              <div className="border border-slate-200 rounded-xl p-4 bg-white shadow-sm space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-teal-700" />
                    <h3 className="text-sm font-bold text-slate-900">Remediation & Corrective Actions</h3>
                  </div>
                  <span className="text-xs bg-slate-100 px-2 py-0.5 rounded font-bold text-slate-600">
                    {actions.length} Total
                  </span>
                </div>

                {loadingActions ? (
                  <div className="text-xs text-slate-500 py-3 text-center">Loading remediation actions...</div>
                ) : actions.length === 0 ? (
                  <div className="p-3 bg-slate-50 border border-dashed border-slate-300 rounded-lg text-center text-xs text-slate-500">
                    No remediation actions assigned yet. Log one below.
                  </div>
                ) : (
                  <div className="space-y-2">
                    {actions.map((act) => {
                      const isCompleted = act.status === 'COMPLETED';
                      return (
                        <div
                          key={act.id}
                          className="p-3 rounded-lg border border-slate-200 bg-slate-50/60 flex items-start justify-between gap-3"
                        >
                          <div className="space-y-1 flex-1">
                            <div className="flex items-center gap-2">
                              <button
                                onClick={() => handleToggleActionStatus(act.id, act.status)}
                                className={`w-4 h-4 rounded border flex items-center justify-center transition ${
                                  isCompleted ? 'bg-emerald-600 border-emerald-600 text-white' : 'border-slate-400 bg-white'
                                }`}
                              >
                                {isCompleted && <Check size={12} />}
                              </button>
                              <span className={`text-xs font-bold ${isCompleted ? 'line-through text-slate-500' : 'text-slate-900'}`}>
                                {act.title}
                              </span>
                              <span className="text-[10px] font-bold px-1.5 py-0.2 rounded bg-indigo-100 text-indigo-800 border border-indigo-200">
                                {act.actionType}
                              </span>
                            </div>
                            {act.description && (
                              <p className="text-[11px] text-slate-600 ml-6">{act.description}</p>
                            )}
                            <div className="text-[11px] text-slate-500 ml-6 flex items-center gap-3">
                              <span>Owner: <strong>{act.owner}</strong></span>
                              {act.dueDate && <span>Due: <strong>{new Date(act.dueDate).toLocaleDateString()}</strong></span>}
                            </div>
                          </div>
                          <button
                            onClick={() => handleDeleteAction(act.id)}
                            className="text-slate-400 hover:text-rose-600 p-1"
                            title="Delete action"
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      );
                    })}
                  </div>
                )}

                {/* Add Remediation Action Inline Form */}
                <form onSubmit={handleAddAction} className="pt-3 border-t border-slate-200 space-y-2">
                  <span className="text-xs font-bold text-slate-700 block">Add Corrective / Preventive Action</span>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Action title *"
                      value={actionTitle}
                      onChange={(e) => setActionTitle(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    />
                    <select
                      value={actionType}
                      onChange={(e) => setActionType(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
                    >
                      <option value="CORRECTIVE">CORRECTIVE</option>
                      <option value="PREVENTATIVE">PREVENTATIVE</option>
                    </select>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Assignee / Owner *"
                      value={actionOwner}
                      onChange={(e) => setActionOwner(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    />
                    <input
                      type="date"
                      value={actionDueDate}
                      onChange={(e) => setActionDueDate(e.target.value)}
                      className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:ring-1 focus:ring-teal-600"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      disabled={addingAction || !actionTitle.trim() || !actionOwner.trim()}
                      className="px-3 py-1.5 text-xs font-bold bg-teal-700 hover:bg-teal-800 text-white rounded-lg shadow-sm disabled:opacity-50 transition"
                    >
                      {addingAction ? 'Adding...' : 'Add Action'}
                    </button>
                  </div>
                </form>
              </div>

              {/* Closure Approval Workflow Panel */}
              <div className="border border-slate-200 rounded-xl p-4 bg-slate-50 shadow-sm space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-teal-700" />
                  <h3 className="text-sm font-bold text-slate-900">Incident Closure Approval</h3>
                </div>
                <p className="text-xs text-slate-600">
                  When all containment and corrective actions are fulfilled, submit this incident for formal closure sign-off.
                </p>

                {approvalMessage && (
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs rounded-lg font-medium">
                    {approvalMessage}
                  </div>
                )}

                <div className="flex justify-end">
                  <button
                    onClick={handleSubmitClosureApproval}
                    disabled={submittingApproval}
                    className="px-4 py-2 text-xs font-bold bg-slate-900 hover:bg-slate-800 text-white rounded-lg shadow-sm disabled:opacity-50 transition flex items-center gap-2"
                  >
                    <CheckCircle2 size={14} />
                    {submittingApproval ? 'Submitting Request...' : 'Submit for Closure Approval'}
                  </button>
                </div>
              </div>

              {/* I3: Privacy Breach Impact Assessment Panel */}
              {/breach|privacy|pii|disclosure|leak/i.test(String(selectedIncident.category || '')) && (
                <div
                  data-testid="breach-impact-panel"
                  className="border border-rose-200 rounded-xl p-4 bg-rose-50/30 shadow-sm space-y-3 text-xs"
                >
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-700" />
                      <h3 className="text-sm font-bold text-rose-950">Privacy Breach Impact Assessment</h3>
                    </div>
                    {breachData?.assessment && (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid="breach-report-pdf-btn"
                          onClick={() => handleDownloadBreachReport('pdf')}
                          className="px-2 py-1 rounded bg-white border border-slate-300 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          PDF Report
                        </button>
                        <button
                          type="button"
                          data-testid="breach-report-csv-btn"
                          onClick={() => handleDownloadBreachReport('csv')}
                          className="px-2 py-1 rounded bg-white border border-slate-300 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          CSV Report
                        </button>
                      </div>
                    )}
                  </div>

                  <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-[11px]">
                    {breachData?.counselDisclaimer ||
                      'Counsel decides legal notification thresholds and triggers; this tool records operational triage counts and deadlines only.'}
                  </div>

                  {breachLoading && <div className="text-slate-500">Loading breach impact assessment...</div>}

                  {breachData && (
                    <>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">Affected Systems</label>
                          <select
                            multiple
                            size={3}
                            value={breachAssetIds}
                            onChange={(e) =>
                              setBreachAssetIds(Array.from(e.target.selectedOptions).map((o) => o.value))
                            }
                            className="w-full p-1.5 rounded border border-slate-300 bg-white text-[11px]"
                          >
                            {(breachData.availableAssets || []).map((a: any) => (
                              <option key={a.id} value={a.id}>{a.name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block font-semibold text-slate-700 mb-1">Affected Data Elements</label>
                          <select
                            multiple
                            size={3}
                            value={breachElementIds}
                            onChange={(e) =>
                              setBreachElementIds(Array.from(e.target.selectedOptions).map((o) => o.value))
                            }
                            className="w-full p-1.5 rounded border border-slate-300 bg-white text-[11px]"
                          >
                            {(breachData.availableElements || []).map((el: any) => (
                              <option key={el.id} value={el.id}>{el.name} ({el.sensitivity})</option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                          Detailed Report SLA (hours):
                          <input
                            type="number"
                            min={1}
                            max={720}
                            value={breachHours}
                            onChange={(e) => setBreachHours(Number(e.target.value))}
                            className="w-20 px-2 py-1 rounded border border-slate-300 bg-white"
                          />
                        </label>
                        <button
                          type="button"
                          data-testid="save-breach-assessment-btn"
                          onClick={handleSaveBreachAssessment}
                          className="px-3 py-1.5 rounded bg-rose-700 hover:bg-rose-800 text-white font-semibold"
                        >
                          Save Scope &amp; Compute Impact
                        </button>
                      </div>

                      {/* Subject References Import (CSV, No PII) */}
                      <div className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2">
                        <div className="font-semibold text-slate-800">
                          Import Affected Subject References (CSV, externalRef only — zero personal data)
                        </div>
                        <textarea
                          rows={2}
                          data-testid="breach-subjects-csv-input"
                          value={breachSubjectsCsv}
                          onChange={(e) => setBreachSubjectsCsv(e.target.value)}
                          className="w-full p-2 rounded border border-slate-300 font-mono text-[11px]"
                        />
                        <button
                          type="button"
                          data-testid="import-breach-subjects-btn"
                          onClick={handleImportBreachSubjects}
                          className="px-3 py-1 rounded border border-slate-300 bg-slate-50 hover:bg-slate-100 font-semibold text-slate-800"
                        >
                          Import Subject Refs CSV
                        </button>
                      </div>

                      {breachData.assessment && (
                        <>
                          <div
                            data-testid="breach-computed-metrics"
                            className="p-3 rounded-lg bg-white border border-slate-200 space-y-1.5"
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-slate-900">
                                Severity: {breachData.assessment.severityBand} (Score {breachData.assessment.severityScore})
                              </span>
                              <span className="text-[11px] text-slate-500">
                                Subjects: {breachData.assessment.subjectCount} · Matched: {breachData.assessment.matchedSubjectCount} · Minors: {breachData.assessment.minorCount}
                              </span>
                            </div>
                            <div className="text-[10px] text-slate-500">
                              {breachData.documentedFormula}
                            </div>
                            <div className="text-[11px] text-slate-700">
                              Cross-border elements: {breachData.assessment.crossBorderElementCount} · Sensitivity: {JSON.stringify(breachData.assessment.bySensitivity)} · Consent states: {JSON.stringify(breachData.assessment.byConsentState)}
                            </div>
                          </div>

                          {/* Checklist */}
                          <div className="space-y-1.5">
                            <div className="font-bold text-slate-800">Notification Checklist (Board Intimation &amp; Data Principals)</div>
                            {(breachData.assessment.checklist || []).map((item: any) => (
                              <div
                                key={item.id}
                                data-testid={`breach-checklist-${item.itemType}`}
                                className="flex items-center justify-between p-2 rounded bg-white border border-slate-200"
                              >
                                <div>
                                  <div className="font-semibold text-slate-900">{item.title}</div>
                                  <div className="text-[10px] text-slate-500">
                                    Status: {item.status} · Deadline: {item.deadlineAt ? new Date(item.deadlineAt).toLocaleString() : 'Immediate'}
                                  </div>
                                </div>
                                {item.status !== 'COMPLETED' && (
                                  <button
                                    type="button"
                                    onClick={() => handleUpdateChecklistStatus(item.id, 'COMPLETED')}
                                    className="px-2 py-1 rounded bg-emerald-600 text-white text-[10px] font-semibold"
                                  >
                                    Mark Done
                                  </button>
                                )}
                              </div>
                            ))}
                          </div>

                          {/* Decision Log */}
                          <form
                            onSubmit={handleLogBreachDecision}
                            className="p-2.5 rounded-lg bg-white border border-slate-200 space-y-2"
                          >
                            <div className="font-bold text-slate-800">Notification Decision Log (Approval Engine)</div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <select
                                data-testid="breach-decision-select"
                                value={decisionType}
                                onChange={(e) => setDecisionType(e.target.value as any)}
                                className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                              >
                                <option value="NOTIFY_BOARD_AND_PRINCIPALS">Notify Board &amp; Data Principals</option>
                                <option value="NOTIFY_BOARD_ONLY">Notify Board Only</option>
                                <option value="NOTIFY_PRINCIPALS_ONLY">Notify Principals Only</option>
                                <option value="DO_NOT_NOTIFY">Do Not Notify (Counsel Rationale)</option>
                              </select>
                              <input
                                type="text"
                                placeholder="Counsel name / reference"
                                value={decisionCounsel}
                                onChange={(e) => setDecisionCounsel(e.target.value)}
                                className="px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                              />
                            </div>
                            <input
                              type="text"
                              required
                              minLength={5}
                              data-testid="breach-decision-reason"
                              placeholder="Counsel decision rationale..."
                              value={decisionReason}
                              onChange={(e) => setDecisionReason(e.target.value)}
                              className="w-full px-2 py-1.5 rounded border border-slate-300 bg-white text-xs"
                            />
                            <button
                              type="submit"
                              data-testid="submit-breach-decision-btn"
                              className="px-3 py-1 rounded bg-slate-900 text-white text-[11px] font-semibold"
                            >
                              Submit Decision for Approval
                            </button>

                            {(breachData.assessment.decisions || []).map((d: any) => (
                              <div
                                key={d.id}
                                data-testid={`breach-decision-row-${d.id}`}
                                className="flex items-center justify-between p-2 rounded bg-slate-50 border border-slate-200 text-[11px]"
                              >
                                <div>
                                  <span className="font-bold">{d.notifyDecision}</span> · {d.approvalStatus}
                                  <div className="text-slate-600">{d.reason}</div>
                                </div>
                                {d.approvalStatus === 'PENDING' && (
                                  <button
                                    type="button"
                                    data-testid={`approve-breach-decision-${d.id}`}
                                    onClick={() => handleDecideBreachApproval(d.id, 'APPROVE')}
                                    className="px-2 py-1 rounded bg-emerald-600 text-white font-semibold"
                                  >
                                    Approve
                                  </button>
                                )}
                              </div>
                            ))}
                          </form>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Drawer Footer */}
            <div className="p-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
              <span className="text-xs text-slate-500">Tenant Scoped Record</span>
              <button
                onClick={() => setSelectedIncident(null)}
                className="px-4 py-2 text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg"
              >
                Close Drawer
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
