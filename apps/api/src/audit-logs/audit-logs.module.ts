import { Global, Module } from '@nestjs/common';
import { AuditLogsService } from './audit-logs.service';
import { AuditLogsController, AuditStreamAuthGuard } from './audit-logs.controller';

@Global()
@Module({
  controllers: [AuditLogsController],
  providers: [AuditLogsService, AuditStreamAuthGuard],
  exports: [AuditLogsService],
})
export class AuditLogsModule {}
