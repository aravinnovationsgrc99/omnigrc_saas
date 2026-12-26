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
  KeyRound,
  Copy,
  RotateCw,
  Ban,
  Webhook,
  Send,
  Activity,
  Upload,
} from 'lucide-react';
import { apiRequest, getStoredTokens, API_BASE_URL } from '@/lib/api-client';
import { useAuth } from '@/context/auth-context';
import { useToast } from '@/context/toast-context';
import { Role } from '@omnigrc/shared';
import { EmptyState } from '@/components/ui/empty-state';
import { InlineErrorState } from '@/components/ui/inline-error-state';
import { StatusBadge, StatusBadgeVariant } from '@/components/ui/status-badge';
import { SkeletonTable } from '@/components/ui/skeleton';
import { StandaloneOperationsPanel, ConsentExportsPanel } from './consent-standalone-panels';

type ConsentTab =
  | 'purposes'
  | 'notices'
  | 'records'
  | 'standalone'
  | 'integrations'
  | 'deliveries'
  | 'exports'
  | 'dsr'
  | 'settings';

interface ConsentViewProps {
  initialTab?: ConsentTab;
  initialSubjectRef?: string;
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

type WithdrawalActionType = 'STOP_PROCESSING' | 'ANONYMISE' | 'DELETE' | 'QUARANTINE' | 'ARCHIVE';

interface PurposeItem {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  legalBasis: string;
  dataCategories: string[];
  retentionDays: number;
  consentValidityDays?: number | null;
  required: boolean;
  withdrawalAction?: WithdrawalActionType;
  exceptionNote?: string | null;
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
  materialChange?: boolean;
  reconsentGraceDays?: number;
  approvalInstanceId?: string | null;
  approvalStatus?: string | null;
  publishedAt?: string | null;
  updatedAt: string;
}

interface SubjectSummary {
  id: string;
  externalRef: string;
  language: string;
  identifierHashes: string[];
  isMinor?: boolean;
  guardianSubjectId?: string | null;
  erasedAt?: string | null;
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
    actorType?: 'SUBJECT' | 'GUARDIAN' | 'SYSTEM';
    guardianVerificationMethod?: string | null;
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

export function ConsentView({ initialTab, initialSubjectRef, onNavigateToView }: ConsentViewProps = {}) {
  const { user, capabilities, organization, hasCapability } = useAuth();
  const { showToast } = useToast();
  const [consentLicenseState, setConsentLicenseState] = useState<{
    state: 'ACTIVE' | 'IN_GRACE' | 'GRACE_EXPIRED' | 'UNLICENSED';
    graceDays: number;
    lapsedAt: string | null;
    graceEndsAt: string | null;
    reason: string;
  } | null>(organization?.consentLicenseState || null);
  const isGraceReadOnly =
    consentLicenseState?.state === 'IN_GRACE' || consentLicenseState?.state === 'GRACE_EXPIRED';
  const canManage = user?.role !== Role.EXTERNAL_AUDITOR && !isGraceReadOnly;
  const isAdmin =
    (user?.role === Role.ADMIN || user?.role === Role.MSSP_ADMIN) && !isGraceReadOnly;

  const [tab, setTab] = useState<ConsentTab>(initialTab || 'purposes');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [purposes, setPurposes] = useState<PurposeItem[]>([]);
  const [notices, setNotices] = useState<NoticeItem[]>([]);
  const [subjects, setSubjects] = useState<SubjectSummary[]>([]);
  const [subjectSearch, setSubjectSearch] = useState(initialSubjectRef || '');

  // Drawer / Modal state
  const [purposeModalOpen, setPurposeModalOpen] = useState(false);
  const [editingPurpose, setEditingPurpose] = useState<PurposeItem | null>(null);
  const [pCode, setPCode] = useState('');
  const [pName, setPName] = useState('');
  const [pDesc, setPDesc] = useState('');
  const [pBasis, setPBasis] = useState('CONSENT');
  const [pCategories, setPCategories] = useState('identity, contact');
  const [pRetention, setPRetention] = useState(365);
  const [pValidity, setPValidity] = useState<string>('');
  const [pRequired, setPRequired] = useState(false);
  const [pWithdrawalAction, setPWithdrawalAction] = useState<WithdrawalActionType>('STOP_PROCESSING');
  const [pExceptionNote, setPExceptionNote] = useState('');
  const [deviations, setDeviations] = useState<
    Array<{
      id: string;
      systemName: string;
      purposeCode: string;
      reason: string;
      count: number;
      firstSeenAt: string;
      lastSeenAt: string;
    }>
  >([]);

  const [noticeModalOpen, setNoticeModalOpen] = useState(false);
  const [editingNotice, setEditingNotice] = useState<NoticeItem | null>(null);
  const [nTitle, setNTitle] = useState('');
  const [nLang, setNLang] = useState('en');
  const [nText, setNText] = useState('');
  const [nStatus, setNStatus] = useState<'DRAFT' | 'ACTIVE' | 'RETIRED'>('DRAFT');
  const [nMaterialChange, setNMaterialChange] = useState(false);
  const [nGraceDays, setNGraceDays] = useState(0);
  const [nPurposeIds, setNPurposeIds] = useState<string[]>([]);

  const [eventModalOpen, setEventModalOpen] = useState(false);
  const [eSubjectRef, setESubjectRef] = useState('');
  const [ePurposeId, setEPurposeId] = useState('');
  const [eAction, setEAction] = useState<'GRANT' | 'DENY' | 'WITHDRAW' | 'EXPIRE'>('GRANT');
  const [eChannel, setEChannel] = useState('WEB');
  const [eIsMinor, setEIsMinor] = useState(false);
  const [eGuardianRef, setEGuardianRef] = useState('');
  const [eGuardianMethod, setEGuardianMethod] = useState('DIGILOCKER_EKYC_ASSERTED');

  const [selectedSubject, setSelectedSubject] = useState<SubjectDetail | null>(null);
  const [drawerLoading, setDrawerLoading] = useState(false);

  // Phase 4+5: DSR, Templates, Violation Incident, Retention Settings
  const [dsrList, setDsrList] = useState<any[]>([]);
  const [dsrTypeFilter, setDsrTypeFilter] = useState<string>('ALL');
  const [dsrStatusFilter, setDsrStatusFilter] = useState<string>('ALL');
  const [dsrModalOpen, setDsrModalOpen] = useState(false);
  const [dsrSubjectRef, setDsrSubjectRef] = useState('');
  const [dsrTypeInput, setDsrTypeInput] = useState<'ACCESS' | 'CORRECTION' | 'ERASURE' | 'WITHDRAWAL' | 'GRIEVANCE' | 'NOMINATION'>('ACCESS');
  const [dsrDetailsInput, setDsrDetailsInput] = useState('');
  const [dsrCloseTarget, setDsrCloseTarget] = useState<any | null>(null);
  const [dsrCloseStatus, setDsrCloseStatus] = useState<'RECEIVED' | 'VERIFYING' | 'IN_PROGRESS' | 'RESPONDED' | 'CLOSED' | 'COMPLETED' | 'REJECTED'>('CLOSED');
  const [dsrVerifyMethod, setDsrVerifyMethod] = useState<'' | 'CLIENT_VERIFIED' | 'STAFF_VERIFIED'>('');
  const [dsrCloseNote, setDsrCloseNote] = useState('');
  const [dsrFanoutTarget, setDsrFanoutTarget] = useState<any | null>(null);
  const [dsrFanoutActions, setDsrFanoutActions] = useState<any[]>([]);
  const [dsrFanoutLoading, setDsrFanoutLoading] = useState(false);
  const [dsrActionAckTarget, setDsrActionAckTarget] = useState<any | null>(null);
  const [dsrActionAckNote, setDsrActionAckNote] = useState('');
  const [dsrAvailableSystems, setDsrAvailableSystems] = useState<any[]>([]);
  const [dsrSelectedSystemIds, setDsrSelectedSystemIds] = useState<string[]>([]);
  const [dsrRememberChoice, setDsrRememberChoice] = useState(true);
  const [dsrActionAckStatus, setDsrActionAckStatus] = useState<'APPLIED' | 'NOT_APPLICABLE' | 'CLOSED'>('APPLIED');
  const [dsrActionEvidenceId, setDsrActionEvidenceId] = useState('');

  const [templatePacks, setTemplatePacks] = useState<any[]>([]);
  const [selectedPackCode, setSelectedPackCode] = useState<string>('healthcare');
  const [applyingPack, setApplyingPack] = useState(false);

  const [violationModalOpen, setViolationModalOpen] = useState(false);
  const [vSubjectRef, setVSubjectRef] = useState('');
  const [vPurposeCode, setVPurposeCode] = useState('');
  const [vSeverity, setVSeverity] = useState<'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'>('HIGH');
  const [vDesc, setVDesc] = useState('');

  const [retentionDays, setRetentionDays] = useState<number>(1095);
  const [dsrDueDays, setDsrDueDays] = useState<number>(30);
  const [dsrDueByType, setDsrDueByType] = useState<Record<string, number>>({});
  const [dsrResponseTemplates, setDsrResponseTemplates] = useState<Record<string, string>>({});
  const [noticeApprovalRequired, setNoticeApprovalRequired] = useState<boolean>(false);
  const [noticeApprovalEnvForced, setNoticeApprovalEnvForced] = useState<boolean>(false);
  const [defaultLinkTtlDays, setDefaultLinkTtlDays] = useState<number>(30);
  const [externalRefPiiMode, setExternalRefPiiMode] = useState<'OFF' | 'WARN' | 'REJECT'>('WARN');
  const [supportedLanguagesText, setSupportedLanguagesText] = useState<string>('en, hi');
  const [brandPrimaryColor, setBrandPrimaryColor] = useState<string>('#0f6e6a');
  const [brandContrastRatio, setBrandContrastRatio] = useState<number | null>(null);
  const [brandLogoDataUri, setBrandLogoDataUri] = useState<string>('');
  const [brandContactText, setBrandContactText] = useState<string>('');
  const [brandGrievanceText, setBrandGrievanceText] = useState<string>('');
  const [brandFooterLinksText, setBrandFooterLinksText] = useState<string>('');
  const [legalGuidanceNote, setLegalGuidanceNote] = useState<string>('');
  const [savingSettings, setSavingSettings] = useState(false);
  const [lastErasureSummary, setLastErasureSummary] = useState<string | null>(null);

  // API Keys & Outbox state (Settings tab)
  const [apiKeys, setApiKeys] = useState<
    Array<{
      id: string;
      name: string;
      type: 'PUBLISHABLE' | 'SECRET';
      prefix: string;
      allowedOrigins: string[];
      registeredPurposes?: string[];
      scopes?: string[];
      rateLimitPerMin: number;
      status: 'ACTIVE' | 'REVOKED';
      lastUsedAt?: string | null;
      revokedAt?: string | null;
      createdAt: string;
    }>
  >([]);
  const [outboxStatus, setOutboxStatus] = useState<{ pending: number; sent: number; failed: number } | null>(null);
  const [keyModalOpen, setKeyModalOpen] = useState(false);
  const [kName, setKName] = useState('');
  const [kType, setKType] = useState<'PUBLISHABLE' | 'SECRET'>('PUBLISHABLE');
  const [kOrigins, setKOrigins] = useState('http://localhost:4100, http://127.0.0.1:4100');
  const [kRegisteredPurposes, setKRegisteredPurposes] = useState('');
  const [kScopes, setKScopes] = useState('');
  const [kRateLimit, setKRateLimit] = useState(120);
  const [revealedPlaintextKey, setRevealedPlaintextKey] = useState<string | null>(null);

  // Integrations & Deliveries state (Phase 3)
  const [integrations, setIntegrations] = useState<any[]>([]);
  const [deliveries, setDeliveries] = useState<any[]>([]);
  const [deliveryCounts, setDeliveryCounts] = useState<{
    pending: number;
    pendingAction?: number;
    myActions?: number;
    delivered: number;
    acknowledged: number;
    failed: number;
    deadLettered: number;
    overdue: number;
  } | null>(null);
  const [deliveryFilter, setDeliveryFilter] = useState<string>('all');
  const [selectedDelivery, setSelectedDelivery] = useState<any | null>(null);
  const [integrationModalOpen, setIntegrationModalOpen] = useState(false);
  const [editingIntegration, setEditingIntegration] = useState<any | null>(null);
  const [iName, setIName] = useState('');
  const [iType, setIType] = useState<'WEBHOOK' | 'PULL' | 'MANUAL'>('WEBHOOK');
  const [iEndpoint, setIEndpoint] = useState('');
  const [iPurposes, setIPurposes] = useState('');
  const [iEvents, setIEvents] = useState<string[]>([
    'consent.granted',
    'consent.withdrawn',
    'consent.expired',
    'notice.updated',
  ]);
  const [iSlaHours, setISlaHours] = useState(24);
  const [iStatus, setIStatus] = useState<'ACTIVE' | 'PAUSED' | 'DISABLED'>('ACTIVE');
  const [iAssigneeUserId, setIAssigneeUserId] = useState('');
  const [iAssigneeRole, setIAssigneeRole] = useState('');
  const [iNotifyEmail, setINotifyEmail] = useState(false);
  const [assignees, setAssignees] = useState<Array<{ id: string; name: string; email: string; role: string }>>([]);
  const [manualActionTarget, setManualActionTarget] = useState<any | null>(null);
  const [manualActionStatus, setManualActionStatus] = useState<'APPLIED' | 'NOT_APPLICABLE' | 'FAILED'>('APPLIED');
  const [manualActionNote, setManualActionNote] = useState('');
  const [manualActionDate, setManualActionDate] = useState(() => new Date().toISOString().slice(0, 16));
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);

