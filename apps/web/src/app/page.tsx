'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { LoginScreen } from '@/components/auth/login-screen';
import { OrganizationNotLicensedScreen } from '@/components/auth/organization-not-licensed-screen';
import { ProductAccessRevokedScreen } from '@/components/auth/product-access-revoked-screen';
import { Sidebar, NAV_SECTIONS } from '@/components/layout/sidebar';
import { Topbar } from '@/components/layout/topbar';
import { DashboardView } from '@/components/dashboard/dashboard-view';
import { SettingsView } from '@/components/settings/settings-view';
import { AssetListView } from '@/components/assets/asset-list-view';
import { RiskListView } from '@/components/risks/risk-list-view';
import { ControlMappingView } from '@/components/controls/control-mapping-view';
import { ComplianceBoardView } from '@/components/compliance-board/compliance-board-view';
import { AuditLogView } from '@/components/audit-logs/audit-log-view';
import { PolicyListView } from '@/components/policies/policy-list-view';
import { VendorListView } from '@/components/vendors/vendor-list-view';
import { VulnerabilityListView } from '@/components/vulnerabilities/vulnerability-list-view';
import { AuditListView } from '@/components/audits/audit-list-view';
import { ReportsView } from '@/components/reports/reports-view';

import { RemediationView } from '@/components/remediation/remediation-view';
import { EvidenceVaultView } from '@/components/evidence/evidence-vault-view';
import { IncidentListView } from '@/components/incidents/incident-list-view';
import { FrameworkLibraryView } from '@/components/frameworks/framework-library-view';
import { IntegrationsView } from '@/components/integrations/integrations-view';
import { GrcIntelligenceView } from '@/components/intelligence/grc-intelligence-view';
import { MsspPartnerPortalView } from '@/components/mssp/mssp-partner-portal-view';
import { ApprovalCenterView } from '@/components/approval/approval-center-view';
import { RegulatoryIntelligenceView } from '@/components/regulatory-intelligence/regulatory-intelligence-view';
import { ConsentView } from '@/components/consent/consent-view';
import { DataInventoryView } from '@/components/data-governance/data-inventory-view';
import { AccessGovernanceView } from '@/components/access-governance/access-governance-view';

import { ComingSoon } from '@/components/dashboard/coming-soon';
import { OnboardingWizard } from '@/components/onboarding/onboarding-wizard';
import { ToastProvider } from '@/context/toast-context';
import { FloatingSupportChat } from '@/components/intelligence/floating-support-chat';
import { ModuleNotLicensedView } from '@/components/ui/module-not-licensed-view';
import { ScrollNavigator } from '@/components/ui/scroll-navigator';
import { Lock, ShieldAlert } from 'lucide-react';

