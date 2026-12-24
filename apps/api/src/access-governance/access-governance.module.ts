import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { AuthModule } from '../auth/auth.module';
import { ApprovalEngineModule } from '../approval/approval-engine.module';
import { ComplianceTasksModule } from '../compliance-tasks/compliance-tasks.module';
import { RisksModule } from '../risks/risks.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { ConsentModule } from '../consent/consent.module';
import { AccessGovernanceService } from './access-governance.service';
import { AccessGovernanceController } from './access-governance.controller';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    AuthModule,
    ApprovalEngineModule,
    ComplianceTasksModule,
    RisksModule,
    NotificationsModule,
    ConsentModule,
  ],
  controllers: [AccessGovernanceController],
  providers: [AccessGovernanceService],
  exports: [AccessGovernanceService],
})
export class AccessGovernanceModule {}
