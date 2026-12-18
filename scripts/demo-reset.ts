import { PrismaClient } from '@prisma/client';
import { execSync } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function readEnvFallback(envPath: string): Record<string, string> {
  if (!fs.existsSync(envPath)) return {};
  const out: Record<string, string> = {};
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
    if (m && !line.trimStart().startsWith('#')) {
      out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

function assertLocalUrl(label: string, raw: string, allowRemote: boolean): void {
  let host: string;
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    console.error(`Invalid ${label} URL.`);
    process.exit(1);
  }
  if (!allowRemote && !LOCAL_HOSTS.has(host)) {
    console.error(`Refusing demo:reset against non-local ${label} host "${host}". Pass --allow-remote to override.`);
    process.exit(1);
  }
}

async function dropDemoOrg(dbUrl: string): Promise<void> {
  const orgId = '00000000-0000-0000-0000-000000000001';
  const prisma = new PrismaClient({ datasources: { db: { url: dbUrl } } });
  try {
    const tables = await prisma.$queryRaw<Array<{ schema: string; relname: string }>>`
      SELECT n.nspname AS schema, c.relname
      FROM pg_attribute a
      JOIN pg_class c ON a.attrelid = c.oid
      JOIN pg_namespace n ON c.relnamespace = n.oid
      WHERE n.nspname IN ('public', 'consent') AND c.relkind = 'r' AND a.attname = 'organizationId'
    `;
    let remaining = tables.map((t) => `"${t.schema}"."${t.relname}"`);
    for (let pass = 0; pass < 10 && remaining.length > 0; pass++) {
      const next: string[] = [];
      for (const qualifiedTable of remaining) {
        try {
          await prisma.$executeRawUnsafe(
            `DELETE FROM ${qualifiedTable} WHERE "organizationId" = $1`,
            orgId,
          );
        } catch {
          next.push(qualifiedTable);
        }
      }
      remaining = next;
    }
    if (remaining.length > 0) {
      throw new Error(`Could not clear demo org rows from: ${remaining.join(', ')}`);
    }
    await prisma.organization.deleteMany({ where: { id: orgId } });
  } finally {
    await prisma.$disconnect();
  }
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing demo:reset when NODE_ENV=production.');
    process.exit(1);
  }

  const allowRemote = process.argv.includes('--allow-remote');
  const isOffline = process.argv.includes('--offline');
  const apiDir = path.resolve(__dirname, '..', 'apps', 'api');
  const fileEnv = readEnvFallback(path.join(apiDir, '.env'));
  const databaseUrl = process.env.DATABASE_URL || fileEnv.DATABASE_URL;
  const directUrl = process.env.DIRECT_URL || (process.env.DATABASE_URL ? process.env.DATABASE_URL : fileEnv.DIRECT_URL) || databaseUrl;

  if (!databaseUrl) {
    console.error('DATABASE_URL is required for demo:reset.');
    process.exit(1);
  }

  assertLocalUrl('DATABASE_URL', databaseUrl, allowRemote);
  if (directUrl) assertLocalUrl('DIRECT_URL', directUrl, allowRemote);

  const consentDatabaseUrl =
    'CONSENT_DATABASE_URL' in process.env
      ? process.env.CONSENT_DATABASE_URL
      : fileEnv.CONSENT_DATABASE_URL;

  if (!consentDatabaseUrl) {
    console.error('CONSENT_DATABASE_URL is required for demo:reset (set it in environment or apps/api/.env).');
    process.exit(1);
  }
  assertLocalUrl('CONSENT_DATABASE_URL', consentDatabaseUrl, allowRemote);

  const env = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    DIRECT_URL: directUrl,
    CONSENT_DATABASE_URL: consentDatabaseUrl,
    CONSENT_HMAC_KEY: process.env.CONSENT_HMAC_KEY || fileEnv.CONSENT_HMAC_KEY,
    CONSENT_SECRET_ENC_KEY: process.env.CONSENT_SECRET_ENC_KEY || fileEnv.CONSENT_SECRET_ENC_KEY,
    CONSENT_SUBJECT_TOKEN_SECRET: process.env.CONSENT_SUBJECT_TOKEN_SECRET || fileEnv.CONSENT_SUBJECT_TOKEN_SECRET,
    DEMO_PASSWORD: process.env.DEMO_PASSWORD || fileEnv.DEMO_PASSWORD,
    ENABLE_MALWARE_SCANNER: process.env.ENABLE_MALWARE_SCANNER || fileEnv.ENABLE_MALWARE_SCANNER || 'true',
    CLAMAV_HOST: process.env.CLAMAV_HOST || fileEnv.CLAMAV_HOST || 'localhost',
    CLAMAV_PORT: process.env.CLAMAV_PORT || fileEnv.CLAMAV_PORT || '3310',
    ...(isOffline ? { OFFLINE_DEMO: 'true' } : {}),
  };
  const startedAt = Date.now();

  console.log('\n=== 1/6 Applying Prisma migrations ===');
  execSync('npx prisma migrate deploy', { cwd: apiDir, env, stdio: 'inherit' });
  const consentDirectUrl =
    process.env.CONSENT_DIRECT_URL ||
    fileEnv.CONSENT_DIRECT_URL ||
    (directUrl.includes('schema=')
      ? directUrl.replace(/schema=[^&]+/, 'schema=consent')
      : directUrl.includes('?')
        ? `${directUrl}&schema=consent`
        : `${directUrl}?schema=consent`);
  execSync('npx prisma migrate deploy --schema=prisma/consent/schema.prisma', {
    cwd: apiDir,
    env: { ...env, CONSENT_DATABASE_URL: consentDirectUrl },
    stdio: 'inherit',
  });

  console.log('\n=== 2/6 Dropping demo organization data ===');
  await dropDemoOrg(directUrl || databaseUrl);

  const steps: [string, string][] = [
    ['3/6 Ingesting framework catalog', 'npx ts-node prisma/ingest-framework-catalog.ts'],
    ['4/6 Importing NIST frameworks (skips if unchanged)', 'npx ts-node -P tsconfig.json ../../scripts/import-nist.ts'],
    ['5/6 Migrating framework references', 'npx ts-node prisma/migrate-framework-references.ts'],
    ['6/6 Seeding demo organization and posture', 'npx ts-node prisma/seed.ts'],
  ];

  for (const [label, cmd] of steps) {
    console.log(`\n=== ${label} ===`);
    const stepEnv = cmd.includes('seed.ts')
      ? { ...env, CONSENT_DATABASE_URL: consentDirectUrl }
      : env;
    execSync(cmd, { cwd: apiDir, env: stepEnv, stdio: 'inherit' });
  }
  const elapsedSec = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`\ndemo:reset complete in ${elapsedSec}s.`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
