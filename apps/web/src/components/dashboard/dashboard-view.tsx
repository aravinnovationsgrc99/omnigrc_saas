'use client';

import React, { useState, useEffect } from 'react';
import { useAuth } from '@/context/auth-context';
import { apiRequest } from '@/lib/api-client';
import {
  OverviewMetricsDto,
  UserDashboardPreferenceDto,
  WidgetLayoutItem,
  DEFAULT_WIDGET_LAYOUT,
} from '@omnigrc/shared';
import { reconcileLayout } from './widget-registry';
import { RiskOverviewWidget } from './widgets/risk-overview-widget';
import { RiskHeatmapWidget } from './widgets/risk-heatmap-widget';
import { ComplianceObligationsWidget } from './widgets/compliance-obligations-widget';
import { AuditReadinessWidget } from './widgets/audit-readiness-widget';
import { VulnerabilityPostureWidget } from './widgets/vulnerability-posture-widget';
import { PolicyGovernanceWidget } from './widgets/policy-governance-widget';
import { VendorRiskWidget } from './widgets/vendor-risk-widget';
import { AssetInventoryWidget } from './widgets/asset-inventory-widget';
import { LayoutCustomizerModal } from './layout-customizer-modal';
import { SlidersHorizontal, RefreshCw, AlertCircle, Sparkles } from 'lucide-react';
import { DEMO_EXECUTIVE_METRICS } from '@/lib/demo-data';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';
import { ExecutivePostureBanner } from './widgets/executive-posture-banner';
import { ExecutiveKpiStrip } from './widgets/executive-kpi-strip';
import { AttentionRequiredWidget } from './widgets/attention-required-widget';
import { EntitledFrameworkCoverageWidget } from './widgets/entitled-framework-coverage-widget';
import { OpenFindingsBySeverityWidget } from './widgets/open-findings-by-severity-widget';
import { ConsentHealthWidget } from './widgets/consent-health-widget';
import { DataGovernanceWidget } from './widgets/data-governance-widget';

interface DashboardViewProps {
  onNavigateToView?: (view: string, params?: Record<string, any>) => void;
}

const WIDGET_CAPABILITY_MAP: Record<string, string | undefined> = {
  risk_overview: 'GRC_CORE_RISKS',
  risk_heatmap: 'GRC_CORE_RISKS',
  entitled_framework_coverage: 'FRAMEWORK_COVERAGE',
  open_findings_by_severity: 'BUSINESS_AUDITS',
  compliance_obligations: 'GRC_CORE_TASKS',
  audit_readiness: 'BUSINESS_AUDITS',
  vulnerability_posture: 'VULNERABILITY_MGMT',
  policy_governance: 'POLICIES_MODULE',
  vendor_risk: 'VENDOR_RISK',
  asset_inventory: 'GRC_CORE_ASSETS',
};

