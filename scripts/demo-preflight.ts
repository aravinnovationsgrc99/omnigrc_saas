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

function report(ok: boolean, label: string, detail: string): boolean {
  const badge = ok ? '\x1b[32mGREEN\x1b[0m' : '\x1b[31mRED\x1b[0m';
  console.log(`[${badge}] ${label}: ${detail}`);
  return ok;
}

async function main() {
  loadEnvFile(path.resolve(__dirname, '../apps/api/.env'));
  loadEnvFile(path.resolve(__dirname, '../.env'));

  console.log(`=== OMNiGRC Demo Preflight ===`);
  console.log(`Date/Time: ${new Date().toISOString()} (${new Date().toString()})`);

  let allOk = true;

  // 1. Database
  const prisma = new PrismaClient();
  try {
    await prisma.$queryRaw`SELECT 1`;
    report(true, 'Database (Postgres)', 'Connected');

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
