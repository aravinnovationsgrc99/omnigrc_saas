import { Module } from '@nestjs/common';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ConsentPrismaService } from './consent-prisma.service';
import { ConsentService } from './consent.service';
import { ConsentController } from './consent.controller';

@Module({
  imports: [AuditLogsModule],
  controllers: [ConsentController],
  providers: [ConsentPrismaService, ConsentService],
  exports: [ConsentPrismaService, ConsentService],
})
export class ConsentModule {}