  const loadAll = useCallback(async (searchQuery?: string, delivFilter?: string, silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const qs = searchQuery && searchQuery.trim()
        ? `?search=${encodeURIComponent(searchQuery.trim())}`
        : '';
      const fParam = delivFilter && delivFilter !== 'all' ? `?filter=${encodeURIComponent(delivFilter)}` : '';
      const [pList, nList, sList, kList, oStat, intList, delRes, dsrRows, packRows, settingsRes, licRes, assigneeRows, deviationRows] = await Promise.all([
        apiRequest<PurposeItem[]>('/consent/purposes'),
        apiRequest<NoticeItem[]>('/consent/notices'),
        apiRequest<SubjectSummary[]>(`/consent/subjects${qs}`),
        apiRequest<any[]>('/consent/api-keys').catch(() => []),
        apiRequest<{ pending: number; sent: number; failed: number }>('/consent/outbox/status').catch(() => null),
        apiRequest<any[]>('/consent/integrations').catch(() => []),
        apiRequest<{ counts: any; items: any[] }>(`/consent/deliveries${fParam}`).catch(() => null),
        apiRequest<any[]>('/consent/dsr').catch(() => []),
        apiRequest<any[]>('/consent/templates').catch(() => []),
        apiRequest<any>('/consent/settings').catch(() => null),
        apiRequest<any>('/consent/license-status').catch(() => null),
        apiRequest<any[]>('/consent/assignees').catch(() => []),
        apiRequest<any[]>('/consent/deviations').catch(() => []),
      ]);
      if (licRes && licRes.state) {
        setConsentLicenseState(licRes);
      }
      setAssignees(Array.isArray(assigneeRows) ? assigneeRows : []);
      setDeviations(Array.isArray(deviationRows) ? deviationRows : []);
      setPurposes(Array.isArray(pList) ? pList : []);
      setNotices(Array.isArray(nList) ? nList : []);
      setSubjects(Array.isArray(sList) ? sList : []);
      setApiKeys(Array.isArray(kList) ? kList : []);
      setOutboxStatus(oStat);
      setIntegrations(Array.isArray(intList) ? intList : []);
      if (delRes) {
        setDeliveryCounts(delRes.counts || null);
        setDeliveries(Array.isArray(delRes.items) ? delRes.items : []);
      }
      setDsrList(Array.isArray(dsrRows) ? dsrRows : []);
      setTemplatePacks(Array.isArray(packRows) ? packRows : []);
      if (settingsRes) {
        setRetentionDays(settingsRes.postErasureRetentionDays ?? 1095);
        setDsrDueDays(settingsRes.dsrDefaultDueDays ?? 30);
        setDsrDueByType(settingsRes.dsrDueDaysByType || {});
        setDsrResponseTemplates(settingsRes.dsrResponseTemplates || {});
        setNoticeApprovalRequired(Boolean(settingsRes.noticeApprovalRequired));
        setNoticeApprovalEnvForced(Boolean(settingsRes.noticeApprovalEnvForced));
        setDefaultLinkTtlDays(settingsRes.defaultLinkTtlDays ?? 30);
        setExternalRefPiiMode((settingsRes.externalRefPiiMode || 'WARN') as 'OFF' | 'WARN' | 'REJECT');
        setSupportedLanguagesText(
          Array.isArray(settingsRes.supportedLanguages)
            ? settingsRes.supportedLanguages.join(', ')
            : 'en, hi',
        );
        if (settingsRes.branding) {
          setBrandPrimaryColor(settingsRes.branding.primaryColor || '#0f6e6a');
          setBrandContrastRatio(settingsRes.branding.contrastRatio ?? null);
          setBrandLogoDataUri(settingsRes.branding.logoDataUri || '');
          setBrandContactText(settingsRes.branding.contactText || '');
          setBrandGrievanceText(settingsRes.branding.grievanceText || '');
          setBrandFooterLinksText(
            Array.isArray(settingsRes.branding.footerLinks)
              ? settingsRes.branding.footerLinks.map((l: any) => `${l.label}|${l.url}`).join('\n')
              : '',
          );
        }
        setLegalGuidanceNote(settingsRes.legalGuidanceNote || '');
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load Consent Management data.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (initialTab) setTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    loadAll(initialSubjectRef);
    if (initialSubjectRef) {
      openSubjectDrawer(initialSubjectRef);
    }
  }, [loadAll, initialSubjectRef]);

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
            consentValidityDays: pValidity.trim() ? Number(pValidity) : null,
            required: pRequired,
            withdrawalAction: pWithdrawalAction,
            exceptionNote: pExceptionNote.trim() || null,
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
            consentValidityDays: pValidity.trim() ? Number(pValidity) : null,
            required: pRequired,
            withdrawalAction: pWithdrawalAction,
            exceptionNote: pExceptionNote.trim() || undefined,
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
            materialChange: nMaterialChange,
            reconsentGraceDays: Number(nGraceDays) || 0,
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
            materialChange: nMaterialChange,
            reconsentGraceDays: Number(nGraceDays) || 0,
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
    try {
      await apiRequest('/consent/events', {
        method: 'POST',
        body: JSON.stringify({
          subjectExternalRef: eSubjectRef,
          purposeId: ePurposeId || purposes[0]?.id,
          action: eAction,
          channel: eChannel,
          ...(eIsMinor ? { isMinor: true } : {}),
          ...(eGuardianRef.trim()
            ? {
                guardianSubjectExternalRef: eGuardianRef.trim(),
                actorType: 'GUARDIAN',
                guardianVerificationMethod: eGuardianMethod.trim() || 'CLIENT_ASSERTED',
                guardianAssertedAt: new Date().toISOString(),
              }
            : {}),
          idempotencyKey: `ui-${eSubjectRef}-${ePurposeId || purposes[0]?.id}-${eAction}-${Date.now()}`,
        }),
      });
      showToast(`Recorded ${eAction} event.`, 'success');
      setEventModalOpen(false);
      await loadAll(subjectSearch, deliveryFilter);
      if (selectedSubject?.subject.externalRef === eSubjectRef) {
        await openSubjectDrawer(eSubjectRef);
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to record consent event.', 'error');
    }
  };

  const handleApplyTemplatePack = async () => {
    setApplyingPack(true);
    try {
      const res = await apiRequest<any>(`/consent/templates/${selectedPackCode}/apply`, {
        method: 'POST',
      });
      showToast(
        `Applied "${res.pack}" pack as DRAFT: ${res.purposesCreated} purposes created (${res.purposesSkipped} skipped), ${res.noticesCreated} notices created (${res.noticesSkipped} skipped).`,
        'success',
      );
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to apply template pack.', 'error');
    } finally {
      setApplyingPack(false);
    }
  };

  const handleReportViolation = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const res = await apiRequest<any>('/consent/violation-incident', {
        method: 'POST',
        body: JSON.stringify({
          subjectRef: vSubjectRef,
          purposeCode: vPurposeCode,
          severity: vSeverity,
          description: vDesc.trim() || undefined,
        }),
      });
      setViolationModalOpen(false);
      showToast(`Incident created (${res.incident?.id?.slice(0, 8)}) linking back to ${vSubjectRef}.`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Failed to report processing violation.', 'error');
    }
  };

