import { NestFactory } from '@nestjs/core';
import { ValidationPipe, Logger } from '@nestjs/common';
import { AppModule } from './app.module';
import helmet from 'helmet';
import { getRequiredSecret } from '@omnigrc/shared';
import { assertFrameworkOperatorSecretsConfigured } from './frameworks/guards/platform-operator.guard';
import {
  getRequiredConsentHmacKey,
  getRequiredConsentSecretEncKey,
} from './consent/consent-crypto.util';

import { parseTrustProxyHops } from './common/proxy-config';

const logger = new Logger('DataPlaneBootstrap');

async function bootstrap() {
  assertFrameworkOperatorSecretsConfigured();
  const app = await NestFactory.create(AppModule);
  const trustProxyHops = parseTrustProxyHops(process.env.TRUST_PROXY_HOPS);
  (app as any).set('trust proxy', trustProxyHops);
  logger.log(`Express trust proxy configured: ${trustProxyHops === false ? 'disabled (0 hops)' : `${trustProxyHops} hop(s)`}`);
  app.enableShutdownHooks();

  // Phase 10 Security: Apply HTTP security headers via helmet.
  // Covers: X-Frame-Options, X-Content-Type-Options, Referrer-Policy,
  // X-XSS-Protection, Strict-Transport-Security, Content-Security-Policy basics.
  // Content-Security-Policy is disabled because this is an API server (no HTML), not a web app.
  app.use(
    helmet({
      contentSecurityPolicy: false, // API server — no HTML served from this origin
    }),
  );

  const rawFrontendUrls = process.env.FRONTEND_URL
    ? process.env.FRONTEND_URL.split(',').map((url) => url.trim().replace(/\/+$/, ''))
    : [];

  const rawAppUrl = process.env.APP_URL
    ? [process.env.APP_URL.trim().replace(/\/+$/, '')]
    : [];

  const defaultOrigins = [
    'http://localhost:3000',
    'http://127.0.0.1:3000',
    'http://localhost:3002',
    'http://127.0.0.1:3002',
    'https://app.omnigrc.co',
    'https://control.omnigrc.co',
    ...rawAppUrl,
    ...rawFrontendUrls,
  ].filter((url): url is string => typeof url === 'string' && url.length > 0);

  const allowedOrigins = Array.from(new Set(defaultOrigins));

  app.enableCors((req: any, callback: any) => {
    const reqUrl: string = req.url || '';
    if (reqUrl.startsWith('/v1/consent')) {
      // Delegated to ConsentApiKeyGuard & ConsentV1Controller OPTIONS handler
      return callback(null, { origin: false, preflightContinue: req.method === 'OPTIONS' });
    }

    const originHeader: string | undefined = req.headers?.origin;
    if (!originHeader) {
      return callback(null, { origin: true, credentials: true });
    }
    const normalizedOrigin = originHeader.trim().replace(/\/+$/, '');
    const isAllowed = allowedOrigins.includes(normalizedOrigin);
    if (!isAllowed) {
      logger.warn(`[CORS] Blocked request from unauthorized origin: ${originHeader}`);
      return callback(null, { origin: false });
    }
    return callback(null, { origin: true, credentials: true });
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      transform: true,
      forbidNonWhitelisted: true,
    }),
  );

  // Fail fast at startup when required JWT/M2M/Consent encryption secrets are unset.
  getRequiredSecret('JWT_SECRET');
  getRequiredSecret('JWT_REFRESH_SECRET');
  getRequiredSecret('CONTROL_PLANE_PROVISIONING_SECRET', 'CONTROL_PLANE_M2M_SECRET');
  getRequiredConsentHmacKey();
  getRequiredConsentSecretEncKey();

  const port = process.env.PORT || 3001;
  await app.listen(port, '0.0.0.0');
  logger.log(`OMNiGRC API is listening on 0.0.0.0:${port}`);
}
bootstrap();

