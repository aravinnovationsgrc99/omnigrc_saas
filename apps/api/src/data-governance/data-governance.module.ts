import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthModule } from '../auth/auth.module';
import { ServiceControlModule } from '../service-control/service-control.module';
import { ApprovalEngineModule } from '../approval/approval-engine.module';
import { EvidenceVaultModule } from '../evidence/evidence-vault.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ComplianceTasksModule } from '../compliance-tasks/compliance-tasks.module';
import { ConsentModule } from '../consent/consent.module';
import { DataGovernanceService } from './data-governance.service';
import { DataGovernanceController } from './data-governance.controller';
import { BreachImpactService } from './breach-impact.service';
import { BreachImpactController } from './breach-impact.controller';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    AuthModule,
    ServiceControlModule,
    ApprovalEngineModule,
    EvidenceVaultModule,
    NotificationsModule,
    ComplianceTasksModule,
    ConsentModule,
  ],
  controllers: [DataGovernanceController, BreachImpactController],
  providers: [DataGovernanceService, BreachImpactService],
  exports: [DataGovernanceService, BreachImpactService],
})
export class DataGovernanceModule {}
