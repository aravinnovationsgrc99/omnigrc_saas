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

function main(): void {
  if (process.env.NODE_ENV === 'production') {
    console.error('Refusing demo:reset when NODE_ENV=production.');
    process.exit(1);
  }

  const allowRemote = process.argv.includes('--allow-remote');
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

  const env = { ...process.env, DATABASE_URL: databaseUrl, DIRECT_URL: directUrl };
  const steps = [
    ['1/3 Applying Prisma migrations', 'npx prisma migrate deploy'],
    ['2/3 Seeding demo organization and posture', 'npx ts-node prisma/seed.ts'],
    ['3/3 Migrating framework references', 'npx ts-node prisma/migrate-framework-references.ts'],
  ];

  for (const [label, cmd] of steps) {
    console.log(`\n=== ${label} ===`);
    execSync(cmd, { cwd: apiDir, env, stdio: 'inherit' });
  }
  console.log('\ndemo:reset complete.');
}

main();
