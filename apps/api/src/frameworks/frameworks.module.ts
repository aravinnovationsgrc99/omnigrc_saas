import { Module, forwardRef } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { FrameworksService } from './frameworks.service';
import { FrameworksController } from './frameworks.controller';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { FrameworkEntitlementGuard } from './guards/framework-entitlement.guard';
import { PlatformOperatorGuard } from './guards/platform-operator.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceControlModule } from '../service-control/service-control.module';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    JwtModule.register({
      secret: process.env.JWT_SECRET || 'omnigrc-dev-secret-key-change-in-prod',
    }),
    forwardRef(() => AuthModule),
    forwardRef(() => ServiceControlModule),
  ],
  providers: [
    FrameworksService,
    FrameworkEntitlementsService,
    FrameworkCoverageService,
    FrameworkEntitlementGuard,
    PlatformOperatorGuard,
  ],
  controllers: [FrameworksController],
  exports: [
    FrameworksService,
    FrameworkEntitlementsService,
    FrameworkCoverageService,
    FrameworkEntitlementGuard,
    PlatformOperatorGuard,
  ],
})
export class FrameworksModule {}
