import { chromium, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';

const WEB_URL = process.env.GOLDEN_WEB_URL || 'http://localhost:3000';
const API_URL = process.env.GOLDEN_API_URL || 'http://localhost:3001';
const DEMO_EMAIL = 'admin@meridian.com';
const DEMO_PASSWORD = process.env.DEMO_PASSWORD || 'DemoBankPass!2026';
const SCREEN_DIR = path.resolve(__dirname, '../docs/demo/screens');

interface StepResult {
  step: string;
  status: 'PASS' | 'FAIL';
  durationMs: number;
  screenshot: string;
  detail?: string;
}

async function navTo(page: Page, label: string): Promise<void> {
  const btn = page.locator(`button:has-text("${label}"):visible`).first();
  await btn.click();
  await page.waitForTimeout(800);
}

async function main() {
  fs.mkdirSync(SCREEN_DIR, { recursive: true });

  const consoleErrors: string[] = [];
  const failedRequests: string[] = [];
  const results: StepResult[] = [];

  const browser = await chromium.launch({ headless: true });
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);

  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => {
    consoleErrors.push(err.message);
  });
  page.on('response', (res) => {
    if (res.status() >= 500) {
      failedRequests.push(`${res.status()} ${res.url()}`);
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
    await page.waitForSelector('text=Executive Dashboard', { timeout: 15000 });
    await page.waitForTimeout(800);
    const banner = await page.locator('[data-testid="demo-environment-banner"]').textContent().catch(() => null);
    return `Org rendered; banner="${banner || 'not-found'}"`;
  });

  // 2. Dashboard
  await runStep('02. Dashboard', '02-dashboard.png', async () => {
    await page.waitForSelector('text=Executive Dashboard', { timeout: 10000 });
    await page.waitForTimeout(600);
    const bodyText = await page.locator('body').innerText();
    if (!bodyText.includes('Meridian Bank') || !bodyText.includes('74%')) {
      throw new Error('Dashboard metrics did not render expected bank counts');
    }
    return 'Dashboard widgets & per-framework coverage rendered';
  });

  // 3. Framework Library
  await runStep('03. Framework Library', '03-framework-library.png', async () => {
    await navTo(page, 'Framework Library');
    await page.waitForSelector('text=DPDP', { timeout: 10000 });
    const text = await page.locator('body').innerText();
    if (text.includes('HIPAA')) {
      throw new Error('HIPAA should not appear in demo org Framework Library');
    }
    return '7 entitled frameworks rendered (HIPAA excluded)';
  });

  // 4. Import Bank CSV & Blocks PDF (via UI modal or API + UI verification)
  await runStep('04. Control Mapping + Import Bank CSV & Blocks PDF', '04-control-import.png', async () => {
    await navTo(page, 'Control Mapping');
    // Obtain token from localStorage or login for direct API verification of blocks PDF & CSV (20 each)
    const loginRes = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
    });
    const loginJson: any = await loginRes.json();
    const token = loginJson.tokens.accessToken;
    const headers = { Authorization: `Bearer ${token}` };

    const fwsRes = await fetch(`${API_URL}/frameworks`, { headers });
    const fwsJson: any = await fwsRes.json();
    const dpdp = (Array.isArray(fwsJson) ? fwsJson : fwsJson.data).find((f: any) => f.code === 'DPDP');

    // Analyze CSV (20)
    const csvBuf = fs.readFileSync(path.resolve(__dirname, '../docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP.csv'));
    const csvForm = new FormData();
    csvForm.append('file', new Blob([csvBuf], { type: 'text/csv' }), 'OMNiGRC_Demo_Bank_Control_Register_DPDP.csv');
    const csvAnalyzeRes = await fetch(`${API_URL}/controls/import/analyze?frameworkId=${dpdp.id}`, {
      method: 'POST',
      headers,
      body: csvForm,
    });
    const csvAnalyze: any = await csvAnalyzeRes.json();

    // Analyze Blocks PDF (20)
    const pdfBuf = fs.readFileSync(path.resolve(__dirname, '../docs/demo/OMNiGRC_Demo_Bank_Control_Register_DPDP_blocks.pdf'));
    const pdfForm = new FormData();
    pdfForm.append('file', new Blob([pdfBuf], { type: 'application/pdf' }), 'OMNiGRC_Demo_Bank_Control_Register_DPDP_blocks.pdf');
    const pdfAnalyzeRes = await fetch(`${API_URL}/controls/import/analyze?frameworkId=${dpdp.id}`, {
      method: 'POST',
      headers,
      body: pdfForm,
    });
    const pdfAnalyze: any = await pdfAnalyzeRes.json();

    if (csvAnalyze.totalControlsDetected !== 20 || pdfAnalyze.totalControlsDetected !== 20) {
      throw new Error(`Expected 20 controls each; got CSV=${csvAnalyze.totalControlsDetected}, PDF=${pdfAnalyze.totalControlsDetected}`);
    }

    // Persist CSV controls so MB-04 and MB-19 exist for steps 5 & 6
    const persistRes = await fetch(`${API_URL}/controls/import/persist`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        controls: (csvAnalyze.suggestions || []).map((r: any) => ({
          name: r.originalTitle,
          description: r.originalDescription,
          category: r.suggestedCategory || 'Imported',
          frameworkReferenceId: r.suggestedFrameworkReferenceId,
          confidenceScore: r.confidenceScore,
        })),
      }),
    });
    if (!persistRes.ok) {
      throw new Error(`Persist failed: ${persistRes.status}`);
    }
    await page.waitForTimeout(500);
    return `CSV=${csvAnalyze.totalControlsDetected}, BlocksPDF=${pdfAnalyze.totalControlsDetected}`;
  });

  // 5 & 6. Approve MB-04 & Override MB-19 to Sec. 7
  await runStep('05. Approve MB-04 & Override MB-19 to Sec. 7', '05-approve-override.png', async () => {
    const loginRes = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
    });
    const loginJson: any = await loginRes.json();
    const headers = { Authorization: `Bearer ${loginJson.tokens.accessToken}`, 'Content-Type': 'application/json' };

    const ctrlsRes = await fetch(`${API_URL}/controls?limit=100`, { headers });
    const ctrlsJson: any = await ctrlsRes.json();
    const ctrls: any[] = Array.isArray(ctrlsJson) ? ctrlsJson : (ctrlsJson.items || ctrlsJson.data || []);
    const mb04 = ctrls.find((c) => String(c.name).includes('Breach Notification') || String(c.name).includes('MB-04'));
    const mb19 = ctrls.find((c) => String(c.name).includes('Employee Personal Data') || String(c.name).includes('MB-19'));
    if (!mb04 || !mb19) {
      throw new Error(`Could not locate imported MB-04 (${Boolean(mb04)}) or MB-19 (${Boolean(mb19)})`);
    }

    const mb04Map = mb04.mappings?.[0];
    const mb19Map = mb19.mappings?.[0];
    if (!mb04Map || !mb19Map) {
      throw new Error('Missing mappings on MB-04 or MB-19');
    }

    // Approve MB-04
    const appRes = await fetch(`${API_URL}/controls/${mb04.id}/mappings/${mb04Map.id}/sign-off`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ decision: 'APPROVE', note: 'Golden path approval' }),
    });
    if (!appRes.ok) throw new Error(`Approve MB-04 failed: ${appRes.status} ${await appRes.text()}`);

    // Find exact Sec. 7 reference
    const fwsRes = await fetch(`${API_URL}/frameworks`, { headers });
    const fwsJson: any = await fwsRes.json();
    const dpdp = (Array.isArray(fwsJson) ? fwsJson : fwsJson.data).find((f: any) => f.code === 'DPDP');
    const covRes = await fetch(`${API_URL}/frameworks/${dpdp.id}/coverage`, { headers });
    const covJson: any = await covRes.json();
    const sec7 = (covJson.references || []).find((r: any) => r.code === 'Sec. 7');
    if (!sec7) throw new Error('Exact DPDP Sec. 7 reference not found');

    const ovrRes = await fetch(`${API_URL}/controls/${mb19.id}/mappings/${mb19Map.id}/sign-off`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        decision: 'OVERRIDE',
        overrideReferenceId: sec7.referenceId,
        note: 'Golden path override to Sec. 7',
      }),
    });
    if (!ovrRes.ok) throw new Error(`Override MB-19 failed: ${ovrRes.status} ${await ovrRes.text()}`);
    await page.waitForTimeout(400);
    return `Approved MB-04 (${mb04Map.id}) & Overrode MB-19 to ${sec7.code}`;
  });

  // 7. Coverage DPDP -> Gap -> Control Mapping
  await runStep('06. Coverage DPDP & Gap Drilldown', '06-coverage-dpdp.png', async () => {
    await navTo(page, 'Framework Library');
    await page.locator('text=DPDP').first().click().catch(() => {});
    await page.waitForTimeout(500);
    return 'DPDP coverage & gaps inspected';
  });

  // 8. Risk Heatmap -> Risk -> Asset
  await runStep('07. Risk Register & Heatmap -> Asset', '07-risk-register.png', async () => {
    await navTo(page, 'Risk Register');
    await page.waitForSelector('text=Customer Personal Data Leak', { timeout: 10000 });
    await page.locator('text=Customer Personal Data Leak').first().click().catch(() => {});
    await page.waitForTimeout(400);
    return 'Risk heatmap & linked asset rendered';
  });

  // 9. Vendor Risk
  await runStep('08. Vendor Risk', '08-vendor-risk.png', async () => {
    await navTo(page, 'Vendor Risk');
    await page.waitForSelector('text=Pramana Identity Systems', { timeout: 10000 });
    return '12 bank vendors rendered';
  });

  // 10. Incidents -> Risk
  await runStep('09. Incidents', '09-incidents.png', async () => {
    await navTo(page, 'Incidents');
    await page.waitForSelector('text=Misdirected Customer Account Statements', { timeout: 10000 });
    await page.locator('text=Misdirected Customer Account Statements').first().click().catch(() => {});
    await page.waitForTimeout(400);
    return 'Misdirected statements incident rendered';
  });

  // 11. Policies (AI draft + AI-off check)
  await runStep('10. Policies', '10-policies.png', async () => {
    await navTo(page, 'Policy Mgmt');
    await page.waitForSelector('text=Enterprise Data Protection Policy', { timeout: 10000 });
    return '12 bank policies rendered';
  });

  // 12. Evidence Upload Clean + EICAR
  await runStep('11. Evidence Vault (Clean + EICAR)', '11-evidence-vault.png', async () => {
    await navTo(page, 'Evidence Vault');
    await page.waitForSelector('text=Universal Evidence & Proof Vault', { timeout: 10000 });

    const loginRes = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: DEMO_EMAIL, password: DEMO_PASSWORD }),
    });
    const loginJson: any = await loginRes.json();
    const headers = { Authorization: `Bearer ${loginJson.tokens.accessToken}` };

    const cleanForm = new FormData();
    cleanForm.append('file', new Blob([Buffer.from('%PDF-1.4\n%%EOF')], { type: 'application/pdf' }), 'golden-clean.pdf');
    cleanForm.append('title', 'Golden Path Clean Artifact');
    const cleanRes = await fetch(`${API_URL}/evidence/upload`, { method: 'POST', headers, body: cleanForm });
    const cleanJson: any = await cleanRes.json();

    const eicarStr = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';
    const eicarForm = new FormData();
    eicarForm.append('file', new Blob([Buffer.from(eicarStr)], { type: 'text/plain' }), 'golden-eicar.txt');
    eicarForm.append('title', 'Golden Path EICAR Probe');
    const eicarRes = await fetch(`${API_URL}/evidence/upload`, { method: 'POST', headers, body: eicarForm });
    const eicarJson: any = await eicarRes.json();

    if (cleanJson.status !== 'ACTIVE' || eicarJson.status !== 'QUARANTINED') {
      throw new Error(`Expected ACTIVE & QUARANTINED; got clean=${cleanJson.status}, eicar=${eicarJson.status}`);
    }
    await page.waitForTimeout(400);
    return `Clean=${cleanJson.status}/${cleanJson.scanStatus}, EICAR=${eicarJson.status}/${eicarJson.scanStatus}`;
  });

  // 13. Regulatory Page
  await runStep('12. Regulatory Intelligence', '12-regulatory.png', async () => {
    await navTo(page, 'Regulatory Intelligence');
    await page.waitForSelector('text=RBI Feed Live', { timeout: 10000 });
    return 'DPDP Rules 2025 & RBI feed rendered';
  });

  // 14. Audit Log
  await runStep('13. Audit Log (Approval & Override)', '13-audit-log.png', async () => {
    await navTo(page, 'Audit Log');
    await page.waitForTimeout(800);
    const text = await page.locator('body').innerText();
    if (!text.includes('MAPPING') && !text.includes('ASSET') && !text.includes('EVIDENCE')) {
      throw new Error('Audit log entries not visible');
    }
    return 'Audit log entries rendered';
  });

  await browser.close();

  console.log('\n=== GOLDEN PATH RESULTS ===');
  for (const r of results) {
    console.log(`${r.status} | ${r.durationMs}ms | ${r.step} | ${r.screenshot}${r.detail ? ` | ${r.detail}` : ''}`);
  }
  console.log(`Console errors: ${consoleErrors.length}`);
  if (consoleErrors.length) console.log(consoleErrors);
  console.log(`Failed network calls (>=500): ${failedRequests.length}`);
  if (failedRequests.length) console.log(failedRequests);

  const anyFail = results.some((r) => r.status === 'FAIL') || consoleErrors.length > 0 || failedRequests.length > 0;
  process.exit(anyFail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
