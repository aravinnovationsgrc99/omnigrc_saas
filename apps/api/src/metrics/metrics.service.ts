import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { ResourceAuthorizationService, ResourceAuthContext } from '../auth/resource-authorization.service';
import { FrameworkEntitlementsService } from '../frameworks/framework-entitlements.service';
import { FrameworkCoverageService } from '../frameworks/framework-coverage.service';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import {
  OverviewMetricsDto,
  AssetMetricsDto,
  VulnerabilityMetricsDto,
  PolicyMetricsDto,
  VendorMetricsDto,
  ObligationMetricsDto,
  AuditMetricsDto,
  RiskMetricsDto,
  ControlCoverageMetricsDto,
  EntitledFrameworkCoverageSummaryDto,
  HeatmapCellDto,
  HeatmapCellDetailsDto,
  RiskScoreBand,
  ObligationCadence,
  TaskStatus,
  VulnerabilityStatus,
  PolicyStatus,
  VendorStatus,
  FrameworkCode,
  VendorAssessmentStatus,
  AuditPlanStatus,
  FindingStatus,
  CapaStatus,
} from '@omnigrc/shared';

@Injectable()
export class MetricsService {
  private readonly overviewCache = new Map<string, { data: OverviewMetricsDto; expiresAt: number }>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly resourceAuthService: ResourceAuthorizationService,
    private readonly frameworkEntitlementsService: FrameworkEntitlementsService,
    private readonly frameworkCoverageService: FrameworkCoverageService,
    private readonly effectiveResolver: EffectiveServiceStateResolver,
  ) { }

  /**
   * Authoritative Single Source of Truth for Overview Metrics across all 7 GRC Domains.
   * All database calls are aggregated database-side and scoped by department/project context.
   * Entitlement-Aware: Optional module metrics are included ONLY when organization is entitled.
   */
  async getOverviewMetrics(authCtx: ResourceAuthContext): Promise<OverviewMetricsDto> {
    const cacheKey = `${authCtx.organizationId}:${authCtx.userId || 'anon'}:${authCtx.role || 'user'}`;
    const cached = this.overviewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    // Evaluate active capability entitlements for optional modules in parallel
    const [
      riskState,
      controlsState,
      coverageState,
      tasksState,
      auditsState,
      policiesState,
      vendorsState,
      vulnsState,
    ] = await Promise.all([
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'GRC_CORE_RISKS'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'GRC_CORE_CONTROLS'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'FRAMEWORK_COVERAGE'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'GRC_CORE_TASKS'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'BUSINESS_AUDITS'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'POLICIES_MODULE'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'VENDOR_RISK'),
      this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'VULNERABILITY_MGMT'),
    ]);

    const scopeWhere = await this.resourceAuthService.getScopeWhereClause(authCtx);
    const now = new Date();
    const in30Days = new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);

    // Obligation Predicate: cadence != 'ONE_OFF' OR obligationReference IS NOT NULL
    const obligationWhere: any = {
      ...scopeWhere,
      deletedAt: null,
      OR: [
        { cadence: { not: ObligationCadence.ONE_OFF } },
        { obligationReference: { not: null } },
      ],
    };

    // Parallel database query execution batch
    const [
      // Assets
      assetTotal,
      assetHigh,
      assetManaged,
      assetUnmanaged,
      assetByEnv,
      assetByType,
      // Vulnerabilities
      vulnTotal,
      vulnOpen,
      vulnOverdue,
      vulnResolved,
      vulnRiskAccepted,
      vulnBySeverity,
      // Policies
      policyTotal,
      policyByStatus,
      policyPublished,
      policyOverdueReview,
      // Vendors
      vendorTotal,
      vendorByCriticality,
      vendorByStatus,
      vendorRequiringReview,
      vendorAssessmentsOverdue,
      // Obligations
      obTotal,
      obUpcoming,
      obOverdue,
      obCompleted,
      // Audits
      auditPlansTotal,
      auditPlansByStatus,
      auditAssessmentCount,
      auditAvgScore,
      auditFindingsTotal,
      auditFindingsOpen,
      auditFindingsOverdue,
      auditFindingsBySeverity,
      auditCapaOpen,
      auditCapaByStatus,
      // Risks
      riskTotalOpen,
      riskHighBand,
      riskMediumBand,
      riskLowBand,
      riskByStatus,

      // Attention Bounded Queries
      overdueVulnList,
      overdueTaskList,
      overdueFindingList,
      overdueCapaList,
      overduePolicyList,
      overdueVendorAssessmentList,

      // Authoritative Risk Heatmap database-level groupBy & High-Severity Risk drill-down
      riskHeatmapGroup,
      highSeverityRisksList,
      activeAssessmentsForAudit,
      pendingPolicyExceptionsCount,
    ] = await Promise.all([
      // Assets
      this.prisma.asset.count({ where: { ...scopeWhere, deletedAt: null } }),
      this.prisma.asset.count({ where: { ...scopeWhere, deletedAt: null, criticality: { in: ['HIGH', 'CRITICAL'] as any } } }),
      this.prisma.asset.count({ where: { ...scopeWhere, deletedAt: null, isManaged: true } }),
      this.prisma.asset.count({ where: { ...scopeWhere, deletedAt: null, isManaged: false } }),
      this.prisma.asset.groupBy({ by: ['environment'], where: { ...scopeWhere, deletedAt: null }, _count: true }),
      this.prisma.asset.groupBy({ by: ['type'], where: { ...scopeWhere, deletedAt: null }, _count: true }),

      // Vulnerabilities
      vulnsState.isAvailable ? this.prisma.vulnerability.count({ where: { ...scopeWhere, deletedAt: null } }) : Promise.resolve(0),
      vulnsState.isAvailable ? this.prisma.vulnerability.count({ where: { ...scopeWhere, deletedAt: null, status: { in: [VulnerabilityStatus.OPEN, VulnerabilityStatus.IN_REMEDIATION] } } }) : Promise.resolve(0),
      vulnsState.isAvailable ? this.prisma.vulnerability.count({ where: { ...scopeWhere, deletedAt: null, status: { in: [VulnerabilityStatus.OPEN, VulnerabilityStatus.IN_REMEDIATION] }, dueDate: { lt: now } } }) : Promise.resolve(0),
      vulnsState.isAvailable ? this.prisma.vulnerability.count({ where: { ...scopeWhere, deletedAt: null, status: VulnerabilityStatus.RESOLVED } }) : Promise.resolve(0),
      vulnsState.isAvailable ? this.prisma.vulnerability.count({ where: { ...scopeWhere, deletedAt: null, status: VulnerabilityStatus.RISK_ACCEPTED } }) : Promise.resolve(0),
      vulnsState.isAvailable ? this.prisma.vulnerability.groupBy({ by: ['severity'], where: { ...scopeWhere, deletedAt: null }, _count: true }) : Promise.resolve([]),

      // Policies
      policiesState.isAvailable ? this.prisma.policy.count({ where: { ...scopeWhere, deletedAt: null } }) : Promise.resolve(0),
      policiesState.isAvailable ? this.prisma.policy.groupBy({ by: ['status'], where: { ...scopeWhere, deletedAt: null }, _count: true }) : Promise.resolve([]),
      policiesState.isAvailable ? this.prisma.policy.count({ where: { ...scopeWhere, deletedAt: null, status: PolicyStatus.PUBLISHED } }) : Promise.resolve(0),
      policiesState.isAvailable ? this.prisma.policy.count({ where: { ...scopeWhere, deletedAt: null, status: PolicyStatus.PUBLISHED, reviewDate: { lt: now } } }) : Promise.resolve(0),

      // Vendors
      vendorsState.isAvailable ? this.prisma.vendor.count({ where: { ...scopeWhere, deletedAt: null } }) : Promise.resolve(0),
      vendorsState.isAvailable ? this.prisma.vendor.groupBy({ by: ['criticality'], where: { ...scopeWhere, deletedAt: null }, _count: true }) : Promise.resolve([]),
      vendorsState.isAvailable ? this.prisma.vendor.groupBy({ by: ['status'], where: { ...scopeWhere, deletedAt: null }, _count: true }) : Promise.resolve([]),
      vendorsState.isAvailable ? this.prisma.vendor.count({ where: { ...scopeWhere, deletedAt: null, status: VendorStatus.ACTIVE, nextReviewDate: { lt: now } } }) : Promise.resolve(0),
      vendorsState.isAvailable ? this.prisma.vendorAssessment.count({ where: { organizationId: authCtx.organizationId, status: VendorAssessmentStatus.OVERDUE } }) : Promise.resolve(0),

      // Obligations / Tasks
      tasksState.isAvailable ? this.prisma.complianceTask.count({ where: obligationWhere }) : Promise.resolve(0),
      tasksState.isAvailable ? this.prisma.complianceTask.count({ where: { ...obligationWhere, status: { not: TaskStatus.COMPLETE }, dueDate: { gte: now, lte: in30Days } } }) : Promise.resolve(0),
      tasksState.isAvailable ? this.prisma.complianceTask.count({ where: { ...obligationWhere, status: { not: TaskStatus.COMPLETE }, dueDate: { lt: now } } }) : Promise.resolve(0),
      tasksState.isAvailable ? this.prisma.complianceTask.count({ where: { ...obligationWhere, status: TaskStatus.COMPLETE } }) : Promise.resolve(0),

      // Audits
      auditsState.isAvailable ? this.prisma.auditPlan.count({ where: { ...scopeWhere } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditPlan.groupBy({ by: ['status'], where: { ...scopeWhere }, _count: true }) : Promise.resolve([]),
      auditsState.isAvailable ? this.prisma.auditAssessment.count({ where: { organizationId: authCtx.organizationId } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditAssessment.aggregate({ where: { organizationId: authCtx.organizationId }, _avg: { score: true } }) : Promise.resolve({ _avg: { score: null } }),
      auditsState.isAvailable ? this.prisma.auditFinding.count({ where: { organizationId: authCtx.organizationId } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditFinding.count({ where: { organizationId: authCtx.organizationId, status: { in: [FindingStatus.OPEN, FindingStatus.IN_REMEDIATION, FindingStatus.READY_FOR_VERIFICATION] } } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditFinding.count({ where: { organizationId: authCtx.organizationId, status: { in: [FindingStatus.OPEN, FindingStatus.IN_REMEDIATION] }, dueDate: { lt: now } } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditFinding.groupBy({ by: ['severity'], where: { organizationId: authCtx.organizationId, status: { in: [FindingStatus.OPEN, FindingStatus.IN_REMEDIATION, FindingStatus.READY_FOR_VERIFICATION] } }, _count: true }) : Promise.resolve([]),
      auditsState.isAvailable ? this.prisma.auditCapa.count({ where: { organizationId: authCtx.organizationId, status: { in: [CapaStatus.OPEN, CapaStatus.IN_PROGRESS] } } }) : Promise.resolve(0),
      auditsState.isAvailable ? this.prisma.auditCapa.groupBy({ by: ['status'], where: { organizationId: authCtx.organizationId }, _count: true }) : Promise.resolve([]),

      // Risks
      riskState.isAvailable ? this.prisma.risk.count({ where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] } } }) : Promise.resolve(0),
      riskState.isAvailable ? this.prisma.risk.count({ where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] }, score: { gte: 15 } } }) : Promise.resolve(0),
      riskState.isAvailable ? this.prisma.risk.count({ where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] }, score: { gte: 8, lt: 15 } } }) : Promise.resolve(0),
      riskState.isAvailable ? this.prisma.risk.count({ where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] }, score: { lt: 8 } } }) : Promise.resolve(0),
      riskState.isAvailable ? this.prisma.risk.groupBy({ by: ['status'], where: { ...scopeWhere, deletedAt: null }, _count: true }) : Promise.resolve([]),

      // Attention Bounded Queries
      vulnsState.isAvailable
        ? this.prisma.vulnerability.findMany({
          where: { ...scopeWhere, deletedAt: null, status: { in: [VulnerabilityStatus.OPEN, VulnerabilityStatus.IN_REMEDIATION] }, dueDate: { lt: now } },
          select: { id: true, title: true, severity: true, dueDate: true },
          take: 2,
          orderBy: { dueDate: 'asc' },
        })
        : Promise.resolve([]),
      tasksState.isAvailable
        ? this.prisma.complianceTask.findMany({
          where: { ...obligationWhere, status: { not: TaskStatus.COMPLETE }, dueDate: { lt: now } },
          select: { id: true, title: true, dueDate: true },
          take: 2,
          orderBy: { dueDate: 'asc' },
        })
        : Promise.resolve([]),
      auditsState.isAvailable
        ? this.prisma.auditFinding.findMany({
          where: { organizationId: authCtx.organizationId, status: { in: [FindingStatus.OPEN, FindingStatus.IN_REMEDIATION] }, dueDate: { lt: now } },
          select: { id: true, title: true, severity: true, dueDate: true },
          take: 2,
          orderBy: { dueDate: 'asc' },
        })
        : Promise.resolve([]),
      auditsState.isAvailable
        ? this.prisma.auditCapa.findMany({
          where: { organizationId: authCtx.organizationId, status: { in: [CapaStatus.OPEN, CapaStatus.IN_PROGRESS] }, dueDate: { lt: now } },
          select: { id: true, title: true, dueDate: true },
          take: 2,
          orderBy: { dueDate: 'asc' },
        })
        : Promise.resolve([]),
      policiesState.isAvailable
        ? this.prisma.policy.findMany({
          where: {
            ...scopeWhere,
            deletedAt: null,
            status: PolicyStatus.PUBLISHED,
            reviewDate: { lt: now },
          },
          select: { id: true, title: true, reviewDate: true },
          take: 2,
          orderBy: { reviewDate: 'asc' },
        })
        : Promise.resolve([]),
      vendorsState.isAvailable
        ? this.prisma.vendorAssessment.findMany({
          where: {
            organizationId: authCtx.organizationId,
            status: VendorAssessmentStatus.OVERDUE,
          },
          select: { id: true, title: true, vendor: { select: { name: true } } },
          take: 2,
          orderBy: { createdAt: 'asc' },
        })
        : Promise.resolve([]),

      // Authoritative Risk Heatmap Database-Level 5x5 GroupBy Aggregation
      riskState.isAvailable
        ? this.prisma.risk.groupBy({
          by: ['likelihood', 'impact'],
          where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] } },
          _count: true,
        })
        : Promise.resolve([] as Array<{ likelihood: number; impact: number; _count: number }>),

      // Top High-Severity Risks Query
      riskState.isAvailable
        ? this.prisma.risk.findMany({
          where: { ...scopeWhere, deletedAt: null, status: { in: ['OPEN', 'IN_TREATMENT'] }, score: { gte: 15 } },
          select: {
            id: true,
            title: true,
            likelihood: true,
            impact: true,
            score: true,
            status: true,
            owner: true,
            asset: { select: { name: true } },
          },
          take: 10,
          orderBy: { score: 'desc' },
        })
        : Promise.resolve([]),

      // Active Audit Assessments Query
      auditsState.isAvailable
        ? this.prisma.auditAssessment.findMany({
          where: { organizationId: authCtx.organizationId },
          select: {
            id: true,
            status: true,
            score: true,
            auditPlan: { select: { title: true } },
          },
          take: 5,
          orderBy: { createdAt: 'desc' },
        })
        : Promise.resolve([]),

      // Pending Policy Exceptions Query
      policiesState.isAvailable
        ? this.prisma.policyException.count({
          where: { organizationId: authCtx.organizationId, status: 'PENDING' },
        })
        : Promise.resolve(0),
    ]);

    // Fetch Entitled Frameworks ONLY if FRAMEWORK_COVERAGE & GRC_CORE_CONTROLS capabilities are active
    const isCoverageEntitled = coverageState.isAvailable && controlsState.isAvailable;
    const entitledFrameworkIds = isCoverageEntitled
      ? await this.frameworkEntitlementsService.getEntitledFrameworkIds(authCtx.organizationId)
      : [];
    const entitledFrameworks = entitledFrameworkIds.length > 0
      ? await this.prisma.framework.findMany({
        where: { id: { in: entitledFrameworkIds } },
        select: { id: true, code: true, name: true },
        orderBy: { code: 'asc' },
      })
      : [];

    const frameworkCoverage: EntitledFrameworkCoverageSummaryDto[] = await Promise.all(
      entitledFrameworks.map(async (fw) => {
        try {
          const res = await Promise.race([
            this.frameworkCoverageService.calculateCoverage(authCtx, fw.id),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Coverage timeout after 5000ms')), 5000)),
          ]);
          const totalRef = res.summary.totalReferences;
          return {
            frameworkId: fw.id,
            code: fw.code,
            name: fw.name,
            totalReferences: totalRef,
            covered: res.summary.covered,
            partial: res.summary.partial,
            notCovered: res.summary.notCovered,
            coveragePercentage: res.summary.coveragePercentage,
            status: totalRef === 0 ? ('EMPTY' as const) : ('COMPLETE' as const),
          };
        } catch (err: any) {
          return {
            frameworkId: fw.id,
            code: fw.code,
            name: fw.name,
            totalReferences: 0,
            covered: 0,
            partial: 0,
            notCovered: 0,
            coveragePercentage: 0,
            status: 'UNAVAILABLE' as const,
            errorMessage: err?.message || 'Coverage calculation timed out after 5000ms',
          };
        }
      }),
    );

    const anyUnavailable = frameworkCoverage.some((f) => f.status === 'UNAVAILABLE');
    const allUnavailable = frameworkCoverage.length > 0 && frameworkCoverage.every((f) => f.status === 'UNAVAILABLE');
    const frameworkCoverageStatus: 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'EMPTY' =
      entitledFrameworks.length === 0
        ? 'EMPTY'
        : allUnavailable
          ? 'UNAVAILABLE'
          : anyUnavailable
            ? 'PARTIAL'
            : 'COMPLETE';

    const HEADLINE_FRAMEWORK_CODES = new Set<string>([
      FrameworkCode.DPDP,
      FrameworkCode.ISO27001,
      FrameworkCode.SOC2,
      FrameworkCode.GDPR,
      FrameworkCode.ISO42001,
    ]);
    const headlineFrameworks = frameworkCoverage.filter((f) => HEADLINE_FRAMEWORK_CODES.has(f.code));
    const totalRefSummary = headlineFrameworks.reduce((sum, f) => sum + f.totalReferences, 0);
    const coveredRefSummary = headlineFrameworks.reduce((sum, f) => sum + f.covered, 0);
    const partialRefSummary = headlineFrameworks.reduce((sum, f) => sum + f.partial, 0);
    const notCoveredRefSummary = headlineFrameworks.reduce((sum, f) => sum + f.notCovered, 0);
    const overallCoveragePercentage = totalRefSummary > 0
      ? Math.round((coveredRefSummary / totalRefSummary) * 1000) / 10
      : 0;
    const totalControlsCount = this.prisma.control?.count
      ? await this.prisma.control.count({ where: { ...scopeWhere, deletedAt: null } })
      : 0;

    const controls: ControlCoverageMetricsDto = {
      total: totalControlsCount,
      covered: coveredRefSummary,
      partial: partialRefSummary,
      notCovered: notCoveredRefSummary,
      coveragePercentage: overallCoveragePercentage,
      isAvailable: controlsState.isAvailable && coverageState.isAvailable,
    };

    const assets: AssetMetricsDto = {
      total: assetTotal,
      criticalityHighCount: assetHigh,
      managedCount: assetManaged,
      unmanagedCount: assetUnmanaged,
      byEnvironment: Object.fromEntries(assetByEnv.map((g) => [g.environment, g._count])),
      byType: Object.fromEntries(assetByType.map((g) => [g.type, g._count])),
    };

    const vulnerabilities: VulnerabilityMetricsDto = {
      total: vulnTotal,
      openCount: vulnOpen,
      overdueCount: vulnOverdue,
      resolvedCount: vulnResolved,
      riskAcceptedCount: vulnRiskAccepted,
      bySeverity: Object.fromEntries(vulnBySeverity.map((g) => [g.severity, g._count])),
      isAvailable: vulnsState.isAvailable,
    };

    const policies: PolicyMetricsDto = {
      total: policyTotal,
      byStatus: Object.fromEntries(policyByStatus.map((g) => [g.status, g._count])),
      publishedCount: policyPublished,
      overdueReviewCount: policyOverdueReview,
      pendingExceptionsCount: pendingPolicyExceptionsCount,
      isAvailable: policiesState.isAvailable,
    };

    const vendors: VendorMetricsDto = {
      total: vendorTotal,
      byCriticality: Object.fromEntries(vendorByCriticality.map((g) => [g.criticality, g._count])),
      byStatus: Object.fromEntries(vendorByStatus.map((g) => [g.status, g._count])),
      requiringReviewCount: vendorRequiringReview,
      assessmentsOverdueCount: vendorAssessmentsOverdue,
      isAvailable: vendorsState.isAvailable,
    };

    let completionRate: number;
    if (!tasksState.isAvailable) {
      completionRate = 0;
    } else if (obTotal === 0) {
      completionRate = 100;
    } else {
      completionRate = Math.round((obCompleted / obTotal) * 100);
    }

    const obligations: ObligationMetricsDto = {
      total: obTotal,
      upcomingCount: obUpcoming,
      overdueCount: obOverdue,
      completedCount: obCompleted,
      completionRate,
      isAvailable: tasksState.isAvailable,
    };

    const activeAssessments = activeAssessmentsForAudit.map((a) => ({
      id: a.id,
      planTitle: a.auditPlan?.title || 'Audit Plan',
      status: a.status,
      score: a.score || 0,
    }));

    const audits: AuditMetricsDto = {
      totalPlans: auditPlansTotal,
      byPlanStatus: Object.fromEntries(auditPlansByStatus.map((g) => [g.status, g._count])),
      assessmentCount: auditAssessmentCount,
      overallAuditScore: Math.round(auditAvgScore._avg.score || 0),
      findingsTotal: auditFindingsTotal,
      findingsOpenCount: auditFindingsOpen,
      findingsOverdueCount: auditFindingsOverdue,
      findingsBySeverity: Object.fromEntries(auditFindingsBySeverity.map((g) => [g.severity, g._count])),
      capaOpenCount: auditCapaOpen,
      byCapaStatus: Object.fromEntries(auditCapaByStatus.map((g) => [g.status, g._count])),
      activeAssessments,
      isAvailable: auditsState.isAvailable,
    };

    // Authoritative 5x5 Heatmap Matrix construction via database-level GroupBy counts
    const matrix: HeatmapCellDto[] = [];
    for (let l = 1; l <= 5; l++) {
      for (let i = 1; i <= 5; i++) {
        const groupEntry = riskHeatmapGroup.find((g) => g.likelihood === l && g.impact === i);
        const count = groupEntry ? groupEntry._count : 0;
        const score = l * i;
        const scoreBand = score >= 15 ? RiskScoreBand.HIGH : score >= 8 ? RiskScoreBand.MEDIUM : RiskScoreBand.LOW;
        matrix.push({
          likelihood: l,
          impact: i,
          count,
          score,
          scoreBand,
        });
      }
    }

    const highSeverityRisks = highSeverityRisksList.map((r) => ({
      id: r.id,
      title: r.title,
      score: r.score,
      likelihood: r.likelihood,
      impact: r.impact,
      status: r.status,
      owner: r.owner,
      assetName: r.asset?.name || undefined,
    }));

    const risks: RiskMetricsDto = {
      totalOpen: riskTotalOpen,
      byScoreBand: {
        HIGH: riskHighBand,
        MEDIUM: riskMediumBand,
        LOW: riskLowBand,
      },
      byStatus: Object.fromEntries(riskByStatus.map((g) => [g.status, g._count])),
      heatmap: {
        matrix,
        totalOpenCount: riskTotalOpen,
      },
      highSeverityRisks,
      isAvailable: riskState.isAvailable,
    };

    const attentionRequired = [
      ...overdueVulnList.map((v) => ({
        id: v.id,
        domain: 'VULNERABILITY' as const,
        title: v.title,
        severityOrPriority: v.severity,
        dueDate: v.dueDate ? v.dueDate.toISOString() : undefined,
        targetView: 'vulnerabilities',
      })),
      ...overdueTaskList.map((t) => ({
        id: t.id,
        domain: 'OBLIGATION' as const,
        title: t.title,
        severityOrPriority: 'MEDIUM',
        dueDate: t.dueDate ? t.dueDate.toISOString() : undefined,
        targetView: 'board',
      })),
      ...overdueFindingList.map((f) => ({
        id: f.id,
        domain: 'AUDIT_FINDING' as const,
        title: f.title,
        severityOrPriority: f.severity,
        dueDate: f.dueDate ? f.dueDate.toISOString() : undefined,
        targetView: 'audits',
      })),
      ...overdueCapaList.map((c) => ({
        id: c.id,
        domain: 'CAPA' as const,
        title: c.title,
        severityOrPriority: 'HIGH',
        dueDate: c.dueDate ? c.dueDate.toISOString() : undefined,
        targetView: 'remediation',
      })),
      ...overduePolicyList.map((p) => ({
        id: p.id,
        domain: 'POLICY' as const,
        title: p.title,
        severityOrPriority: 'MEDIUM',
        dueDate: p.reviewDate ? p.reviewDate.toISOString() : undefined,
        targetView: 'policies',
      })),
      ...overdueVendorAssessmentList.map((va) => ({
        id: va.id,
        domain: 'VENDOR' as const,
        title: `${va.vendor?.name || 'Vendor'}: ${va.title}`,
        severityOrPriority: 'HIGH',
        targetView: 'vendors',
      })),
    ];

    const result: OverviewMetricsDto = {
      timestamp: new Date().toISOString(),
      organizationId: authCtx.organizationId,
      assets,
      vulnerabilities,
      policies,
      vendors,
      obligations,
      audits,
      risks,
      controls,
      frameworkCoverage,
      frameworkCoverageStatus,
      attentionRequired,
    };

    // Only cache when calculations are healthy/complete/partial to prevent caching failed attempts
    if (frameworkCoverageStatus !== 'UNAVAILABLE') {
      this.overviewCache.set(cacheKey, { data: result, expiresAt: Date.now() + 60000 });
    }
    return result;
  }

  /**
   * Returns the cached overview metrics entry for a given auth context, or null if absent/expired.
   * Used by tests to verify caching behaviour.
   */
  public getCachedOverviewMetrics(
    organizationId: string,
    userId: string,
    role: string,
  ): OverviewMetricsDto | null {
    const cacheKey = `${organizationId}:${userId || 'anon'}:${role || 'user'}`;
    const cached = this.overviewCache.get(cacheKey);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.data;
    }
    return null;
  }

  public clearOverviewCache(organizationId?: string): void {
    if (organizationId) {
      for (const key of this.overviewCache.keys()) {
        if (key.startsWith(`${organizationId}:`)) {
          this.overviewCache.delete(key);
        }
      }
    } else {
      this.overviewCache.clear();
    }
  }

  /**
   * Authoritative On-Demand Heatmap Cell Drill-down Detail Query.
   * Returns paginated/bounded risk items for a specific cell ONLY when explicitly requested by user.
   */
  async getHeatmapCellDetails(
    authCtx: ResourceAuthContext,
    likelihood: number,
    impact: number,
  ): Promise<HeatmapCellDetailsDto> {
    const riskState = await this.effectiveResolver.resolveEffectiveState(authCtx.organizationId, 'GRC_CORE_RISKS');
    if (!riskState.isAvailable) {
      return { likelihood, impact, total: 0, items: [] };
    }

    const scopeWhere = await this.resourceAuthService.getScopeWhereClause(authCtx);

    const [total, items] = await Promise.all([
      this.prisma.risk.count({
        where: {
          ...scopeWhere,
          deletedAt: null,
          status: { in: ['OPEN', 'IN_TREATMENT'] },
          likelihood,
          impact,
        },
      }),
      this.prisma.risk.findMany({
        where: {
          ...scopeWhere,
          deletedAt: null,
          status: { in: ['OPEN', 'IN_TREATMENT'] },
          likelihood,
          impact,
        },
        select: {
          id: true,
          title: true,
          score: true,
          likelihood: true,
          impact: true,
          status: true,
          owner: true,
          asset: { select: { name: true } },
        },
        take: 20,
        orderBy: { score: 'desc' },
      }),
    ]);

    return {
      likelihood,
      impact,
      total,
      items: items.map((r) => ({
        id: r.id,
        title: r.title,
        score: r.score,
        likelihood: r.likelihood,
        impact: r.impact,
        status: r.status,
        owner: r.owner,
        assetName: r.asset?.name || undefined,
      })),
    };
  }
}
