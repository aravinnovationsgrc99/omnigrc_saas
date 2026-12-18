import * as fs from 'fs';
import * as path from 'path';
import { NestFactory } from '@nestjs/core';

function loadEnvFile(filePath: string): void {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, 'utf8').split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (!m) continue;
    const key = m[1];
    if (process.env[key] === undefined || process.env[key] === '') {
      process.env[key] = m[2].replace(/^["']|["']$/g, '');
    }
  }
}

async function main() {
  const rootDir = path.resolve(__dirname, '..');
  loadEnvFile(path.join(rootDir, '.env'));
  loadEnvFile(path.join(rootDir, 'apps', 'api', '.env'));

  if (!process.env.SCHEDULER_ENABLED) {
    process.env.SCHEDULER_ENABLED = 'false';
  }

  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { AppModule } = require('../apps/api/src/app.module');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { PrismaService } = require('../apps/api/src/prisma/prisma.service');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RegulatoryIngestionService } = require('../apps/api/src/regulatory-intelligence/regulatory-ingestion.service');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { RegulatoryImpactAnalysisService } = require('../apps/api/src/regulatory-intelligence/ai/regulatory-impact-analysis.service');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { GeminiProvider } = require('../apps/api/src/controls/ai/gemini.provider');
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { TenantContext } = require('../apps/api/src/tenant/tenant.context');

  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: ['error', 'warn'],
  });

  try {
    const prisma = app.get(PrismaService);
    const ingestionService = app.get(RegulatoryIngestionService);
    const impactService = app.get(RegulatoryImpactAnalysisService);
    const geminiProvider = app.get(GeminiProvider);

    await TenantContext.run({ isSystemContext: true }, async () => {
      const org =
        (await prisma.organization.findFirst({
          where: { id: '00000000-0000-0000-0000-000000000001' },
        })) ||
        (await prisma.organization.findFirst({
          where: { name: { contains: 'Meridian' } },
        })) ||
        (await prisma.organization.findFirst());

      if (!org) {
        throw new Error('No organization found in database. Run npm run demo:reset first.');
      }

      const admin =
        (await prisma.user.findFirst({
          where: { organizationId: org.id, role: 'ADMIN' },
          orderBy: { createdAt: 'asc' },
        })) ||
        (await prisma.user.findFirst({
          where: { organizationId: org.id },
          orderBy: { createdAt: 'asc' },
        }));

      const actorId = admin?.id || 'system-demo-warm';

      let pub = await prisma.regulatoryPublication.findFirst({
        where: {
          title: {
            contains: 'Guidance on Responsible Adoption of Artificial Intelligence',
            mode: 'insensitive',
          },
        },
        include: { source: true },
      });

      if (!pub) {
        const rbiSource = await prisma.regulatorySource.findFirst({
          where: { regulatorCode: 'RBI' },
        });
        if (rbiSource) {
          console.log(`RAAI publication not found locally; syncing RBI source ${rbiSource.id}...`);
          await ingestionService.syncSource(rbiSource.id, { actorId, organizationId: org.id });
          pub = await prisma.regulatoryPublication.findFirst({
            where: {
              title: {
                contains: 'Guidance on Responsible Adoption of Artificial Intelligence',
                mode: 'insensitive',
              },
            },
            include: { source: true },
          });
        }
      }

      if (!pub) {
        throw new Error('RBI RAAI Guidance publication could not be found in database.');
      }

      console.log(`Target Publication: ${pub.id} (${pub.title})`);
      console.log(`Configured Model: ${process.env.GEMINI_MODEL || 'default'} (AI_ENABLED=${process.env.AI_ENABLED ?? 'true'})`);

      const fetchStart = Date.now();
      const fetched = await ingestionService.fetchPublicationDocumentText(pub.id, {
        actorId,
        organizationId: org.id,
      });
      const fetchMs = Date.now() - fetchStart;
      console.log(
        `[1/3] Document text fetched: ${fetched.characterCount} chars (${fetched.byteSize} bytes) in ${fetchMs}ms`,
      );

      const firstStart = Date.now();
      const firstReport = await TenantContext.run(
        { organizationId: org.id, userId: actorId, isSystemContext: true },
        () =>
          impactService.analyzePublicationImpact(pub!.id, org.id, actorId, {
            forceReanalysis: true,
          }),
      );
      const firstRunMs = Date.now() - firstStart;
      console.log(
        `[2/3] First AI impact analysis: provider=${firstReport.aiProviderUsed} isFallback=${firstReport.isFallback} risk=${firstReport.overallComplianceRisk} findings=${firstReport.findings.length} sentChars=${firstReport.sentDocumentChars}/${firstReport.totalDocumentChars} in ${firstRunMs}ms`,
      );

      // Simulate API restart / cold cache by clearing in-memory cache and verifying 0 AI calls on reopen
      impactService.clearInMemoryCache();
      let reopenAiCalls = 0;
      const origGenerateText = geminiProvider.generateText.bind(geminiProvider);
      geminiProvider.generateText = async (...args: any[]) => {
        reopenAiCalls++;
        return origGenerateText(...args);
      };

      const reopenStart = Date.now();
      const reopenedReport = await TenantContext.run(
        { organizationId: org.id, userId: actorId, isSystemContext: true },
        () => impactService.getPublicationImpact(pub!.id, org.id),
      );
      const reopenMs = Date.now() - reopenStart;

      console.log(
        `[3/3] Reopen from DB (cold memory cache): aiCalls=${reopenAiCalls} status=${reopenedReport.status} findings=${reopenedReport.findings.length} risk=${reopenedReport.overallComplianceRisk} in ${reopenMs}ms`,
      );

      if (reopenAiCalls > 0) {
        throw new Error(`Expected 0 AI calls on reopen, observed ${reopenAiCalls}`);
      }
    });
  } finally {
    await app.close();
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('demo:warm failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