export function DashboardView({ onNavigateToView }: DashboardViewProps) {
  const { user, organization, capabilities, hasCapability } = useAuth();
  const canConsent =
    hasCapability('CONSENT_MANAGEMENT') ||
    organization?.consentLicenseState?.state === 'IN_GRACE' ||
    organization?.consentLicenseState?.state === 'GRACE_EXPIRED';
  const canDataGovernance = hasCapability('DATA_GOVERNANCE');
  const isConsentStandalone = Boolean(
    capabilities &&
      (canConsent || canDataGovernance) &&
      !hasCapability('GRC_CORE_CONTROLS') &&
      !hasCapability('GRC_CORE_RISKS') &&
      !hasCapability('FRAMEWORK_LIBRARY') &&
      !hasCapability('EVIDENCE_VAULT'),
  );
  const firstName = user?.name?.split(' ')[0] || 'User';

  const [metrics, setMetrics] = useState<OverviewMetricsDto | null>(null);
  const [layout, setLayout] = useState<WidgetLayoutItem[]>(DEFAULT_WIDGET_LAYOUT);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);
  const [isCustomizerOpen, setIsCustomizerOpen] = useState(false);

  const fetchDashboardData = async (isManualRefresh = false, retryCount = 0) => {
    try {
      if (isManualRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);

      if (isConsentStandalone) {
        setLoading(false);
        setRefreshing(false);
        return;
      }

      const [metricsData, prefData] = await Promise.all([
        apiRequest<OverviewMetricsDto>('/metrics/overview', { timeoutMs: 45000 }),
        apiRequest<UserDashboardPreferenceDto>('/dashboard/preferences').catch(() => null),
      ]);

      if (metricsData && metricsData.organizationId) {
        setMetrics(metricsData);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        setMetrics(DEMO_EXECUTIVE_METRICS);
        setUsingSampleData(true);
      } else {
        setMetrics(null);
        setUsingSampleData(false);
      }

      const rawLayout = prefData?.configJson?.layout || DEFAULT_WIDGET_LAYOUT;
      const reconciled = reconcileLayout(rawLayout);
      setLayout(reconciled);
    } catch (err: any) {
      if (retryCount < 1 && (err?.code === 'REQUEST_TIMEOUT' || err?.status === 408 || err?.message?.includes('timed out'))) {
        setTimeout(() => {
          fetchDashboardData(isManualRefresh, retryCount + 1);
        }, 1500);
        return;
      }
      if (isStaticFallbackAllowed()) {
        setMetrics(DEMO_EXECUTIVE_METRICS);
        setUsingSampleData(true);
      } else {
        setMetrics(null);
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load dashboard metrics.');
      }
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    fetchDashboardData();
  }, []);

  const handleSaveLayout = async (newLayout: WidgetLayoutItem[]) => {
    await apiRequest<UserDashboardPreferenceDto>('/dashboard/preferences', {
      method: 'PUT',
      body: JSON.stringify({ layout: newLayout }),
    });
    setLayout(newLayout);
  };

  const visibleWidgets = layout
    .filter((item) => {
      if (!item.visible) return false;
      if (!capabilities) return true;
      const reqCap = WIDGET_CAPABILITY_MAP[item.id];
      return !reqCap || hasCapability(reqCap);
    })
    .sort((a, b) => a.position - b.position);

  const renderWidget = (id: string) => {
    if (!metrics) return null;
    switch (id) {
      case 'risk_overview':
        return <RiskOverviewWidget key={id} metrics={metrics.risks} onNavigateToView={onNavigateToView} />;
      case 'risk_heatmap':
        return <RiskHeatmapWidget key={id} metrics={metrics} onNavigateToView={onNavigateToView} />;
      case 'entitled_framework_coverage':
        return (
          <EntitledFrameworkCoverageWidget
            key={id}
            metrics={metrics.frameworkCoverage}
            controls={metrics.controls}
            onNavigateToView={onNavigateToView}
          />
        );
      case 'open_findings_by_severity':
        return <OpenFindingsBySeverityWidget key={id} metrics={metrics.audits} onNavigateToView={onNavigateToView} />;
      case 'compliance_obligations':
        return <ComplianceObligationsWidget key={id} metrics={metrics.obligations} onNavigateToView={onNavigateToView} />;
      case 'audit_readiness':
        return <AuditReadinessWidget key={id} metrics={metrics.audits} onNavigateToView={onNavigateToView} />;
      case 'vulnerability_posture':
        return <VulnerabilityPostureWidget key={id} metrics={metrics.vulnerabilities} onNavigateToView={onNavigateToView} />;
      case 'policy_governance':
        return <PolicyGovernanceWidget key={id} metrics={metrics.policies} onNavigateToView={onNavigateToView} />;
      case 'vendor_risk':
        return <VendorRiskWidget key={id} metrics={metrics.vendors} onNavigateToView={onNavigateToView} />;
      case 'asset_inventory':
        return <AssetInventoryWidget key={id} metrics={metrics.assets} onNavigateToView={onNavigateToView} />;
      default:
        return null;
    }
  };

  if (loading) {
    return (
      <div className="w-full max-w-7xl mx-auto px-4 sm:px-6 py-12 text-center omni-fade-in">
        <div className="inline-flex items-center gap-2 px-4 py-2 bg-slate-100 border border-slate-200 rounded-full text-xs font-semibold text-slate-700 animate-pulse">
          <RefreshCw size={14} className="animate-spin text-teal-700" /> Loading Executive Metrics...
        </div>
      </div>
    );
  }

  if (isConsentStandalone) {
    const consentGrace = organization?.consentLicenseState;
    return (
      <div
        data-testid="standalone-consent-dashboard"
        className="omni-fade-in w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-8 overflow-x-hidden space-y-6"
      >
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Consent Dashboard</h1>
              <span className="px-2.5 py-0.5 bg-teal-50 text-teal-800 border border-teal-200 text-[11px] font-bold rounded-full uppercase tracking-wider">
                Standalone Mode
              </span>
            </div>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              Welcome back, {firstName}. Live consent ledger health, subject preferences, and webhook delivery posture.
            </p>
          </div>
          <button
            onClick={() => fetchDashboardData(true)}
            disabled={refreshing}
            className="px-3.5 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 hover:bg-slate-100 transition-colors flex items-center gap-1.5 shadow-2xs"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin text-teal-700' : 'text-slate-600'} />
            Refresh
          </button>
        </div>

        {(consentGrace?.state === 'IN_GRACE' || consentGrace?.state === 'GRACE_EXPIRED') && (
          <div
            data-testid="consent-grace-banner"
            className={`p-4 rounded-xl border text-xs font-medium flex items-center gap-2 ${
              consentGrace.state === 'GRACE_EXPIRED'
                ? 'bg-rose-50 border-rose-300 text-rose-900'
                : 'bg-amber-50 border-amber-300 text-amber-900'
            }`}
          >
            <AlertCircle size={16} className="shrink-0" />
            <span>
              {consentGrace.state === 'IN_GRACE'
                ? `Consent license grace period active until ${consentGrace.graceEndsAt ? new Date(consentGrace.graceEndsAt).toLocaleDateString() : 'N/A'}: runtime consent capture/check continues, while admin changes and new API keys are blocked (403).`
                : 'Consent license grace period expired: runtime check and capture return 503 SERVICE_UNAVAILABLE and admin writes/new API keys return 403. ADMIN and EXTERNAL_AUDITOR retain read-only and export access to consent records, DSR requests, and the audit log.'}
            </span>
          </div>
        )}

        {canConsent && <ConsentHealthWidget onNavigateToView={onNavigateToView} />}
        {canDataGovernance && <DataGovernanceWidget onNavigateToView={onNavigateToView} />}
      </div>
    );
  }

  return (
    <div className="omni-fade-in w-full max-w-7xl mx-auto px-4 sm:px-6 py-4 sm:py-8 overflow-x-hidden space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl sm:text-2xl font-bold text-slate-900">Executive Dashboard</h1>
            {usingSampleData ? (
              <SampleDataBanner />
            ) : (
              <span className="px-2.5 py-0.5 bg-teal-50 text-teal-800 border border-teal-200 text-[11px] font-bold rounded-full uppercase tracking-wider">
                Authoritative
              </span>
            )}
          </div>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Welcome back, {firstName}. Real-time posture synthesized across all GRC domains.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => fetchDashboardData(true)}
            disabled={refreshing}
            className="px-3.5 py-2 bg-white border border-slate-300 rounded-lg text-xs font-semibold text-slate-800 hover:bg-slate-100 transition-colors flex items-center gap-1.5 shadow-2xs"
            title="Refresh metrics"
          >
            <RefreshCw size={14} className={refreshing ? 'animate-spin text-teal-700' : 'text-slate-600'} />
            {refreshing ? 'Refreshing...' : 'Refresh'}
          </button>

          <button
            onClick={() => setIsCustomizerOpen(true)}
            className="px-3.5 py-2 bg-teal-600 hover:bg-teal-700 text-white rounded-lg text-xs font-semibold transition-colors flex items-center gap-1.5 shadow-2xs"
          >
            <SlidersHorizontal size={14} /> Customize Widgets
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-rose-50 border border-rose-200 rounded-xl text-xs font-medium text-rose-800 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <AlertCircle size={16} className="text-rose-600" />
            <span>{error}</span>
          </div>
          <button
            onClick={() => fetchDashboardData()}
            className="underline font-semibold hover:text-rose-900"
          >
            Retry
          </button>
        </div>
      )}

      {/* 1. Executive Posture Hero Banner */}
      {metrics && <ExecutivePostureBanner metrics={metrics} onNavigateToView={onNavigateToView} />}

      {/* 2. Executive KPI Overview Strip */}
      {metrics && <ExecutiveKpiStrip metrics={metrics} onNavigateToView={onNavigateToView} />}

      {/* 3. Bounded Attention Required / Critical Exceptions Section */}
      {metrics && metrics.attentionRequired && metrics.attentionRequired.length > 0 && (
        <AttentionRequiredWidget items={metrics.attentionRequired} onNavigateToView={onNavigateToView} />
      )}

      {/* 3b. Consent Health Widget (shown only when CONSENT_MANAGEMENT is licensed) */}
      {canConsent && <ConsentHealthWidget onNavigateToView={onNavigateToView} />}

      {/* 3c. Data Governance Widget (shown only when DATA_GOVERNANCE is licensed) */}
      {canDataGovernance && <DataGovernanceWidget onNavigateToView={onNavigateToView} />}

      {/* 4. Domain Widget Grid */}
      {metrics && (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5 items-stretch">
          {visibleWidgets.map((w) => (
            <div key={w.id} className="w-full min-w-0 flex">
              {renderWidget(w.id)}
            </div>
          ))}
        </div>
      )}

      {/* Empty State when all widgets are hidden */}
      {visibleWidgets.length === 0 && (
        <div className="bg-slate-50 border border-dashed border-slate-300 rounded-xl p-8 text-center max-w-md mx-auto my-12">
          <Sparkles size={24} className="text-slate-400 mx-auto mb-2" />
          <h3 className="text-sm font-semibold text-slate-800">All Domain Widgets Hidden</h3>
          <p className="text-xs text-slate-500 mt-1 mb-4">
            You have hidden all domain widgets. Open customizer to re-enable them.
          </p>
          <button
            onClick={() => setIsCustomizerOpen(true)}
            className="px-4 py-2 bg-teal-600 text-white text-xs font-semibold rounded-lg hover:bg-teal-700 transition-colors"
          >
            Customize Widgets
          </button>
        </div>
      )}

      {/* Customizer Modal */}
      <LayoutCustomizerModal
        isOpen={isCustomizerOpen}
        onClose={() => setIsCustomizerOpen(false)}
        currentLayout={layout}
        onSave={handleSaveLayout}
      />
    </div>
  );
}
