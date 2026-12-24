import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { getRequiredSecret } from '@omnigrc/shared';
import { AuthService } from './auth.service';
import { AuthController } from './auth.controller';
import { OidcMfaController } from './oidc-mfa.controller';
import { MfaService } from './mfa.service';
import { OidcService } from './oidc.service';
import { JwtStrategy } from './strategies/jwt.strategy';
import { SamlStrategyStub } from './sso/saml.strategy';
import { RolesGuard } from './guards/roles.guard';
import { ResourceAuthorizationService } from './resource-authorization.service';
import { ResourceAuthorizationGuard } from './guards/resource-authorization.guard';
import { ServiceControlModule } from '../service-control/service-control.module';

@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'jwt' }),
    JwtModule.registerAsync({
      useFactory: () => ({
        secret: getRequiredSecret('JWT_SECRET'),
        signOptions: { expiresIn: '15m' },
      }),
    }),
    ServiceControlModule,
  ],
  controllers: [AuthController, OidcMfaController],
  providers: [AuthService, MfaService, OidcService, JwtStrategy, SamlStrategyStub, RolesGuard, ResourceAuthorizationService, ResourceAuthorizationGuard],
  exports: [AuthService, MfaService, OidcService, JwtStrategy, RolesGuard, ResourceAuthorizationService, ResourceAuthorizationGuard],
})
export class AuthModule {}
