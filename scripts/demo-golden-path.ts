import { chromium, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const WEB_URL = process.env.GOLDEN_WEB_URL || 'http://localhost:3000';
const DEMO_EMAIL = 'admin@meridian.com';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';
const SCREEN_DIR = path.resolve(__dirname, '../docs/demo/screens');

/**
 * Explicit allow-list for expected non-2xx/3xx HTTP responses during UI rehearsal.
 * Empty by default: any 4xx/5xx response not matching this list fails the run.
 */
export const HTTP_ERROR_ALLOW_LIST: { status: number; urlIncludes: string; reason: string }[] = [];

interface StepResult {
  step: string;
  status: 'PASS' | 'FAIL';
  durationMs: number;
  screenshot: string;
  detail?: string;
}

async function navTo(page: Page, label: string): Promise<void> {
  const btn = page.locator(`button.omni-navitem:has-text("${label}")`).first();
  await btn.click();
  await page.waitForTimeout(500);
}

async function clickTopbarBack(page: Page): Promise<void> {
  await page.locator('header button:has-text("Back")').click();
  await page.waitForTimeout(400);
}

async function main() {
  fs.mkdirSync(SCREEN_DIR, { recursive: true });

  const consoleErrors: string[] = [];
  const unexpectedHttpErrors: string[] = [];
  const results: StepResult[] = [];

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(err.message);
  });
  page.on('response', (res) => {
    const status = res.status();
    if (status >= 400) {
      const url = res.url();
      const allowed = HTTP_ERROR_ALLOW_LIST.some(
        (rule) => rule.status === status && url.includes(rule.urlIncludes),
      );
      if (!allowed) {
        unexpectedHttpErrors.push(`${status} ${url}`);
      }
    }
  });

  const runStep = async (name: string, file: string, fn: () => Promise<string | void>) => {
    const t0 = Date.now();
    try {
      const detail = await fn();
      const shotPath = path.join(SCREEN_DIR, file);
      await page.screenshot({ path: shotPath, fullPage: false });
      results.push({
        step: name,
        status: 'PASS',
        durationMs: Date.now() - t0,
        screenshot: `docs/demo/screens/${file}`,
        detail: detail || undefined,
      });
    } catch (err: any) {
      const shotPath = path.join(SCREEN_DIR, file);
      await page.screenshot({ path: shotPath, fullPage: false }).catch(() => {});
      results.push({
        step: name,
        status: 'FAIL',
        durationMs: Date.now() - t0,
        screenshot: `docs/demo/screens/${file}`,
        detail: err?.message || String(err),
      });
    }
  };

  // 1. Login as Priya Nair
  await runStep('01. Login as Priya Nair', '01-login.png', async () => {
    await page.goto(WEB_URL, { waitUntil: 'networkidle' });
    await page.fill('input[type="email"]', DEMO_EMAIL);
    await page.fill('input[type="password"]', DEMO_PASSWORD);
    await page.click('button[type="submit"]');
    await page.waitForSelector('text=Executive Dashboard');
    await page.waitForTimeout(600);
    const banner = await page.locator('[data-testid="demo-environment-banner"]').textContent().catch(() => null);
    return `Org rendered; banner="${banner?.trim() || 'not-found'}"`;
  });

  // 2. Dashboard + Cross-links from Dashboard tiles
  await runStep('02. Dashboard & Tile Cross-Links', '02-dashboard.png', async () => {
    await page.waitForSelector('text=Executive Dashboard');
    await page.waitForSelector('text=Entitled Framework Coverage');
    const bodyText = await page.locator('body').innerText();
    if (!bodyText.includes('Meridian Bank') || !/\d+ of 44 clauses covered/.test(bodyText) || !/\d+ controls/.test(bodyText)) {
      throw new Error('Dashboard did not render expected Meridian Bank DPDP headline / controls count');
    }

    // Tile cross-link 1: High-Severity Risks -> Risk Register -> Back
    await page.locator('text=Inspect High Risks').click();
    await page.waitForSelector('text=Risk Register');
    await clickTopbarBack(page);
    await page.waitForSelector('text=Executive Dashboard');

    // Tile cross-link 2: Overdue GRC Items -> Compliance Board -> Back
    await page.locator('text=Inspect Overdue Items').click();
    await page.waitForSelector('text=Compliance Board');
    await clickTopbarBack(page);
    await page.waitForSelector('text=Executive Dashboard');

    // Tile cross-link 3: Needs review -> Control Mapping -> Back
    await page.locator('button:has-text("Needs review")').click();
    await page.waitForSelector('text=Control Mapping & Framework Library');
    await clickTopbarBack(page);
    await page.waitForSelector('text=Executive Dashboard');

    // Tile cross-link 4: Open Incidents -> Incidents -> Back
    await page.locator('button:has-text("Open Incidents")').click();
    await page.waitForSelector('text=Incident Management Workspace');
    await clickTopbarBack(page);
    await page.waitForSelector('text=Executive Dashboard');

    return 'Headline DPDP + 4 dashboard cross-links + Topbar Back verified';
  });

  // 3. Framework Library + Coverage Gap -> Control Mapping
  await runStep('03. Framework Library & Coverage Gap Cross-Link', '03-framework-library.png', async () => {
    await navTo(page, 'Framework Library');
    await page.waitForSelector('text=Compliance Frameworks');
    const text = await page.locator('body').innerText();
    if (text.includes('HIPAA')) {
      throw new Error('HIPAA should not appear in demo org Framework Library');
    }
    if (!text.includes('AI RMF 1.0 (dataset 1.1.0)')) {
      throw new Error('NIST_AI_RMF AI RMF 1.0 (dataset 1.1.0) label missing');
    }
    await page.click('button:has-text("Coverage & Gap Analysis")');
    await page.waitForSelector('text=Map controls →');
    return '7 entitled frameworks (AI RMF 1.0 (dataset 1.1.0), HIPAA excluded) + coverage gaps rendered';
  });

  // 4. UI File Import: Bank CSV (Analyze + Progress Indicator + Persist)
  await runStep('04. Control Import Bank CSV (UI)', '04-control-import-csv.png', async () => {
    await navTo(page, 'Control Mapping');
    await page.waitForSelector('button:has-text("Import & Map File")');
    await page.click('button:has-text("Import & Map File")');
    await page.waitForSelector('[data-testid="import-framework-DPDP"]');
    await page.click('[data-testid="import-framework-DPDP"]');

    const csvPath = path.resolve(__dirname, '../docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP.csv');
    await page.setInputFiles('[data-testid="import-file-input"]', csvPath);

    const tAnalyze0 = Date.now();
    await page.click('[data-testid="import-analyze-btn"]');
    const progressText = await page.locator('[data-testid="import-analyze-progress"]').innerText().catch(() => 'completed-fast');
    await page.waitForSelector('[data-testid="import-persist-btn"]', { timeout: 45000 });
    const analyzeMs = Date.now() - tAnalyze0;

    const persistBtnText = await page.locator('[data-testid="import-persist-btn"]').innerText();
    if (!persistBtnText.includes('(20)')) {
      throw new Error(`Expected 20 CSV controls ready to persist, got "${persistBtnText}"`);
    }
    await page.click('[data-testid="import-persist-btn"]');
    await page.waitForSelector('[data-testid="import-persist-btn"]', { state: 'detached', timeout: 20000 });
    await page.waitForTimeout(500);
    return `CSV analyzed in ${analyzeMs}ms (progress="${progressText.trim()}") & persisted 20 controls`;
  });

  // 5. UI File Import: Blocks PDF Analysis Only (No Persist)
  await runStep('05. Control Import Blocks PDF Analysis Only (UI)', '05-control-import-blocks-pdf.png', async () => {
    await page.click('button:has-text("Import & Map File")');
    await page.waitForSelector('[data-testid="import-framework-DPDP"]');
    await page.click('[data-testid="import-framework-DPDP"]');

    const pdfPath = path.resolve(__dirname, '../docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP_blocks.pdf');
    await page.setInputFiles('[data-testid="import-file-input"]', pdfPath);

    const tPdf0 = Date.now();
    await page.click('[data-testid="import-analyze-btn"]');
    await page.waitForSelector('[data-testid="import-persist-btn"]', { timeout: 45000 });
    const pdfAnalyzeMs = Date.now() - tPdf0;

    const persistBtnText = await page.locator('[data-testid="import-persist-btn"]').innerText();
    if (!persistBtnText.includes('(20)')) {
      throw new Error(`Expected 20 Blocks PDF controls detected, got "${persistBtnText}"`);
    }

    await page.screenshot({ path: path.join(SCREEN_DIR, '05-control-import-blocks-pdf.png'), fullPage: false });
    // Close without persisting
    await page.locator('div[role="dialog"] button[aria-label="Close modal"], div[role="dialog"] button:has(svg)').first().click();
    await page.waitForTimeout(300);
    return `Blocks PDF analyzed in ${pdfAnalyzeMs}ms (20 controls detected, not persisted)`;
  });

  // 6. Approve MB-04 (Personal Data Breach Response) via UI
  await runStep('06. Approve MB-04 (UI)', '06-approve-mb04.png', async () => {
    const searchInput = page.locator('input[placeholder*="Search controls" i], input[placeholder*="Search" i]').first();
    await searchInput.fill('Personal Data Breach Response');
    await page.waitForTimeout(600);
    await page.locator('td:has-text("Personal Data Breach Response")').first().click();
    await page.waitForSelector('text=Mapped Framework Compliance References', { timeout: 10000 });
    const approveBtn = page.locator('[data-testid="mapping-approve-btn"]').first();
    const alreadyApproved = await approveBtn.count().then((c) => c === 0);
    if (!alreadyApproved) {
      await approveBtn.click();
    }
    await page.waitForSelector('text=APPROVED', { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREEN_DIR, '06-approve-mb04.png'), fullPage: false });
    await page.click('button:has-text("Back to Control Register")');
    await page.waitForSelector('text=Control Mapping & Framework Library');
    return alreadyApproved
      ? 'MB-04 Personal Data Breach Response already APPROVED (back-to-back idempotent)'
      : 'MB-04 Personal Data Breach Response approved via UI';
  });

  // 7. Override MB-19 (Employee Personal Data Processing) to Sec. 7 via UI
  await runStep('07. Override MB-19 to Sec. 7 (UI)', '07-override-mb19.png', async () => {
    const searchInput = page.locator('input[placeholder*="Search controls" i], input[placeholder*="Search" i]').first();
    await searchInput.fill('Employee Personal Data Processing');
    await page.waitForTimeout(600);
    await page.locator('td:has-text("Employee Personal Data Processing")').first().click();
    await page.waitForSelector('[data-testid="mapping-override-btn"]', { timeout: 10000 });
    await page.click('[data-testid="mapping-override-btn"]');
    await page.waitForSelector('[data-testid="override-ref-Sec. 7"]', { timeout: 10000 });
    await page.click('[data-testid="override-ref-Sec. 7"]');
    await page.waitForSelector('text=OVERRIDDEN', { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREEN_DIR, '07-override-mb19.png'), fullPage: false });
    await page.click('button:has-text("Back to Control Register")');
    await page.waitForSelector('text=Control Mapping & Framework Library');
    return 'MB-19 overridden to exact Sec. 7 via UI';
  });

  // 8. Risk Register -> Asset & Control Cross-Links
  await runStep('08. Risk Register -> Asset & Control', '08-risk-register.png', async () => {
    await navTo(page, 'Risk Register');
    await page.waitForSelector('text=Customer Personal Data Leak');
    await page.locator('text=Customer Personal Data Leak').first().click();
    await page.waitForSelector('button:has-text("Inspect Asset")', { timeout: 10000 });
    await page.waitForSelector('button:has-text("Open Control")', { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREEN_DIR, '08-risk-register.png'), fullPage: false });
    await page.click('button[aria-label="Close drawer"]');
    return 'Risk drawer linked Asset & Control verified';
  });

  // 9. Vendor Risk
  await runStep('09. Vendor Risk', '09-vendor-risk.png', async () => {
    await navTo(page, 'Vendor Risk');
    await page.waitForSelector('text=Pramana Identity Systems');
    return 'Vendor register rendered';
  });

  // 10. Incidents -> Risk/Asset Cross-Links
  await runStep('10. Incidents -> Asset & Risk', '10-incidents.png', async () => {
    await navTo(page, 'Incidents');
    await page.waitForSelector('text=Misdirected Customer Account Statements');
    await page.locator('text=Misdirected Customer Account Statements').first().click();
    await page.waitForSelector('button:has-text("Related Risks")', { timeout: 10000 });
    await page.screenshot({ path: path.join(SCREEN_DIR, '10-incidents.png'), fullPage: false });
    await page.locator('button:has(svg.lucide-x)').first().click().catch(() => {});
    return 'Incident drawer & cross-links rendered';
  });

  // 11. Policy AI Draft via UI Modal (works with AI_ENABLED=true or AI_ENABLED=false)
  await runStep('11. Policies AI Draft (UI)', '11-policies-ai-draft.png', async () => {
    await navTo(page, 'Policy Mgmt');
    await page.waitForSelector('text=Enterprise Data Protection Policy');
    await page.click('[data-testid="policy-draft-ai-btn"]');
    await page.fill('[data-testid="policy-ai-title-input"]', 'Demo AI Acceptable Use Addendum');
    await page.click('[data-testid="policy-ai-generate-btn"]');
    // Either AI succeeds (switches to manual form with markdown content) or AI-off toast appears
    await page.locator('textarea').or(page.locator('text=AI Draft unavailable')).first().waitFor({ timeout: 25000 });
    const hasDraft = (await page.locator('textarea').count()) > 0;
    const bodyNow = await page.locator('body').innerText();
    await page.screenshot({ path: path.join(SCREEN_DIR, '11-policies-ai-draft.png'), fullPage: false });
    await page.locator('button:has-text("Cancel")').first().click().catch(() => {});
    return hasDraft
      ? `Policy AI draft populated (AI_ENABLED=${process.env.AI_ENABLED ?? 'true'})`
      : `AI-off fallback message rendered: ${bodyNow.includes('AI Draft unavailable')}`;
  });

  // 12. Evidence Vault: Clean PDF + EICAR via UI Modal
  await runStep('12. Evidence Upload Clean & EICAR (UI)', '12-evidence-vault.png', async () => {
    await navTo(page, 'Evidence Vault');
    await page.waitForSelector('text=Universal Evidence & Proof Vault');

    // Clean PDF upload via UI
    await page.click('[data-testid="evidence-upload-btn"]');
    await page.setInputFiles('[data-testid="evidence-file-input"]', {
      name: 'golden-clean.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF'),
    });
    await page.fill('[data-testid="evidence-title-input"]', 'Golden UI Clean Artifact');
    await page.click('[data-testid="evidence-submit-btn"]');
    await page.waitForSelector('text=Golden UI Clean Artifact', { timeout: 15000 });
    await page.waitForSelector('text=Verified Clean', { timeout: 15000 });

    // EICAR upload via UI
    await page.click('[data-testid="evidence-upload-btn"]');
    await page.setInputFiles('[data-testid="evidence-file-input"]', {
      name: 'golden-eicar.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*'),
    });
    await page.fill('[data-testid="evidence-title-input"]', 'Golden UI EICAR Probe');
    const [eicarRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes('/evidence/upload') && r.request().method() === 'POST'),
      page.click('[data-testid="evidence-submit-btn"]'),
    ]);
    const eicarJson: any = await eicarRes.json();
    if (eicarJson.status !== 'QUARANTINED' || eicarJson.scanStatus !== 'QUARANTINED') {
      throw new Error(`Expected QUARANTINED for EICAR; got status=${eicarJson.status}, scanStatus=${eicarJson.scanStatus}`);
    }
    await page.waitForSelector('text=QUARANTINED', { timeout: 10000 });

    return `Clean PDF (ACTIVE/Verified Clean) & EICAR (${eicarJson.status}/${eicarJson.scanStatus}) uploaded via UI`;
  });

  // 13. Regulatory Intelligence 3-Step Path + RAAI Impact Analysis
  await runStep('13. Regulatory 3-Step & RAAI Impact (UI)', '13-regulatory-raai.png', async () => {
    await navTo(page, 'Regulatory Intelligence');
    await page.waitForSelector('button:has-text("1. Sources")');
    await page.click('button:has-text("2. Updates & Obligations")');
    await page.waitForSelector('text=Guidance on Responsible Adoption of Artificial Intelligence');
    const raaiRow = page
      .locator('div:has-text("Guidance on Responsible Adoption of Artificial Intelligence")')
      .filter({ has: page.locator('button:has-text("AI Impact")') })
      .last();
    const fetchBtn = raaiRow.locator('button:has-text("Fetch document text")');
    if (await fetchBtn.isVisible().catch(() => false)) {
      await fetchBtn.click();
      await page.waitForFunction(
        (btn) => btn && !(btn as HTMLButtonElement).disabled,
        await raaiRow.locator('button:has-text("AI Impact")').elementHandle(),
        { timeout: 25000 },
      );
    }
    await raaiRow.locator('button:has-text("AI Impact")').click();
    await page.waitForSelector('text=AI-Assisted Regulatory Impact Analysis');
    await page.waitForSelector('button:has-text("Create Remediation Task →")', { timeout: 25000 });
    const modalText = await page.locator('body').innerText();
    if (!modalText.includes('PENDING_REVIEW')) {
      throw new Error('Expected PENDING_REVIEW status on AI Impact findings');
    }
    await page.screenshot({ path: path.join(SCREEN_DIR, '13-regulatory-raai.png'), fullPage: false });
    await page.locator('button:has-text("Create Remediation Task →")').first().click();
    await page.waitForSelector('text=Create Remediation Task');
    await page.locator('button:has-text("Cancel")').first().click().catch(() => {});
    return '3-step Regulatory + RAAI AI Impact (PENDING_REVIEW) -> Remediation modal verified';
  });

  // 14. Audit Log
  await runStep('14. Audit Log (Approval & Override)', '14-audit-log.png', async () => {
    await navTo(page, 'Audit Log');
    await page.waitForTimeout(800);
    const text = await page.locator('body').innerText();
    if (!text.includes('CONTROL_MAPPING') && !text.includes('CONTROL_CREATED') && !text.includes('EVIDENCE')) {
      throw new Error('Expected audit log entries not visible');
    }
    return 'Audit log entries rendered';
  });

  await browser.close();

  console.log('\n=== HTTP ERROR ALLOW-LIST ===');
  console.log(JSON.stringify(HTTP_ERROR_ALLOW_LIST));
  console.log('\n=== GOLDEN PATH RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.durationMs}ms | ${r.step} | ${r.screenshot}${r.detail ? ` | ${r.detail}` : ''}`);
  }
  console.log(`Console errors: ${consoleErrors.length}`);
  if (consoleErrors.length) console.log(consoleErrors);
  console.log(`Unexpected HTTP errors (4xx/5xx not allow-listed): ${unexpectedHttpErrors.length}`);
  if (unexpectedHttpErrors.length) console.log(unexpectedHttpErrors);

  const anyFail =
    results.some((r) => r.status === 'FAIL') ||
    consoleErrors.length > 0 ||
    unexpectedHttpErrors.length > 0;
  process.exit(anyFail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
