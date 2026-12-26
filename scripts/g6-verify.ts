import { chromium } from 'playwright';
import * as http from 'http';
import * as fs from 'fs';
import * as path from 'path';

const WEB_URL = (process.env.G6_WEB_URL || 'http://127.0.0.1:18080').replace(/\/+$/, '');
const API_URL = (process.env.G6_API_URL || `${WEB_URL}/api`).replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.G6_ADMIN_EMAIL || 'admin@meridian.com';
const ANALYST_EMAIL = process.env.G6_ANALYST_EMAIL || 'privacy@meridian.com';
const PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';

// Valid 1x1 transparent PNG
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const EICAR_BYTES = Buffer.from(
  'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*',
  'ascii',
);

async function login(page: any, email: string) {
  await page.goto(WEB_URL, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForSelector('button.omni-navitem:has-text("Consent")', { timeout: 20000 });
}

const G6_TAB_GROUP: Record<string, string> = {
  purposes: 'purposes-notices',
  notices: 'purposes-notices',
  records: 'ledger',
  standalone: 'ledger',
  settings: 'setup',
  integrations: 'setup',
  deliveries: 'setup',
};
async function openConsentTab(p: any, tab: string) {
  const g = G6_TAB_GROUP[tab];
  if (g) await p.click(`[data-testid="consent-group-${g}"]`);
  await p.click(`[data-testid="consent-tab-${tab}"]`);
}

async function main() {
  const results: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const browser = await chromium.launch({ headless: true });

  try {
    // 1. DSR response-template editor in Settings (no legal wording shipped) + Multipart Logo Upload via ClamAV
    const ctx1 = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page1 = await ctx1.newPage();
    page1.setDefaultTimeout(20000);

    try {
      await login(page1, ADMIN_EMAIL);
      await page1.click('button.omni-navitem:has-text("Consent")');
      await openConsentTab(page1, 'settings');
      await page1.waitForSelector('[data-testid="dsr-response-templates-editor"]', { timeout: 15000 });

      const initialAccessTpl = await page1.locator('[data-testid="dsr-response-template-ACCESS"]').inputValue();
      const initialNomTpl = await page1.locator('[data-testid="dsr-response-template-NOMINATION"]').inputValue();
      if (initialAccessTpl !== '' || initialNomTpl !== '') {
        throw new Error(`Expected empty shipped DSR templates, got ACCESS="${initialAccessTpl}", NOMINATION="${initialNomTpl}"`);
      }

      const customTpl = `Org-authored G6 nomination confirmation (${Date.now()})`;
      await page1.fill('[data-testid="dsr-response-template-NOMINATION"]', customTpl);
      await page1.click('button:has-text("Save Consent Settings")');
      await page1.waitForSelector('text=Consent settings', { timeout: 10000 }).catch(() => {});

      await page1.reload({ waitUntil: 'networkidle' });
      await page1.click('button.omni-navitem:has-text("Consent")');
      await openConsentTab(page1, 'settings');
      const reloadedTpl = await page1.locator('[data-testid="dsr-response-template-NOMINATION"]').inputValue();
      if (reloadedTpl !== customTpl) {
        throw new Error(`DSR template did not persist across reload (expected "${customTpl}", got "${reloadedTpl}")`);
      }
      results.push({
        check: '1. DSR response-template editor (empty shipped, saves & persists)',
        status: 'PASS',
        detail: `Initial templates empty; saved "${customTpl}" and verified after reload`,
      });

      // Multipart PNG logo upload through ClamAV via Settings UI
      const logoResPromise = page1.waitForResponse(
        (r) => r.url().includes('/consent/settings/logo') && r.request().method() === 'POST',
      );
      await page1.setInputFiles('[data-testid="consent-logo-upload-input"]', {
        name: 'g6-brand-logo.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      const logoRes = await logoResPromise;
      const logoJson: any = await logoRes.json();
      if (logoRes.status() >= 400 || logoJson.logoEvidence?.scanStatus !== 'CLEAN') {
        throw new Error(`Logo upload failed ClamAV clean check: status=${logoRes.status()}, body=${JSON.stringify(logoJson)}`);
      }

      // Multipart EICAR disguised as PNG rejected by ClamAV
      const eicarResPromise = page1.waitForResponse(
        (r) => r.url().includes('/consent/settings/logo') && r.request().method() === 'POST',
      );
      await page1.setInputFiles('[data-testid="consent-logo-upload-input"]', {
        name: 'g6-eicar-logo.png',
        mimeType: 'image/png',
        buffer: EICAR_BYTES,
      });
      const eicarRes = await eicarResPromise;
      if (eicarRes.status() !== 400) {
        throw new Error(`Expected 400 for EICAR logo upload, got ${eicarRes.status()}`);
      }
      results.push({
        check: '2. Multipart logo upload through ClamAV (UI)',
        status: 'PASS',
        detail: `Clean PNG -> HTTP ${logoRes.status()} (evidenceId=${logoJson.logoEvidence.id}, scanStatus=${logoJson.logoEvidence.scanStatus}); EICAR PNG -> HTTP ${eicarRes.status()} rejected`,
      });

      // 3. Notice Request Approval (Analyst) -> Approve (Admin) -> Publish (Admin) UI-click test
      const noticeTitle = `G6 Approval UI Notice ${Date.now()}`;
      const approvalChk = page1.locator('label:has-text("Require Approval Center review") input[type="checkbox"]');
      if (!(await approvalChk.isChecked())) {
        await approvalChk.check();
        await page1.click('button:has-text("Save Consent Settings")');
        await page1.waitForTimeout(600);
      }
      await openConsentTab(page1, 'notices');
      await page1.click('button:has-text("New Notice")');
      const nModal = page1.locator('form:has-text("New Consent Notice")');
      await nModal.locator('input').first().fill(noticeTitle);
      await nModal.locator('textarea').fill('G6 UI-click notice approval verification text.');
      await nModal.locator('button:has-text("Save")').click();
      await page1.waitForSelector(`tr:has-text("${noticeTitle}")`, { timeout: 10000 });

      const ctxAnalyst = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const pageAnalyst = await ctxAnalyst.newPage();
      pageAnalyst.setDefaultTimeout(20000);
      try {
        await login(pageAnalyst, ANALYST_EMAIL);
        await pageAnalyst.click('button.omni-navitem:has-text("Consent")');
        await openConsentTab(pageAnalyst, 'notices');
        const aRow = pageAnalyst.locator(`tr:has-text("${noticeTitle}")`).first();
        await aRow.locator('button:has-text("Request Approval")').click();
        await aRow.locator('text=PENDING').waitFor({ timeout: 10000 });
      } finally {
        await ctxAnalyst.close();
      }

      await page1.reload({ waitUntil: 'networkidle' });
      await page1.click('button.omni-navitem:has-text("Consent")');
      await openConsentTab(page1, 'notices');
      const adminRow = page1.locator(`tr:has-text("${noticeTitle}")`).first();
      await adminRow.locator('button:has-text("Approve")').click();
      await adminRow.locator('text=APPROVED').waitFor({ timeout: 10000 });
      await adminRow.locator('button:has-text("Publish")').click();
      await adminRow.locator('text=ACTIVE').waitFor({ timeout: 10000 });
      results.push({
        check: '3. Notice Request Approval -> Approve -> Publish (UI clicks)',
        status: 'PASS',
        detail: `"${noticeTitle}" clicked Request Approval (PENDING) -> Approve (APPROVED) -> Publish (ACTIVE)`,
      });

      // 4. SDK data-auto-init="true" with live onChange on Accept
      await openConsentTab(page1, 'settings');
      await page1.click('button:has-text("New API Key")');
      const kModal = page1.locator('form:has-text("Create Consent API Key")');
      await kModal.locator('input').first().fill(`G6 SDK Host ${Date.now()}`);
      await kModal.locator('select').selectOption('PUBLISHABLE');
      let hostServerPort = 0;
      const sdkHtmlState = { html: '' };
      const hostServer = http.createServer((req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(sdkHtmlState.html);
      });
      await new Promise<void>((resolve) => hostServer.listen(0, '127.0.0.1', () => resolve()));
      hostServerPort = (hostServer.address() as any).port;

      try {
        await kModal.locator('input').nth(2).fill(`http://127.0.0.1:${hostServerPort}`);
        const [pkRes] = await Promise.all([
          page1.waitForResponse((r) => r.url().includes('/consent/api-keys') && r.request().method() === 'POST'),
          kModal.locator('button[type="submit"]').click(),
        ]);
        const pubKey = (await pkRes.json()).plaintextKey;

        await page1.click('button:has-text("New API Key")');
        await kModal.locator('input').first().fill(`G6 SDK Secret ${Date.now()}`);
        await kModal.locator('select').selectOption('SECRET');
        const [skRes] = await Promise.all([
          page1.waitForResponse((r) => r.url().includes('/consent/api-keys') && r.request().method() === 'POST'),
          kModal.locator('button[type="submit"]').click(),
        ]);
        const secKey = (await skRes.json()).plaintextKey;

        const subjRef = `G6-SDK-SUBJ-${Date.now()}`;
        const tokRes = await fetch(`${API_URL}/v1/consent/subject-token`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': secKey },
          body: JSON.stringify({ subjectRef: subjRef, scope: 'CAPTURE', ttlSeconds: 300 }),
        });
        const tokJson: any = await tokRes.json();

        sdkHtmlState.html = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>G6 SDK Auto-Init Test</title></head>
<body>
  <div id="onchange-log"></div>
  <script
    src="${WEB_URL}/sdk/consent.js"
    data-auto-init="true"
    data-api-base-url="${API_URL}"
    data-publishable-key="${pubKey}"
    data-subject-token="${tokJson.token}"
    data-preference-centre-url="${WEB_URL}/consent/preferences"
  ></script>
  <script>
    window.__g6Changes = [];
    window.OMNiConsent.onChange(function (ev) {
      window.__g6Changes.push(ev);
      document.getElementById('onchange-log').textContent = JSON.stringify(ev);
    });
  </script>
</body>
</html>`;

        const sdkPage = await browser.newPage();
        await sdkPage.goto(`http://127.0.0.1:${hostServerPort}/`, { waitUntil: 'networkidle' });
        await sdkPage.waitForSelector('[data-omni-consent-banner="true"]', { timeout: 15000 });
        await sdkPage.click('[data-omni-consent-banner="true"] button:has-text("Accept All")');
        await sdkPage.waitForFunction(
          () => Array.isArray((window as any).__g6Changes) && (window as any).__g6Changes.length > 0,
          undefined,
          { timeout: 10000 },
        );
        const capturedEvents: any[] = await sdkPage.evaluate(() => (window as any).__g6Changes);
        await sdkPage.close();

        const chkRes = await fetch(`${API_URL}/v1/consent/check`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-API-Key': secKey },
          body: JSON.stringify({ subjectRef: subjRef, purposeCode: 'CARE_COMMUNICATIONS' }),
        });
        const chkJson: any = await chkRes.json();
        if (!chkJson.allowed || capturedEvents[0]?.type !== 'captured') {
          throw new Error(`SDK onChange/check mismatch: changes=${JSON.stringify(capturedEvents)}, check=${JSON.stringify(chkJson)}`);
        }
        results.push({
          check: '4. SDK data-auto-init with live onChange on Accept',
          status: 'PASS',
          detail: `Banner auto-rendered, Accept All fired onChange(type=${capturedEvents[0].type}, count=${capturedEvents[0].decisions?.length}), check allowed=${chkJson.allowed}`,
        });
      } finally {
        await new Promise<void>((resolve) => hostServer.close(() => resolve()));
      }
    } finally {
      await ctx1.close();
    }
  } finally {
    await browser.close();
  }

  console.log('\n=== G6 VERIFICATION RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.check} | ${r.detail}`);
  }
  const anyFail = results.some((r) => r.status !== 'PASS') || results.length < 4;
  process.exit(anyFail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
