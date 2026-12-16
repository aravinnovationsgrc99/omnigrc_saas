import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceControlModule } from '../service-control/service-control.module';
import { ComplianceTasksModule } from '../compliance-tasks/compliance-tasks.module';
import { RisksModule } from '../risks/risks.module';
import { RegulatoryIntelligenceModule } from '../regulatory-intelligence/regulatory-intelligence.module';
import { ConsentPrismaService } from './consent-prisma.service';
import { ConsentService } from './consent.service';
import { ConsentIntegrationsService } from './consent-integrations.service';
import { ConsentController } from './consent.controller';
import { ConsentV1Controller } from './consent-v1.controller';
import {
  ConsentApiKeyGuard,
  ConsentApiKeyTenantInterceptor,
} from './consent-api-key.guard';

@Module({
  imports: [
    AuditLogsModule,
    ServiceControlModule,
    ComplianceTasksModule,
    RisksModule,
    RegulatoryIntelligenceModule,
  ],
  controllers: [ConsentController, ConsentV1Controller],
  providers: [
    ConsentPrismaService,
    ConsentService,
    ConsentIntegrationsService,
    ConsentApiKeyGuard,
    ConsentApiKeyTenantInterceptor,
  ],
  exports: [ConsentPrismaService, ConsentService, ConsentIntegrationsService],
})
export class ConsentModule {}
