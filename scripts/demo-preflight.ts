import { PrismaClient } from '@prisma/client';
import * as net from 'net';
import * as fs from 'fs';
import * as path from 'path';
import { DEFAULT_GEMINI_MODEL } from '@omnigrc/shared';

function loadEnvFile(envPath: string): void {
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.+?)\s*$/);
    if (m && !line.trimStart().startsWith('#') && !process.env[m[1]]) {
      process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

function tcpProbe(host: string, port: number, payload: string, expected: string, timeoutMs = 4000): Promise<string> {
  return new Promise((resolve, reject) => {
    const sock = net.createConnection({ host, port });
    let data = '';
    const timer = setTimeout(() => {
      sock.destroy();
      reject(new Error(`Timeout after ${timeoutMs}ms`));
    }, timeoutMs);
    sock.on('connect', () => sock.write(payload));
    sock.on('data', (chunk) => {
      data += chunk.toString('utf8');
      if (data.includes(expected)) {
        clearTimeout(timer);
        sock.end();
        resolve(data.trim());
      }
    });
    sock.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
}

function reportStatus(status: 'GREEN' | 'YELLOW' | 'RED', label: string, detail: string): boolean {
  const color = status === 'GREEN' ? '\x1b[32mGREEN\x1b[0m' : status === 'YELLOW' ? '\x1b[33mYELLOW\x1b[0m' : '\x1b[31mRED\x1b[0m';
  console.log(`[${color}] ${label}: ${detail}`);
  return status !== 'RED';
}

function report(ok: boolean, label: string, detail: string): boolean {
  return reportStatus(ok ? 'GREEN' : 'RED', label, detail);
}

async function main() {
  loadEnvFile(path.resolve(__dirname, '../apps/api/.env'));
  loadEnvFile(path.resolve(__dirname, '../.env'));

  console.log(`=== OMNiGRC Demo Preflight ===`);
  console.log(`Date/Time: ${new Date().toISOString()} (${new Date().toString()})`);

  let allOk = true;

  const isDemoLocal = process.env.DEMO_LOCAL === 'true';

  // 1. Main Database & Role Check
  const prisma = new PrismaClient();
  try {
    await prisma.$queryRaw`SELECT 1`;
    const mainCurRows = (await prisma.$queryRawUnsafe(
      `SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`,
    )) as Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>;
    const mainCur = mainCurRows[0];
    const mainPrivileged = !mainCur || mainCur.rolsuper || mainCur.rolbypassrls;
    const mainStatus: 'GREEN' | 'YELLOW' | 'RED' = !mainPrivileged
      ? 'GREEN'
      : isDemoLocal
        ? 'YELLOW'
        : 'RED';
    allOk =
      reportStatus(
        mainStatus,
        'Database (Postgres) & Role',
        mainPrivileged
          ? `current_user=${mainCur?.current_user} (rolsuper=${mainCur?.rolsuper}, rolbypassrls=${mainCur?.rolbypassrls}) — ${
              isDemoLocal
                ? 'privileged role tolerated because DEMO_LOCAL=true (local dev only)'
                : 'RLS bypassed by superuser/BYPASSRLS role; use restricted omnigrc_app role or set DEMO_LOCAL=true'
            }`
          : `Connected as restricted role "${mainCur.current_user}" (rolsuper=false, rolbypassrls=false)`,
      ) && allOk;

    // 2. Licence & Enforcement Flags
    const lic = await prisma.systemLicenseState.findFirst({
      where: { organizationId: '00000000-0000-0000-0000-000000000001' },
    });
    const enforceDev = process.env.ENFORCE_LICENSE_IN_DEV === 'true' || process.env.NODE_ENV === 'production';
    const licOk = Boolean(lic?.signedArtifactJson) && enforceDev;
    allOk = report(
      licOk,
      'Licence & Enforcement',
      `artifactPresent=${Boolean(lic?.signedArtifactJson)}, NODE_ENV=${process.env.NODE_ENV || 'unset'}, ENFORCE_LICENSE_IN_DEV=${process.env.ENFORCE_LICENSE_IN_DEV || 'false'}`,
    ) && allOk;
  } catch (err: any) {
    allOk = report(false, 'Database (Postgres)', err?.message || String(err)) && allOk;
  } finally {
    await prisma.$disconnect();
  }

  // 1b. Consent Database & Role Checks
  const consentUrl = process.env.CONSENT_DATABASE_URL;
  if (!consentUrl) {
    allOk = report(false, 'Consent Database', 'CONSENT_DATABASE_URL is not set') && allOk;
  } else {
    const consentPkg = require(require.resolve('@prisma/consent-client', {
      paths: [path.resolve(__dirname, '../apps/api'), __dirname],
    }));
    const ConsentPrismaClient = consentPkg.PrismaClient;
    const consentPrisma = new ConsentPrismaClient({
      datasources: { db: { url: consentUrl } },
    });
    try {
      await consentPrisma.$queryRaw`SELECT 1`;
      const currentRows = (await consentPrisma.$queryRawUnsafe(
        `SELECT current_user, r.rolsuper, r.rolbypassrls FROM pg_roles r WHERE r.rolname = current_user`,
      )) as Array<{ current_user: string; rolsuper: boolean; rolbypassrls: boolean }>;
      const roleRows = (await consentPrisma.$queryRawUnsafe(
        `SELECT rolname, rolsuper, rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname IN ('omnigrc_app', 'omnigrc_consent_app') ORDER BY rolname`,
      )) as Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean; rolcanlogin: boolean }>;
      const privRows = (await consentPrisma.$queryRawUnsafe(
        `SELECT privilege_type FROM information_schema.table_privileges WHERE table_schema = 'consent' AND table_name = 'consent_events' AND grantee = 'omnigrc_consent_app' ORDER BY privilege_type`,
      )) as Array<{ privilege_type: string }>;
      const privs = privRows.map((p) => p.privilege_type);
      const consentRole = roleRows.find((r) => r.rolname === 'omnigrc_consent_app');
      const hex64 = /^[0-9a-fA-F]{64}$/;
      const hmacKeyValid = Boolean(process.env.CONSENT_HMAC_KEY && hex64.test(process.env.CONSENT_HMAC_KEY));
      const encKeyValid = Boolean(
        process.env.CONSENT_SECRET_ENC_KEY &&
        hex64.test(process.env.CONSENT_SECRET_ENC_KEY) &&
        hmacKeyValid &&
        process.env.CONSENT_SECRET_ENC_KEY.toLowerCase() !== process.env.CONSENT_HMAC_KEY!.toLowerCase(),
      );
      const cur = currentRows[0];
      const runtimeRestricted = cur ? !cur.rolsuper && !cur.rolbypassrls : false;
      const roleSafe =
        Boolean(consentRole) &&
        !consentRole!.rolsuper &&
        !consentRole!.rolbypassrls &&
        consentRole!.rolcanlogin &&
        privs.includes('INSERT') &&
        privs.includes('SELECT') &&
        !privs.includes('UPDATE') &&
        !privs.includes('DELETE') &&
        encKeyValid &&
        hmacKeyValid;

      const consentStatus: 'GREEN' | 'YELLOW' | 'RED' = !roleSafe
        ? 'RED'
        : runtimeRestricted
          ? 'GREEN'
          : isDemoLocal
            ? 'YELLOW'
            : 'RED';

      allOk =
        reportStatus(
          consentStatus,
          'Consent Database & Roles',
          `current_user=${cur?.current_user} (rolsuper=${cur?.rolsuper}, rolbypassrls=${cur?.rolbypassrls}, restricted=${runtimeRestricted}${
            !runtimeRestricted
              ? isDemoLocal
                ? ' — permitted because DEMO_LOCAL=true'
                : ' — BLOCKED: current_user must not be superuser or have BYPASSRLS unless DEMO_LOCAL=true'
              : ''
          }), encKeySeparate=${encKeyValid}, omnigrc_consent_app=${consentRole ? `login=${consentRole.rolcanlogin}/super=${consentRole.rolsuper}/bypassrls=${consentRole.rolbypassrls}/consent_events=[${privs.join(',')}]` : 'MISSING'}`,
        ) && allOk;
    } catch (err: any) {
      allOk = report(false, 'Consent Database & Roles', err?.message || String(err)) && allOk;
    } finally {
      await consentPrisma.$disconnect();
    }
  }

  // 3. Redis
  try {
    const redisUrl = new URL(process.env.REDIS_URL || 'redis://localhost:6379');
    const pong = await tcpProbe(redisUrl.hostname, Number(redisUrl.port || 6379), 'PING\r\n', 'PONG');
    report(true, 'Redis', `${redisUrl.hostname}:${redisUrl.port || 6379} -> ${pong}`);
  } catch (err: any) {
    allOk = report(false, 'Redis', err?.message || String(err)) && allOk;
  }

  // 4. ClamAV
  try {
    const clamHost = process.env.CLAMAV_HOST || 'localhost';
    const clamPort = Number(process.env.CLAMAV_PORT || 3310);
    const scannerEnabled = process.env.ENABLE_MALWARE_SCANNER === 'true';
    const pong = await tcpProbe(clamHost, clamPort, 'PING\n', 'PONG');
    report(scannerEnabled, 'ClamAV', `ENABLE_MALWARE_SCANNER=${scannerEnabled}, ${clamHost}:${clamPort} -> ${pong}`);
    if (!scannerEnabled) allOk = false;
  } catch (err: any) {
    allOk = report(false, 'ClamAV', err?.message || String(err)) && allOk;
  }

  // 5. AI_ENABLED + Tiny Live Gemini Call
  const aiEnabled = process.env.AI_ENABLED !== 'false';
  const geminiModel = process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL;
  const geminiKey = process.env.GEMINI_API_KEY;
  if (!aiEnabled) {
    report(false, 'Gemini AI', `AI_ENABLED=false (model=${geminiModel})`);
  } else if (!geminiKey) {
    allOk = report(false, 'Gemini AI', `GEMINI_API_KEY missing (model=${geminiModel})`) && allOk;
  } else {
    try {
      const t0 = Date.now();
      const res = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${geminiModel}:generateContent?key=${encodeURIComponent(geminiKey)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: 'Reply with OK' }] }] }),
        },
      );
      const ms = Date.now() - t0;
      const ok = res.ok;
      allOk = report(ok, 'Gemini AI', `AI_ENABLED=${aiEnabled}, model=${geminiModel}, status=${res.status}, latency=${ms}ms`) && allOk;
    } catch (err: any) {
      allOk = report(false, 'Gemini AI', `model=${geminiModel}, error=${err?.message || err}`) && allOk;
    }
  }

  // 6. RBI Feed Reachability
  try {
    const r = await fetch('https://www.rbi.org.in/notifications_rss.xml', { method: 'GET' });
    allOk = report(r.ok, 'RBI Feed', `https://www.rbi.org.in/notifications_rss.xml -> HTTP ${r.status}`) && allOk;
  } catch (err: any) {
    allOk = report(false, 'RBI Feed', err?.message || String(err)) && allOk;
  }

  // 7. Free Disk Space
  try {
    const stat = fs.statfsSync(process.cwd());
    const freeGb = ((stat.bavail * stat.bsize) / (1024 ** 3)).toFixed(2);
    const ok = Number(freeGb) >= 1.0;
    allOk = report(ok, 'Free Disk Space', `${freeGb} GB available`) && allOk;
  } catch (err: any) {
    allOk = report(false, 'Free Disk Space', err?.message || String(err)) && allOk;
  }

  // 8. API & Web Health
  const apiUrl = process.env.PREFLIGHT_API_URL || `http://localhost:${process.env.API_PORT || 3001}/health`;
  const webUrl = process.env.PREFLIGHT_WEB_URL || 'http://localhost:3000/';
  for (const [label, url] of [['API Health', apiUrl], ['Web Health', webUrl]] as const) {
    try {
      const r = await fetch(url);
      allOk = report(r.ok, label, `${url} -> HTTP ${r.status}`) && allOk;
    } catch (err: any) {
      allOk = report(false, label, `${url} -> ${err?.message || err}`) && allOk;
    }
  }

  console.log(`\nPreflight result: ${allOk ? 'READY' : 'CHECKS_FAILED'}`);
  process.exit(allOk ? 0 : 1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
