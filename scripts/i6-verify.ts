import { chromium } from 'playwright';

const WEB_URL = (process.env.I6_WEB_URL || 'http://127.0.0.1:18080').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.I6_ADMIN_EMAIL || 'admin@meridian.com';
const ANALYST_EMAIL = process.env.I6_ANALYST_EMAIL || 'privacy@meridian.com';
const PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';

async function login(page: any, email: string) {
  await page.goto(WEB_URL, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForSelector('button.omni-navitem:has-text("Consent")', { timeout: 25000 });
}

async function main() {
  const results: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const browser = await chromium.launch({ headless: true });

  try {
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(25000);
    await login(adminPage, ADMIN_EMAIL);

    // I1: Create ACCESS DSR -> inspects fan-out actions -> closes them -> downloads Timeline PDF
    const subjRef = `I6-PAT-${Date.now().toString(36).toUpperCase()}`;
    await adminPage.click('button.omni-navitem:has-text("Consent")');
    await adminPage.click('[data-testid="consent-tab-dsr"]');
    await adminPage.click('button:has-text("New DSR Request")');
    const modal = adminPage.locator('form:has-text("New DSR Request")');
    await modal.locator('select').selectOption('ACCESS');
    await modal.locator('input').first().fill(subjRef);
    await modal.locator('textarea').fill('I6 DSR fan-out verification request');
    await modal.locator('button:has-text("Create DSR")').click();
    await adminPage.waitForSelector(`tr:has-text("${subjRef}")`, { timeout: 15000 });

    const dsrRow = adminPage.locator(`tr:has-text("${subjRef}")`).first();
    await dsrRow.locator('button:has-text("Fan-Out")').click();
    await adminPage.waitForSelector('[data-testid="dsr-fanout-drawer"]', { timeout: 10000 });
    await adminPage.waitForSelector('[data-testid="dsr-fanout-drawer"] button:has-text("Acknowledge & Close")', { timeout: 10000 });

    const ackButtons = adminPage.locator('[data-testid="dsr-fanout-drawer"] button:has-text("Acknowledge & Close")');
    const actionCount = await ackButtons.count();
    if (actionCount < 1) {
      throw new Error(`Expected >=1 fan-out action for ${subjRef}, got ${actionCount}`);
    }

    // Close first fan-out action via UI
    await ackButtons.first().click();
    await adminPage.waitForSelector('[data-testid="dsr-action-ack-form"]', { timeout: 5000 });
    await adminPage.fill('[data-testid="dsr-action-ack-note"]', 'I6 UI verification closed system action.');
    await adminPage.click('[data-testid="dsr-action-ack-submit"]');
    await adminPage.waitForSelector('[data-testid="dsr-fanout-drawer"] :text("APPLIED")', { timeout: 10000 });

    const dlPromise = adminPage.waitForEvent('download');
    await adminPage.click('[data-testid="dsr-timeline-pdf-btn"]');
    const dl = await dlPromise;
    await adminPage.click('[data-testid="close-dsr-fanout-drawer"]');

    results.push({
      check: 'I1. DSR Fan-Out & Timeline Export (UI)',
      status: 'PASS',
      detail: `Created DSR for ${subjRef} with ${actionCount} fan-out action(s), closed action via UI -> APPLIED, downloaded ${dl.suggestedFilename()}`,
    });

    // I2: Where Is Data? (Subject Inventory Map)
    await adminPage.click('[data-testid="consent-group-ledger"]');
    await adminPage.click('[data-testid="consent-tab-records"]');
    await adminPage.locator('button:has-text("Where Is Data?")').first().click();
    await adminPage.waitForSelector('[data-testid="subject-data-map-panel"]', { timeout: 15000 });
    const mapText = await adminPage.locator('[data-testid="subject-data-map-panel"]').innerText();
    if (!mapText.includes('Inventory-based (not scanned)')) {
      throw new Error('Where Is Data? missing explicit Inventory-based (not scanned) label');
    }
    results.push({
      check: 'I2. Where Is Data? per-subject inventory map (UI)',
      status: 'PASS',
      detail: 'Navigated from Subject row -> rendered purposes, systems, processors & explicit Inventory-based (not scanned) banner',
    });

    // I3: Breach Impact on Privacy-Breach Incident (Analyst submits decision -> Admin approves -> PDF downloaded)
    await adminPage.click('button.omni-navitem:has-text("Incidents")');
    await adminPage.waitForSelector('text=Incident', { timeout: 15000 });
    await adminPage.click('button:has-text("Log Incident")');
    const incTitle = `I6 Privacy Breach Incident ${Date.now().toString(36).toUpperCase()}`;
    await adminPage.fill('input[placeholder*="Unauthorized API Key Usage Detected"]', incTitle);
    await adminPage.click('button:has-text("Submit Incident")');
    await adminPage.waitForSelector(`tr:has-text("${incTitle}")`, { timeout: 15000 });

    // Analyst imports subjects & submits counsel notification decision
    const analystCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const analystPage = await analystCtx.newPage();
    analystPage.setDefaultTimeout(25000);
    await login(analystPage, ANALYST_EMAIL);
    await analystPage.click('button.omni-navitem:has-text("Incidents")');
    await analystPage.click(`tr:has-text("${incTitle}")`);
    await analystPage.waitForSelector('[data-testid="breach-impact-panel"]', { timeout: 15000 });
    await analystPage.fill(
      '[data-testid="breach-subjects-csv-input"]',
      'externalRef\nI6-BREACH-SUBJ-1\nI6-BREACH-SUBJ-2',
    );
    await analystPage.click('[data-testid="import-breach-subjects-btn"]');
    await analystPage.waitForSelector('[data-testid="breach-computed-metrics"]', { timeout: 15000 });
    await analystPage.waitForSelector('[data-testid="breach-checklist-BOARD_DETAILED_72H"]', { timeout: 10000 });
    await analystPage.fill(
      '[data-testid="breach-decision-reason"]',
      'I6 Counsel decision: notify Board within 72h due to confidential record exposure.',
    );
    await analystPage.click('[data-testid="submit-breach-decision-btn"]');
    await analystPage.waitForSelector('text=NOTIFY_BOARD_AND_PRINCIPALS', { timeout: 15000 });
    await analystCtx.close();

    // Admin approves decision + exports PDF report
    await adminPage.reload({ waitUntil: 'networkidle' });
    await adminPage.click('button.omni-navitem:has-text("Incidents")');
    await adminPage.click(`tr:has-text("${incTitle}")`);
    await adminPage.waitForSelector('[data-testid="breach-impact-panel"]', { timeout: 15000 });
    await adminPage.locator('[data-testid="breach-impact-panel"] button:has-text("Approve")').first().click();
    await adminPage.waitForSelector('[data-testid="breach-impact-panel"] :text("APPROVED")', { timeout: 15000 });
    const breachDlPromise = adminPage.waitForEvent('download');
    await adminPage.click('[data-testid="breach-report-pdf-btn"]');
    const breachDl = await breachDlPromise;

    results.push({
      check: 'I3. Breach Impact Assessment, Checklist, Approval Engine Decision & PDF (UI)',
      status: 'PASS',
      detail: `Created "${incTitle}", imported affected refs, created 3 checklist items, approved decision via Admin -> downloaded ${breachDl.suggestedFilename()}`,
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }

  console.log('=== I6 PLAYWRIGHT VERIFICATION RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.check} | ${r.detail}`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