  const handleCreateDsr = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      await apiRequest('/consent/dsr', {
        method: 'POST',
        body: JSON.stringify({
          type: dsrTypeInput,
          subjectRef: dsrSubjectRef,
          details: dsrDetailsInput.trim() || undefined,
        }),
      });
      setDsrModalOpen(false);
      setDsrSubjectRef('');
      setDsrDetailsInput('');
      showToast('DSR request created and linked to Compliance Board task.', 'success');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to create DSR request.', 'error');
    }
  };

  const handleUpdateDsr = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dsrCloseTarget) return;
    try {
      const res = await apiRequest<any>(`/consent/dsr/${dsrCloseTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: dsrCloseStatus,
          resolutionNote: dsrCloseNote.trim() || undefined,
          ...(dsrVerifyMethod ? { verificationMethod: dsrVerifyMethod } : {}),
        }),
      });
      setDsrCloseTarget(null);
      setDsrCloseNote('');
      setDsrVerifyMethod('');
      if (res.pseudonymised) {
        const msg =
          res.erasureSummary ||
          'What this did: Subject identifiers were pseudonymised in place while retaining the tamper-evident ConsentEvent ledger. What this did NOT do: Downstream client systems and third-party processors were NOT automatically erased.';
        setLastErasureSummary(msg);
        showToast(msg, 'success');
      } else {
        showToast(`DSR updated to ${dsrCloseStatus}.`, 'success');
      }
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to update DSR request.', 'error');
    }
  };

  const openDsrFanoutDrawer = async (dsr: any) => {
    setDsrFanoutTarget(dsr);
    setDsrFanoutLoading(true);
    setDsrSelectedSystemIds([]);
    try {
      const [res, sysList] = await Promise.all([
        apiRequest<{ dsr: any; actions: any[] }>(`/consent/dsr/${dsr.id}/actions`),
        apiRequest<any[]>('/consent/systems').catch(() => []),
      ]);
      if (res.dsr) setDsrFanoutTarget(res.dsr);
      setDsrFanoutActions(res.actions || []);
      setDsrAvailableSystems(Array.isArray(sysList) ? sysList : []);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load DSR fan-out actions.', 'error');
      setDsrFanoutActions(dsr.systemActions || []);
    } finally {
      setDsrFanoutLoading(false);
    }
  };

  const handleCloseDsrSystemAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!dsrFanoutTarget || !dsrActionAckTarget) return;
    try {
      await apiRequest(`/consent/dsr/${dsrFanoutTarget.id}/actions/${dsrActionAckTarget.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: dsrActionAckStatus,
          acknowledgementNote: dsrActionAckNote.trim(),
          ...(dsrActionEvidenceId.trim() ? { evidenceId: dsrActionEvidenceId.trim() } : {}),
        }),
      });
      showToast(`System action "${dsrActionAckTarget.systemName}" updated to ${dsrActionAckStatus}.`, 'success');
      setDsrActionAckTarget(null);
      setDsrActionAckNote('');
      setDsrActionEvidenceId('');
      await openDsrFanoutDrawer(dsrFanoutTarget);
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to update system action.', 'error');
    }
  };

  const downloadDsrTimeline = async (dsrId: string, fmt: 'csv' | 'pdf') => {
    try {
      const { accessToken } = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/consent/dsr/${dsrId}/timeline?format=${fmt}`, {
        headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
      });
      if (!res.ok) throw new Error(`Download failed (${res.status})`);
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `dsr-timeline-${dsrId.slice(0, 8)}.${fmt}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      showToast(`Downloaded DSR timeline (${fmt.toUpperCase()}).`, 'success');
    } catch (err: any) {
      showToast(err?.message || 'Timeline export failed.', 'error');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      const supportedLanguages = supportedLanguagesText
        .split(/[\n,;]+/)
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      const footerLinks = brandFooterLinksText
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => {
          const idx = line.indexOf('|');
          if (idx < 0) return { label: line, url: '' };
          return { label: line.slice(0, idx).trim(), url: line.slice(idx + 1).trim() };
        });
      const updated = await apiRequest<any>('/consent/settings', {
        method: 'PUT',
        body: JSON.stringify({
          dsrDefaultDueDays: Number(dsrDueDays),
          dsrDueDaysByType: dsrDueByType,
          dsrResponseTemplates,
          postErasureRetentionDays: Number(retentionDays),
          noticeApprovalRequired,
          defaultLinkTtlDays: Number(defaultLinkTtlDays),
          externalRefPiiMode,
          supportedLanguages,
          branding: {
            primaryColor: brandPrimaryColor.trim() || '#0f6e6a',
            logoDataUri: brandLogoDataUri.trim() || null,
            contactText: brandContactText.trim() || null,
            grievanceText: brandGrievanceText.trim() || null,
            footerLinks,
          },
        }),
      });
      if (updated?.branding?.contrastRatio !== undefined) {
        setBrandContrastRatio(updated.branding.contrastRatio);
      }
      showToast('Consent settings, branding, languages, and link policy saved.', 'success');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save settings.', 'error');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleUploadBrandingLogo = async (file: File) => {
    try {
      const fd = new FormData();
      fd.append('file', file);
      const tokens = getStoredTokens();
      const res = await fetch(`${API_BASE_URL}/consent/settings/logo`, {
        method: 'POST',
        headers: tokens?.accessToken ? { Authorization: `Bearer ${tokens.accessToken}` } : {},
        body: fd,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(err.message || `Logo upload failed (${res.status})`);
      }
      const data = await res.json();
      setBrandLogoDataUri(data?.branding?.logoDataUri || '');
      showToast('Branding logo uploaded through Evidence Service.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Logo upload failed.', 'error');
    }
  };

  const handleCreateApiKey = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const allowedOrigins = kOrigins
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      const registeredPurposes = kRegisteredPurposes
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const scopes = kScopes
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const res = await apiRequest<{ apiKey: any; plaintextKey: string }>('/consent/api-keys', {
        method: 'POST',
        body: JSON.stringify({
          name: kName,
          type: kType,
          allowedOrigins: kType === 'PUBLISHABLE' ? allowedOrigins : [],
          registeredPurposes,
          scopes,
          rateLimitPerMin: Number(kRateLimit) || 120,
        }),
      });
      setRevealedPlaintextKey(res.plaintextKey);
      setKeyModalOpen(false);
      showToast('API key created. Copy the secret now — it will not be shown again.', 'success');
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to create API key.', 'error');
    }
  };

  const handleRotateApiKey = async (id: string) => {
    try {
      const res = await apiRequest<{ apiKey: any; plaintextKey: string }>(`/consent/api-keys/${id}/rotate`, {
        method: 'POST',
      });
      setRevealedPlaintextKey(res.plaintextKey);
      showToast('API key rotated. Copy the new key now — old key is revoked.', 'success');
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to rotate API key.', 'error');
    }
  };

  const handleRevokeApiKey = async (id: string) => {
    try {
      await apiRequest(`/consent/api-keys/${id}/revoke`, { method: 'POST' });
      showToast('API key revoked.', 'success');
      await loadAll(subjectSearch);
    } catch (err: any) {
      showToast(err?.message || 'Failed to revoke API key.', 'error');
    }
  };

  const handleTriggerCheckpoint = async () => {
    try {
      await apiRequest('/consent/checkpoint', { method: 'POST' });
      showToast('Chain-head checkpoint written to Audit Log.', 'success');
    } catch (err: any) {
      showToast(err?.message || 'Checkpoint failed.', 'error');
    }
  };

  const openCreateIntegration = () => {
    setEditingIntegration(null);
    setIName('');
    setIType('WEBHOOK');
    setIEndpoint('');
    setIPurposes('');
    setIEvents(['consent.granted', 'consent.withdrawn', 'consent.expired', 'notice.updated']);
    setISlaHours(24);
    setIStatus('ACTIVE');
    setIAssigneeUserId('');
    setIAssigneeRole('ADMIN');
    setINotifyEmail(false);
    setIntegrationModalOpen(true);
  };

  const openEditIntegration = (item: any) => {
    setEditingIntegration(item);
    setIName(item.name);
    setIType(item.type);
    setIEndpoint(item.endpointUrl || '');
    setIPurposes((item.subscribedPurposes || []).join(', '));
    setIEvents(item.subscribedEvents || []);
    setISlaHours(item.slaHours || 24);
    setIStatus(item.status || 'ACTIVE');
    setIAssigneeUserId(item.assigneeUserId || '');
    setIAssigneeRole(item.assigneeRole || '');
    setINotifyEmail(Boolean(item.notifyEmail));
    setIntegrationModalOpen(true);
  };

  const handleSaveIntegration = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      const subscribedPurposes = iPurposes
        .split(',')
        .map((s) => s.trim().toUpperCase())
        .filter(Boolean);
      const body = {
        name: iName,
        type: iType,
        endpointUrl: iType === 'WEBHOOK' ? iEndpoint.trim() : undefined,
        assigneeUserId: iType === 'MANUAL' && iAssigneeUserId ? iAssigneeUserId : undefined,
        assigneeRole: iType === 'MANUAL' && iAssigneeRole ? iAssigneeRole : undefined,
        notifyEmail: iType === 'MANUAL' ? iNotifyEmail : false,
        subscribedPurposes,
        subscribedEvents: iEvents,
        slaHours: Number(iSlaHours) || 24,
        status: iStatus,
      };
      if (editingIntegration) {
        await apiRequest(`/consent/integrations/${editingIntegration.id}`, {
          method: 'PATCH',
          body: JSON.stringify(body),
        });
        showToast('Integration updated.', 'success');
      } else {
        const res = await apiRequest<{ integration: any; plaintextSecret: string }>(
          '/consent/integrations',
          { method: 'POST', body: JSON.stringify(body) },
        );
        setRevealedWebhookSecret(res.plaintextSecret);
        showToast('Integration registered. Copy signing secret now — shown once.', 'success');
      }
      setIntegrationModalOpen(false);
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to save integration.', 'error');
    }
  };

  const handleRotateIntegrationSecret = async (id: string) => {
    try {
      const res = await apiRequest<{ integration: any; plaintextSecret: string }>(
        `/consent/integrations/${id}/rotate-secret`,
        { method: 'POST' },
      );
      setRevealedWebhookSecret(res.plaintextSecret);
      showToast('Signing secret rotated. Save the new secret now.', 'success');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to rotate secret.', 'error');
    }
  };

  const handleTestSendIntegration = async (id: string) => {
    try {
      const res = await apiRequest<{ ok: boolean; statusCode: number | null; latencyMs: number; error?: string }>(
        `/consent/integrations/${id}/test`,
        { method: 'POST' },
      );
      if (res.ok) {
        showToast(`Test webhook succeeded (HTTP ${res.statusCode} in ${res.latencyMs}ms).`, 'success');
      } else {
        showToast(`Test webhook failed: ${res.error || `HTTP ${res.statusCode}`}`, 'error');
      }
    } catch (err: any) {
      showToast(err?.message || 'Test-send failed.', 'error');
    }
  };

  const handleDeleteIntegration = async (id: string) => {
    try {
      await apiRequest(`/consent/integrations/${id}`, { method: 'DELETE' });
      showToast('Integration removed.', 'success');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to delete integration.', 'error');
    }
  };

  const openDeliveryDetail = async (id: string) => {
    try {
      const detail = await apiRequest<any>(`/consent/deliveries/${id}`);
      setSelectedDelivery(detail);
    } catch (err: any) {
      showToast(err?.message || 'Failed to load delivery detail.', 'error');
    }
  };

  const handleReplayDelivery = async (id: string) => {
    try {
      const updated = await apiRequest<any>(`/consent/deliveries/${id}/replay`, { method: 'POST' });
      setSelectedDelivery(updated);
      showToast(`Delivery replay triggered (status: ${updated.status}).`, 'success');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Replay failed.', 'error');
    }
  };

  const handleRecordManualAction = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualActionTarget) return;
    try {
      await apiRequest(`/consent/deliveries/${manualActionTarget.id}/action`, {
        method: 'POST',
        body: JSON.stringify({
          status: manualActionStatus,
          reason: manualActionNote.trim() || undefined,
          appliedAt: manualActionDate ? new Date(manualActionDate).toISOString() : undefined,
        }),
      });
      showToast(`Recorded manual action: ${manualActionStatus}.`, 'success');
      setManualActionTarget(null);
      setManualActionNote('');
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Failed to record manual action.', 'error');
    }
  };

  const handleDispatchNow = async () => {
    try {
      const res = await apiRequest<any>('/consent/integrations/dispatch', { method: 'POST' });
      showToast(
        `Dispatch cycle: ${res.delivered} delivered, ${res.failed} retrying, ${res.deadLettered} dead-lettered.`,
        'success',
      );
      await loadAll(subjectSearch, deliveryFilter);
    } catch (err: any) {
      showToast(err?.message || 'Dispatch failed.', 'error');
    }
  };

  const openCreatePurpose = () => {
    setEditingPurpose(null);
    setPCode('');
    setPName('');
    setPDesc('');
    setPBasis('CONSENT');
    setPCategories('identity, contact');
    setPRetention(365);
    setPValidity('');
    setPRequired(false);
    setPWithdrawalAction('STOP_PROCESSING');
    setPExceptionNote('');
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
    setPValidity(p.consentValidityDays != null ? String(p.consentValidityDays) : '');
    setPRequired(p.required);
    setPWithdrawalAction(p.withdrawalAction || 'STOP_PROCESSING');
    setPExceptionNote(p.exceptionNote || '');
    setPurposeModalOpen(true);
  };

  const openCreateNotice = () => {
    setEditingNotice(null);
    setNTitle('');
    setNLang('en');
    setNText('');
    setNStatus('DRAFT');
    setNMaterialChange(false);
    setNGraceDays(0);
    setNPurposeIds(purposes.map((p) => p.id));
    setNoticeModalOpen(true);
  };

  return (
    <div className="space-y-6">
      {consentLicenseState?.state === 'IN_GRACE' && (
        <div
          data-testid="consent-grace-banner"
          className="p-4 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start gap-2.5"
        >
          <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Consent License Grace Period Active</span>{' '}
            (ends {consentLicenseState.graceEndsAt ? new Date(consentLicenseState.graceEndsAt).toLocaleDateString() : 'soon'}).{' '}
            Runtime capture, withdrawal, check, ack, and changes continue operating; admin mutations and API key creation/rotation are disabled (403).
          </div>
        </div>
      )}
      {consentLicenseState?.state === 'GRACE_EXPIRED' && (
        <div
          data-testid="consent-grace-banner"
          className="p-4 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start gap-2.5"
        >
          <ShieldAlert className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Consent License Grace Period Expired (Read-Only Archive).</span>{' '}
            Runtime check and capture return 503 SERVICE_UNAVAILABLE, and admin writes or new API keys return 403. ADMIN and EXTERNAL_AUDITOR retain read-only and export access to consent records, DSR requests, and the audit log.
          </div>
        </div>
      )}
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
            <div className="flex flex-wrap items-center gap-2">
              <select
                aria-label="Template pack"
                value={selectedPackCode}
                onChange={(e) => setSelectedPackCode(e.target.value)}
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                {(templatePacks.length > 0
                  ? templatePacks
                  : [
                      { code: 'healthcare', name: 'Healthcare Pack' },
                      { code: 'finance', name: 'Finance Pack' },
                      { code: 'generic', name: 'Generic Pack' },
                    ]
                ).map((pk) => (
                  <option key={pk.code} value={pk.code}>
                    {pk.name || pk.code}
                  </option>
                ))}
              </select>
              <button
                type="button"
                disabled={applyingPack}
                onClick={handleApplyTemplatePack}
                className="omni-btn-secondary text-xs px-3 py-2"
              >
                {applyingPack ? 'Applying...' : 'Apply Template Pack (DRAFT)'}
              </button>
              <button className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5" onClick={openCreatePurpose}>
                <Plus size={14} /> New Purpose
              </button>
            </div>
          )}
          {canManage && tab === 'notices' && (
            <button className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5" onClick={openCreateNotice}>
              <Plus size={14} /> New Notice
            </button>
          )}
          {canManage && tab === 'records' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                className="omni-btn-secondary text-xs px-3 py-2 text-rose-700"
                onClick={() => {
                  setVSubjectRef(subjects[0]?.externalRef || '');
                  setVPurposeCode(purposes[0]?.code || '');
                  setVSeverity('HIGH');
                  setVDesc('');
                  setViolationModalOpen(true);
                }}
              >
                Report Processing Without Consent
              </button>
              <button
                className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
                onClick={() => {
                  setESubjectRef('');
                  setEPurposeId(purposes[0]?.id || '');
                  setEAction('GRANT');
                  setEChannel('WEB');
                  setEIsMinor(false);
                  setEGuardianRef('');
                  setEventModalOpen(true);
                }}
              >
                <Plus size={14} /> Record Event
              </button>
            </div>
          )}
          {canManage && tab === 'dsr' && (
            <button
              type="button"
              className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
              onClick={() => {
                setDsrSubjectRef(subjects[0]?.externalRef || '');
                setDsrTypeInput('ACCESS');
                setDsrDetailsInput('');
                setDsrModalOpen(true);
              }}
            >
              <Plus size={14} /> New DSR Request
            </button>
          )}
          {isAdmin && tab === 'integrations' && (
            <button
              className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
              onClick={openCreateIntegration}
            >
              <Plus size={14} /> New Integration
            </button>
          )}
          {canManage && tab === 'deliveries' && (
            <button
              className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1.5"
              onClick={handleDispatchNow}
            >
              <Send size={14} /> Dispatch Pending
            </button>
          )}
        </div>
      </div>

      {/* Plain-English Guided Story Strip */}
      <div className="px-4 py-2.5 rounded-xl bg-teal-50/70 border border-teal-200/80 flex flex-wrap items-center justify-between gap-2 text-xs text-teal-950">
        <div className="flex flex-wrap items-center gap-1.5 font-medium">
          <span className="font-bold text-teal-800">Flow:</span>
          <button type="button" onClick={() => setTab('purposes')} className="hover:underline">1. Purposes &amp; Notices</button>
          <span className="text-teal-500">→</span>
          <button type="button" onClick={() => setTab('records')} className="hover:underline">2. Consent Ledger</button>
          <span className="text-teal-500">→</span>
          <button type="button" onClick={() => setTab('dsr')} className="hover:underline">3. Requests (DSR)</button>
          {user?.role !== Role.EXTERNAL_AUDITOR && (
            <>
              <span className="text-teal-500">→</span>
              <button type="button" onClick={() => setTab('exports')} className="hover:underline">4. Reports</button>
            </>
          )}
        </div>
        {onNavigateToView && hasCapability('DATA_GOVERNANCE') && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigateToView('data-inventory', { tab: 'subject-map' })}
              className="px-2.5 py-1 rounded-lg bg-white border border-teal-200 text-teal-800 font-semibold hover:bg-teal-100/60 transition"
            >
              Where Is Data? →
            </button>
          </div>
        )}
      </div>

      {/* Grouped Top-Level Tabs (5 plain-English stages instead of 9 flat tabs) */}
      {(() => {
        const totalDeliveries =
          (deliveryCounts?.pending ?? 0) +
          (deliveryCounts?.pendingAction ?? 0) +
          (deliveryCounts?.delivered ?? 0) +
          (deliveryCounts?.acknowledged ?? 0) +
          (deliveryCounts?.failed ?? 0);
        const canSeeExports = user?.role !== Role.EXTERNAL_AUDITOR;
        const canSeeSetup = user?.role !== Role.EXTERNAL_AUDITOR;

        const groups: Array<{
          key: string;
          label: string;
          icon: any;
          defaultTab: ConsentTab;
          subTabs: Array<{ key: ConsentTab; label: string }>;
          subtle?: boolean;
        }> = [
          {
            key: 'purposes-notices',
            label: `Purposes & Notices (${purposes.length + notices.length})`,
            icon: ShieldCheck,
            defaultTab: 'purposes',
            subTabs: [
              { key: 'purposes', label: `Purposes (${purposes.length})` },
              { key: 'notices', label: `Notices (${notices.length})` },
            ],
          },
          {
            key: 'ledger',
            label: `Consent Ledger (${subjects.length})`,
            icon: History,
            defaultTab: 'records',
            subTabs: [
              { key: 'records', label: `Subject Ledger (${subjects.length})` },
              { key: 'standalone', label: 'Offline / Walk-In' },
            ],
          },
          {
            key: 'dsr',
            label: `Requests (DSR) (${dsrList.length})`,
            icon: ShieldAlert,
            defaultTab: 'dsr',
            subTabs: [{ key: 'dsr', label: `DSR Queue (${dsrList.length})` }],
          },
          ...(canSeeExports
            ? [
                {
                  key: 'exports',
                  label: 'Reports & Exports',
                  icon: Download,
                  defaultTab: 'exports' as ConsentTab,
                  subTabs: [{ key: 'exports' as ConsentTab, label: 'Reports & Exports' }],
                },
              ]
            : []),
          ...(canSeeSetup
            ? [
                {
                  key: 'setup',
                  label: 'Setup & API',
                  icon: Settings,
                  defaultTab: 'settings' as ConsentTab,
                  subtle: true,
                  subTabs: [
                    { key: 'settings' as ConsentTab, label: 'API Keys & Templates' },
                    { key: 'integrations' as ConsentTab, label: `Integrations (${integrations.length})` },
                    { key: 'deliveries' as ConsentTab, label: `Outbound Sync Status (${totalDeliveries})` },
                  ],
                },
              ]
            : []),
        ];

        const activeGroup = groups.find((g) => g.subTabs.some((s) => s.key === tab)) || groups[0];

        return (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1 border-b border-slate-200">
              <div className="flex flex-wrap items-center gap-1">
                {groups.map((g) => {
                  const Icon = g.icon;
                  const active = activeGroup.key === g.key;
                  const singleTestId = g.subTabs.length === 1 ? `consent-tab-${g.subTabs[0].key}` : `consent-group-${g.key}`;
                  return (
                    <button
                      key={g.key}
                      type="button"
                      data-testid={singleTestId}
                      onClick={() => setTab(g.defaultTab)}
                      className={`px-4 py-2.5 text-xs font-semibold flex items-center gap-1.5 border-b-2 transition-colors ${
                        active
                          ? 'border-teal-700 text-teal-800 bg-teal-50/40'
                          : g.subtle
                          ? 'border-transparent text-slate-500 hover:text-slate-800'
                          : 'border-transparent text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon size={14} />
                      {g.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {activeGroup.subTabs.length > 1 && (
              <div className="flex flex-wrap items-center gap-2 pt-0.5">
                {activeGroup.key === 'setup' && (
                  <span className="text-[11px] font-medium text-slate-500 mr-1">
                    For IT / Administrators:
                  </span>
                )}
                {activeGroup.subTabs.map((s) => (
                  <button
                    key={s.key}
                    type="button"
                    data-testid={`consent-tab-${s.key}`}
                    onClick={() => setTab(s.key)}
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
        );
      })()}

      {error && <InlineErrorState message={error} onRetry={() => loadAll(subjectSearch)} />}
      {loading && <SkeletonTable rows={5} cols={5} />}

      {/* TAB 1: PURPOSES */}
      {!loading && !error && tab === 'purposes' && (
        <div className="space-y-4">
          {purposes.length === 0 ? (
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
                    <th className="py-3 px-4">Withdrawal Action</th>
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
                          {(p.dataCategories || []).length > 0 && (
                            <div className="text-[10px] text-slate-500 mt-0.5">Categories: {(p.dataCategories || []).join(', ')}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700">
                          {p.legalBasis} {p.required ? <span className="ml-1 text-[10px] font-semibold text-amber-700">(Required)</span> : null}
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge
                            label={p.withdrawalAction || 'STOP_PROCESSING'}
                            variant={p.withdrawalAction && p.withdrawalAction !== 'STOP_PROCESSING' ? 'amber' : 'slate'}
                          />
                          {p.exceptionNote && (
                            <div className="text-[11px] text-slate-600 mt-1 max-w-xs">{p.exceptionNote}</div>
                          )}
                        </td>
                        <td className="py-3 px-4 text-slate-700">{p.retentionDays} days</td>
                        <td className="py-3 px-4"><StatusBadge label={p.status} variant={statusVariant(p.status)} /></td>
                        {canManage && (
                          <td className="py-3 px-4 text-right space-x-2">
                            {p.status === 'DRAFT' && (
                              <button
                                type="button"
                                className="text-xs font-semibold text-teal-700 hover:text-teal-900 underline"
                                onClick={async () => {
                                  await apiRequest(`/consent/purposes/${p.id}`, {
                                    method: 'PATCH',
                                    body: JSON.stringify({ status: 'ACTIVE' }),
                                  });
                                  showToast(`Purpose ${p.code} activated.`, 'success');
                                  await loadAll(subjectSearch);
                                }}
                              >
                                Activate
                              </button>
                            )}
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
          )}

          {/* Purpose Deviation Alerts (no personal data) */}
          <div
            data-testid="purpose-deviations-panel"
            className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs"
          >
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <ShieldAlert size={15} className="text-amber-700" />
                  Purpose Deviation Alerts ({deviations.length})
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Records when an API key (source system) calls check/capture with an unknown or unregistered purposeCode. Contains zero personal data.
                </p>
              </div>
            </div>
            {deviations.length === 0 ? (
              <div className="p-4 text-xs text-slate-500">
                No purpose deviations recorded.
              </div>
            ) : (
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-2.5 px-4">System (Key Label)</th>
                    <th className="py-2.5 px-4">Purpose Code</th>
                    <th className="py-2.5 px-4">Reason</th>
                    <th className="py-2.5 px-4">Count</th>
                    <th className="py-2.5 px-4">First Seen</th>
                    <th className="py-2.5 px-4">Last Seen</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {deviations.map((dev) => (
                    <tr key={dev.id} className="hover:bg-slate-50/70">
                      <td className="py-2.5 px-4 font-semibold text-slate-900">{dev.systemName}</td>
                      <td className="py-2.5 px-4 font-mono text-rose-800 font-bold">{dev.purposeCode}</td>
                      <td className="py-2.5 px-4">
                        <StatusBadge label={dev.reason} variant="amber" />
                      </td>
                      <td className="py-2.5 px-4 font-mono font-bold">{dev.count}</td>
                      <td className="py-2.5 px-4 text-slate-600">{new Date(dev.firstSeenAt).toLocaleString()}</td>
                      <td className="py-2.5 px-4 text-slate-600">{new Date(dev.lastSeenAt).toLocaleString()}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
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
                      <td className="py-3 px-4"><StatusBadge label={n.status} variant={statusVariant(n.status)} />{n.approvalStatus && <span className="ml-1.5 px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 text-slate-700">{n.approvalStatus}</span>}</td>
                      {canManage && (
                        <td className="py-3 px-4 text-right space-x-2">
                          {n.status === 'DRAFT' && noticeApprovalRequired && n.approvalStatus !== 'PENDING' && n.approvalStatus !== 'APPROVED' && (
                            <button
                              type="button"
                              className="text-xs font-semibold text-amber-700 hover:text-amber-900 underline"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/consent/notices/${n.id}/request-approval`, { method: 'POST' });
                                  showToast('Approval request submitted to Approval Center.', 'success');
                                  await loadAll(subjectSearch, deliveryFilter, true);
                                } catch (err: any) {
                                  showToast(err?.message || 'Approval request failed.', 'error');
                                }
                              }}
                            >
                              Request Approval
                            </button>
                          )}
                          {n.status === 'DRAFT' && n.approvalStatus === 'PENDING' && (
                            <>
                              <button
                                type="button"
                                className="text-xs font-semibold text-emerald-700 underline"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/consent/notices/${n.id}/decision`, {
                                      method: 'POST',
                                      body: JSON.stringify({ action: 'APPROVE' }),
                                    });
                                    showToast('Notice approved.', 'success');
                                    await loadAll(subjectSearch, deliveryFilter, true);
                                  } catch (err: any) {
                                    showToast(err?.message || 'Approval failed.', 'error');
                                  }
                                }}
                              >
                                Approve
                              </button>
                              <button
                                type="button"
                                className="text-xs font-semibold text-rose-700 underline"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/consent/notices/${n.id}/decision`, {
                                      method: 'POST',
                                      body: JSON.stringify({ action: 'REJECT' }),
                                    });
                                    showToast('Notice rejected.', 'success');
                                    await loadAll(subjectSearch, deliveryFilter, true);
                                  } catch (err: any) {
                                    showToast(err?.message || 'Reject failed.', 'error');
                                  }
                                }}
                              >
                                Reject
                              </button>
                            </>
                          )}
                          {n.status === 'DRAFT' && (
                            <button
                              type="button"
                              className="text-xs font-semibold text-teal-700 hover:text-teal-900 underline"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/consent/notices/${n.id}/publish`, {
                                    method: 'POST',
                                    body: JSON.stringify({
                                      materialChange: Boolean(n.materialChange),
                                      reconsentGraceDays: n.reconsentGraceDays || 0,
                                    }),
                                  });
                                  showToast('Notice published.', 'success');
                                  await loadAll(subjectSearch, deliveryFilter, true);
                                } catch (err: any) {
                                  showToast(err?.message || 'Publish failed.', 'error');
                                }
                              }}
                            >
                              Publish
                            </button>
                          )}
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
                      <td className="py-3 px-4 font-mono font-semibold text-slate-900">
                        <div>{s.externalRef}</div>
                        <div className="flex flex-wrap gap-1 mt-1">
                          {(s.isMinor || s.guardianSubjectId) && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-sans font-semibold">
                              Minor · Guardian Managed
                            </span>
                          )}
                          {s.erasedAt && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-700 text-[10px] font-sans font-semibold">
                              Pseudonymised ({new Date(s.erasedAt).toLocaleDateString()})
                            </span>
                          )}
                        </div>
                      </td>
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
                          type="button"
                          data-testid={`where-is-data-btn-${s.externalRef}`}
                          className="omni-btn-secondary text-[11px] px-2.5 py-1"
                          onClick={() =>
                            onNavigateToView?.('data-inventory', {
                              initialTab: 'subject-map',
                              subjectRef: s.externalRef,
                            })
                          }
                        >
                          Where Is Data?
                        </button>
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

      {/* TAB 4: INTEGRATIONS */}
      {!loading && !error && tab === 'integrations' && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Configure downstream systems subscribed to minimal consent events (no PII) with SSRF-protected HTTPS delivery, signing secrets, and acknowledgement SLAs.
          </p>

          {revealedWebhookSecret && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-amber-900">
                  Save This Webhook Signing Secret Now — Shown Once Only
                </div>
                <button
                  type="button"
                  className="text-amber-800 hover:text-amber-950 text-xs font-semibold"
                  onClick={() => setRevealedWebhookSecret(null)}
                >
                  Dismiss
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 bg-white px-3 py-2 rounded border border-amber-200 text-xs font-mono text-slate-900 break-all">
                  {revealedWebhookSecret}
                </code>
                <button
                  type="button"
                  className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1"
                  onClick={() => {
                    navigator.clipboard?.writeText(revealedWebhookSecret);
                    showToast('Copied signing secret to clipboard.', 'success');
                  }}
                >
                  <Copy size={13} /> Copy
                </button>
              </div>
            </div>
          )}

          {integrations.length === 0 ? (
            <EmptyState
              icon={Webhook}
              title="No downstream integrations registered"
              description="Next step: register a WEBHOOK endpoint or PULL consumer so downstream systems receive signed consent updates and acknowledge withdrawals within SLA."
              actionLabel={isAdmin ? 'Register First Integration' : undefined}
              onAction={isAdmin ? openCreateIntegration : undefined}
            />
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">System</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Endpoint / Secret Prefix</th>
                    <th className="py-3 px-4">Subscriptions</th>
                    <th className="py-3 px-4">SLA</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {integrations.map((item) => (
                    <tr key={item.id} className="hover:bg-slate-50/70">
                      <td className="py-3 px-4 font-semibold text-slate-900">{item.name}</td>
                      <td className="py-3 px-4 font-mono text-slate-700">{item.type}</td>
                      <td className="py-3 px-4">
                        <div className="font-mono text-[11px] text-slate-700 truncate max-w-[260px]">
                          {item.type === 'MANUAL'
                            ? `Manual action (${item.assigneeUserId ? `user ${item.assigneeUserId.slice(0, 8)}` : `role ${item.assigneeRole || 'ADMIN'}`})`
                            : item.endpointUrl || 'Pull API (/v1/consent/changes)'}
                        </div>
                        {item.type !== 'MANUAL' && (
                          <div className="font-mono text-[10px] text-slate-400">
                            secret: {item.signingSecretPrefix}...
                          </div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <div>Purposes: {item.subscribedPurposes?.length ? item.subscribedPurposes.join(', ') : 'All (*)'}</div>
                        <div className="text-[11px] text-slate-400">{(item.subscribedEvents || []).join(', ')}</div>
                      </td>
                      <td className="py-3 px-4 text-slate-700">{item.slaHours}h</td>
                      <td className="py-3 px-4">
                        <StatusBadge
                          label={item.status}
                          variant={item.status === 'ACTIVE' ? 'teal' : item.status === 'PAUSED' ? 'amber' : 'slate'}
                        />
                      </td>
                      <td className="py-3 px-4 text-right space-x-1.5">
                        {canManage && item.type === 'WEBHOOK' && (
                          <button
                            className="omni-btn-secondary text-[11px] px-2 py-1"
                            onClick={() => handleTestSendIntegration(item.id)}
                          >
                            Test Send
                          </button>
                        )}
                        {isAdmin && (
                          <>
                            <button
                              className="omni-btn-secondary text-[11px] px-2 py-1"
                              onClick={() => openEditIntegration(item)}
                            >
                              Edit
                            </button>
                            <button
                              className="omni-btn-secondary text-[11px] px-2 py-1"
                              onClick={() => handleRotateIntegrationSecret(item.id)}
                            >
                              Rotate
                            </button>
                            <button
                              className="text-rose-700 hover:text-rose-900 p-1"
                              title="Delete integration"
                              onClick={() => handleDeleteIntegration(item.id)}
                            >
                              <Trash2 size={14} />
                            </button>
                          </>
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

      {/* TAB 5: DELIVERIES */}
      {!loading && !error && tab === 'deliveries' && (
        <div className="space-y-4">
          <p className="text-xs text-slate-600">
            Track per-subject ordered webhook deliveries, 2xx receipts, client acknowledgements (<code>APPLIED</code> / <code>NOT_APPLICABLE</code> / <code>FAILED</code>), SLA breaches, and manual replays.
          </p>

          {/* Counts Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            {[
              { label: 'My Actions', value: deliveryCounts?.myActions ?? 0, filterKey: 'my_actions' },
              { label: 'Pending', value: deliveryCounts?.pending ?? 0, filterKey: 'pending' },
              { label: 'Delivered (Unacked)', value: deliveryCounts?.delivered ?? 0, filterKey: 'delivered' },
              { label: 'Acknowledged', value: deliveryCounts?.acknowledged ?? 0, filterKey: 'acknowledged' },
              { label: 'Failed / Dead-Lettered', value: deliveryCounts?.failed ?? 0, filterKey: 'failed' },
              { label: 'Overdue SLA', value: deliveryCounts?.overdue ?? 0, filterKey: 'overdue' },
            ].map((card) => (
              <button
                key={card.filterKey}
                type="button"
                onClick={() => {
                  const next = deliveryFilter === card.filterKey ? 'all' : card.filterKey;
                  setDeliveryFilter(next);
                  loadAll(subjectSearch, next);
                }}
                className={`text-left p-3.5 rounded-xl border transition-colors ${
                  deliveryFilter === card.filterKey
                    ? 'bg-teal-50 border-teal-600'
                    : 'bg-white border-slate-200 hover:bg-slate-50'
                }`}
              >
                <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  {card.label}
                </div>
                <div className="text-xl font-bold text-slate-900 mt-1">{card.value}</div>
              </button>
            ))}
          </div>

          {/* Filter Chips */}
          <div className="flex flex-wrap items-center gap-2">
            {[
              { key: 'all', label: 'All' },
              { key: 'my_actions', label: 'My Actions' },
              { key: 'pending_action', label: 'Pending Action' },
              { key: 'pending', label: 'Pending' },
              { key: 'delivered', label: 'Delivered' },
              { key: 'acknowledged', label: 'Acknowledged' },
              { key: 'failed', label: 'Failed' },
              { key: 'overdue', label: 'Overdue' },
            ].map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => {
                  setDeliveryFilter(f.key);
                  loadAll(subjectSearch, f.key);
                }}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  deliveryFilter === f.key
                    ? 'bg-teal-700 text-white border-teal-700'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {deliveries.length === 0 ? (
            <EmptyState
              icon={Activity}
              title="No consent deliveries match this filter"
              description="Next step: record or withdraw a consent event with an active integration subscribed to that purpose, or clear the status filter."
              actionLabel={deliveryFilter !== 'all' ? 'Show All Deliveries' : undefined}
              onAction={
                deliveryFilter !== 'all'
                  ? () => {
                      setDeliveryFilter('all');
                      loadAll(subjectSearch, 'all');
                    }
                  : undefined
              }
            />
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Event / Seq</th>
                    <th className="py-3 px-4">Integration</th>
                    <th className="py-3 px-4">Subject / Purpose</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Attempts / HTTP</th>
                    <th className="py-3 px-4">SLA</th>
                    <th className="py-3 px-4 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {deliveries.map((d) => {
                    const isOverdue =
                      d.slaDueAt && new Date(d.slaDueAt).getTime() < Date.now() && d.status !== 'ACKNOWLEDGED';
                    return (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-slate-900">{d.eventType}</div>
                          <div className="font-mono text-[10px] text-slate-500">
                            seq {d.subjectSeq ?? '-'} · {d.outboxEventId.slice(0, 8)}
                          </div>
                        </td>
                        <td className="py-3 px-4 font-medium text-slate-800">{d.integration?.name}</td>
                        <td className="py-3 px-4">
                          <div className="font-mono text-slate-800">{d.outboxEvent?.subjectRef || 'NOTICE'}</div>
                          <div className="text-[11px] text-slate-500">
                            {d.outboxEvent?.purposeCode || '-'}
                            {d.outboxEvent?.payload?.requiredAction && (
                              <span className="ml-1.5 font-mono text-[10px] font-semibold text-amber-800 bg-amber-50 border border-amber-200 px-1.5 py-0.5 rounded">
                                {d.outboxEvent.payload.requiredAction}
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="py-3 px-4">
                          <StatusBadge
                            label={d.status}
                            variant={
                              d.status === 'ACKNOWLEDGED'
                                ? 'teal'
                                : d.status === 'DELIVERED'
                                  ? 'slate'
                                  : d.status === 'PENDING' || d.status === 'PENDING_ACTION'
                                    ? 'amber'
                                    : 'rose'
                            }
                          />
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-700">
                          {d.attempts}/{d.maxAttempts} · {d.lastStatusCode || '-'}
                        </td>
                        <td className="py-3 px-4">
                          {d.slaDueAt ? (
                            <span className={isOverdue ? 'text-rose-700 font-semibold' : 'text-slate-600'}>
                              {isOverdue ? 'OVERDUE' : 'Within SLA'}
                            </span>
                          ) : (
                            <span className="text-slate-400">N/A</span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            className="omni-btn-secondary text-[11px] px-2.5 py-1"
                            onClick={() => openDeliveryDetail(d.id)}
                          >
                            Details
                          </button>
                          {canManage && d.integration?.type === 'MANUAL' && d.status !== 'ACKNOWLEDGED' && (
                            <button
                              className="omni-btn-primary text-[11px] px-2.5 py-1"
                              onClick={() => {
                                setManualActionTarget(d);
                                setManualActionStatus('APPLIED');
                                setManualActionNote('');
                                setManualActionDate(new Date().toISOString().slice(0, 16));
                              }}
                            >
                              Act
                            </button>
                          )}
                          {canManage && d.integration?.type !== 'MANUAL' && (
                            <button
                              className="omni-btn-secondary text-[11px] px-2.5 py-1"
                              onClick={() => handleReplayDelivery(d.id)}
                            >
                              Replay
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB: STANDALONE OPERATIONS (PHASE B) */}
      {!loading && !error && tab === 'standalone' && (
        <StandaloneOperationsPanel
          isAdmin={isAdmin}
          canManage={canManage}
          purposes={purposes}
          notices={notices}
          subjects={subjects}
          onDataChanged={() => loadAll(subjectSearch, deliveryFilter, true)}
        />
      )}

      {/* TAB: EXPORTS (PHASE B7) */}
      {!loading && !error && tab === 'exports' && (
        <ConsentExportsPanel canManage={canManage} purposes={purposes} />
      )}

      {/* TAB 6: DSR QUEUE */}
      {!loading && !error && tab === 'dsr' && (
        <div className="space-y-4">
          {lastErasureSummary && (
            <div
              data-testid="erasure-completion-summary"
              className="p-3.5 rounded-xl bg-teal-50 border border-teal-200 text-xs text-teal-900"
            >
              {lastErasureSummary}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-xs text-slate-600">
              Track Data Principal rights &amp; grievances. Completing an ERASURE request pseudonymises subject identifiers and stamps erasedAt while keeping the tamper-evident ledger; it does NOT automatically delete records from downstream client systems.
            </p>
            <div className="flex items-center gap-2">
              <select
                aria-label="Filter DSR by type"
                value={dsrTypeFilter}
                onChange={(e) => setDsrTypeFilter(e.target.value)}
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ALL">All Types</option>
                <option value="ACCESS">ACCESS</option>
                <option value="CORRECTION">CORRECTION</option>
                <option value="ERASURE">ERASURE</option>
                <option value="WITHDRAWAL">WITHDRAWAL</option>
                <option value="GRIEVANCE">GRIEVANCE</option>
                <option value="NOMINATION">NOMINATION</option>
              </select>
              <select
                aria-label="Filter DSR by status"
                value={dsrStatusFilter}
                onChange={(e) => setDsrStatusFilter(e.target.value)}
                className="border border-slate-300 rounded-lg px-2.5 py-1.5 text-xs bg-white"
              >
                <option value="ALL">All Statuses</option>
                <option value="RECEIVED">RECEIVED</option>
                <option value="VERIFYING">VERIFYING</option>
                <option value="IN_PROGRESS">IN_PROGRESS</option>
                <option value="RESPONDED">RESPONDED</option>
                <option value="CLOSED">CLOSED</option>
                <option value="OPEN">OPEN</option>
                <option value="COMPLETED">COMPLETED</option>
                <option value="REJECTED">REJECTED</option>
              </select>
            </div>
          </div>

          {dsrList.filter(
            (d) =>
              (dsrTypeFilter === 'ALL' || d.type === dsrTypeFilter) &&
              (dsrStatusFilter === 'ALL' || d.status === dsrStatusFilter),
          ).length === 0 ? (
            <EmptyState
              icon={ShieldAlert}
              title="No matching DSR requests"
              description="Next step: rights requests submitted from the Preference Centre or created by operators appear here with automatic Compliance Board tracking."
              actionLabel={canManage ? 'Create DSR Request' : undefined}
              onAction={canManage ? () => setDsrModalOpen(true) : undefined}
            />
          ) : (
            <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Subject Ref</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Status</th>
                    <th className="py-3 px-4">Due Date</th>
                    <th className="py-3 px-4">Resolution Note</th>
                    {isAdmin && <th className="py-3 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {dsrList
                    .filter(
                      (d) =>
                        (dsrTypeFilter === 'ALL' || d.type === dsrTypeFilter) &&
                        (dsrStatusFilter === 'ALL' || d.status === dsrStatusFilter),
                    )
                    .map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="py-3 px-4">
                          <div className="font-mono font-semibold text-slate-900">{d.subjectRef}</div>
                          {d.details && <div className="text-[11px] text-slate-500 mt-0.5">{d.details}</div>}
                          {d.verificationMethod && (
                            <div className="text-[10px] font-semibold text-teal-800 mt-0.5">
                              Verified: {d.verificationMethod}
                            </div>
                          )}
                          {Array.isArray(d.linkedEventIds) && d.linkedEventIds.length > 0 && (
                            <div className="text-[10px] font-mono text-slate-500 mt-0.5">
                              Linked events: {d.linkedEventIds.length}
                            </div>
                          )}
                        </td>
                        <td className="py-3 px-4 font-mono">{d.type}</td>
                        <td className="py-3 px-4">
                          <StatusBadge
                            label={d.status}
                            variant={
                              d.status === 'COMPLETED' || d.status === 'CLOSED'
                                ? 'teal'
                                : d.status === 'REJECTED'
                                  ? 'rose'
                                  : d.status === 'IN_PROGRESS' || d.status === 'VERIFYING' || d.status === 'RESPONDED'
                                    ? 'slate'
                                    : 'amber'
                            }
                          />
                        </td>
                        <td className="py-3 px-4 text-slate-600">{new Date(d.dueAt).toLocaleDateString()}</td>
                        <td className="py-3 px-4 text-slate-600">{d.resolutionNote || '—'}</td>
                        {canManage && (
                          <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                            <button
                              type="button"
                              data-testid={`dsr-fanout-btn-${d.id}`}
                              className="omni-btn-secondary text-[11px] px-2 py-1"
                              onClick={() => openDsrFanoutDrawer(d)}
                            >
                              Fan-Out ({Array.isArray(d.systemActions) ? d.systemActions.length : 0}) &amp; Timeline
                            </button>
                            {d.type === 'ACCESS' && (
                              <button
                                type="button"
                                className="omni-btn-secondary text-[11px] px-2 py-1"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/consent/dsr/${d.id}/access-export`, {
                                      method: 'POST',
                                      body: JSON.stringify({ format: 'CSV' }),
                                    });
                                    showToast('Access summary CSV export created in Exports tab.', 'success');
                                  } catch (err: any) {
                                    showToast(err?.message || 'Access export failed.', 'error');
                                  }
                                }}
                              >
                                Export Summary
                              </button>
                            )}
                            {d.status !== 'CLOSED' && d.status !== 'COMPLETED' && d.status !== 'REJECTED' && (
                              <button
                                type="button"
                                className="omni-btn-secondary text-[11px] px-2.5 py-1"
                                onClick={() => {
                                  setDsrCloseTarget(d);
                                  setDsrCloseStatus('CLOSED');
                                  setDsrVerifyMethod(d.verificationMethod || '');
                                  setDsrCloseNote('');
                                }}
                              >
                                Update / Close
                              </button>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 7: SETTINGS */}
      {!loading && !error && tab === 'settings' && (
        <div className="space-y-5">
          {revealedPlaintextKey && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-300 space-y-2">
              <div className="flex items-center justify-between">
                <div className="text-xs font-bold text-amber-900">
                  Save This API Key Now — Shown Once Only
                </div>
                <button
                  type="button"
                  className="text-amber-800 hover:text-amber-950 text-xs font-semibold"
                  onClick={() => setRevealedPlaintextKey(null)}
                >
                  Dismiss
                </button>
              </div>
              <div className="flex items-center gap-2">
                <code className="flex-1 bg-white px-3 py-2 rounded border border-amber-200 text-xs font-mono text-slate-900 break-all">
                  {revealedPlaintextKey}
                </code>
                <button
                  type="button"
                  className="omni-btn-secondary text-xs px-3 py-2 flex items-center gap-1"
                  onClick={() => {
                    navigator.clipboard?.writeText(revealedPlaintextKey);
                    showToast('Copied API key to clipboard.', 'success');
                  }}
                >
                  <Copy size={13} /> Copy
                </button>
              </div>
            </div>
          )}

          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2" data-testid="consent-modes-card">
            <div className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Operating Modes (Coexist — No Switch Required)
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1 text-xs text-slate-700">
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">Connected Mode (API / Webhook)</div>
                <p>
                  Integrate live applications using Publishable/Secret API keys, the browser SDK (<code>/sdk/consent.js</code>), <code>POST /v1/consent/check</code>, signed <code>WEBHOOK</code> delivery, or cursor-based <code>PULL</code> feeds with <code>/ack</code>.
                </p>
              </div>
              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-1">
                <div className="font-bold text-slate-900">Standalone Mode (No API Required)</div>
                <p>
                  Operate without engineering integration using CSV subject import (no PII), signed expiring preference links &amp; printable QR codes, staff-assisted capture (in-person, paper, phone), legacy event import, <code>MANUAL</code> action integrations, and suppression/changes exports.
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Module Licensing &amp; Isolation</div>
              <div className="text-sm font-semibold text-slate-900">
                Capability <code>CONSENT_MANAGEMENT</code>: {capabilities?.CONSENT_MANAGEMENT?.isAvailable ? 'ACTIVE' : 'DISABLED'}
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Stored in an isolated Prisma client (<code>@prisma/consent-client</code> / <code>CONSENT_DATABASE_URL</code>) with per-tenant HMAC-SHA256 hashing and Postgres Row-Level Security.
              </p>
            </div>
            <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-2">
              <div className="text-xs font-bold uppercase tracking-wider text-slate-500">Ledger Checkpoint &amp; Audit Outbox</div>
              <div className="text-sm font-semibold text-slate-900">
                Outbox: {outboxStatus ? `${outboxStatus.sent} sent · ${outboxStatus.pending} pending · ${outboxStatus.failed} failed` : 'Active'}
              </div>
              <p className="text-xs text-slate-600 leading-relaxed">
                Daily chain-head checkpoints and transactional audit outbox retries protect main-DB audit integrity without blocking consent capture.
              </p>
              {canManage && (
                <button type="button" className="omni-btn-secondary text-xs px-3 py-1.5" onClick={handleTriggerCheckpoint}>
                  Run Chain-Head Checkpoint Now
                </button>
              )}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Retention of Consent Records After Erasure &amp; DSR Defaults
              </h3>
              <p className="text-xs text-slate-600 mt-0.5">
                {legalGuidanceNote ||
                  'Configured by your organization administrator based on applicable statutory retention requirements. Completed erasure pseudonymises subject identifiers while keeping the tamper-evident ledger; downstream client systems must erase external records separately.'}
              </p>
            </div>
            <form onSubmit={handleSaveSettings} className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Retention After Erasure (Days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    disabled={!isAdmin}
                    value={retentionDays}
                    onChange={(e) => setRetentionDays(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default DSR Due Window (Days)
                  </label>
                  <input
                    type="number"
                    min={1}
                    disabled={!isAdmin}
                    value={dsrDueDays}
                    onChange={(e) => setDsrDueDays(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <label className="flex items-center gap-2 text-xs font-semibold text-slate-800 pb-2">
                  <input
                    type="checkbox"
                    disabled={!isAdmin || noticeApprovalEnvForced}
                    checked={noticeApprovalRequired}
                    onChange={(e) => setNoticeApprovalRequired(e.target.checked)}
                  />
                  Require Approval Center review before publishing notices{noticeApprovalEnvForced ? ' (forced by env)' : ''}
                </label>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
                {['ACCESS', 'CORRECTION', 'ERASURE', 'WITHDRAWAL', 'GRIEVANCE', 'NOMINATION'].map((t) => (
                  <div key={t}>
                    <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">{t} (days)</label>
                    <input
                      type="number"
                      min={1}
                      disabled={!isAdmin}
                      placeholder={String(dsrDueDays)}
                      value={dsrDueByType[t] ?? ''}
                      onChange={(e) =>
                        setDsrDueByType((prev) => {
                          const next = { ...prev };
                          if (e.target.value === '') delete next[t];
                          else next[t] = Number(e.target.value);
                          return next;
                        })
                      }
                      className="w-full px-2 py-1 text-xs border border-slate-300 rounded"
                    />
                  </div>
                ))}
              </div>
              <div className="space-y-2 pt-2 border-t border-slate-100" data-testid="dsr-response-templates-editor">
                <div>
                  <div className="text-xs font-semibold text-slate-800">
                    DSR Response Templates (Optional — Org-Authored, No Legal Wording Shipped)
                  </div>
                  <p className="text-[11px] text-slate-500">
                    Configure organization-approved closing response templates per DSR type. Left blank by default until authored by your team.
                  </p>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {['ACCESS', 'CORRECTION', 'ERASURE', 'WITHDRAWAL', 'GRIEVANCE', 'NOMINATION'].map((t) => (
                    <div key={t}>
                      <label className="block text-[10px] font-semibold text-slate-600 mb-0.5">
                        {t} Response Template
                      </label>
                      <textarea
                        rows={2}
                        disabled={!isAdmin}
                        data-testid={`dsr-response-template-${t}`}
                        placeholder={`Optional org-authored response template for ${t} (none shipped)...`}
                        value={dsrResponseTemplates[t] ?? ''}
                        onChange={(e) =>
                          setDsrResponseTemplates((prev) => {
                            const next = { ...prev };
                            if (e.target.value === '') delete next[t];
                            else next[t] = e.target.value;
                            return next;
                          })
                        }
                        className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg"
                      />
                    </div>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Default Link Lifetime (Days, 1–365)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={365}
                    disabled={!isAdmin}
                    value={defaultLinkTtlDays}
                    onChange={(e) => setDefaultLinkTtlDays(Number(e.target.value))}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                  {defaultLinkTtlDays > 30 && (
                    <p className="mt-1 text-[10px] text-amber-800 bg-amber-50 border border-amber-200 rounded px-2 py-0.5">
                      Warning: lifetime &gt; 30 days increases exposure if links are forwarded.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    externalRef PII Guard
                  </label>
                  <select
                    disabled={!isAdmin}
                    value={externalRefPiiMode}
                    onChange={(e) => setExternalRefPiiMode(e.target.value as 'OFF' | 'WARN' | 'REJECT')}
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                  >
                    <option value="WARN">WARN (allow with warning)</option>
                    <option value="REJECT">REJECT (block emails/phones/IDs)</option>
                    <option value="OFF">OFF</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Supported Languages (comma-separated)
                  </label>
                  <input
                    disabled={!isAdmin}
                    value={supportedLanguagesText}
                    onChange={(e) => setSupportedLanguagesText(e.target.value)}
                    placeholder="en, hi, ta"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Primary Color (hex, WCAG AA &ge; 4.5:1 on white)
                  </label>
                  <div className="flex items-center gap-2">
                    <input
                      type="color"
                      disabled={!isAdmin}
                      value={/^#[0-9a-fA-F]{6}$/.test(brandPrimaryColor) ? brandPrimaryColor : '#0f6e6a'}
                      onChange={(e) => setBrandPrimaryColor(e.target.value)}
                      className="h-8 w-10 rounded border border-slate-300"
                    />
                    <input
                      disabled={!isAdmin}
                      value={brandPrimaryColor}
                      onChange={(e) => setBrandPrimaryColor(e.target.value)}
                      placeholder="#0f6e6a"
                      className="px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg w-32"
                    />
                    {brandContrastRatio !== null && (
                      <span className="text-[11px] font-semibold text-slate-600">
                        Contrast: {brandContrastRatio}:1
                      </span>
                    )}
                  </div>
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Logo Upload (PNG/JPEG/WebP &le; 256 KB via Evidence Service) or Data URI
                  </label>
                  <div className="flex flex-wrap items-center gap-2">
                    {isAdmin && (
                      <input
                        type="file"
                        data-testid="consent-logo-upload-input"
                        accept="image/png,image/jpeg,image/webp"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleUploadBrandingLogo(f);
                        }}
                        className="text-xs"
                      />
                    )}
                    <input
                      disabled={!isAdmin}
                      value={brandLogoDataUri}
                      onChange={(e) => setBrandLogoDataUri(e.target.value)}
                      placeholder="data:image/png;base64,..."
                      className="flex-1 min-w-[200px] px-3 py-1.5 text-xs font-mono border border-slate-300 rounded-lg"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Contact Text</label>
                  <input
                    disabled={!isAdmin}
                    value={brandContactText}
                    onChange={(e) => setBrandContactText(e.target.value)}
                    placeholder="privacy@example.com"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Grievance Officer Text</label>
                  <input
                    disabled={!isAdmin}
                    value={brandGrievanceText}
                    onChange={(e) => setBrandGrievanceText(e.target.value)}
                    placeholder="Grievance Officer, Example Org"
                    className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                  />
                </div>
                <div className="sm:col-span-3">
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Footer Links (one per line: Label|https://example.com/privacy)
                  </label>
                  <textarea
                    rows={2}
                    disabled={!isAdmin}
                    value={brandFooterLinksText}
                    onChange={(e) => setBrandFooterLinksText(e.target.value)}
                    placeholder="Privacy Policy|https://example.com/privacy"
                    className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg"
                  />
                </div>
              </div>
              {isAdmin && (
                <div>
                  <button
                    type="submit"
                    disabled={savingSettings}
                    className="omni-btn-primary text-xs px-4 py-2"
                  >
                    {savingSettings ? 'Saving...' : 'Save Consent Settings'}
                  </button>
                </div>
              )}
            </form>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-2xs">
            <div className="p-4 border-b border-slate-200 flex items-center justify-between">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-1.5">
                  <KeyRound size={15} className="text-teal-700" />
                  Consent API Keys (Publishable &amp; Secret)
                </h3>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Keys are stored as SHA-256 hashes, scoped to this tenant, rate-limited per key, and support instant rotation or revocation.
                </p>
              </div>
              {isAdmin && (
                <button
                  type="button"
                  className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1"
                  onClick={() => {
                    setKName('');
                    setKType('PUBLISHABLE');
                    setKOrigins('http://localhost:4100, http://127.0.0.1:4100');
                    setKRegisteredPurposes('');
                    setKScopes('');
                    setKRateLimit(120);
                    setKeyModalOpen(true);
                  }}
                >
                  <Plus size={14} /> New API Key
                </button>
              )}
            </div>
            {apiKeys.length === 0 ? (
              <EmptyState
                icon={KeyRound}
                title="No consent API keys issued"
                description="Next step: create a Publishable key for browser capture and a Secret key for server-side Check API calls."
                actionLabel={isAdmin ? 'Create API Key' : undefined}
                onAction={isAdmin ? () => setKeyModalOpen(true) : undefined}
              />
            ) : (
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
                    <th className="py-3 px-4">Name &amp; Prefix</th>
                    <th className="py-3 px-4">Type</th>
                    <th className="py-3 px-4">Allowed Origins / Scopes</th>
                    <th className="py-3 px-4">Registered Purposes</th>
                    <th className="py-3 px-4">Rate Limit</th>
                    <th className="py-3 px-4">Status</th>
                    {isAdmin && <th className="py-3 px-4 text-right">Actions</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {apiKeys.map((k) => (
                    <tr key={k.id}>
                      <td className="py-3 px-4">
                        <div className="font-semibold text-slate-900">{k.name}</div>
                        <div className="font-mono text-[11px] text-slate-500">{k.prefix}...</div>
                      </td>
                      <td className="py-3 px-4 font-mono">{k.type}</td>
                      <td className="py-3 px-4 text-slate-600">
                        <div>{(k.allowedOrigins || []).join(', ') || '—'}</div>
                        {(k.scopes || []).length > 0 && (
                          <div className="text-[10px] font-mono text-teal-800">Scopes: {(k.scopes || []).join(', ')}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 font-mono text-[11px] text-slate-600">
                        {(k.registeredPurposes || []).length > 0 ? (k.registeredPurposes || []).join(', ') : 'All active'}
                      </td>
                      <td className="py-3 px-4">{k.rateLimitPerMin}/min</td>
                      <td className="py-3 px-4">
                        <StatusBadge label={k.status} variant={k.status === 'ACTIVE' ? 'teal' : 'rose'} />
                      </td>
                      {isAdmin && (
                        <td className="py-3 px-4 text-right space-x-2">
                          {k.status === 'ACTIVE' && (
                            <>
                              <button className="text-slate-600 hover:text-teal-700" title="Rotate key" onClick={() => handleRotateApiKey(k.id)}>
                                <RotateCw size={14} />
                              </button>
                              <button className="text-slate-500 hover:text-red-600" title="Revoke key" onClick={() => handleRevokeApiKey(k.id)}>
                                <Ban size={14} />
                              </button>
                            </>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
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
                    {canManage && (
                      <button
                        type="button"
                        className="omni-btn-secondary text-[11px] px-2.5 py-1 text-rose-700"
                        onClick={() => {
                          setVSubjectRef(selectedSubject.subject.externalRef);
                          setVPurposeCode(selectedSubject.states[0]?.purpose?.code || purposes[0]?.code || '');
                          setVSeverity('HIGH');
                          setVDesc('');
                          setViolationModalOpen(true);
                        }}
                      >
                        Report Violation
                      </button>
                    )}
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
                              {ev.actorType === 'GUARDIAN' && (
                                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 text-[10px] font-semibold">
                                  GUARDIAN{ev.guardianVerificationMethod ? ` (${ev.guardianVerificationMethod})` : ''}
                                </span>
                              )}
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

      {/* Create API Key Modal */}
      {keyModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleCreateApiKey} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Create Consent API Key</h3>
              <button type="button" onClick={() => setKeyModalOpen(false)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Key Name</label>
              <input required value={kName} onChange={(e) => setKName(e.target.value)} placeholder="Patient Portal Browser Key" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Key Type</label>
                <select value={kType} onChange={(e) => setKType(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                  <option value="PUBLISHABLE">PUBLISHABLE (Browser)</option>
                  <option value="SECRET">SECRET (Server)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Rate Limit (/min)</label>
                <input type="number" min={1} value={kRateLimit} onChange={(e) => setKRateLimit(Number(e.target.value))} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            </div>
            {kType === 'PUBLISHABLE' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Allowed Origins (comma-separated)</label>
                <input value={kOrigins} onChange={(e) => setKOrigins(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Registered Purpose Codes (comma-separated, blank = all active)</label>
              <input value={kRegisteredPurposes} onChange={(e) => setKRegisteredPurposes(e.target.value)} placeholder="CARE_COMMUNICATIONS, BILLING_PAYMENTS" className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
            </div>
            {kType === 'SECRET' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Optional Key Scopes (comma-separated, e.g. ADMIN for /audit-log/stream)</label>
                <input value={kScopes} onChange={(e) => setKScopes(e.target.value)} placeholder="ADMIN" className="w-full px-3 py-2 text-xs font-mono border border-slate-300 rounded-lg" />
              </div>
            )}
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setKeyModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Generate Key</button>
            </div>
          </form>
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
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Legal Basis</label>
                <input required value={pBasis} onChange={(e) => setPBasis(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Retention (d)</label>
                <input type="number" min={1} value={pRetention} onChange={(e) => setPRetention(Number(e.target.value))} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Validity (d)</label>
                <input type="number" min={1} value={pValidity} onChange={(e) => setPValidity(e.target.value)} placeholder="Optional" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Data Categories (comma-separated)</label>
              <input value={pCategories} onChange={(e) => setPCategories(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-1 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Withdrawal Enforcement Action</label>
                <select
                  value={pWithdrawalAction}
                  onChange={(e) => setPWithdrawalAction(e.target.value as WithdrawalActionType)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="STOP_PROCESSING">STOP_PROCESSING (Default)</option>
                  <option value="ANONYMISE">ANONYMISE</option>
                  <option value="DELETE">DELETE</option>
                  <option value="QUARANTINE">QUARANTINE</option>
                  <option value="ARCHIVE">ARCHIVE</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Exception / Retention Note (optional)</label>
                <input
                  value={pExceptionNote}
                  onChange={(e) => setPExceptionNote(e.target.value)}
                  placeholder="e.g. Statutory tax archive exception"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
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
            <div className="grid grid-cols-2 gap-3 items-center">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={nMaterialChange} onChange={(e) => setNMaterialChange(e.target.checked)} />
                Material change (triggers re-consent)
              </label>
              {nMaterialChange && (
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-0.5">Grace Days (default 0)</label>
                  <input type="number" min={0} value={nGraceDays} onChange={(e) => setNGraceDays(Number(e.target.value))} className="w-full px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg" />
                </div>
              )}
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
            <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                <input type="checkbox" checked={eIsMinor} onChange={(e) => setEIsMinor(e.target.checked)} />
                Minor / Managed by Guardian
              </label>
              {eIsMinor && (
                <>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Guardian External Ref</label>
                    <input
                      value={eGuardianRef}
                      onChange={(e) => setEGuardianRef(e.target.value)}
                      placeholder="GUARDIAN-0001"
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Verification Method Label</label>
                    <input
                      value={eGuardianMethod}
                      onChange={(e) => setEGuardianMethod(e.target.value)}
                      className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                    />
                  </div>
                  <p className="text-[11px] text-amber-800">
                    Guardian identity verification is the integrating client system&apos;s responsibility.
                  </p>
                </>
              )}
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setEventModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Append Event</button>
            </div>
          </form>
        </div>
      )}

      {/* Integration Create/Edit Modal */}
      {integrationModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleSaveIntegration} className="bg-white rounded-xl max-w-lg w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                {editingIntegration ? 'Edit Integration' : 'Register Consent Integration'}
              </h3>
              <button type="button" onClick={() => setIntegrationModalOpen(false)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">System Name</label>
              <input
                required
                value={iName}
                onChange={(e) => setIName(e.target.value)}
                placeholder="Aravind Hospital EHR"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-3 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Type</label>
                <select
                  value={iType}
                  onChange={(e) => setIType(e.target.value as any)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                >
                  <option value="WEBHOOK">WEBHOOK</option>
                  <option value="PULL">PULL</option>
                  <option value="MANUAL">MANUAL (No API)</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Ack SLA (Hours)</label>
                <input
                  type="number"
                  min={1}
                  required
                  value={iSlaHours}
                  onChange={(e) => setISlaHours(Number(e.target.value))}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                <select
                  value={iStatus}
                  onChange={(e) => setIStatus(e.target.value as any)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                >
                  <option value="ACTIVE">ACTIVE</option>
                  <option value="PAUSED">PAUSED</option>
                  <option value="DISABLED">DISABLED</option>
                </select>
              </div>
            </div>
            {iType === 'WEBHOOK' && (
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  HTTPS Webhook Endpoint
                </label>
                <input
                  required
                  value={iEndpoint}
                  onChange={(e) => setIEndpoint(e.target.value)}
                  placeholder="https://hospital.example.com/webhook/consent"
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
                />
              </div>
            )}
            {iType === 'MANUAL' && (
              <div className="space-y-3 p-3 rounded-lg bg-slate-50 border border-slate-200">
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Assignee User (optional)</label>
                    <select
                      value={iAssigneeUserId}
                      onChange={(e) => setIAssigneeUserId(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">— Use Role —</option>
                      {assignees.map((u) => (
                        <option key={u.id} value={u.id}>
                          {u.name} ({u.role})
                        </option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">Or Assignee Role</label>
                    <select
                      value={iAssigneeRole}
                      onChange={(e) => setIAssigneeRole(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                    >
                      <option value="">— None —</option>
                      <option value="ADMIN">ADMIN</option>
                      <option value="ANALYST">ANALYST</option>
                    </select>
                  </div>
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input
                    type="checkbox"
                    checked={iNotifyEmail}
                    onChange={(e) => setINotifyEmail(e.target.checked)}
                  />
                  Also send email notifications (in-app notifications are always sent)
                </label>
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">
                Subscribed Purpose Codes (comma-separated, blank = all)
              </label>
              <input
                value={iPurposes}
                onChange={(e) => setIPurposes(e.target.value)}
                placeholder="CLINICAL_RESEARCH, MARKETING_OUTREACH"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subscribed Event Types</label>
              <div className="grid grid-cols-2 gap-2 text-xs">
                {['consent.granted', 'consent.withdrawn', 'consent.expired', 'notice.updated'].map((evType) => (
                  <label key={evType} className="flex items-center gap-2 text-slate-700">
                    <input
                      type="checkbox"
                      checked={iEvents.includes(evType)}
                      onChange={(e) => {
                        setIEvents((prev) =>
                          e.target.checked ? [...prev, evType] : prev.filter((x) => x !== evType),
                        );
                      }}
                    />
                    <span className="font-mono">{evType}</span>
                  </label>
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setIntegrationModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Save Integration</button>
            </div>
          </form>
        </div>
      )}

      {/* Delivery Detail Drawer */}
      {selectedDelivery && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/30">
          <div className="bg-white w-full max-w-xl h-full overflow-y-auto p-6 space-y-5 shadow-2xl">
            <div className="flex items-start justify-between border-b border-slate-200 pb-4">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Delivery Detail · {selectedDelivery.eventType}
                </h3>
                <p className="text-xs text-slate-500 font-mono mt-0.5">
                  Event {selectedDelivery.outboxEventId} · {selectedDelivery.integration?.name}
                </p>
              </div>
              <button type="button" onClick={() => setSelectedDelivery(null)}><X size={18} /></button>
            </div>

            <div className="grid grid-cols-2 gap-3 text-xs bg-slate-50 p-4 rounded-xl border border-slate-200">
              <div><span className="text-slate-500">Status:</span> <strong>{selectedDelivery.status}</strong></div>
              <div><span className="text-slate-500">Attempts:</span> <strong>{selectedDelivery.attempts}/{selectedDelivery.maxAttempts}</strong></div>
              <div><span className="text-slate-500">Last HTTP Code:</span> <strong>{selectedDelivery.lastStatusCode ?? 'None'}</strong></div>
              <div><span className="text-slate-500">Ack Status:</span> <strong>{selectedDelivery.ackStatus || 'Unacknowledged'}</strong></div>
              {selectedDelivery.slaDueAt && (
                <div className="col-span-2">
                  <span className="text-slate-500">SLA Due:</span>{' '}
                  <strong>{new Date(selectedDelivery.slaDueAt).toLocaleString()}</strong>
                </div>
              )}
              {selectedDelivery.slaTaskId && (
                <div className="col-span-2 font-mono text-[11px] text-amber-800">
                  SLA Compliance Task ID: {selectedDelivery.slaTaskId}
                </div>
              )}
              {selectedDelivery.slaRiskId && (
                <div className="col-span-2 font-mono text-[11px] text-rose-800">
                  2x SLA Risk ID: {selectedDelivery.slaRiskId}
                </div>
              )}
              {selectedDelivery.lastError && (
                <div className="col-span-2 text-rose-700 font-mono text-[11px] break-all">
                  Last Error: {selectedDelivery.lastError}
                </div>
              )}
            </div>

            {canManage && (
              <div>
                <button
                  type="button"
                  className="omni-btn-primary text-xs px-3 py-2 flex items-center gap-1.5"
                  onClick={() => handleReplayDelivery(selectedDelivery.id)}
                >
                  <RefreshCw size={13} /> Replay Delivery
                </button>
              </div>
            )}

            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Minimal Event Payload (Zero PII)
              </h4>
              <pre className="bg-slate-900 text-slate-100 p-3 rounded-lg text-[11px] overflow-x-auto">
                {JSON.stringify(selectedDelivery.outboxEvent?.payload || {}, null, 2)}
              </pre>
            </div>

            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-500 mb-2">
                Append-Only Acknowledgement Receipts ({selectedDelivery.acknowledgements?.length || 0})
              </h4>
              {!selectedDelivery.acknowledgements || selectedDelivery.acknowledgements.length === 0 ? (
                <p className="text-xs text-slate-500">No client acknowledgement receipts recorded yet.</p>
              ) : (
                <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                  {selectedDelivery.acknowledgements.map((ack: any) => (
                    <div key={ack.id} className="p-3 space-y-1">
                      <div className="flex items-center justify-between">
                        <StatusBadge
                          label={ack.status}
                          variant={ack.status === 'APPLIED' ? 'teal' : ack.status === 'NOT_APPLICABLE' ? 'slate' : 'rose'}
                        />
                        <span className="text-[11px] text-slate-500">
                          applied: {new Date(ack.appliedAt).toLocaleString()}
                        </span>
                      </div>
                      {ack.reason && <div className="text-slate-700">{ack.reason}</div>}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Report Violation Incident Modal */}
      {violationModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleReportViolation} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Report Processing Without Consent</h3>
              <button type="button" onClick={() => setViolationModalOpen(false)}><X size={18} /></button>
            </div>
            <p className="text-xs text-slate-600">
              Creates a Privacy Consent Violation incident linked to this opaque subject reference (never put personal data in the title).
            </p>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subject Reference</label>
              <input required value={vSubjectRef} onChange={(e) => setVSubjectRef(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Purpose</label>
                <select value={vPurposeCode} onChange={(e) => setVPurposeCode(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                  {purposes.map((p) => (
                    <option key={p.id} value={p.code}>{p.code}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Severity</label>
                <select value={vSeverity} onChange={(e) => setVSeverity(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                  <option value="LOW">LOW</option>
                  <option value="MEDIUM">MEDIUM</option>
                  <option value="HIGH">HIGH</option>
                  <option value="CRITICAL">CRITICAL</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Summary (No PII)</label>
              <textarea rows={3} value={vDesc} onChange={(e) => setVDesc(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setViolationModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Create Incident</button>
            </div>
          </form>
        </div>
      )}

      {/* Create DSR Modal */}
      {dsrModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleCreateDsr} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">New DSR Request</h3>
              <button type="button" onClick={() => setDsrModalOpen(false)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Type</label>
              <select value={dsrTypeInput} onChange={(e) => setDsrTypeInput(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="ACCESS">ACCESS</option>
                <option value="CORRECTION">CORRECTION</option>
                <option value="ERASURE">ERASURE</option>
                <option value="WITHDRAWAL">WITHDRAWAL</option>
                <option value="GRIEVANCE">GRIEVANCE</option>
                <option value="NOMINATION">NOMINATION</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Subject Reference</label>
              <input required value={dsrSubjectRef} onChange={(e) => setDsrSubjectRef(e.target.value)} placeholder="SUBJ-0001" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Details</label>
              <textarea rows={3} value={dsrDetailsInput} onChange={(e) => setDsrDetailsInput(e.target.value)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setDsrModalOpen(false)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Create DSR</button>
            </div>
          </form>
        </div>
      )}

      {/* Manual Action Modal (Phase B6) */}
      {manualActionTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleRecordManualAction} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">Record Manual Action</h3>
              <button type="button" onClick={() => setManualActionTarget(null)}><X size={18} /></button>
            </div>
            <p className="text-xs text-slate-600">
              {manualActionTarget.integration?.name} · <span className="font-mono">{manualActionTarget.eventType}</span> for{' '}
              <span className="font-mono font-semibold">{manualActionTarget.outboxEvent?.subjectRef || manualActionTarget.subjectId}</span>
              {' · '}Required action:{' '}
              <span className="font-mono font-bold text-amber-800">
                {manualActionTarget.outboxEvent?.payload?.requiredAction || 'STOP_PROCESSING'}
              </span>
            </p>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Outcome</label>
                <select
                  value={manualActionStatus}
                  onChange={(e) => setManualActionStatus(e.target.value as any)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white"
                >
                  <option value="APPLIED">Mark Applied</option>
                  <option value="NOT_APPLICABLE">Not Applicable</option>
                  <option value="FAILED">Failed</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Applied Date</label>
                <input
                  type="datetime-local"
                  value={manualActionDate}
                  onChange={(e) => setManualActionDate(e.target.value)}
                  className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Note</label>
              <textarea
                rows={3}
                value={manualActionNote}
                onChange={(e) => setManualActionNote(e.target.value)}
                placeholder="Describe action taken (no personal data)"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setManualActionTarget(null)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Save Action</button>
            </div>
          </form>
        </div>
      )}

      {/* Update / Close DSR Modal */}
      {dsrCloseTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
          <form onSubmit={handleUpdateDsr} className="bg-white rounded-xl max-w-md w-full p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-bold text-slate-900">
                Update DSR · {dsrCloseTarget.type} ({dsrCloseTarget.subjectRef})
              </h3>
              <button type="button" onClick={() => setDsrCloseTarget(null)}><X size={18} /></button>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">New Status</label>
              <select value={dsrCloseStatus} onChange={(e) => setDsrCloseStatus(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg">
                <option value="RECEIVED">RECEIVED</option>
                <option value="VERIFYING">VERIFYING</option>
                <option value="IN_PROGRESS">IN_PROGRESS</option>
                <option value="RESPONDED">RESPONDED</option>
                <option value="CLOSED">CLOSED (Close)</option>
                <option value="COMPLETED">COMPLETED (Close)</option>
                <option value="REJECTED">REJECTED (Close)</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-700 mb-1">Verification Method (optional)</label>
              <select value={dsrVerifyMethod} onChange={(e) => setDsrVerifyMethod(e.target.value as any)} className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg bg-white">
                <option value="">— No change —</option>
                <option value="CLIENT_VERIFIED">CLIENT_VERIFIED</option>
                <option value="STAFF_VERIFIED">STAFF_VERIFIED</option>
              </select>
            </div>
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="block text-xs font-semibold text-slate-700">
                  Resolution Note {['CLOSED', 'COMPLETED', 'REJECTED'].includes(dsrCloseStatus) ? '(Required to close)' : ''}
                </label>
                {dsrResponseTemplates[dsrCloseTarget.type] && (
                  <button
                    type="button"
                    data-testid="dsr-insert-template-btn"
                    className="text-[11px] font-semibold text-teal-700 hover:underline"
                    onClick={() => setDsrCloseNote(dsrResponseTemplates[dsrCloseTarget.type])}
                  >
                    Insert Org Template
                  </button>
                )}
              </div>
              <textarea
                required={['CLOSED', 'COMPLETED', 'REJECTED'].includes(dsrCloseStatus)}
                rows={3}
                value={dsrCloseNote}
                onChange={(e) => setDsrCloseNote(e.target.value)}
                placeholder="Document verification and outcome summary"
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" className="omni-btn-secondary text-xs px-3 py-2" onClick={() => setDsrCloseTarget(null)}>Cancel</button>
              <button type="submit" className="omni-btn-primary text-xs px-4 py-2">Save DSR Update</button>
            </div>
          </form>
        </div>
      )}

      {/* I1: DSR System Fan-Out & Timeline Drawer */}
      {dsrFanoutTarget && (
        <div
          data-testid="dsr-fanout-drawer"
          className="fixed inset-0 z-50 flex justify-end bg-black/40"
          onClick={() => {
            setDsrFanoutTarget(null);
            setDsrActionAckTarget(null);
          }}
        >
          <div
            className="w-full max-w-2xl bg-white h-full overflow-y-auto p-6 space-y-4 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between border-b border-slate-200 pb-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  DSR System Fan-Out · {dsrFanoutTarget.type} ({dsrFanoutTarget.subjectRef})
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  One action per holding system. All actions must be closed before moving DSR to RESPONDED. SLA escalates Task at 1× and Risk at 2×.
                </p>
              </div>
              <button
                type="button"
                data-testid="close-dsr-fanout-drawer"
                onClick={() => {
                  setDsrFanoutTarget(null);
                  setDsrActionAckTarget(null);
                }}
              >
                <X size={18} />
              </button>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 bg-slate-50 p-3 rounded-lg border border-slate-200 text-xs">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  data-testid="dsr-timeline-pdf-btn"
                  onClick={() => downloadDsrTimeline(dsrFanoutTarget.id, 'pdf')}
                  className="omni-btn-secondary text-xs px-2.5 py-1 inline-flex items-center gap-1"
                >
                  <Download size={12} /> Timeline PDF
                </button>
                <button
                  type="button"
                  data-testid="dsr-timeline-csv-btn"
                  onClick={() => downloadDsrTimeline(dsrFanoutTarget.id, 'csv')}
                  className="omni-btn-secondary text-xs px-2.5 py-1 inline-flex items-center gap-1"
                >
                  <Download size={12} /> Timeline CSV
                </button>
              </div>
              {onNavigateToView && hasCapability('DATA_GOVERNANCE') && (
                <button
                  type="button"
                  onClick={() => {
                    const ref = dsrFanoutTarget.subjectRef;
                    setDsrFanoutTarget(null);
                    onNavigateToView('data-inventory', {
                      initialTab: 'subject-map',
                      subjectRef: ref,
                    });
                  }}
                  className="text-teal-700 font-semibold underline"
                >
                  Where Is Data? (Subject Map)
                </button>
              )}
            </div>

            {dsrFanoutTarget.warningNote && (
              <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                {dsrFanoutTarget.warningNote}
              </div>
            )}

            {(dsrFanoutTarget.status === 'NEEDS_SYSTEM_SELECTION' || dsrFanoutActions.length === 0) && (
              <div
                data-testid="dsr-system-selection-panel"
                className="p-3 rounded-xl bg-amber-50/60 border border-amber-200 space-y-2 text-xs"
              >
                <div className="font-bold text-amber-950">
                  Select Target Systems ({dsrFanoutTarget.status})
                </div>
                <p className="text-[11px] text-amber-900">
                  No inventory systems matched this subject&apos;s purposes automatically. Pick one or more systems to create fan-out actions.
                </p>
                {dsrAvailableSystems.length === 0 ? (
                  <div className="text-[11px] text-amber-800">No assets or registered systems available yet. Register one under Data Inventory → Systems.</div>
                ) : (
                  <div className="space-y-1 max-h-40 overflow-y-auto bg-white p-2 rounded border border-amber-200">
                    {dsrAvailableSystems.map((sys) => (
                      <label key={sys.id} className="flex items-center gap-2 text-[11px]">
                        <input
                          type="checkbox"
                          checked={dsrSelectedSystemIds.includes(sys.id)}
                          onChange={(e) =>
                            setDsrSelectedSystemIds((prev) =>
                              e.target.checked ? [...prev, sys.id] : prev.filter((x) => x !== sys.id),
                            )
                          }
                        />
                        <span>{sys.name}</span>
                        <span className="text-slate-400">({sys.source})</span>
                      </label>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[11px]">
                    <input
                      type="checkbox"
                      checked={dsrRememberChoice}
                      onChange={(e) => setDsrRememberChoice(e.target.checked)}
                    />
                    Remember choice for these purposes
                  </label>
                  <button
                    type="button"
                    data-testid="dsr-confirm-systems-btn"
                    disabled={dsrSelectedSystemIds.length === 0}
                    onClick={async () => {
                      try {
                        await apiRequest(`/consent/dsr/${dsrFanoutTarget.id}/select-systems`, {
                          method: 'POST',
                          body: JSON.stringify({
                            systemIds: dsrSelectedSystemIds,
                            rememberForPurposes: dsrRememberChoice,
                          }),
                        });
                        showToast('Target systems selected and fan-out actions created.', 'success');
                        await openDsrFanoutDrawer(dsrFanoutTarget);
                        await loadAll(subjectSearch, deliveryFilter);
                      } catch (err: any) {
                        showToast(err?.message || 'Failed to assign systems.', 'error');
                      }
                    }}
                    className="omni-btn-primary text-xs px-3 py-1 disabled:opacity-50"
                  >
                    Create Fan-Out Actions
                  </button>
                </div>
              </div>
            )}

            {dsrFanoutLoading ? (
              <div className="text-xs text-slate-500 py-4">Loading system fan-out actions...</div>
            ) : dsrFanoutActions.length === 0 ? (
              <div className="text-xs text-slate-500 py-4 bg-slate-50 rounded-lg border border-dashed border-slate-300 text-center">
                No per-system fan-out actions attached to this DSR.
              </div>
            ) : (
              <div className="space-y-2.5">
                {dsrFanoutActions.map((act) => (
                  <div
                    key={act.id}
                    data-testid={`dsr-system-action-${act.id}`}
                    className="p-3 rounded-xl border border-slate-200 bg-white space-y-2 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-bold text-slate-900">{act.systemName}</div>
                        <div className="text-[11px] text-slate-500">
                          Purposes: {(act.purposeCodes || []).join(', ') || 'All / Fallback'} · Assignee: {act.assignee || 'Unassigned'} · SLA Due: {new Date(act.slaDueAt).toLocaleString()}
                        </div>
                      </div>
                      <StatusBadge
                        label={act.status}
                        variant={
                          ['APPLIED', 'CLOSED', 'NOT_APPLICABLE'].includes(act.status)
                            ? 'teal'
                            : act.status === 'FAILED'
                              ? 'rose'
                              : 'amber'
                        }
                      />
                    </div>
                    {act.acknowledgementNote && (
                      <div className="text-[11px] text-slate-700 bg-slate-50 p-2 rounded border border-slate-200">
                        Note: {act.acknowledgementNote}
                        {act.evidenceId ? ` (Evidence: ${act.evidenceId.slice(0, 8)}...)` : ''}
                      </div>
                    )}
                    {canManage && !['APPLIED', 'CLOSED', 'NOT_APPLICABLE'].includes(act.status) && (
                      <div className="flex justify-end">
                        <button
                          type="button"
                          data-testid={`close-fanout-action-btn-${act.id}`}
                          onClick={() => {
                            setDsrActionAckTarget(act);
                            setDsrActionAckStatus('APPLIED');
                            setDsrActionAckNote('');
                            setDsrActionEvidenceId('');
                          }}
                          className="px-2.5 py-1 rounded bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-semibold"
                        >
                          Acknowledge &amp; Close
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}

            {dsrActionAckTarget && (
              <form
                data-testid="dsr-action-ack-form"
                onSubmit={handleCloseDsrSystemAction}
                className="p-4 rounded-xl border border-teal-200 bg-teal-50/50 space-y-2.5 text-xs"
              >
                <div className="font-bold text-teal-950">
                  Close Action: {dsrActionAckTarget.systemName}
                </div>
                <select
                  value={dsrActionAckStatus}
                  onChange={(e) => setDsrActionAckStatus(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                >
                  <option value="APPLIED">APPLIED</option>
                  <option value="NOT_APPLICABLE">NOT_APPLICABLE</option>
                  <option value="CLOSED">CLOSED</option>
                </select>
                <textarea
                  required
                  rows={2}
                  data-testid="dsr-action-ack-note"
                  placeholder="Acknowledgement note (required)..."
                  value={dsrActionAckNote}
                  onChange={(e) => setDsrActionAckNote(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                />
                <input
                  type="text"
                  placeholder="Optional CLEAN Evidence UUID..."
                  value={dsrActionEvidenceId}
                  onChange={(e) => setDsrActionEvidenceId(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-slate-300 bg-white text-xs"
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={() => setDsrActionAckTarget(null)}
                    className="omni-btn-secondary text-xs px-2.5 py-1"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    data-testid="dsr-action-ack-submit"
                    className="omni-btn-primary text-xs px-3 py-1"
                  >
                    Confirm Action Closed
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
