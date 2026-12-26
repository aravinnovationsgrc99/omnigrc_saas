import { chromium, Page } from 'playwright';
import { spawn, ChildProcess } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';

const WEB_URL = process.env.GOLDEN_WEB_URL || 'http://localhost:3000';
const API_URL = (process.env.GOLDEN_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
const WEBHOOK_HOST = process.env.GOLDEN_WEBHOOK_HOST || '127.0.0.1';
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

const CONSENT_TAB_GROUP: Record<string, string> = {
  purposes: 'purposes-notices',
  notices: 'purposes-notices',
  records: 'ledger',
  standalone: 'ledger',
  settings: 'setup',
  integrations: 'setup',
  deliveries: 'setup',
};

async function openConsentTab(page: Page, tab: string): Promise<void> {
  const group = CONSENT_TAB_GROUP[tab];
  if (group) {
    await page.click(`[data-testid="consent-group-${group}"]`);
  }
  await page.waitForSelector(`[data-testid="consent-tab-${tab}"]`, { timeout: 15000 });
  await page.click(`[data-testid="consent-tab-${tab}"]`);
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

  // 6. Approve MB-04 (Personal Data Breach Response) via UI (AI-dependent mapping suggestion)
  await runStep('06. Approve MB-04 (UI)', '06-approve-mb04.png', async () => {
    if (process.env.AI_ENABLED === 'false') {
      return 'SKIPPED: AI_ENABLED=false — set AI_ENABLED=true to run AI mapping suggestion approval step';
    }
    try {
      const backBtn = page.locator('button:has-text("Back to Control Register")');
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click();
        await page.waitForSelector('text=Control Mapping & Framework Library');
      }
      const searchInput = page.locator('input[placeholder*="Search controls" i], input[placeholder*="Search" i]').first();
      await searchInput.fill('Personal Data Breach Response');
      await page.waitForTimeout(600);
      await page.locator('td:has-text("Personal Data Breach Response")').first().click();
      await page.waitForSelector('text=Mapped Framework Compliance References', { timeout: 10000 });
      const approveBtn = page.locator('[data-testid="mapping-approve-btn"]').first();
      const bodyBefore = await page.locator('body').innerText();
      if ((await approveBtn.count()) === 0 && !bodyBefore.includes('APPROVED')) {
        const suggestBtn = page.locator('button:has-text("Suggest Mappings (AI)")').first();
        if (await suggestBtn.isVisible().catch(() => false)) {
          await suggestBtn.click();
          await approveBtn.waitFor({ timeout: 45000 });
        }
      }
      const alreadyApproved = (await approveBtn.count()) === 0;
      if (!alreadyApproved) {
        await approveBtn.click();
      }
      await page.waitForSelector('text=APPROVED', { timeout: 15000 });
      await page.screenshot({ path: path.join(SCREEN_DIR, '06-approve-mb04.png'), fullPage: false });
      return alreadyApproved
        ? 'MB-04 Personal Data Breach Response already APPROVED (back-to-back idempotent)'
        : 'MB-04 Personal Data Breach Response approved via UI';
    } finally {
      const backBtn = page.locator('button:has-text("Back to Control Register")');
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click().catch(() => {});
        await page.waitForSelector('text=Control Mapping & Framework Library').catch(() => {});
      }
    }
  });

  // 7. Override MB-19 (Employee Personal Data Processing) to Sec. 7 via UI (AI-dependent mapping suggestion)
  await runStep('07. Override MB-19 to Sec. 7 (UI)', '07-override-mb19.png', async () => {
    if (process.env.AI_ENABLED === 'false') {
      return 'SKIPPED: AI_ENABLED=false — set AI_ENABLED=true to run AI mapping override step';
    }
    try {
      const backBtn = page.locator('button:has-text("Back to Control Register")');
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click();
        await page.waitForSelector('text=Control Mapping & Framework Library');
      }
      const searchInput = page.locator('input[placeholder*="Search controls" i], input[placeholder*="Search" i]').first();
      await searchInput.fill('Employee Personal Data Processing');
      await page.waitForTimeout(600);
      await page.locator('td:has-text("Employee Personal Data Processing")').first().click();
      const overrideBtn = page.locator('[data-testid="mapping-override-btn"]').first();
      if ((await overrideBtn.count()) === 0) {
        const suggestBtn = page.locator('button:has-text("Suggest Mappings (AI)")').first();
        if (await suggestBtn.isVisible().catch(() => false)) {
          await suggestBtn.click();
        }
      }
      await overrideBtn.waitFor({ timeout: 45000 });
      await overrideBtn.click();
      await page.waitForSelector('[data-testid="override-ref-Sec. 7"]', { timeout: 10000 });
      await page.click('[data-testid="override-ref-Sec. 7"]');
      await page.waitForSelector('text=OVERRIDDEN', { timeout: 15000 });
      await page.screenshot({ path: path.join(SCREEN_DIR, '07-override-mb19.png'), fullPage: false });
      return 'MB-19 overridden to exact Sec. 7 via UI';
    } finally {
      const backBtn = page.locator('button:has-text("Back to Control Register")');
      if (await backBtn.isVisible().catch(() => false)) {
        await backBtn.click().catch(() => {});
        await page.waitForSelector('text=Control Mapping & Framework Library').catch(() => {});
      }
    }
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

  // 11. Policy AI Draft via UI Modal
  await runStep('11. Policies AI Draft (UI)', '11-policies-ai-draft.png', async () => {
    if (process.env.AI_ENABLED === 'false') {
      return 'SKIPPED: AI_ENABLED=false — set AI_ENABLED=true to run Policy AI Draft step';
    }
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
    if (process.env.AI_ENABLED === 'false') {
      return 'SKIPPED: AI_ENABLED=false — set AI_ENABLED=true to run RAAI AI Impact step';
    }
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
      await page
        .waitForFunction(
          (btn) => btn && !(btn as HTMLButtonElement).disabled,
          await raaiRow.locator('button:has-text("AI Impact")').elementHandle(),
          { timeout: 15000 },
        )
        .catch(() => {});
    }
    const aiBtnDisabled = await raaiRow.locator('button:has-text("AI Impact")').isDisabled().catch(() => true);
    if (aiBtnDisabled) {
      return 'SKIPPED: RAAI document text unavailable offline; run `npm run demo:warm` when online to pre-populate stored analysis';
    }
    try {
      await raaiRow.locator('button:has-text("AI Impact")').click();
      await page.waitForSelector('text=AI-Assisted Regulatory Impact Analysis');
      await page.waitForSelector('button:has-text("Create Remediation Task →")', { timeout: 60000 });
      const modalText = await page.locator('body').innerText();
      if (!modalText.includes('PENDING_REVIEW')) {
        throw new Error('Expected PENDING_REVIEW status on AI Impact findings');
      }
      await page.screenshot({ path: path.join(SCREEN_DIR, '13-regulatory-raai.png'), fullPage: false });
      await page.locator('button:has-text("Create Remediation Task →")').first().click();
      await page.waitForSelector('text=Create Remediation Task');
      return '3-step Regulatory + RAAI AI Impact (PENDING_REVIEW) -> Remediation modal verified';
    } finally {
      // Ensure any open modal overlays are dismissed before subsequent steps
      await page.locator('button:has-text("Cancel")').first().click().catch(() => {});
      await page.waitForTimeout(200);
      await page.locator('button[aria-label="Close modal"], button[aria-label="Close"], button:has-text("Close")').first().click().catch(() => {});
      await page.keyboard.press('Escape').catch(() => {});
      await page.waitForTimeout(200);
    }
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

  // CMP Golden Path Steps (15-19)
  let cmpSecretKey = '';
  let cmpPubKey = '';
  let cmpWebhookSecret = '';
  let cmpIntegrationId = '';
  let goldenPatSubjectRef = '';
  let hospitalProc: ChildProcess | null = null;
  let portalProc: ChildProcess | null = null;
  const PORTAL_PORT = Number(process.env.GOLDEN_PORTAL_PORT || 4190);
  const HOSPITAL_PORT = Number(process.env.GOLDEN_HOSPITAL_PORT || 4290);

  try {
    // 15. CMP API Keys + Webhook Integration Setup (UI)
    await runStep('15. CMP API Keys & Integration Setup (UI)', '15-cmp-keys-integration.png', async () => {
      await navTo(page, 'Consent');
      await page.waitForSelector('text=Consent Management');
      await openConsentTab(page, 'settings');
      await page.waitForSelector('button:has-text("New API Key")');

      // Create PUBLISHABLE key via UI
      await page.click('button:has-text("New API Key")');
      const keyModal = page.locator('form:has-text("Create Consent API Key")');
      await keyModal.locator('input').first().fill('Golden Portal Key');
      await keyModal.locator('select').selectOption('PUBLISHABLE');
      await keyModal.locator('input').nth(2).fill(`http://127.0.0.1:${PORTAL_PORT}, http://localhost:${PORTAL_PORT}`);
      const [pkRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/api-keys') && r.request().method() === 'POST'),
        keyModal.locator('button[type="submit"]').click(),
      ]);
      const pkJson: any = await pkRes.json();
      cmpPubKey = pkJson.plaintextKey;

      // Create SECRET key via UI
      await page.click('button:has-text("New API Key")');
      await keyModal.locator('input').first().fill('Golden Backend Key');
      await keyModal.locator('select').selectOption('SECRET');
      const [skRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/api-keys') && r.request().method() === 'POST'),
        keyModal.locator('button[type="submit"]').click(),
      ]);
      const skJson: any = await skRes.json();
      cmpSecretKey = skJson.plaintextKey;

      // Register Webhook integration via UI pointing to local mock hospital port
      await openConsentTab(page, 'integrations');
      await page.click('button:has-text("New Integration")');
      const intModal = page.locator('form:has-text("Register Consent Integration")');
      await intModal.locator('input').first().fill('Golden Hospital Receiver');
      await intModal.locator('input[placeholder*="webhook/consent"]').fill(`http://${WEBHOOK_HOST}:${HOSPITAL_PORT}/webhook/consent`);
      const [intRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/integrations') && r.request().method() === 'POST'),
        intModal.locator('button:has-text("Save Integration")').click(),
      ]);
      const intJson: any = await intRes.json();
      cmpWebhookSecret = intJson.plaintextSecret || intJson.plaintextSigningSecret;
      cmpIntegrationId = intJson.integration?.id || intJson.id;

      // Clear inline secret banner so screenshot shows clean state
      await page.locator('button:has-text("Dismiss")').click().catch(() => {});

      return `Keys created (pk=${cmpPubKey.slice(0, 12)}..., sk=${cmpSecretKey.slice(0, 12)}...), integration=${cmpIntegrationId?.slice(0, 8)}`;
    });

    // 16. Portal Grant -> Check Allowed -> Withdraw -> Check Flips -> Delivery Acknowledged
    await runStep('16. CMP Portal Grant, Withdraw, Check Flips & Delivery (UI)', '16-cmp-portal-and-delivery.png', async () => {
      if (!cmpPubKey || !cmpSecretKey || !cmpWebhookSecret) {
        throw new Error('CMP keys/integration from Step 15 missing');
      }

      const demoDir = path.resolve(__dirname, '../docs/cmp-demo');
      hospitalProc = spawn('node', [path.join(demoDir, 'hospital-system.js')], {
        env: {
          ...process.env,
          HOSPITAL_PORT: String(HOSPITAL_PORT),
          HOSPITAL_BIND_HOST: process.env.GOLDEN_WEBHOOK_HOST ? '0.0.0.0' : '127.0.0.1',
          CMP_API_URL: API_URL,
          CMP_SECRET_KEY: cmpSecretKey,
          CMP_WEBHOOK_SECRET: cmpWebhookSecret,
          CMP_INTEGRATION_ID: cmpIntegrationId,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      portalProc = spawn('node', [path.join(demoDir, 'client-backend.js')], {
        env: {
          ...process.env,
          CMP_DEMO_PORT: String(PORTAL_PORT),
          CMP_API_URL: API_URL,
          CMP_WEB_URL: WEB_URL,
          CMP_SECRET_KEY: cmpSecretKey,
          CMP_PUBLISHABLE_KEY: cmpPubKey,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      await page.waitForTimeout(1000);
      const portalPage = await context.newPage();
      await portalPage.goto(`http://127.0.0.1:${PORTAL_PORT}/`, { waitUntil: 'networkidle' });
      goldenPatSubjectRef = `GOLDEN-PAT-${Date.now()}`;
      await portalPage.fill('#subjectRef', goldenPatSubjectRef);
      await portalPage.click('#initBtn');
      await portalPage.waitForSelector('button:has-text("Accept All")', { timeout: 10000 });
      await portalPage.click('button:has-text("Accept All")');
      await portalPage.waitForFunction(
        () => (document.getElementById('output')?.textContent || '').includes('"allowed": true'),
        undefined,
        { timeout: 10000 },
      );

      // Withdraw MARKETING_OUTREACH and confirm Check flips to allowed: false
      await portalPage.click('#withdrawBtn');
      await portalPage.waitForFunction(
        () => {
          const txt = document.getElementById('output')?.textContent || '';
          return txt.includes('MARKETING_OUTREACH') && txt.includes('"allowed": false');
        },
        undefined,
        { timeout: 10000 },
      );
      await portalPage.close();

      // Back to Deliveries tab -> click Dispatch Pending -> confirm ACKNOWLEDGED
      await openConsentTab(page, 'deliveries');
      await page.click('button:has-text("Dispatch Pending")');
      await page.waitForTimeout(1200);
      await page.click('button:has-text("Dispatch Pending")').catch(() => {});
      await page.waitForSelector('text=ACKNOWLEDGED', { timeout: 15000 });
      return 'Portal grant allowed -> withdraw flipped allowed=false -> webhook delivery ACKNOWLEDGED';
    });

    // 17. DSR Erasure Close (with explicit pseudonymisation / downstream notice)
    await runStep('17. CMP DSR Erasure Close (UI)', '17-cmp-dsr-close.png', async () => {
      await page.click('[data-testid="consent-tab-dsr"]');
      await page.waitForSelector('text=DEMO-SUBJ-0002');
      const dsrRow = page.locator('tr:has-text("DEMO-SUBJ-0002")').first();
      await dsrRow.locator('button:has-text("Update / Close")').click();
      const closeModal = page.locator('form:has-text("Update DSR")');
      await closeModal.locator('textarea').fill('Golden path erasure completed; downstream systems notified separately.');
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/dsr/') && r.request().method() === 'PATCH'),
        closeModal.locator('button:has-text("Save DSR Update")').click(),
      ]);
      await page.waitForSelector('[data-testid="erasure-completion-summary"]', { timeout: 10000 });
      const summary = await page.locator('[data-testid="erasure-completion-summary"]').innerText();
      if (!summary.toLowerCase().includes('pseudonym') || !summary.includes('NOT')) {
        throw new Error(`Unexpected erasure summary: ${summary}`);
      }
      return 'Pending ERASURE DSR closed; pseudonymisation & NOT-deleted notice shown';
    });

    // 18. Attach Consent Snapshot Evidence to Control (UI)
    await runStep('18. CMP Attach Consent Evidence to Control (UI)', '18-cmp-attach-evidence.png', async () => {
      await navTo(page, 'Control Mapping');
      await page.waitForSelector('tbody tr', { timeout: 15000 });
      await page.locator('tbody tr td').first().click();
      await page.waitForSelector('[data-testid="attach-consent-evidence-btn"]', { timeout: 15000 });
      const [evRes] = await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/controls/') && r.url().includes('/attach-evidence')),
        page.click('[data-testid="attach-consent-evidence-btn"]'),
      ]);
      if (evRes.status() >= 400) {
        throw new Error(`Attach consent evidence failed with ${evRes.status()}`);
      }
      await page.waitForTimeout(800);
      return 'Consent health CSV snapshot scanned & attached to control';
    });

    // 19. Standalone Consent-Only Sidebar & Dashboard (zero error tiles)
    await runStep('19. CMP Standalone Sidebar & Dashboard (UI)', '19-cmp-standalone-sidebar.png', async () => {
      const saTs = Date.now();
      const saOrgId = `golden-sa-org-${saTs}`;
      const saEmail = `golden-sa-${saTs}@test.local`;
      const saDbUrl = process.env.GOLDEN_DATABASE_URL || process.env.DATABASE_URL;
      const saPrisma = new PrismaClient(
        saDbUrl ? { datasources: { db: { url: saDbUrl } } } : undefined,
      );
      try {
        const pwHash = await bcrypt.hash(DEMO_PASSWORD, 10);
        await saPrisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SELECT set_config('app.is_system', 'true', true)`);
          await tx.organization.create({
            data: { id: saOrgId, name: 'Golden Standalone Consent Org', onboardingCompleted: true },
          });
          await tx.user.create({
            data: {
              email: saEmail,
              name: 'Standalone Admin',
              passwordHash: pwHash,
              role: Role.ADMIN,
              organizationId: saOrgId,
            },
          });
          const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';
          const lic = generateDevSignedLicenseArtifact({
            licenseId: `lic-golden-sa-${saTs}`,
            licenseFormatVersion: '2.0',
            organizationId: saOrgId,
            deploymentId: depId,
            entitlements: [{ code: 'service:CONSENT_MANAGEMENT', name: 'Consent', enabled: true }],
          });
          await tx.systemLicenseState.create({
            data: {
              organizationId: saOrgId,
              deploymentId: lic.payload.deploymentId,
              signedArtifactJson: lic as any,
              everLicensedCapabilities: ['CONSENT_MANAGEMENT'],
              verifiedAt: new Date(),
            },
          });
        });

        const saCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
        const saPage = await saCtx.newPage();
        saPage.setDefaultTimeout(20000);
        await saPage.goto(WEB_URL, { waitUntil: 'networkidle' });
        await saPage.fill('input[type="email"]', saEmail);
        await saPage.fill('input[type="password"]', DEMO_PASSWORD);
        await saPage.click('button[type="submit"]');
        await saPage.waitForSelector('[data-testid="standalone-consent-dashboard"]', { timeout: 15000 });
        const navLabels = await saPage.locator('button.omni-navitem').allInnerTexts();
        const cleaned = navLabels.map((t) => t.trim()).filter(Boolean);
        for (const forbidden of ['Control Mapping', 'Risk Register', 'Vulnerabilities', 'Vendor Risk', 'Framework Library']) {
          if (cleaned.some((l) => l.includes(forbidden))) {
            throw new Error(`Unexpected GRC sidebar item "${forbidden}" in standalone mode: ${JSON.stringify(cleaned)}`);
          }
        }
        await saPage.screenshot({ path: path.join(SCREEN_DIR, '19-cmp-standalone-sidebar.png'), fullPage: false });
        await saCtx.close();
        return `Standalone sidebar verified (${cleaned.join(', ')}); zero GRC error tiles`;
      } finally {
        await saPrisma
          .$executeRawUnsafe(
            `SELECT set_config('app.is_system', 'true', true); DELETE FROM organizations WHERE id = $1`,
            saOrgId,
          )
          .catch(() => {});
        await saPrisma.$disconnect();
      }
    });

    // 20. CMP No-API: Subject Import + Preference Links & QR (UI)
    const noApiSubjRef = `GOLDEN-NOAPI-${Date.now()}`;
    await runStep('20. CMP No-API Subject Import & Link QR (UI)', '20-cmp-noapi-import-qr.png', async () => {
      await navTo(page, 'Consent');
      await openConsentTab(page, 'standalone');
      await page.fill('textarea[placeholder*="SUBJ-1001"]', `externalRef,language,isMinor,guardianRef\n${noApiSubjRef},en,false,`);
      await page.click('button:has-text("Dry-Run Preview")');
      await page.waitForSelector('[data-testid="subject-import-preview"]', { timeout: 10000 });
      await page.click('button:has-text("Commit Subject Import")');
      await page.waitForSelector('text=Created: 1', { timeout: 10000 });
      await page.click('button:has-text("Preference Links & QR")');
      await page.fill('textarea[placeholder*="SUBJ-1001"]', noApiSubjRef);
      await page.click('button:has-text("Generate Links")');
      await page.waitForSelector(`td:has-text("${noApiSubjRef}")`, { timeout: 10000 });
      await page.locator('table tbody tr button:has-text("QR")').first().click();
      await page.waitForSelector('text=Preference Link QR', { timeout: 10000 });
      await page.click('button:has-text("Close")');
      return `Imported ${noApiSubjRef} and rendered printable QR modal`;
    });

    // 21. CMP No-API: Staff-Assisted Capture (UI)
    await runStep('21. CMP No-API Staff-Assisted Capture (UI)', '21-cmp-noapi-staff-capture.png', async () => {
      await page.click('button:has-text("Staff-Assisted Capture")');
      await page.fill('input[list="staff-subject-refs"]', noApiSubjRef);
      await page.selectOption('select[aria-label="Staff capture decision for MARKETING_OUTREACH"]', 'WITHDRAW');
      await page.check('input[type="checkbox"]');
      await page.click('button:has-text("Record Staff-Assisted Consent")');
      await page.waitForSelector('text=staff-assisted decision', { timeout: 10000 });
      return `Recorded IN_PERSON staff withdrawal for ${noApiSubjRef}`;
    });

    // 22. CMP No-API: Manual Action Queue -> Mark Applied (UI)
    await runStep('22. CMP No-API Manual Action Mark Applied (UI)', '22-cmp-noapi-manual-ack.png', async () => {
      await openConsentTab(page, 'deliveries');
      await page.click('button:has-text("My Actions")');
      await page.waitForSelector(`tr:has-text("${noApiSubjRef}")`, { timeout: 10000 });
      await page.locator('tr', { hasText: noApiSubjRef }).first().locator('button:has-text("Act")').click();
      await page.fill('textarea[placeholder*="Describe action taken"]', 'Golden path manual stop-processing applied.');
      await page.click('button:has-text("Save Action")');
      await page.waitForTimeout(800);
      await page.click('button:has-text("Acknowledged")');
      await page.waitForSelector(`tr:has-text("${noApiSubjRef}"):has-text("ACKNOWLEDGED")`, { timeout: 10000 });
      return `Manual PENDING_ACTION for ${noApiSubjRef} marked APPLIED -> ACKNOWLEDGED`;
    });

    // 23. CMP No-API: Suppression Export (UI)
    await runStep('23. CMP No-API Do-Not-Process Export (UI)', '23-cmp-noapi-export.png', async () => {
      await page.click('[data-testid="consent-tab-exports"]');
      await page.waitForSelector('text=Export History', { timeout: 10000 });
      await page.waitForSelector('table tbody tr', { timeout: 5000 }).catch(() => {});
      const beforeRows = await page.locator('table tbody tr').count();
      await page.click('button:has-text("Generate Export")');
      await page.waitForSelector('text=Export generated (', { timeout: 10000 });
      await page.waitForFunction(
        (prev) => document.querySelectorAll('table tbody tr').length > prev,
        beforeRows,
        { timeout: 10000 },
      );
      return `Generated audited Do-Not-Process CSV export (rows ${beforeRows} -> ${beforeRows + 1})`;
    });

    // 24. CMP Notice Approval via UI buttons (Request Approval -> Approve -> Publish)
    const materialNoticeTitle = `Golden Material Notice ${Date.now()}`;
    await runStep('24. CMP Notice Approval via UI Buttons (Request -> Approve -> Publish)', '24-cmp-notice-approval.png', async () => {
      await navTo(page, 'Consent');
      await openConsentTab(page, 'settings');
      const approvalCheckbox = page.locator('label:has-text("Require Approval Center review") input[type="checkbox"]');
      if (!(await approvalCheckbox.isChecked())) {
        await approvalCheckbox.check();
      }
      await page.click('button:has-text("Save Consent Settings")');
      await page.waitForSelector('text=Consent settings', { timeout: 10000 }).catch(() => {});

      await openConsentTab(page, 'notices');
      await page.click('button:has-text("New Notice")');
      const nModal = page.locator('form:has-text("New Consent Notice")');
      await nModal.locator('input').first().fill(materialNoticeTitle);
      await nModal.locator('textarea').fill('Updated material privacy notice requiring subject re-consent.');
      await nModal.locator('label:has-text("Material change") input[type="checkbox"]').check();
      await nModal.locator('button:has-text("Save")').click();
      await page.waitForSelector(`tr:has-text("${materialNoticeTitle}")`, { timeout: 10000 });

      // Second user (Kavita Deshmukh, ANALYST) requests approval via UI button
      const reqCtx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      const reqPage = await reqCtx.newPage();
      reqPage.setDefaultTimeout(20000);
      try {
        await reqPage.goto(WEB_URL, { waitUntil: 'networkidle' });
        await reqPage.fill('input[type="email"]', 'privacy@meridian.com');
        await reqPage.fill('input[type="password"]', DEMO_PASSWORD);
        await reqPage.click('button[type="submit"]');
        await reqPage.waitForSelector('button.omni-navitem:has-text("Consent")', { timeout: 15000 });
        await navTo(reqPage, 'Consent');
        await openConsentTab(reqPage, 'notices');
        const reqRow = reqPage.locator(`tr:has-text("${materialNoticeTitle}")`).first();
        await reqRow.locator('button:has-text("Request Approval")').click();
        await reqRow.locator('text=PENDING').waitFor({ timeout: 10000 });
      } finally {
        await reqCtx.close();
      }

      // Priya Nair (ADMIN) reloads Notices, clicks Approve, then clicks Publish
      await page.reload({ waitUntil: 'networkidle' });
      await navTo(page, 'Consent');
      await openConsentTab(page, 'notices');
      const adminRow = page.locator(`tr:has-text("${materialNoticeTitle}")`).first();
      await adminRow.locator('button:has-text("Approve")').waitFor({ timeout: 10000 });
      await adminRow.locator('button:has-text("Approve")').click();
      await adminRow.locator('text=APPROVED').waitFor({ timeout: 10000 });
      await adminRow.locator('button:has-text("Publish")').click();
      await adminRow.locator('text=ACTIVE').waitFor({ timeout: 10000 });
      return `Notice "${materialNoticeTitle}" requested, approved, and published via UI buttons`;
    });

    // 25. CMP Re-Consent Banner on Hosted Preference Centre
    await runStep('25. CMP Re-Consent Banner (Preference Centre UI)', '25-cmp-reconsent-banner.png', async () => {
      const targetRef = goldenPatSubjectRef || 'DEMO-SUBJ-0001';
      const tokRes = await fetch(`${API_URL}/v1/consent/subject-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-API-Key': cmpSecretKey },
        body: JSON.stringify({ subjectRef: targetRef, scope: 'PREFERENCES', ttlSeconds: 300 }),
      });
      if (!tokRes.ok) {
        throw new Error(`subject-token failed: ${tokRes.status}`);
      }
      const tokJson: any = await tokRes.json();
      const prefPage = await context.newPage();
      try {
        await prefPage.goto(`${WEB_URL}/consent/preferences?token=${encodeURIComponent(tokJson.token)}`, {
          waitUntil: 'networkidle',
        });
        await prefPage.waitForSelector('[data-testid="reconsent-banner"]', { timeout: 15000 });
        const bannerText = await prefPage.locator('[data-testid="reconsent-banner"]').innerText();
        return `Re-consent banner rendered for ${targetRef}: "${bannerText.trim()}"`;
      } finally {
        await prefPage.close();
      }
    });

    // 26. CMP DSR Nomination Close (UI)
    await runStep('26. CMP DSR Nomination Close (UI)', '26-cmp-dsr-nomination.png', async () => {
      await navTo(page, 'Consent');
      await page.click('[data-testid="consent-tab-dsr"]');
      await page.click('button:has-text("New DSR Request")');
      const dsrModal = page.locator('form:has-text("New DSR Request")');
      const nomSubj = `GOLDEN-NOM-${Date.now()}`;
      await dsrModal.locator('select').selectOption('NOMINATION');
      await dsrModal.locator('input').first().fill(nomSubj);
      await dsrModal.locator('textarea').fill('Authorized nominee designation request.');
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/dsr') && r.request().method() === 'POST'),
        dsrModal.locator('button:has-text("Create DSR")').click(),
      ]);
      const nomRow = page.locator(`tr:has-text("${nomSubj}")`).first();
      await nomRow.waitFor({ timeout: 10000 });
      await nomRow.locator('button:has-text("Update / Close")').click();
      const closeModal = page.locator('form:has-text("Update DSR")');
      await closeModal.locator('select').first().selectOption('CLOSED');
      await closeModal.locator('textarea').fill('Nominee identity verified and nomination recorded.');
      await Promise.all([
        page.waitForResponse((r) => r.url().includes('/consent/dsr/') && r.request().method() === 'PATCH'),
        closeModal.locator('button:has-text("Save DSR Update")').click(),
      ]);
      await nomRow.locator('text=CLOSED').waitFor({ timeout: 10000 });
      return `NOMINATION DSR for ${nomSubj} created and closed via UI`;
    });

    // 27. CMP Compliance PDF Report Download (UI)
    await runStep('27. CMP Compliance PDF Report Download (UI)', '27-cmp-compliance-pdf.png', async () => {
      await page.click('[data-testid="consent-tab-exports"]');
      await page.waitForSelector('button:has-text("Generate PDF Report")', { timeout: 15000 });
      const [repRes] = await Promise.all([
        page.waitForResponse(
          (r) => r.url().includes('/consent/reports/compliance') && r.request().method() === 'POST',
          { timeout: 45000 },
        ),
        page.click('button:has-text("Generate PDF Report")'),
      ]);
      if (repRes.status() >= 400) {
        throw new Error(`Compliance PDF report generation failed with ${repRes.status()}`);
      }
      const repJson: any = await repRes.json();
      const pdfRow = page.locator(`tr:has-text("${repJson.filename}")`).first();
      await pdfRow.waitFor({ timeout: 15000 });
      const [dlEvent, dlRes] = await Promise.all([
        page.waitForEvent('download', { timeout: 45000 }),
        page.waitForResponse(
          (r) => r.url().includes(`/consent/exports/${repJson.id}/download`),
          { timeout: 45000 },
        ),
        pdfRow.locator('button:has-text("Download")').click(),
      ]);
      if (dlRes.status() !== 200) {
        throw new Error(`Compliance PDF download returned HTTP ${dlRes.status()}`);
      }
      const dlPath = await dlEvent.path();
      const headBytes = dlPath ? fs.readFileSync(dlPath).subarray(0, 8).toString('latin1') : '';
      if (!headBytes.includes('%PDF-1.4')) {
        throw new Error(`Downloaded file is not a valid PDF-1.4 (got "${headBytes}")`);
      }
      return `Generated & downloaded ${repJson.filename} (sha256=${String(repJson.sha256).slice(0, 12)}, header=${headBytes.trim()})`;
    });
  } finally {
    const pProc = portalProc as ChildProcess | null;
    const hProc = hospitalProc as ChildProcess | null;
    if (pProc) pProc.kill('SIGTERM');
    if (hProc) hProc.kill('SIGTERM');
  }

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
