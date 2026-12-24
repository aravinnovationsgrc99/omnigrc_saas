import {
  Injectable,
  Logger,
  OnModuleInit,
  OnModuleDestroy,
  ForbiddenException,
  BadRequestException,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'async_hooks';
import { PrismaClient } from '@prisma/consent-client';
import { TenantContext } from '../tenant/tenant.context';

export const CONSENT_TENANT_MODELS = [
  'Purpose',
  'Notice',
  'Subject',
  'ConsentEvent',
  'ConsentState',
  'ConsentAuditOutbox',
  'ConsentApiKey',
  'ConsentTokenNonce',
  'ConsentIntegration',
  'ConsentOutboxEvent',
  'ConsentDelivery',
  'ConsentAcknowledgement',
  'ConsentDsrRequest',
  'ConsentDsrSystemAction',
  'ConsentOrgSettings',
  'ConsentExport',
  'ConsentPurposeDeviation',
  'ConsentCheckpoint',
  'DsrPurposeSystemPreference',
];

const CONSENT_DELEGATE_NAMES = new Set(
  CONSENT_TENANT_MODELS.map((m) => m.charAt(0).toLowerCase() + m.slice(1)),
);

const MUTABLE_BLOCKED_ACTIONS = new Set([
  'update',
  'updateMany',
  'upsert',
  'delete',
  'deleteMany',
]);

function resolveConsentDatabaseUrl(): string | undefined {
  if (process.env.CONSENT_DATABASE_URL) {
    return process.env.CONSENT_DATABASE_URL;
  }
  const base = process.env.DATABASE_URL || process.env.DIRECT_URL;
  if (!base) return undefined;
  if (base.includes('schema=')) {
    return base.replace(/schema=[^&]+/, 'schema=consent');
  }
  return base.includes('?') ? `${base}&schema=consent` : `${base}?schema=consent`;
}

const APPEND_ONLY_MODELS = new Set(['ConsentEvent', 'ConsentAcknowledgement']);

export async function consentTenantScopingMiddleware(
  params: any,
  next: (params: any) => Promise<any>,
) {
  if (params.model && APPEND_ONLY_MODELS.has(params.model) && MUTABLE_BLOCKED_ACTIONS.has(params.action)) {
    throw new BadRequestException(
      `${params.model} ledger is append-only; updates and deletes are prohibited.`,
    );
  }

  if (!params.model || !CONSENT_TENANT_MODELS.includes(params.model)) {
    return next(params);
  }

  const isSystem = TenantContext.isSystemContext();
  const orgId = TenantContext.getOrganizationId();

  if (!isSystem && !orgId) {
    throw new ForbiddenException(
      `Tenant context missing: access to tenant-scoped model "${params.model}" denied.`,
    );
  }

  if (isSystem) {
    return next(params);
  }

  if (params.action === 'findUnique') {
    params.action = 'findFirst';
    if (params.args?.where) {
      for (const key of Object.keys(params.args.where)) {
        const val = params.args.where[key];
        if (val && typeof val === 'object' && !Array.isArray(val) && !(val instanceof Date)) {
          delete params.args.where[key];
          Object.assign(params.args.where, val);
        }
      }
    }
  }

  const isWhereScopedAction = [
    'findFirst',
    'findMany',
    'count',
    'aggregate',
    'groupBy',
    'update',
    'updateMany',
    'delete',
    'deleteMany',
  ].includes(params.action);

  if (isWhereScopedAction) {
    params.args = params.args || {};
    params.args.where = params.args.where || {};
    if (
      params.args.where.organizationId &&
      typeof params.args.where.organizationId === 'string' &&
      params.args.where.organizationId !== orgId
    ) {
      throw new ForbiddenException(
        `Tenant isolation violation: cannot query cross-tenant data for "${params.model}".`,
      );
    }
    params.args.where.organizationId = orgId;
  } else if (params.action === 'create') {
    params.args = params.args || {};
    params.args.data = params.args.data || {};
    if (params.args.data.organizationId && params.args.data.organizationId !== orgId) {
      throw new ForbiddenException(
        `Tenant isolation violation: cannot create record in another organization for "${params.model}".`,
      );
    }
    params.args.data.organizationId = orgId;
  } else if (params.action === 'createMany') {
    params.args = params.args || {};
    if (Array.isArray(params.args.data)) {
      params.args.data = params.args.data.map((item: any) => {
        if (item.organizationId && item.organizationId !== orgId) {
          throw new ForbiddenException(
            `Tenant isolation violation: cross-tenant bulk insert blocked for "${params.model}".`,
          );
        }
        return { ...item, organizationId: orgId };
      });
    }
  } else if (params.action === 'upsert') {
    params.args = params.args || {};
    params.args.where = params.args.where || {};
    params.args.where.organizationId = orgId;
    if (params.args.create) {
      if (params.args.create.organizationId && params.args.create.organizationId !== orgId) {
        throw new ForbiddenException(
          `Tenant isolation violation: cross-tenant upsert blocked for "${params.model}".`,
        );
      }
      params.args.create.organizationId = orgId;
    }
    if (params.args.update && 'organizationId' in params.args.update) {
      delete params.args.update.organizationId;
    }
  }

  return next(params);
}

@Injectable()
export class ConsentPrismaService
  extends PrismaClient
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(ConsentPrismaService.name);
  private readonly consentTxStorage = new AsyncLocalStorage<any>();

  constructor() {
    const url = resolveConsentDatabaseUrl();
    super(
      url
        ? { datasources: { db: { url } } }
        : undefined,
    );

    this.$use(consentTenantScopingMiddleware);

    return new Proxy(this, {
      get: (target, prop, receiver) => {
        const tx = target.consentTxStorage.getStore();
        if (tx && typeof prop === 'string' && !prop.startsWith('$') && prop in tx) {
          return tx[prop];
        }
        const value = Reflect.get(target, prop, receiver);
        if (
          !tx &&
          typeof prop === 'string' &&
          !prop.startsWith('$') &&
          CONSENT_DELEGATE_NAMES.has(prop) &&
          value &&
          typeof value === 'object'
        ) {
          const orgId = TenantContext.getOrganizationId();
          if (orgId && !TenantContext.isSystemContext()) {
            return new Proxy(value, {
              get: (delegateTarget, methodProp, delegateReceiver) => {
                const method = Reflect.get(delegateTarget, methodProp, delegateReceiver);
                if (typeof method !== 'function' || typeof methodProp !== 'string') {
                  return method;
                }
                return (...args: any[]) =>
                  receiver.withTenantTransaction((innerTx: any) =>
                    innerTx[prop][methodProp](...args),
                  );
              },
            });
          }
        }
        return value;
      },
    });
  }

  async withTenantTransaction<T>(callback: (tx?: any) => Promise<T>): Promise<T> {
    const activeTx = this.consentTxStorage.getStore();
    if (activeTx) {
      return callback(activeTx);
    }

    const orgId = TenantContext.getOrganizationId();
    if (!orgId || TenantContext.isSystemContext()) {
      return callback(this);
    }

    return super.$transaction(
      async (tx) => {
        await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true);`, orgId);
        return this.consentTxStorage.run(tx, () => callback(tx));
      },
      { maxWait: 10000, timeout: 30000 },
    );
  }

  override async $transaction(arg: any, options?: any): Promise<any> {
    const activeTx = this.consentTxStorage.getStore();
    if (activeTx && typeof arg === 'function') {
      return arg(activeTx);
    }
    if (typeof arg === 'function') {
      const orgId = TenantContext.getOrganizationId();
      if (orgId && !TenantContext.isSystemContext()) {
        return super.$transaction(
          async (tx) => {
            await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true);`, orgId);
            return this.consentTxStorage.run(tx, () => arg(tx));
          },
          options || { maxWait: 10000, timeout: 30000 },
        );
      }
    }
    return super.$transaction(arg, options);
  }

  async onModuleInit() {
    await this.$connect();
    try {
      const rows = await this.$queryRawUnsafe<
        Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>
      >(
        `SELECT current_user::text AS current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`,
      );
      const row = rows?.[0];
      if (row) {
        if (row.rolsuper || row.rolbypassrls) {
          this.logger.warn(
            `[SECURITY WARNING] Consent DB role "${row.current_user}" has privileged attributes (rolsuper=${row.rolsuper}, rolbypassrls=${row.rolbypassrls}). Use omnigrc_consent_app.`,
          );
        } else {
          this.logger.log(
            `Consent database role "${row.current_user}" verified: rolsuper=${row.rolsuper}, rolbypassrls=${row.rolbypassrls} (row-level security enforced).`,
          );
        }
      }
    } catch (error: any) {
      this.logger.warn(`Could not verify consent database role privileges: ${error?.message || 'unknown error'}`);
    }
  }

  async resolveActiveApiKeyByHash(keyHash: string): Promise<{
    id: string;
    organizationId: string;
    name: string;
    type: 'PUBLISHABLE' | 'SECRET';
    allowedOrigins: string[];
    registeredPurposes: string[];
    scopes: string[];
    rateLimitPerMin: number;
    status: string;
  } | null> {
    const rows = await this.$queryRawUnsafe<
      Array<{
        id: string;
        organizationId: string;
        type: 'PUBLISHABLE' | 'SECRET';
        allowedOrigins: string[];
        rateLimitPerMin: number;
        status: string;
      }>
    >(`SELECT * FROM resolve_active_consent_api_key($1)`, keyHash);
    const row = rows?.[0];
    if (!row) return null;
    const extra = await TenantContext.run({ organizationId: row.organizationId }, () =>
      this.consentApiKey.findFirst({
        where: { id: row.id },
        select: { name: true, registeredPurposes: true, scopes: true },
      }),
    );
    return {
      ...row,
      name: extra?.name || row.id,
      registeredPurposes: extra?.registeredPurposes || [],
      scopes: extra?.scopes || [],
    };
  }

  async isOriginAllowlistedForPublishableKey(origin: string): Promise<boolean> {
    const rows = await this.$queryRawUnsafe<Array<{ allowed: boolean }>>(
      `SELECT is_consent_origin_allowlisted($1) AS allowed`,
      origin.trim().replace(/\/+$/, ''),
    );
    return Boolean(rows?.[0]?.allowed);
  }

  async onModuleDestroy() {
    await this.$disconnect();
  }
}
