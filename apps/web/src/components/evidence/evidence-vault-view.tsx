'use client';

import React, { useState, useEffect } from 'react';
import { EvidenceDto, PaginatedEvidenceDto, EvidenceType, EvidenceStatus, EvidenceScanStatus, TargetResourceItemDto } from '@omnigrc/shared';
import { Search, FileText, Download, Info, RefreshCw, FileArchive, Upload, ShieldCheck, ShieldAlert, AlertTriangle, Clock, Tag, Trash2, Link, ChevronDown, X, Check, Shield } from 'lucide-react';
import { apiRequest, getStoredTokens } from '@/lib/api-client';
import { useToast } from '@/context/toast-context';
import { ComplianceScopeFilter } from '@/components/ui/compliance-scope-filter';

export function EvidenceVaultView() {
  const { addToast } = useToast();
  const [data, setData] = useState<PaginatedEvidenceDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [evidenceType, setEvidenceType] = useState<string>('');
  const [frameworkId, setFrameworkId] = useState<string>('');
  const [frameworkReferenceId, setFrameworkReferenceId] = useState<string>('');
  const [page, setPage] = useState(1);

  // Upload Modal State
  const [showUploadModal, setShowUploadModal] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [targetResourceType, setTargetResourceType] = useState<string>('');
  const [targetResourceId, setTargetResourceId] = useState<string>('');
  const [uploading, setUploading] = useState(false);

  // Resource Selector State
  const [availableResources, setAvailableResources] = useState<TargetResourceItemDto[]>([]);
  const [loadingResources, setLoadingResources] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [resourceSearch, setResourceSearch] = useState('');
  const [isResourceDropdownOpen, setIsResourceDropdownOpen] = useState(false);
  const [selectedResource, setSelectedResource] = useState<TargetResourceItemDto | null>(null);
  const [resourcesCache, setResourcesCache] = useState<Record<string, TargetResourceItemDto[]>>({});

  const handleResourceTypeChange = async (newType: string) => {
    setTargetResourceType(newType);
    setTargetResourceId('');
    setSelectedResource(null);
    setResourceSearch('');
    setIsResourceDropdownOpen(false);
    setResourceError(null);

    if (!newType) {
      setAvailableResources([]);
      return;
    }

    if (resourcesCache[newType]) {
      setAvailableResources(resourcesCache[newType]);
      return;
    }

    setLoadingResources(true);
    try {
      const items = await apiRequest<TargetResourceItemDto[]>(`/evidence/target-resources?type=${newType}`);
      setAvailableResources(items);
      setResourcesCache((prev) => ({ ...prev, [newType]: items }));
    } catch (err: any) {
      setResourceError(err.message || 'Failed to load resources');
      setAvailableResources([]);
    } finally {
      setLoadingResources(false);
    }
  };

  const filteredResources = availableResources.filter((r) => {
    if (!resourceSearch.trim()) return true;
    const term = resourceSearch.toLowerCase().trim();
    return (
      r.name.toLowerCase().includes(term) ||
      (r.code && r.code.toLowerCase().includes(term)) ||
      (r.details && r.details.toLowerCase().includes(term))
    );
  });

  const fetchVault = async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      params.append('page', page.toString());
      params.append('limit', '15');
      if (search) params.append('search', search);
      if (evidenceType) params.append('evidenceType', evidenceType);
      if (frameworkId) params.append('frameworkId', frameworkId);
      if (frameworkReferenceId) params.append('frameworkReferenceId', frameworkReferenceId);

      const result = await apiRequest<PaginatedEvidenceDto>(`/evidence/vault?${params.toString()}`);
      setData(result);
    } catch (err: any) {
      setError(err.message || 'An error occurred loading evidence vault.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchVault();
  }, [page, evidenceType, frameworkId, frameworkReferenceId]);

  const handleSearchSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    setPage(1);
    fetchVault();
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files[0]) {
      const file = e.target.files[0];
      setSelectedFile(file);
      if (!title) setTitle(file.name.replace(/\.[^/.]+$/, ''));
    }
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedFile || !title.trim() || uploading) return;

    setUploading(true);
    try {
      const formData = new FormData();
      formData.append('file', selectedFile);
      formData.append('title', title.trim());
      if (description.trim()) formData.append('description', description.trim());
      if (targetResourceType) formData.append('targetResourceType', targetResourceType);
      if (targetResourceId.trim()) formData.append('targetResourceId', targetResourceId.trim());

      const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
      const { accessToken } = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/evidence/upload`, {
        method: 'POST',
        headers: {
          Authorization: accessToken ? `Bearer ${accessToken}` : '',
        },
        body: formData,
      });

      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson.message || 'Failed to upload proof evidence.');
      }

      const uploaded = await res.json().catch(() => ({}));
      if (uploaded?.status === 'QUARANTINED' || uploaded?.scanStatus === 'QUARANTINED') {
        addToast(`Evidence '${title}' was QUARANTINED by ClamAV malware scanner.`, 'error');
      } else {
        addToast(`Evidence '${title}' uploaded and verified successfully`, 'success');
      }
      setShowUploadModal(false);
      setSelectedFile(null);
      setTitle('');
      setDescription('');
      setTargetResourceType('');
      setTargetResourceId('');
      setSelectedResource(null);
      setResourceSearch('');
      setIsResourceDropdownOpen(false);
      fetchVault();
    } catch (err: any) {
      addToast(err.message || 'Upload failed', 'error');
    } finally {
      setUploading(false);
    }
  };

  const renderScanBadge = (scanStatus?: EvidenceScanStatus) => {
    switch (scanStatus) {
      case EvidenceScanStatus.CLEAN:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
            <ShieldCheck size={11} className="text-emerald-600" /> Verified Clean
          </span>
        );
      case EvidenceScanStatus.QUARANTINED:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
            <ShieldAlert size={11} className="text-rose-600" /> Quarantined (Threat)
          </span>
        );
      case EvidenceScanStatus.SCAN_FAILED:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-600 border border-red-200">
            <AlertTriangle size={11} className="text-red-500" /> Scan Failed
          </span>
        );
      case EvidenceScanStatus.PENDING_SCAN:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-amber-50 text-amber-700 border border-amber-200">
            <Clock size={11} className="text-amber-600" /> Pending Scan
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-600 border border-slate-200">
            Legacy Unscanned
          </span>
        );
    }
  };

  const handleVerifyIntegrity = async (evidence: EvidenceDto) => {
    try {
      const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
      const { accessToken } = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/evidence/${evidence.id}/verify-integrity`, {
        headers: { Authorization: accessToken ? `Bearer ${accessToken}` : '' },
      });

      if (!res.ok) throw new Error('Integrity verification request failed.');

      const result = await res.json();
      if (result.matched) {
        addToast(`Cryptographic Integrity Verified: SHA-256 match confirmed (${result.actualChecksum.slice(0, 12)}...)`, 'success');
      } else {
        addToast(`INTEGRITY MISMATCH: File binary hash does not match expected record hash!`, 'error');
      }
    } catch (err: any) {
      addToast(err.message || 'Integrity check failed', 'error');
    }
  };

  const handleDownload = async (evidence: EvidenceDto) => {
    // 1. Quarantined gate
    if (evidence.scanStatus === EvidenceScanStatus.QUARANTINED || evidence.status === EvidenceStatus.QUARANTINED) {
      addToast(`Security Policy Violation: Cannot download quarantined evidence "${evidence.fileName}". An active malware threat was detected.`, 'error');
      return;
    }

    if (evidence.scanStatus === EvidenceScanStatus.PENDING_SCAN || evidence.scanStatus === EvidenceScanStatus.SCAN_FAILED) {
      const confirmDownload = window.confirm(`Security Notice: "${evidence.fileName}" has not completed clean antivirus verification (Status: ${evidence.scanStatus}). Download anyway?`);
      if (!confirmDownload) return;
    }

    try {
      const API_BASE_URL = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
      const { accessToken } = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/evidence/${evidence.id}/download`, {
        headers: { Authorization: accessToken ? `Bearer ${accessToken}` : '' },
      });

      if (!res.ok) {
        if (res.status === 403) {
          throw new Error('Download blocked by server security policy (unverified or quarantined evidence).');
        }
        throw new Error('Download unauthorized or evidence unavailable.');
      }

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = evidence.fileName;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);
    } catch (err: any) {
      addToast(err.message || 'Download failed', 'error');
    }
  };

  const formatFileSize = (bytes?: number | null) => {
    if (!bytes) return 'N/A';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  };

  return (
    <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-6 omni-fade-in space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <FileArchive size={22} className="text-teal-700" />
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Universal Evidence & Proof Vault</h1>
          </div>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Production proof repository for PDF, spreadsheets, images, and config exports with cryptographic SHA-256 verification and GRC resource attachment.
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap shrink-0 sm:self-center">
          <button
            data-testid="evidence-upload-btn"
            onClick={() => setShowUploadModal(true)}
            className="omni-btn-primary text-xs h-9 px-4 flex items-center justify-center gap-1.5 whitespace-nowrap shrink-0 min-w-max"
          >
            <Upload size={14} /> Upload Evidence
          </button>
          <button
            onClick={fetchVault}
            className="inline-flex items-center justify-center gap-2 px-3 py-2 text-xs font-semibold rounded-lg bg-white hover:bg-slate-50 text-slate-700 border border-slate-300 transition shadow-sm whitespace-nowrap shrink-0"
          >
            <RefreshCw className="w-3.5 h-3.5 text-slate-500" />
            Refresh
          </button>
        </div>
      </div>

      {/* Security Banner */}
      <div className="p-4 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-900 text-xs flex items-start gap-3 shadow-sm">
        <ShieldCheck className="w-4 h-4 text-emerald-700 flex-shrink-0 mt-0.5" />
        <div>
          <span className="font-bold text-emerald-950">Cryptographic Integrity Active:</span> Proof files are validated via magic signature headers, assigned randomized keys, SHA-256 checksummed, and scoped to your organization.
        </div>
      </div>

      {/* Filter Bar */}
      <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 shadow-sm space-y-3">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
          <form onSubmit={handleSearchSubmit} className="flex-1 flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
              <input
                type="text"
                placeholder="Search evidence file name, description, or resource attachment..."
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="w-full pl-9 pr-4 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-1 focus:ring-teal-600 transition"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-semibold bg-teal-700 hover:bg-teal-800 text-white rounded-lg transition shadow-sm"
            >
              Filter
            </button>
          </form>

          <div className="flex items-center gap-3">
            <select
              value={evidenceType}
              onChange={(e) => {
                setEvidenceType(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 text-xs bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600 font-medium"
            >
              <option value="">All Evidence Types</option>
              <option value="DOCUMENT">Document (PDF/DOC)</option>
              <option value="SPREADSHEET">Spreadsheet (XLS/CSV)</option>
              <option value="IMAGE">Image (PNG/JPG)</option>
              <option value="CONFIG_EXPORT">Config Export</option>
              <option value="SYSTEM_LOG">System Log</option>
            </select>
          </div>
        </div>

        {/* Dynamic Framework & Clause Scope Filter */}
        <div className="pt-2 border-t border-slate-200/60">
          <ComplianceScopeFilter
            frameworkId={frameworkId}
            frameworkReferenceId={frameworkReferenceId}
            onFrameworkChange={(fwId) => {
              setFrameworkId(fwId);
              setFrameworkReferenceId('');
              setPage(1);
            }}
            onReferenceChange={(refId) => {
              setFrameworkReferenceId(refId);
              setPage(1);
            }}
            frameworkPlaceholder="Filter by Framework..."
            clausePlaceholder="Filter by Clause / Section..."
          />
        </div>
      </div>

      {/* Content */}
      {loading ? (
        <div className="py-16 text-center text-slate-500 font-medium text-xs">Loading evidence index...</div>
      ) : error ? (
        <div className="p-4 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs font-medium">{error}</div>
      ) : !data || data.items.length === 0 ? (
        <div className="p-12 text-center rounded-xl bg-white border border-slate-200 shadow-sm text-slate-500">
          <FileText className="w-10 h-10 mx-auto mb-3 text-slate-400" />
          <h3 className="text-base font-bold text-slate-800">No Evidence Found</h3>
          <p className="text-xs text-slate-600 mt-1">Upload binary proof files or adjust search filters.</p>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Priority-Column Evidence Table */}
          <div className="overflow-x-auto w-full omni-scroll rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-xs text-slate-800 border-collapse">
              <thead className="bg-slate-50 text-slate-700 font-bold text-[11px] border-b border-slate-200 uppercase tracking-wider">
                <tr>
                  <th className="py-3 px-3 sm:px-4">Proof Title & File</th>
                  <th className="py-3 px-2 sm:px-4 hidden sm:table-cell">Type</th>
                  <th className="py-3 px-3 sm:px-4">Security Scan</th>
                  <th className="py-3 px-4 hidden md:table-cell">Associated Resources & Scopes</th>
                  <th className="py-3 px-4 hidden lg:table-cell">Size & Hash</th>
                  <th className="py-3 px-4 hidden sm:table-cell">Uploader</th>
                  <th className="py-3 px-3 sm:px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.items.map((item) => (
                  <tr key={item.id} className="hover:bg-slate-50/80 transition">
                    <td className="py-3.5 px-3 sm:px-4">
                      <div className="flex items-start sm:items-center gap-2">
                        <FileText className="w-4 h-4 text-teal-700 flex-shrink-0 mt-0.5 sm:mt-0" />
                        <div>
                          <span className="font-bold text-slate-900">{item.title}</span>
                          <div className="text-[11px] text-slate-500 omni-mono break-all">{item.fileName}</div>
                          <div className="sm:hidden mt-1 flex flex-wrap gap-1">
                            <span className="px-1.5 py-0.5 text-[9px] font-semibold rounded bg-slate-100 text-slate-800 border border-slate-200">
                              {item.evidenceType}
                            </span>
                            <span className="text-[10px] text-slate-400">
                              {formatFileSize(item.fileSize)}
                            </span>
                          </div>
                        </div>
                      </div>
                    </td>
                    <td className="py-3.5 px-2 sm:px-4 hidden sm:table-cell">
                      <span className="px-2 py-0.5 text-[10px] font-semibold rounded bg-slate-100 text-slate-800 border border-slate-200">
                        {item.evidenceType}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 sm:px-4">
                      {renderScanBadge(item.scanStatus)}
                    </td>
                    <td className="py-3.5 px-4 hidden md:table-cell">
                      {item.associations.length === 0 && (!item.frameworkReferences || item.frameworkReferences.length === 0) ? (
                        <span className="italic text-slate-400">Unattached</span>
                      ) : (
                        <div className="flex flex-wrap gap-1">
                          {item.associations.map((a, idx) => (
                            <span key={`assoc-${idx}`} className="px-1.5 py-0.5 bg-teal-50 text-teal-800 border border-teal-200 text-[10px] rounded">
                              {a.resourceType}: {a.resourceTitle || a.resourceId.slice(0, 8)}
                            </span>
                          ))}
                          {item.frameworkReferences?.map((fr, idx) => (
                            <span
                              key={`fr-${idx}`}
                              className="px-1.5 py-0.5 bg-indigo-50 text-indigo-700 border border-indigo-200 text-[10px] rounded font-medium"
                              title={fr.title}
                            >
                              {fr.frameworkCode ? `${fr.frameworkCode}: ` : ''}{fr.identifier}
                            </span>
                          ))}
                        </div>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs hidden lg:table-cell">
                      <div className="font-mono text-slate-700">{formatFileSize(item.fileSize)}</div>
                      {item.checksum ? (
                        <div className="mt-1 flex items-center gap-1.5">
                          <span className="text-[10px] text-slate-400 font-mono truncate max-w-[90px]" title={item.checksum}>
                            SHA: {item.checksum.slice(0, 8)}...
                          </span>
                          <button
                            type="button"
                            onClick={() => handleVerifyIntegrity(item)}
                            className="px-1.5 py-0.5 text-[9px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded transition"
                            title="Verify SHA-256 cryptographic integrity on server"
                          >
                            Verify
                          </button>
                        </div>
                      ) : (
                        <span className="text-[10px] text-slate-400 italic">No hash</span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 text-xs font-medium text-slate-600 hidden sm:table-cell">
                      <div>{item.uploaderName}</div>
                      <div className="text-[10px] text-slate-400">{new Date(item.createdAt).toLocaleDateString()}</div>
                    </td>
                    <td className="py-3.5 px-3 sm:px-4 text-right">
                      <button
                        onClick={() => handleDownload(item)}
                        className={`inline-flex items-center gap-1 text-xs font-bold transition px-2.5 py-1.5 rounded min-h-[32px] ${
                          item.scanStatus === EvidenceScanStatus.QUARANTINED
                            ? 'bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200'
                            : 'bg-teal-50 text-teal-700 hover:bg-teal-100 border border-teal-200'
                        }`}
                        title={item.scanStatus === EvidenceScanStatus.QUARANTINED ? 'Threat Detected — Download Restricted' : 'Download authenticated stream'}
                      >
                        <Download className="w-3.5 h-3.5" /> <span className="hidden sm:inline">Download</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* UPLOAD MODAL */}
      {showUploadModal && (
        <div className="fixed inset-0 bg-slate-950/60 backdrop-blur-sm flex items-center justify-center z-50 p-2 sm:p-4">
          <div className="bg-white rounded-xl w-full max-w-lg p-4 sm:p-6 shadow-2xl border border-slate-200 space-y-4 max-h-[92vh] overflow-y-auto omni-scroll">
            <h3 className="text-base font-bold text-slate-900 m-0 flex items-center gap-2">
              <Upload size={18} className="text-teal-700" /> Upload Evidence
            </h3>

            <form onSubmit={handleUploadSubmit} className="space-y-3">
              <div>
                <label className="text-xs font-semibold text-slate-700">Proof File (PDF, DOCX, XLSX, PNG, CSV max 25MB)</label>
                <input
                  type="file"
                  data-testid="evidence-file-input"
                  required
                  onChange={handleFileChange}
                  className="w-full text-xs p-2 border border-slate-300 rounded-lg mt-1 bg-slate-50"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700">Evidence Title</label>
                <input
                  type="text"
                  data-testid="evidence-title-input"
                  required
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g., Q3 Firewall Rule Audit Log, AWS Config Export"
                  className="w-full text-xs p-2.5 border border-slate-300 rounded-lg mt-1"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-slate-700">Description / Context</label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Optional description of verification method"
                  className="w-full text-xs p-2.5 border border-slate-300 rounded-lg mt-1"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label htmlFor="target-resource-type" className="text-xs font-semibold text-slate-700">Target GRC Resource Type</label>
                  <select
                    id="target-resource-type"
                    value={targetResourceType}
                    onChange={(e) => handleResourceTypeChange(e.target.value)}
                    className="w-full text-xs p-2 border border-slate-300 rounded-lg mt-1 bg-white font-medium focus:ring-1 focus:ring-teal-600 focus:border-teal-600"
                  >
                    <option value="">None (Unattached)</option>
                    <option value="CONTROL">Control</option>
                    <option value="RISK">Risk</option>
                    <option value="POLICY">Policy</option>
                    <option value="VENDOR">Vendor</option>
                    <option value="VULNERABILITY">Vulnerability</option>
                    <option value="INCIDENT">Incident</option>
                  </select>
                </div>

                <div className="relative">
                  <label className="text-xs font-semibold text-slate-700">Select Target Resource</label>
                  {!targetResourceType ? (
                    <div className="w-full text-xs p-2.5 border border-slate-200 rounded-lg mt-1 bg-slate-50 text-slate-400 italic">
                      None (Evidence unattached)
                    </div>
                  ) : selectedResource ? (
                    <div className="w-full text-xs p-2 border border-teal-300 rounded-lg mt-1 bg-teal-50/70 flex items-center justify-between">
                      <div className="min-w-0 pr-2">
                        <div className="font-semibold text-teal-950 truncate flex items-center gap-1.5">
                          {selectedResource.code && (
                            <span className="px-1.5 py-0.5 rounded bg-teal-100 text-teal-800 text-[10px] font-mono">
                              {selectedResource.code}
                            </span>
                          )}
                          <span className="truncate">{selectedResource.name}</span>
                        </div>
                        {selectedResource.details && (
                          <div className="text-[10px] text-teal-700 truncate mt-0.5">{selectedResource.details}</div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedResource(null);
                          setTargetResourceId('');
                          setIsResourceDropdownOpen(true);
                        }}
                        className="text-slate-400 hover:text-rose-600 p-1"
                        title="Change selection"
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ) : (
                    <div className="relative mt-1">
                      <button
                        type="button"
                        onClick={() => setIsResourceDropdownOpen(!isResourceDropdownOpen)}
                        className="w-full text-left text-xs p-2 border border-slate-300 rounded-lg bg-white flex items-center justify-between hover:border-slate-400 transition"
                      >
                        <span className={resourceError ? 'text-rose-600 font-medium' : 'text-slate-500'}>
                          {loadingResources ? 'Loading resources...' : resourceError ? resourceError : `Select a ${targetResourceType.toLowerCase()}...`}
                        </span>
                        <ChevronDown size={14} className="text-slate-400" />
                      </button>

                      {isResourceDropdownOpen && (
                        <div className="absolute z-50 left-0 right-0 mt-1 bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden omni-fade-in">
                          <div className="p-2 border-b border-slate-100 bg-slate-50">
                            <input
                              type="text"
                              value={resourceSearch}
                              onChange={(e) => setResourceSearch(e.target.value)}
                              placeholder={`Search ${targetResourceType.toLowerCase()}s by name or code...`}
                              className="w-full text-xs px-2.5 py-1.5 border border-slate-300 rounded-md bg-white focus:outline-none focus:ring-1 focus:ring-teal-600"
                              autoFocus
                            />
                          </div>

                          <div className="max-h-48 overflow-y-auto omni-scroll divide-y divide-slate-100">
                            {loadingResources ? (
                              <div className="p-4 text-center text-xs text-slate-500 flex items-center justify-center gap-1.5">
                                <RefreshCw className="w-3.5 h-3.5 animate-spin text-teal-600" />
                                Loading {targetResourceType.toLowerCase()}s...
                              </div>
                            ) : resourceError ? (
                              <div className="p-3 text-center text-xs text-rose-600">
                                {resourceError}
                              </div>
                            ) : filteredResources.length === 0 ? (
                              <div className="p-4 text-center text-xs text-slate-500">
                                No {targetResourceType.toLowerCase()}s found.
                              </div>
                            ) : (
                              filteredResources.map((res) => (
                                <button
                                  key={res.id}
                                  type="button"
                                  onClick={() => {
                                    setSelectedResource(res);
                                    setTargetResourceId(res.id);
                                    setIsResourceDropdownOpen(false);
                                  }}
                                  className="w-full text-left p-2 hover:bg-teal-50 transition flex items-start gap-2"
                                >
                                  {res.code && (
                                    <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 text-[10px] font-mono flex-shrink-0 mt-0.5">
                                      {res.code}
                                    </span>
                                  )}
                                  <div className="min-w-0 flex-1">
                                    <div className="text-xs font-semibold text-slate-800 truncate">{res.name}</div>
                                    {res.details && (
                                      <div className="text-[10px] text-slate-500 truncate mt-0.5">{res.details}</div>
                                    )}
                                  </div>
                                </button>
                              ))
                            )}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowUploadModal(false)}
                  className="px-3 py-1.5 text-xs text-slate-600 hover:text-slate-800"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  data-testid="evidence-submit-btn"
                  disabled={uploading || !selectedFile}
                  className="omni-btn-primary text-xs px-4 py-1.5"
                >
                  {uploading ? 'Uploading & Verifying...' : 'Upload & Verify'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
