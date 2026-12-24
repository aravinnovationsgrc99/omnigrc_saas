import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { APP_INTERCEPTOR, APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';
import { PrismaModule } from './prisma/prisma.module';
import { TenantModule } from './tenant/tenant.module';
import { AuthModule } from './auth/auth.module';
import { RegionalPodsModule } from './regional-pods/regional-pods.module';
import { AuditLogsModule } from './audit-logs/audit-logs.module';
import { AssetsModule } from './assets/assets.module';
import { RisksModule } from './risks/risks.module';
import { ControlsModule } from './controls/controls.module';
import { ComplianceTasksModule } from './compliance-tasks/compliance-tasks.module';
import { NotificationsModule } from './notifications/notifications.module';
import { IntegrationsModule } from './integrations/integrations.module';
import { HealthModule } from './health/health.module';
import { LicenseVerificationModule } from './license-verification/license-verification.module';
import { RequestContextMiddleware } from './common/middleware/request-context.middleware';
import { SentryInterceptor } from './common/interceptors/sentry.interceptor';
import { TenantTransactionInterceptor } from './tenant/tenant-transaction.interceptor';
import { LicenseWriteGuard } from './common/guards/license-write.guard';
import { RiskControlsModule } from './risk-controls/risk-controls.module';
import { PolicyControlsModule } from './policy-controls/policy-controls.module';

import { VendorsModule } from './vendors/vendors.module';
import { VulnerabilitiesModule } from './vulnerabilities/vulnerabilities.module';
import { PoliciesModule } from './policies/policies.module';
import { BusinessAuditsModule } from './business-audits/business-audits.module';
import { MetricsModule } from './metrics/metrics.module';
import { DashboardModule } from './dashboard/dashboard.module';
import { ReportsModule } from './reports/reports.module';

import { RemediationModule } from './remediation/remediation.module';
import { EvidenceVaultModule } from './evidence/evidence-vault.module';
import { IncidentsModule } from './incidents/incidents.module';
import { FrameworksModule } from './frameworks/frameworks.module';
import { MsspAdminModule } from './mssp-admin/mssp-admin.module';
import { DepartmentsModule } from './departments/departments.module';
import { ProjectsModule } from './projects/projects.module';
import { OrganizationMembersModule } from './organization-members/organization-members.module';
import { ApprovalEngineModule } from './approval/approval-engine.module';
import { DocumentIntelligenceModule } from './document-intelligence/document-intelligence.module';
import { WorkflowModule } from './workflow/workflow.module';
import { ProvisioningModule } from './provisioning/provisioning.module';
import { OrganizationControlModule } from './organization-control/organization-control.module';
import { OrganizationControlStateGuard } from './common/guards/organization-control-state.guard';
import { ServiceControlModule } from './service-control/service-control.module';
import { ServiceCapabilityGuard } from './common/guards/service-capability.guard';
import { RegulatoryIntelligenceModule } from './regulatory-intelligence/regulatory-intelligence.module';
import { DirectoryIntegrationModule } from './directory/directory-integration.module';
import { ConsentModule } from './consent/consent.module';
import { DataGovernanceModule } from './data-governance/data-governance.module';
import { AccessGovernanceModule } from './access-governance/access-governance.module';

@Module({
  imports: [
    ...(process.env.SCHEDULER_ENABLED !== 'false' ? [ScheduleModule.forRoot()] : []),
    // Phase 10 Security: Global rate limiting to prevent brute force attacks.
    // Auth-specific routes apply tighter limits via @Throttle() decorators.
    ThrottlerModule.forRoot([
      {
        name: 'default',
        ttl: 60000, // 60 seconds window
        limit: 500,  // 500 requests per 60s per IP for multi-widget SPA navigation
      },
    ]),
    PrismaModule,
    TenantModule,
    AuthModule,
    RegionalPodsModule,
    AuditLogsModule,
    AssetsModule,
    RisksModule,
    ControlsModule,
    RiskControlsModule,
    PolicyControlsModule,
    ComplianceTasksModule,
    NotificationsModule,
    IntegrationsModule,
    HealthModule,
    LicenseVerificationModule,
    VendorsModule,
    VulnerabilitiesModule,
    PoliciesModule,
    BusinessAuditsModule,
    MetricsModule,
    DashboardModule,
    ReportsModule,
    RemediationModule,
    EvidenceVaultModule,
    IncidentsModule,
    FrameworksModule,
    MsspAdminModule,
    DepartmentsModule,
    ProjectsModule,
    OrganizationMembersModule,
    ApprovalEngineModule,
    DocumentIntelligenceModule,
    WorkflowModule,
    ProvisioningModule,
    OrganizationControlModule,
    ServiceControlModule,
    RegulatoryIntelligenceModule,
    DirectoryIntegrationModule,
    ConsentModule,
    DataGovernanceModule,
    AccessGovernanceModule,
  ],
  providers: [
    {
      provide: APP_INTERCEPTOR,
      useClass: SentryInterceptor,
    },
    {
      provide: APP_INTERCEPTOR,
      useClass: TenantTransactionInterceptor,
    },
    // Phase 10 Security: Apply global rate limiting guard before other guards.
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    {
      provide: APP_GUARD,
      useClass: OrganizationControlStateGuard,
    },
    {
      provide: APP_GUARD,
      useClass: ServiceCapabilityGuard,
    },
    {
      provide: APP_GUARD,
      useClass: LicenseWriteGuard,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    consumer.apply(RequestContextMiddleware).forRoutes('*');
  }
}
