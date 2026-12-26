import { chromium } from 'playwright';

const WEB_URL = (process.env.J8_WEB_URL || 'http://127.0.0.1:18080').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.J8_ADMIN_EMAIL || 'admin@meridian.com';
const ANALYST_EMAIL = process.env.J8_ANALYST_EMAIL || 'privacy@meridian.com';
const PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';

async function login(page: any, email: string) {
  await page.goto(WEB_URL, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForSelector('button.omni-navitem:has-text("Data Inventory")', { timeout: 25000 });
}

async function main() {
  const results: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const browser = await chromium.launch({ headless: true });

  try {
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(25000);
    await login(adminPage, ADMIN_EMAIL);

    // J1 & J2: Create API key with data:write via API, ingest batch + findings, review via UI
    const adminToken = await adminPage.evaluate(() => localStorage.getItem('omnigrc_access_token'));
    const keyRes = await adminPage.request.post(`${WEB_URL}/api/consent/api-keys`, {
      headers: { Authorization: `Bearer ${adminToken}`, 'Content-Type': 'application/json' },
      data: { name: 'J8 Discovery Scanner', type: 'SECRET', scopes: ['data:write'], rateLimitPerMin: 120 },
    });
    const keyJson: any = await keyRes.json();
    const dwKey = keyJson.plaintextKey;
    if (!dwKey) throw new Error(`Failed to create data:write key: ${JSON.stringify(keyJson)}`);

    const extId = `j8.elem.${Date.now().toString(36)}`;
    await adminPage.request.post(`${WEB_URL}/api/v1/data/elements/batch`, {
      headers: { 'X-API-Key': dwKey, 'Content-Type': 'application/json' },
      data: {
        elements: [{ externalId: extId, name: 'J8 Discovered Column', category: 'OTHER', sensitivity: 'INTERNAL' }],
      },
    });
    await adminPage.request.post(`${WEB_URL}/api/v1/data/findings`, {
      headers: { 'X-API-Key': dwKey, 'Content-Type': 'application/json' },
      data: {
        type: 'STALE_DATA',
        elementRef: extId,
        detail: `J8 stale dataset ${extId}`,
        evidenceHash: 'sha256:j8staleevidence',
      },
    });

    await adminPage.click('button.omni-navitem:has-text("Data Inventory")');
    await adminPage.click('[data-testid="data-inv-group-reviews"]');
    await adminPage.click('[data-testid="data-inv-tab-findings"]');
    await adminPage.waitForSelector(`text=J8 stale dataset ${extId}`, { timeout: 15000 });
    const row = adminPage.locator('[data-testid="findings-review-queue"] div:has-text("J8 stale dataset")').first();
    await row.locator('button:has-text("Accept")').click();
    await adminPage.waitForSelector('text=ACCEPTED', { timeout: 10000 });
    results.push({
      check: 'J1-J2. Discovery batch, finding ingest & review queue (UI)',
      status: 'PASS',
      detail: `Ingested ${extId} via data:write key, reviewed STALE_DATA ARCHIVE_REVIEW in UI -> ACCEPTED`,
    });

    // J3: Access Governance Resource -> Analyst Request -> Admin Approve -> Grant active
    await adminPage.click('button.omni-navitem:has-text("Access")');
    await adminPage.waitForSelector('[data-testid="access-non-provisioning-notice"]', { timeout: 15000 });
    const rsrcName = `J8 Core Vault ${Date.now().toString(36)}`;
    await adminPage.click('[data-testid="access-tab-resources"]');
    await adminPage.fill('[data-testid="access-resource-name"]', rsrcName);
    await adminPage.click('[data-testid="access-resource-submit"]');
    await adminPage.waitForSelector(`text=${rsrcName}`, { timeout: 15000 });

    const analystCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const analystPage = await analystCtx.newPage();
    analystPage.setDefaultTimeout(25000);
    await login(analystPage, ANALYST_EMAIL);
    await analystPage.click('button.omni-navitem:has-text("Access")');
    await analystPage.click('[data-testid="access-tab-requests"]');
    await analystPage.waitForSelector(`[data-testid="access-req-resource"] option:has-text("${rsrcName}")`, { state: 'attached', timeout: 15000 });
    const selVal = await analystPage.locator('[data-testid="access-req-resource"] option').evaluateAll(
      (opts: any[], target: string) => opts.find((o) => o.textContent?.includes(target))?.value || '',
      rsrcName,
    );
    await analystPage.selectOption('[data-testid="access-req-resource"]', selVal);
    await analystPage.fill('[data-testid="access-req-justification"]', 'J8 UI verification request');
    await analystPage.locator('input[type="checkbox"]').first().check();
    await analystPage.click('[data-testid="access-req-submit"]');
    await analystPage.waitForSelector('text=J8 UI verification request', { timeout: 15000 });
    await analystCtx.close();

    // Admin refreshes and approves request via My Approvals tab (prompt dialog)
    adminPage.once('dialog', (d) => d.accept('J8 Admin approved request'));
    await adminPage.click('button:has-text("Refresh")');
    await adminPage.waitForTimeout(600);
    await adminPage.click('[data-testid="access-tab-approvals"]');
    await adminPage.waitForSelector('text=J8 UI verification request', { timeout: 15000 });
    await adminPage.locator('div:has-text("J8 UI verification request") button:has-text("Approve")').first().click();
    await adminPage.click('[data-testid="access-tab-grants"]');
    await adminPage.waitForSelector(`tr:has-text("${rsrcName}")`, { timeout: 15000 });
    results.push({
      check: 'J3. Access Governance Resource -> Request -> Approve -> Grant (UI)',
      status: 'PASS',
      detail: `Created ${rsrcName}, submitted as Analyst, approved as Admin -> active Grant visible`,
    });

    // J4: Launch Certification Campaign & download PDF report
    await adminPage.click('[data-testid="access-tab-campaigns"]');
    const campName = `J8 Cert ${Date.now().toString(36)}`;
    await adminPage.fill('[data-testid="access-campaign-name"]', campName);
    await adminPage.click('[data-testid="access-campaign-submit"]');
    await adminPage.waitForSelector(`text=${campName}`, { timeout: 15000 });
    const dlPromise = adminPage.waitForEvent('download');
    await adminPage.locator(`div:has-text("${campName}") button:has-text("PDF")`).first().click();
    const dl = await dlPromise;
    results.push({
      check: 'J4. Certification Campaign & PDF Report (UI)',
      status: 'PASS',
      detail: `Created "${campName}", downloaded ${dl.suggestedFilename()}`,
    });

    // J5: Leavers Import via CSV
    await adminPage.click('[data-testid="access-tab-leavers"]');
    const fakeHash = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    await adminPage.fill('[data-testid="access-leavers-csv"]', `emailHash,leaveDate\n${fakeHash},2026-12-31`);
    await adminPage.click('[data-testid="access-leavers-submit"]');
    await adminPage.waitForSelector(`text=${fakeHash}`, { timeout: 15000 });
    results.push({
      check: 'J5. Leavers CSV import (UI)',
      status: 'PASS',
      detail: `Imported emailHash row ${fakeHash.slice(0, 12)}...`,
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }

  console.log('=== J8 PLAYWRIGHT VERIFICATION RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.check} | ${r.detail}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
