import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceControlModule } from '../service-control/service-control.module';
import { ConsentPrismaService } from './consent-prisma.service';
import { ConsentService } from './consent.service';
import { ConsentController } from './consent.controller';
import { ConsentV1Controller } from './consent-v1.controller';
import {
  ConsentApiKeyGuard,
  ConsentApiKeyTenantInterceptor,
} from './consent-api-key.guard';

@Module({
  imports: [AuditLogsModule, ServiceControlModule],
  controllers: [ConsentController, ConsentV1Controller],
  providers: [
    ConsentPrismaService,
    ConsentService,
    ConsentApiKeyGuard,
    ConsentApiKeyTenantInterceptor,
  ],
  exports: [ConsentPrismaService, ConsentService],
})
export class ConsentModule {}