export default function MainPage() {
  const { user, organization, loading, licenseError, clearLicenseError, hasCapability, getCapabilityState } = useAuth();
  const [view, setView] = useState('dashboard');
  const [viewParams, setViewParams] = useState<Record<string, any>>({});
  const [viewHistory, setViewHistory] = useState<{ view: string; params: Record<string, any> }[]>([]);
  const [showWizard, setShowWizard] = useState<boolean>(false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const contentScrollRef = React.useRef<HTMLDivElement>(null);

  // Restore persisted sidebar collapsed state
  useEffect(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('omnigrc_sidebar_collapsed');
      if (saved === 'true') {
        setSidebarCollapsed(true);
      }
    }
  }, []);

  const toggleSidebarCollapsed = () => {
    setSidebarCollapsed((prev) => {
      const next = !prev;
      if (typeof window !== 'undefined') {
        localStorage.setItem('omnigrc_sidebar_collapsed', String(next));
      }
      return next;
    });
  };

  const navigateToView = (nextView: string, params?: Record<string, any>) => {
    let resolvedView = nextView;
    if (resolvedView === 'compliance') resolvedView = 'board';
    setViewHistory((prev) => [...prev.slice(-19), { view, params: viewParams }]);
    setView(resolvedView);
    setViewParams(params || {});
    setMobileSidebarOpen(false);

    if (typeof window !== 'undefined') {
      const searchParams = new URLSearchParams();
      if (resolvedView !== 'dashboard') {
        searchParams.set('view', resolvedView);
      }
      if (params) {
        Object.entries(params).forEach(([k, v]) => {
          if (v !== undefined && v !== null && v !== '') {
            searchParams.set(k, String(v));
          }
        });
      }
      const qs = searchParams.toString();
      const url = qs ? `?${qs}` : window.location.pathname;
      window.history.pushState({ view: resolvedView, params }, '', url);
    }
  };

  // Sync view from URL search param if present on initial mount and handle popstate (browser back/forward)
  useEffect(() => {
    const handleUrlSync = () => {
      if (typeof window !== 'undefined') {
        const urlParams = new URLSearchParams(window.location.search);
        let urlView = urlParams.get('view') || 'dashboard';
        if (urlView === 'compliance') urlView = 'board';
        setView(urlView);

        const extractedParams: Record<string, any> = {};
        urlParams.forEach((val, key) => {
          if (key !== 'view') {
            extractedParams[key] = val;
          }
        });
        if (window.history.state?.params) {
          Object.assign(extractedParams, window.history.state.params);
        }
        setViewParams(extractedParams);
      }
    };

    handleUrlSync();
    window.addEventListener('popstate', handleUrlSync);
    return () => window.removeEventListener('popstate', handleUrlSync);
  }, []);

  const handleNavigateBack = () => {
    if (viewHistory.length > 0) {
      const prev = viewHistory[viewHistory.length - 1];
      setViewHistory((h) => h.slice(0, -1));
      setView(prev.view);
      setViewParams(prev.params || {});
      return;
    }
    navigateToView('dashboard');
  };

  useEffect(() => {
    const isConsentStandalone =
      (hasCapability('CONSENT_MANAGEMENT') ||
        hasCapability('DATA_GOVERNANCE') ||
        hasCapability('ACCESS_GOVERNANCE')) &&
      !hasCapability('FRAMEWORK_LIBRARY') &&
      !hasCapability('GRC_CORE_CONTROLS');
    if (organization && organization.onboardingCompleted === false && !isConsentStandalone) {
      setShowWizard(true);
    } else {
      setShowWizard(false);
    }
  }, [organization, hasCapability]);

  const mustEnrolMfa = Boolean((user as any)?.mfaEnrolmentRequired);

  useEffect(() => {
    if (user && mustEnrolMfa && view !== 'settings') {
      setView('settings');
    }
  }, [user, mustEnrolMfa, view]);

  if (loading) {
    return (
      <div className="omni-root" style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
        <div style={{ color: '#0F6E6A', fontWeight: 600 }}>Loading OMNiGRC...</div>
      </div>
    );
  }

  if (licenseError === 'ORGANIZATION_NOT_LICENSED') {
    return <OrganizationNotLicensedScreen onReturnToLogin={clearLicenseError} />;
  }

  if (licenseError === 'PRODUCT_ACCESS_REVOKED') {
    return <ProductAccessRevokedScreen onReturnToLogin={clearLicenseError} />;
  }

  if (!user) {
    return <LoginScreen />;
  }

  const activeItem = NAV_SECTIONS.flatMap((s) => s.items).find((i) => i.key === view);
  const isReadOnly = organization?.isReadOnly || organization?.licenseState === 'EXPIRED';
  const isLicensed = !activeItem?.capabilityCode || hasCapability(activeItem.capabilityCode);

  return (
    <ToastProvider>
      <div className="omni-root" style={{ height: '100dvh', minHeight: '100vh', display: 'flex', position: 'relative', overflow: 'hidden' }}>
        <Sidebar
          view={view}
          setView={(v) => navigateToView(v)}
          mobileOpen={mobileSidebarOpen}
          onCloseMobile={() => setMobileSidebarOpen(false)}
          collapsed={sidebarCollapsed}
          onToggleCollapse={toggleSidebarCollapsed}
        />
        <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
          {mustEnrolMfa && (
            <div
              data-testid="mfa-enrolment-required-banner"
              className="bg-rose-600 text-white font-bold px-4 py-2 text-xs flex items-center justify-center gap-2 shadow-md shrink-0 border-b border-rose-700"
            >
              <ShieldAlert size={14} className="shrink-0" />
              <span>MFA Enrolment Required — Limited-scope session active. Enrol TOTP MFA in Settings &gt; Security to unlock all modules.</span>
            </div>
          )}
          {isReadOnly && (
            <div className="bg-amber-500/90 text-slate-950 font-bold px-4 py-2 text-xs flex items-center justify-center gap-2 shadow-md shrink-0 border-b border-amber-600">
              <Lock size={14} className="shrink-0" />
              <span>Software License Expired — Operating in Read-Only Mode. Data exports and viewing remain available.</span>
            </div>
          )}
          <Topbar
            onToggleMobileSidebar={() => setMobileSidebarOpen((v) => !v)}
            mobileSidebarOpen={mobileSidebarOpen}
            onNavigateToView={(v, params) => navigateToView(v, params)}
            onBack={handleNavigateBack}
            currentView={view}
            viewParams={viewParams}
          />
          <div
            ref={contentScrollRef}
            style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}
            className="omni-scroll w-full max-w-full p-3.5 sm:p-6"
          >
            {!isLicensed && activeItem?.capabilityCode ? (
              <ModuleNotLicensedView
                moduleName={activeItem.label}
                capabilityCode={activeItem.capabilityCode}
                reason={getCapabilityState(activeItem.capabilityCode)?.reason}
                onNavigateHome={() => navigateToView('dashboard')}
              />
            ) : (
              <>
                {view === 'dashboard' && <DashboardView onNavigateToView={(v, params) => navigateToView(v, params)} />}
                {view === 'reports' && <ReportsView />}
                {view === 'risk' && (
                  <RiskListView
                    initialAssetId={viewParams?.assetId}
                    initialScoreBand={viewParams?.band}
                    initialStatus={viewParams?.status}
                    onClearAssetFilter={() => setViewParams((prev) => ({ ...prev, assetId: undefined }))}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'assets' && (
                  <AssetListView
                    initialCriticality={viewParams?.criticality}
                    initialType={viewParams?.type}
                    onNavigateToRisk={(assetId) => navigateToView('risk', { assetId })}
                  />
                )}
                {view === 'vulnerabilities' && (
                  <VulnerabilityListView
                    initialSeverity={viewParams?.initialSeverity || viewParams?.severity}
                    initialStatus={viewParams?.initialStatus || viewParams?.status}
                    initialFilter={viewParams?.initialFilter || viewParams?.filter}
                  />
                )}
                {view === 'incidents' && (
                  <IncidentListView
                    initialStatus={viewParams?.initialStatus || viewParams?.status}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'remediation' && (
                  <RemediationView onNavigateToView={(v, params) => navigateToView(v, params)} />
                )}
                {view === 'controls' && (
                  <ControlMappingView
                    initialControlId={viewParams?.controlId || viewParams?.id}
                    initialStatus={viewParams?.status}
                    initialFrameworkId={viewParams?.frameworkId}
                    initialReferenceFilter={viewParams?.referenceFilter}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'frameworks' && (
                  <FrameworkLibraryView
                    initialTab={viewParams?.tab}
                    initialFrameworkCode={viewParams?.frameworkCode || viewParams?.frameworkId}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'policies' && (
                  <PolicyListView
                    initialStatus={viewParams?.initialStatus || viewParams?.status}
                    initialFilter={viewParams?.initialFilter || viewParams?.filter}
                    initialTab={viewParams?.initialTab || viewParams?.tab}
                  />
                )}
                {view === 'approvals' && <ApprovalCenterView />}
                {view === 'audits' && (
                  <AuditListView
                    initialStatus={viewParams?.initialStatus || viewParams?.status}
                    initialTab={viewParams?.initialTab || viewParams?.tab}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'vendors' && (
                  <VendorListView
                    initialStatus={viewParams?.initialStatus || viewParams?.status}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'evidence' && <EvidenceVaultView />}
                {view === 'consent' && (
                  <ConsentView
                    initialTab={viewParams?.initialTab || viewParams?.tab}
                    initialSubjectRef={viewParams?.subject}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'data-inventory' && (
                  <DataInventoryView
                    initialTab={viewParams?.initialTab || viewParams?.tab}
                    initialCategory={viewParams?.initialCategory || viewParams?.category}
                    initialSensitivity={viewParams?.initialSensitivity || viewParams?.sensitivity}
                    initialAssetId={viewParams?.initialAssetId || viewParams?.assetId}
                    initialFilter={viewParams?.initialFilter || viewParams?.filter}
                    initialPurposeCode={viewParams?.initialPurposeCode || viewParams?.purposeCode}
                    initialSubjectRef={viewParams?.subjectRef}
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'access-governance' && <AccessGovernanceView />}
                {view === 'board' && (
                  <ComplianceBoardView
                    initialFilter={viewParams?.initialFilter || viewParams?.filter}
                  />
                )}
                {view === 'intelligence' && (
                  <GrcIntelligenceView
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'regulatory-intelligence' && (
                  <RegulatoryIntelligenceView
                    onNavigateToView={(v, params) => navigateToView(v, params)}
                  />
                )}
                {view === 'integrations' && <IntegrationsView />}
                {view === 'mssp' && <MsspPartnerPortalView />}
                {view === 'settings' && <SettingsView />}
                {view === 'audit' && <AuditLogView />}
                {activeItem && !activeItem.enabled && (
                  <ComingSoon label={activeItem.label} phase={activeItem.phase || 'Phase N'} />
                )}
              </>
            )}
          </div>
          <ScrollNavigator scrollContainerRef={contentScrollRef} />
        </div>

        {showWizard && (
          <OnboardingWizard onComplete={() => setShowWizard(false)} />
        )}

        {hasCapability('AI_GRC_CHAT') && (
          <FloatingSupportChat
            currentView={view}
            viewParams={viewParams}
            onNavigateToView={(v, params) => navigateToView(v, params)}
          />
        )}
      </div>
    </ToastProvider>
  );
}
