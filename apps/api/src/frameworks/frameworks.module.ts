import { Module, forwardRef, OnModuleInit } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { FrameworksService } from './frameworks.service';
import { FrameworksController } from './frameworks.controller';
import { FrameworkEntitlementsService } from './framework-entitlements.service';
import { FrameworkCoverageService } from './framework-coverage.service';
import { FrameworkEntitlementGuard } from './guards/framework-entitlement.guard';
import {
  PlatformOperatorGuard,
  assertFrameworkOperatorSecretsConfigured,
} from './guards/platform-operator.guard';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { ServiceControlModule } from '../service-control/service-control.module';

@Module({
  imports: [
    PrismaModule,
    AuditLogsModule,
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: process.env.JWT_SECRET,
      }),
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
export class FrameworksModule implements OnModuleInit {
  onModuleInit() {
    assertFrameworkOperatorSecretsConfigured();
  }
}
