import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceControlModule } from '../service-control/service-control.module';
import { LicenseVerificationModule } from '../license-verification/license-verification.module';
import { ComplianceTasksModule } from '../compliance-tasks/compliance-tasks.module';
import { RisksModule } from '../risks/risks.module';
import { RegulatoryIntelligenceModule } from '../regulatory-intelligence/regulatory-intelligence.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { EvidenceVaultModule } from '../evidence/evidence-vault.module';
import { IncidentsModule } from '../incidents/incidents.module';
import { ApprovalEngineModule } from '../approval/approval-engine.module';
import { ConsentPrismaService } from './consent-prisma.service';
import { ConsentService } from './consent.service';
import { ConsentIntegrationsService } from './consent-integrations.service';
import { ConsentGovernanceService } from './consent-governance.service';
import { ConsentStandaloneService } from './consent-standalone.service';
import { ConsentController } from './consent.controller';
import { ConsentV1Controller } from './consent-v1.controller';
import {
  ConsentApiKeyGuard,
  ConsentApiKeyTenantInterceptor,
} from './consent-api-key.guard';
import { ConsentLicenseGuard } from './consent-license.guard';

@Module({
  imports: [
    AuditLogsModule,
    ServiceControlModule,
    LicenseVerificationModule,
    ComplianceTasksModule,
    RisksModule,
    RegulatoryIntelligenceModule,
    NotificationsModule,
    EvidenceVaultModule,
    IncidentsModule,
    ApprovalEngineModule,
  ],
  controllers: [ConsentController, ConsentV1Controller],
  providers: [
    ConsentPrismaService,
    ConsentService,
    ConsentIntegrationsService,
    ConsentGovernanceService,
    ConsentStandaloneService,
    ConsentApiKeyGuard,
    ConsentApiKeyTenantInterceptor,
    ConsentLicenseGuard,
  ],
  exports: [
    ConsentPrismaService,
    ConsentService,
    ConsentIntegrationsService,
    ConsentGovernanceService,
    ConsentStandaloneService,
  ],
})
export class ConsentModule {}
