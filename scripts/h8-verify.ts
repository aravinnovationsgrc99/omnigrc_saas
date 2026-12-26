import { chromium } from 'playwright';

const WEB_URL = (process.env.H8_WEB_URL || 'http://127.0.0.1:18080').replace(/\/+$/, '');
const ADMIN_EMAIL = process.env.H8_ADMIN_EMAIL || 'admin@meridian.com';
const ANALYST_EMAIL = process.env.H8_ANALYST_EMAIL || 'privacy@meridian.com';
const PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';

const CLEAN_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n',
  'utf8',
);

async function login(page: any, email: string) {
  await page.goto(WEB_URL, { waitUntil: 'networkidle' });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', PASSWORD);
  await page.click('button[type="submit"]');
  await page.waitForSelector('button.omni-navitem:has-text("Data Inventory")', {
    timeout: 25000,
  });
}

async function main() {
  const results: Array<{ check: string; status: 'PASS' | 'FAIL'; detail: string }> = [];
  const browser = await chromium.launch({ headless: true });

  try {
    const adminCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const adminPage = await adminCtx.newPage();
    adminPage.setDefaultTimeout(25000);

    // 1. Dashboard Data Governance widget & drill-through link
    await login(adminPage, ADMIN_EMAIL);
    await adminPage.waitForSelector('[data-testid="data-governance-widget"]', { timeout: 20000 });
    const totalText = await adminPage
      .locator('[data-testid="data-gov-total-elements"]')
      .innerText();
    const childText = await adminPage
      .locator('[data-testid="data-gov-childrens-data"]')
      .innerText();
    if (!totalText.includes('42')) {
      throw new Error(`Expected >= 42 seeded elements on dashboard widget, got: ${totalText}`);
    }

    await adminPage.click('[data-testid="data-gov-childrens-data"]');
    await adminPage.waitForSelector('[data-testid="data-inventory-view"]', { timeout: 15000 });
    await adminPage.waitForSelector('text=HLTH_Paediatric_Immunization_Ledger', {
      timeout: 15000,
    });
    const noAutoDelText = await adminPage
      .locator('[data-testid="no-auto-delete-notice"]')
      .innerText();
    if (!noAutoDelText.toLowerCase().includes('no automatic deletion')) {
      throw new Error('Missing explicit no-automatic-deletion notice in Data Inventory UI');
    }
    results.push({
      check: '1. Dashboard Data Governance widget & drill-through link',
      status: 'PASS',
      detail: `Widget rendered (${totalText.replace(/\n/g, ' ')}, ${childText.replace(/\n/g, ' ')}) and drilled to CHILDREN filter + no-auto-delete notice`,
    });

    // Clear filter so full elements list is visible
    await adminPage.click('button:has-text("Clear Filters")');
    await adminPage.waitForTimeout(400);

    // 2. CSV Import (Dry-Run + Apply)
    const runTag = Math.floor(Date.now() / 1000).toString(36).toUpperCase();
    const importedName = `H8 Discovered Telemetry Token ${runTag}`;
    const csvPayload = [
      'name,category,sensitivity,assetName,ownerEmail,purposeCodes,legalBasisNote,retentionScheduleName,crossBorder,source',
      `${importedName},HEALTH,CONFIDENTIAL,ArthaCore Core Banking System,privacy@meridian.com,CARE_COMMUNICATIONS,H8 discovery import metadata,Clinical 10-Year Paediatric & Health Record Review,false,TOOL`,
    ].join('\n');

    await adminPage.click('[data-testid="open-import-modal-btn"]');
    await adminPage.waitForSelector('[data-testid="csv-import-modal"]', { timeout: 10000 });
    await adminPage.fill('[data-testid="csv-import-textarea"]', csvPayload);
    await adminPage.click('[data-testid="csv-dry-run-btn"]');
    await adminPage.waitForSelector('[data-testid="csv-dry-run-result"]', { timeout: 10000 });
    const dryText = await adminPage.locator('[data-testid="csv-dry-run-result"]').innerText();
    if (!dryText.includes('1 valid') || !dryText.includes('1 create')) {
      throw new Error(`Unexpected CSV dry-run output: ${dryText}`);
    }
    await adminPage.click('[data-testid="csv-apply-import-btn"]');
    await adminPage.waitForSelector(`tr:has-text("${importedName}")`, { timeout: 15000 });
    results.push({
      check: '2. CSV import (Dry-Run validation & Apply)',
      status: 'PASS',
      detail: `Dry-run validated (${dryText.replace(/\n/g, ' ')}) and imported "${importedName}" (source=TOOL)`,
    });

    // 3. Purpose Reuse Approval (Analyst requests -> Admin approves via Approval Engine)
    const analystCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const analystPage = await analystCtx.newPage();
    analystPage.setDefaultTimeout(25000);
    await login(analystPage, ANALYST_EMAIL);
    await analystPage.click('button.omni-navitem:has-text("Data Inventory")');
    await analystPage.waitForSelector('[data-testid="data-inventory-view"]', { timeout: 15000 });

    // Open drawer for HLTH_Diagnostic_Lab_Result_Schema and request reuse for CLINICAL_RESEARCH
    await analystPage.click('tr:has-text("HLTH_Diagnostic_Lab_Result_Schema")');
    await analystPage.waitForSelector('[data-testid="data-element-drawer"]', { timeout: 10000 });
    await analystPage.selectOption('[data-testid="reuse-purpose-select"]', 'CLINICAL_RESEARCH');
    await analystPage.fill(
      '[data-testid="reuse-justification-input"]',
      'H8 Playwright secondary research justification',
    );
    await analystPage.click('[data-testid="submit-reuse-request-btn"]');
    await analystPage.waitForSelector('text=CLINICAL_RESEARCH — PENDING', { timeout: 15000 });

    // Switch to Retention Reviews while Analyst, run sweep, and attach scanned proof
    await analystPage.click('[data-testid="close-drawer-btn"]');
    await analystPage.waitForTimeout(300);
    await analystPage.click('[data-testid="data-inv-group-reviews"]');
    await analystPage.click('[data-testid="data-inv-tab-reviews"]');
    await analystPage.click('[data-testid="run-retention-sweep-btn"]');
    await analystPage.waitForSelector('tr:has-text("HLTH_Patient_Biometric_CheckIn_Template")', {
      timeout: 15000,
    });
    const revRow = analystPage
      .locator('tr:has-text("HLTH_Patient_Biometric_CheckIn_Template")')
      .first();
    await revRow.locator('button:has-text("Attach Proof & Complete")').click();
    await analystPage.waitForSelector('[data-testid="complete-review-modal"]', { timeout: 10000 });
    await analystPage.setInputFiles('[data-testid="review-evidence-file-input"]', {
      name: 'h8-clean-retention-proof.pdf',
      mimeType: 'application/pdf',
      buffer: CLEAN_PDF,
    });
    await analystPage.click('[data-testid="submit-review-complete-btn"]');
    await analystPage.waitForSelector('tr:has-text("HLTH_Patient_Biometric_CheckIn_Template") :text("IN_REVIEW")', {
      timeout: 15000,
    });
    await analystCtx.close();

    // Admin approves Reuse Request + Retention Review (confirming Approval Engine & SoD across distinct users)
    await adminPage.click('[data-testid="data-inv-group-reviews"]');
    await adminPage.click('[data-testid="data-inv-tab-reuse"]');
    const reuseRow = adminPage
      .locator('tr:has-text("HLTH_Diagnostic_Lab_Result_Schema"):has-text("PENDING")')
      .first();
    await reuseRow.locator('button:has-text("Approve")').click();
    await adminPage.waitForSelector(
      'tr:has-text("HLTH_Diagnostic_Lab_Result_Schema"):has-text("APPROVED")',
      { timeout: 15000 },
    );

    await adminPage.click('[data-testid="data-inv-group-inventory"]');
    await adminPage.click('[data-testid="data-inv-tab-elements"]');
    await adminPage.click('tr:has-text("HLTH_Diagnostic_Lab_Result_Schema")');
    await adminPage.waitForSelector('[data-testid="data-element-drawer"]', { timeout: 10000 });
    await adminPage.waitForSelector('[data-testid="data-element-drawer"] :text("CLINICAL_RESEARCH")', {
      timeout: 10000,
    });
    results.push({
      check: '3. Purpose Reuse Request & Approval Engine UI flow',
      status: 'PASS',
      detail: 'Analyst requested CLINICAL_RESEARCH on HLTH_Diagnostic_Lab_Result_Schema -> Admin approved -> CLINICAL_RESEARCH bound in drawer',
    });

    await adminPage.click('[data-testid="close-drawer-btn"]');
    await adminPage.click('[data-testid="data-inv-group-reviews"]');
    await adminPage.click('[data-testid="data-inv-tab-reviews"]');
    const adminRevRow = adminPage
      .locator('tr:has-text("HLTH_Patient_Biometric_CheckIn_Template")')
      .first();
    await adminRevRow.locator('button:has-text("Approve")').click();
    await adminPage.waitForSelector(
      'tr:has-text("HLTH_Patient_Biometric_CheckIn_Template"):has-text("COMPLETED")',
      { timeout: 15000 },
    );
    results.push({
      check: '4. Retention Review Task + ClamAV scanned proof + Approval',
      status: 'PASS',
      detail: 'Sweep created Compliance Board task for HLTH_Patient_Biometric_CheckIn_Template -> Analyst uploaded CLEAN PDF (IN_REVIEW) -> Admin approved (COMPLETED)',
    });

    await adminCtx.close();
  } finally {
    await browser.close();
  }

  console.log('=== H8 PLAYWRIGHT VERIFICATION RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.check} | ${r.detail}`);
  }
  const failed = results.filter((r) => r.status === 'FAIL');
  if (failed.length > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
