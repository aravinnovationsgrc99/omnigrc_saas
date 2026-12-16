import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as request from 'supertest';
import { FrameworkCode, MappingStatus, ModelTier, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TenantContext } from '../src/tenant/tenant.context';
import { FrameworksService } from '../src/frameworks/frameworks.service';
import { FrameworkEntitlementsService } from '../src/frameworks/framework-entitlements.service';
import { LicenseVerificationService } from '../src/license-verification/license-verification.service';
// eslint-disable-next-line @typescript-eslint/no-var-requires
const { importNistFrameworks } = require(path.resolve(__dirname, '../../../scripts/import-nist'));

describe('NIST Enablement E2E (Real Local Postgres)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let frameworksService: FrameworksService;
  let entitlementsService: FrameworkEntitlementsService;
  let licenseVerificationService: LicenseVerificationService;
  let demoOrgId: string;
  let demoUserId: string;
  let demoControlId: string;
  let authToken: string;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.init();

    prisma = app.get(PrismaService);
    frameworksService = app.get(FrameworksService);
    entitlementsService = app.get(FrameworkEntitlementsService);
    licenseVerificationService = app.get(LicenseVerificationService);
    const jwtService = app.get(JwtService);

    await TenantContext.runSystemContext(async () => {
      const org = await prisma.organization.findFirstOrThrow({
        where: { name: { contains: 'Meridian' } },
      });
      demoOrgId = org.id;

      const user = await prisma.user.findFirstOrThrow({
        where: { organizationId: demoOrgId, role: 'ADMIN' },
      });
      demoUserId = user.id;
      authToken = jwtService.sign({
        sub: user.id,
        email: user.email,
        organizationId: demoOrgId,
        role: user.role,
      });

      const control = await prisma.control.findFirstOrThrow({
        where: { organizationId: demoOrgId },
      });
      demoControlId = control.id;
    });
  }, 30000);

  afterAll(async () => {
    await app.close();
  });

  it('importer is idempotent for unchanged files and creates a DRAFT when a file changes', async () => {
    const dataDir = path.resolve(__dirname, '../../../data/nist');
    const unchanged = await importNistFrameworks(frameworksService, prisma, dataDir);
    expect(unchanged).toEqual([
      { frameworkCode: 'NIST_800_53', action: 'SKIPPED_UNCHANGED' },
      { frameworkCode: 'NIST_AI_RMF', action: 'SKIPPED_UNCHANGED' },
    ]);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nist-idempotency-'));
    try {
      const manifest = JSON.parse(fs.readFileSync(path.join(dataDir, 'manifest.json'), 'utf8'));
      const aiEntry = manifest.files.find((f: any) => f.frameworkCode === 'NIST_AI_RMF');
      const aiPayload = JSON.parse(fs.readFileSync(path.join(dataDir, aiEntry.file), 'utf8'));
      aiPayload._testChanged = true;
      fs.writeFileSync(path.join(tmpDir, aiEntry.file), JSON.stringify(aiPayload));
      fs.writeFileSync(
        path.join(tmpDir, 'manifest.json'),
        JSON.stringify({ generatedAt: manifest.generatedAt, files: [aiEntry] }),
      );

      const changed = await importNistFrameworks(frameworksService, prisma, tmpDir);
      expect(changed).toHaveLength(1);
      expect(changed[0].frameworkCode).toBe('NIST_AI_RMF');
      expect(changed[0].action).toBe('CREATED_DRAFT');
      expect(changed[0].versionId).toBeDefined();

      const draft = await prisma.frameworkVersion.findUnique({ where: { id: changed[0].versionId } });
      expect(draft?.status).toBe('DRAFT');

      await TenantContext.runSystemContext(async () => {
        await prisma.frameworkReference.deleteMany({ where: { frameworkVersionId: changed[0].versionId } });
        await prisma.frameworkVersion.delete({ where: { id: changed[0].versionId } });
      });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  }, 60000);

  it('signed license carrying NIST_800_53 and NIST_AI_RMF reconciles to entitlements', async () => {
    const artifact = generateDevSignedLicenseArtifact({
      organizationId: demoOrgId,
      licenseId: 'lic-nist-e2e-test',
      entitlements: [
        { code: 'FRAMEWORK_ISO27001', name: 'ISO 27001', enabled: true },
        { code: 'FRAMEWORK_SOC2', name: 'SOC 2', enabled: true },
        { code: 'FRAMEWORK_HIPAA', name: 'HIPAA', enabled: true },
        { code: 'FRAMEWORK_DPDP', name: 'DPDP', enabled: true },
        { code: 'FRAMEWORK_NIST_800_53', name: 'NIST SP 800-53', enabled: true },
        { code: 'FRAMEWORK_NIST_AI_RMF', name: 'NIST AI RMF', enabled: true },
      ],
    });
    const verified = licenseVerificationService.verifyArtifact(artifact);
    expect(verified.valid).toBe(true);

    await TenantContext.runSystemContext(async () => {
      await entitlementsService.reconcileSignedLicenseEntitlements(
        demoOrgId,
        artifact.payload.entitlements,
        artifact.payload.expiresAt,
        artifact.payload.licenseId,
      );
      const entitledIds = await entitlementsService.getEntitledFrameworkIds(demoOrgId);
      const nist80053 = await prisma.framework.findUniqueOrThrow({ where: { code: FrameworkCode.NIST_800_53 } });
      const nistAiRmf = await prisma.framework.findUniqueOrThrow({ where: { code: FrameworkCode.NIST_AI_RMF } });
      expect(entitledIds).toContain(nist80053.id);
      expect(entitledIds).toContain(nistAiRmf.id);
    });
  });

  it.each([
    { code: FrameworkCode.NIST_800_53, minClauses: 1000 },
    { code: FrameworkCode.NIST_AI_RMF, minClauses: 90 },
  ])('end-to-end entitlement, versions, clauses, coverage, and mapping for $code', async ({ code, minClauses }) => {
    const fw = await prisma.framework.findUniqueOrThrow({ where: { code } });

    // 1. Entitlement
    const fwListRes = await request(app.getHttpServer())
      .get('/frameworks')
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);
    const entitledFw = fwListRes.body.find((f: any) => f.code === code);
    expect(entitledFw).toBeDefined();

    // 2. Versions
    const verRes = await request(app.getHttpServer())
      .get(`/frameworks/${fw.id}/versions`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);
    const activeVer = verRes.body.find((v: any) => v.status === 'ACTIVE');
    expect(activeVer).toBeDefined();
    expect(activeVer.sourceUrl).toBeTruthy();
    expect(activeVer.checksum).toBeTruthy();
    expect(activeVer.verifiedAt).toBeNull();
    expect(activeVer.verifiedById).toBeNull();

    // 3. Clauses
    const clausesRes = await request(app.getHttpServer())
      .get(`/frameworks/versions/${activeVer.id}/references?limit=2000`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);
    const clauses = Array.isArray(clausesRes.body) ? clausesRes.body : clausesRes.body.items;
    expect(Array.isArray(clauses)).toBe(true);
    expect(clauses.length).toBeGreaterThanOrEqual(minClauses);

    // 4. Coverage (and timing for 800-53)
    const t0 = performance.now();
    const covRes = await request(app.getHttpServer())
      .get(`/frameworks/${fw.id}/coverage?versionId=${activeVer.id}`)
      .set('Authorization', `Bearer ${authToken}`)
      .expect(200);
    const elapsedMs = Math.round((performance.now() - t0) * 100) / 100;
    console.log(`[COVERAGE TIMING] ${code} (${covRes.body.summary.totalReferences} references): ${elapsedMs} ms`);
    expect(covRes.body.summary.totalReferences).toBeGreaterThanOrEqual(minClauses);

    // 5. One mapping (select an unmapped non-domain clause to avoid heap-order collision with demo seed mappings)
    const existingRefIds = new Set(
      (
        await TenantContext.runSystemContext(async () =>
          prisma.controlFrameworkMapping.findMany({
            where: { controlId: demoControlId },
            select: { frameworkReferenceId: true },
          }),
        )
      ).map((m) => m.frameworkReferenceId),
    );
    const targetRef =
      clauses.find((r: any) => r.type !== 'DOMAINS' && !existingRefIds.has(r.id)) ||
      clauses.find((r: any) => !existingRefIds.has(r.id)) ||
      clauses[0];
    const mapping = await TenantContext.runSystemContext(async () =>
      prisma.controlFrameworkMapping.create({
        data: {
          controlId: demoControlId,
          frameworkReferenceId: targetRef.id,
          status: MappingStatus.APPROVED,
          confidenceScore: 0.91,
          modelTier: ModelTier.TIER_1,
        },
      }),
    );

    try {
      const covAfter = await request(app.getHttpServer())
        .get(`/frameworks/${fw.id}/coverage?versionId=${activeVer.id}`)
        .set('Authorization', `Bearer ${authToken}`)
        .expect(200);
      expect(covAfter.body.summary.covered + covAfter.body.summary.partial).toBeGreaterThanOrEqual(1);
    } finally {
      await TenantContext.runSystemContext(async () => {
        await prisma.controlFrameworkMapping.delete({ where: { id: mapping.id } });
      });
    }
  }, 60000);
});
