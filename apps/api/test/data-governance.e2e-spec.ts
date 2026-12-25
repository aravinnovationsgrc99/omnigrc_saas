import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { DataGovernanceService } from '../src/data-governance/data-governance.service';
import { EffectiveServiceStateResolver } from '../src/service-control/effective-service-state-resolver.service';
import { EvidenceScannerService } from '../src/evidence/evidence-scanner.service';
import { EvidenceScanStatus } from '@omnigrc/shared';

const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

function restrictedRoleDbUrl(ephemeralPassword: string): string | null {
  const base = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!base) return null;
  try {
    const u = new URL(base);
    u.username = 'omnigrc_app';
    u.password = ephemeralPassword;
    return u.toString();
  } catch {
    return null;
  }
}

describe('CMP Phase H — Data Inventory & Purpose Binding E2E (Postgres + Restricted Role RLS)', () => {
  jest.setTimeout(60000);

  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;
  let dataGovService: DataGovernanceService;
  let stateResolver: EffectiveServiceStateResolver;
  let ephemeralAppPassword = '';
  let roleWasLogin = false;

  const ts = Date.now();
  const orgAId = `ph-org-a-${ts}`;
  const orgBId = `ph-org-b-${ts}`;
  const orgStandaloneId = `ph-org-solo-${ts}`;
  const orgUnlicensedId = `ph-org-unlic-${ts}`;
  const password = `PhStrong!${ts}`;

  let adminAToken = '';
  let analystAToken = '';
  let auditorAToken = '';
  let adminBToken = '';
  let soloAdminToken = '';
  let unlicensedAdminToken = '';

  let assetAId = '';
  let vendorAId = '';
  let elementAId = '';
  let schedApprovalId = '';
  let schedNoApprovalId = '';
  let lapsedElementId = '';
  let lapsedReviewId = '';
  let lapsedTaskId = '';
  let reuseRequestId = '';
  let cleanEvidenceId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    dataGovService = moduleFixture.get<DataGovernanceService>(DataGovernanceService);
    stateResolver = moduleFixture.get<EffectiveServiceStateResolver>(EffectiveServiceStateResolver);
    const scannerService = moduleFixture.get<EvidenceScannerService>(EvidenceScannerService);
    process.env.ENABLE_MALWARE_SCANNER = 'true';
    scannerService.registerEngine({
      engineName: 'E2EDeterministicScanner',
      isConfigured: () => true,
      scan: async (_key: string, buf: Buffer) => ({
        status: buf.includes(EICAR) ? EvidenceScanStatus.QUARANTINED : EvidenceScanStatus.CLEAN,
        engineName: 'E2EDeterministicScanner',
      }),
    });

    prisma = new PrismaClient({
      datasources: { db: { url: process.env.DIRECT_URL || process.env.DATABASE_URL } },
    });
    consentPrisma = new ConsentPrismaClient({
      datasources: { db: { url: consentDbUrl() } },
    });
    await prisma.$connect();
    await consentPrisma.$connect();

    const roleRows = await prisma.$queryRawUnsafe<
      Array<{ rolname: string; rolcanlogin: boolean }>
    >(`SELECT rolname, rolcanlogin FROM pg_roles WHERE rolname = 'omnigrc_app'`);
    if (roleRows[0]) {
      roleWasLogin = roleRows[0].rolcanlogin;
      ephemeralAppPassword = crypto.randomBytes(24).toString('hex');
      const safePwd = ephemeralAppPassword.replace(/'/g, "''");
      await prisma.$executeRawUnsafe(
        `ALTER ROLE omnigrc_app NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE LOGIN PASSWORD '${safePwd}'`,
      );
    }

    const hash = await bcrypt.hash(password, 10);
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';

    const createOrgWithLicense = async (
      orgId: string,
      name: string,
      caps: string[],
    ) => {
      await prisma.organization.create({
        data: { id: orgId, name, onboardingCompleted: true },
      });
      const lic = generateDevSignedLicenseArtifact({
        licenseId: `lic-${orgId}`,
        licenseFormatVersion: '2.0',
        organizationId: orgId,
        deploymentId: depId,
        entitlements: caps.map((c) => ({ code: `service:${c}`, name: c, enabled: true })),
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: orgId,
          deploymentId: lic.payload.deploymentId,
          signedArtifactJson: lic as any,
          verifiedAt: new Date(),
          everLicensedCapabilities: caps,
        },
      });
    };

    // Org A: DATA_GOVERNANCE + CONSENT_MANAGEMENT
    await createOrgWithLicense(orgAId, `PH Org A ${ts}`, [
      'DATA_GOVERNANCE',
      'CONSENT_MANAGEMENT',
      'GRC_CORE_ASSETS',
      'VENDOR_RISK',
      'APPROVAL_ENGINE',
      'EVIDENCE_VAULT',
    ]);
    // Org B: DATA_GOVERNANCE + CONSENT_MANAGEMENT (for cross-tenant isolation)
    await createOrgWithLicense(orgBId, `PH Org B ${ts}`, [
      'DATA_GOVERNANCE',
      'CONSENT_MANAGEMENT',
    ]);
    // Org Solo: ONLY DATA_GOVERNANCE (standalone without CONSENT_MANAGEMENT!)
    await createOrgWithLicense(orgStandaloneId, `PH Org Solo ${ts}`, ['DATA_GOVERNANCE']);
    // Org Unlicensed: only GRC_CORE_RISKS (no DATA_GOVERNANCE)
    await createOrgWithLicense(orgUnlicensedId, `PH Org Unlic ${ts}`, ['GRC_CORE_RISKS']);

    const adminA = await prisma.user.create({
      data: { email: `ph-admin-a-${ts}@example.com`, name: 'PH Admin A', passwordHash: hash, role: Role.ADMIN, organizationId: orgAId },
    });
    await prisma.user.create({
      data: { email: `ph-analyst-a-${ts}@example.com`, name: 'PH Analyst A', passwordHash: hash, role: Role.ANALYST, organizationId: orgAId },
    });
    await prisma.user.create({
      data: { email: `ph-auditor-a-${ts}@example.com`, name: 'PH Auditor A', passwordHash: hash, role: Role.EXTERNAL_AUDITOR, organizationId: orgAId },
    });
    const adminB = await prisma.user.create({
      data: { email: `ph-admin-b-${ts}@example.com`, name: 'PH Admin B', passwordHash: hash, role: Role.ADMIN, organizationId: orgBId },
    });
    await prisma.user.create({
      data: { email: `ph-solo-${ts}@example.com`, name: 'PH Solo Admin', passwordHash: hash, role: Role.ADMIN, organizationId: orgStandaloneId },
    });
    await prisma.user.create({
      data: { email: `ph-unlic-${ts}@example.com`, name: 'PH Unlicensed Admin', passwordHash: hash, role: Role.ADMIN, organizationId: orgUnlicensedId },
    });

    // Seed Org A Holding Asset, Risk, Vendor, Purposes, Subjects & ConsentStates, and a G4 Deviation
    const assetA = await prisma.asset.create({
      data: {
        organizationId: orgAId,
        name: 'Patient EHR Billing Store',
        type: 'DATA_STORE',
        criticality: 'CRITICAL',
        owner: adminA.name,
        createdById: adminA.id,
      },
    });
    assetAId = assetA.id;

    await prisma.risk.create({
      data: {
        organizationId: orgAId,
        title: 'EHR Exposure Risk',
        likelihood: 4,
        impact: 5,
        score: 20,
        status: 'OPEN',
        owner: adminA.name,
        assetId: assetA.id,
        createdById: adminA.id,
      },
    });

    const vendorA = await prisma.vendor.create({
      data: {
        organizationId: orgAId,
        name: 'Cloud Archive Partner',
        category: 'Cloud Hosting',
        owner: adminA.name,
        createdById: adminA.id,
      },
    });
    vendorAId = vendorA.id;

    // Org A Consent Purposes & States
    const pCare = await consentPrisma.purpose.create({
      data: {
        organizationId: orgAId,
        code: 'CARE_COMMUNICATIONS',
        name: 'Care Communications',
        legalBasis: 'CONSENT',
        dataCategories: ['contact'],
        retentionDays: 365,
        status: 'ACTIVE',
      },
    });
    await consentPrisma.purpose.create({
      data: {
        organizationId: orgAId,
        code: 'CLINICAL_RESEARCH',
        name: 'Clinical Research',
        legalBasis: 'CONSENT',
        dataCategories: ['health'],
        retentionDays: 1825,
        status: 'ACTIVE',
      },
    });
    await consentPrisma.purpose.create({
      data: {
        organizationId: orgAId,
        code: 'UNBOUND_UNUSED_PURPOSE',
        name: 'Unbound Purpose',
        legalBasis: 'CONSENT',
        dataCategories: [],
        retentionDays: 365,
        status: 'ACTIVE',
      },
    });

    const subj1 = await consentPrisma.subject.create({
      data: {
        organizationId: orgAId,
        externalRef: `PAT-${ts}-1`,
        identifierHashes: [`hash-s1-${ts}`],
      },
    });
    const subj2 = await consentPrisma.subject.create({
      data: {
        organizationId: orgAId,
        externalRef: `PAT-${ts}-2`,
        identifierHashes: [`hash-s2-${ts}`],
      },
    });
    await consentPrisma.consentState.createMany({
      data: [
        {
          organizationId: orgAId,
          subjectId: subj1.id,
          purposeId: pCare.id,
          noticeVersion: 1,
          status: 'GRANT',
          lastEventId: `ev1-${ts}`,
          lastEventHash: `h1-${ts}`,
          channel: 'WEB',
        },
        {
          organizationId: orgAId,
          subjectId: subj2.id,
          purposeId: pCare.id,
          noticeVersion: 1,
          status: 'DENY',
          lastEventId: `ev2-${ts}`,
          lastEventHash: `h2-${ts}`,
          channel: 'WEB',
        },
      ],
    });
    // Seed G4 deviation on Patient EHR Billing Store for CLINICAL_RESEARCH
    await consentPrisma.consentPurposeDeviation.create({
      data: {
        organizationId: orgAId,
        systemName: 'Patient EHR Billing Store',
        purposeCode: 'CLINICAL_RESEARCH',
        reason: 'UNREGISTERED_FOR_SYSTEM',
        count: 3,
      },
    });

    // Org B unused asset for cross-tenant check
    await prisma.asset.create({
      data: {
        organizationId: orgBId,
        name: 'Tenant B Isolated DB',
        type: 'DATA_STORE',
        criticality: 'HIGH',
        owner: adminB.name,
        createdById: adminB.id,
      },
    });

    const login = async (email: string) => {
      const res = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email, password })
        .expect(200);
      return res.body.accessToken || res.body.access_token || res.body.tokens?.accessToken;
    };

    adminAToken = await login(`ph-admin-a-${ts}@example.com`);
    analystAToken = await login(`ph-analyst-a-${ts}@example.com`);
    auditorAToken = await login(`ph-auditor-a-${ts}@example.com`);
    adminBToken = await login(`ph-admin-b-${ts}@example.com`);
    soloAdminToken = await login(`ph-solo-${ts}@example.com`);
    unlicensedAdminToken = await login(`ph-unlic-${ts}@example.com`);
  });

  afterAll(async () => {
    try {
      await prisma.approvalDecision.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.approvalInstance.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.purposeReuseRequest.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.retentionReview.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.dataElement.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.retentionSchedule.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.complianceTask.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.evidence.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.risk.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.vendor.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.asset.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId, orgStandaloneId, orgUnlicensedId] } } });
      await consentPrisma.consentPurposeDeviation.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    } finally {
      if (ephemeralAppPassword && !roleWasLogin) {
        await prisma.$executeRawUnsafe(`ALTER ROLE omnigrc_app NOLOGIN PASSWORD NULL`).catch(() => {});
      }
      await consentPrisma.$disconnect();
      await prisma.$disconnect();
      await app.close();
    }
  });

  it('1. DATA_GOVERNANCE capability gate blocks unlicensed org (403) and works standalone without CONSENT_MANAGEMENT', async () => {
    const blocked = await request(app.getHttpServer())
      .get('/data-inventory/elements')
      .set('Authorization', `Bearer ${unlicensedAdminToken}`)
      .expect(403);
    expect(blocked.body.code).toBe('CAPABILITY_DISABLED');
    expect(blocked.body.capability).toBe('DATA_GOVERNANCE');

    // Solo org has ONLY DATA_GOVERNANCE (no CONSENT_MANAGEMENT, no GRC_CORE_ASSETS)
    const assetsCheck = await stateResolver.resolveEffectiveState(orgStandaloneId, 'GRC_CORE_ASSETS');
    expect(assetsCheck.isAvailable).toBe(false);

    const soloCreate = await request(app.getHttpServer())
      .post('/data-inventory/elements')
      .set('Authorization', `Bearer ${soloAdminToken}`)
      .send({
        name: 'Standalone Financial Token',
        category: 'FINANCIAL',
        sensitivity: 'CONFIDENTIAL',
        purposeCodes: ['STANDALONE_ONLY_PURPOSE'],
      })
      .expect(201);
    expect(soloCreate.body.consentSummary.licensed).toBe(false);
    expect(soloCreate.body.purposeCodes).toEqual(['STANDALONE_ONLY_PURPOSE']);
  });

  it('2. Creates retention schedules, rejects unknown Consent purposes when CONSENT_MANAGEMENT is licensed, and enforces RBAC', async () => {
    // External auditor cannot write (403)
    await request(app.getHttpServer())
      .post('/data-inventory/retention-schedules')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .send({ name: 'Auditor Attempt', periodDays: 30, trigger: 'COLLECTION', action: 'REVIEW' })
      .expect(403);

    const s1 = await request(app.getHttpServer())
      .post('/data-inventory/retention-schedules')
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({
        name: 'PH Approval Retention 30d',
        periodDays: 30,
        trigger: 'COLLECTION',
        action: 'ARCHIVE',
        legalSource: 'DPDP Test Policy',
        requiresApproval: true,
      })
      .expect(201);
    schedApprovalId = s1.body.id;

    const s2 = await request(app.getHttpServer())
      .post('/data-inventory/retention-schedules')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        name: 'PH Non-Approval Retention 10d',
        periodDays: 10,
        trigger: 'LAST_ACTIVITY',
        action: 'ANONYMISE',
        requiresApproval: false,
      })
      .expect(201);
    schedNoApprovalId = s2.body.id;

    // Unknown consent purpose rejected when CONSENT_MANAGEMENT is licensed
    await request(app.getHttpServer())
      .post('/data-inventory/elements')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        name: 'Bad Purpose Element',
        category: 'HEALTH',
        sensitivity: 'RESTRICTED',
        purposeCodes: ['NON_EXISTENT_PURPOSE'],
      })
      .expect(400);

    // Reject PII in metadata fields
    await request(app.getHttpServer())
      .post('/data-inventory/elements')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        name: 'Record for priya@patient.example.com',
        category: 'CONTACT',
        sensitivity: 'CONFIDENTIAL',
        purposeCodes: ['CARE_COMMUNICATIONS'],
      })
      .expect(400);

    // Valid element linked to Asset, Vendor, Schedule, and valid Consent purpose
    const elRes = await request(app.getHttpServer())
      .post('/data-inventory/elements')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        name: 'Diagnostic Encounter Summary',
        category: 'HEALTH',
        sensitivity: 'RESTRICTED',
        assetId: assetAId,
        purposeCodes: ['CARE_COMMUNICATIONS'],
        legalBasisNote: 'Explicit patient consent',
        retentionScheduleId: schedApprovalId,
        processorVendorIds: [vendorAId],
        crossBorder: false,
      })
      .expect(201);
    elementAId = elRes.body.id;

    // H5 Consent-aware view: shows 50% (1/2) grant rate + linked G4 deviation for CLINICAL_RESEARCH
    expect(elRes.body.consentSummary.licensed).toBe(true);
    expect(elRes.body.consentSummary.purposes[0].grantRatePct).toBe(50);
    expect(elRes.body.consentSummary.purposes[0].grantedCount).toBe(1);
    expect(elRes.body.linkedDeviations.length).toBeGreaterThanOrEqual(1);
    expect(elRes.body.linkedDeviations[0].purposeCode).toBe('CLINICAL_RESEARCH');

    // Auditor read-only access succeeds (200)
    await request(app.getHttpServer())
      .get('/data-inventory/elements')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
  });

  it('3. H4 Purpose Reuse: direct addition blocked without approval; Approval Engine enforces SoD before binding new purpose', async () => {
    // Direct PATCH adding CLINICAL_RESEARCH must fail (400)
    const directPatch = await request(app.getHttpServer())
      .patch(`/data-inventory/elements/${elementAId}`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ purposeCodes: ['CARE_COMMUNICATIONS', 'CLINICAL_RESEARCH'] })
      .expect(400);
    expect(String(directPatch.body.message)).toMatch(/approved Purpose Reuse Request/i);

    // Analyst requests reuse for CLINICAL_RESEARCH
    const reqRes = await request(app.getHttpServer())
      .post(`/data-inventory/elements/${elementAId}/reuse-requests`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        newPurposeCode: 'CLINICAL_RESEARCH',
        justification: 'IRB-approved secondary pseudonymised clinical cohort analysis',
      })
      .expect(201);
    reuseRequestId = reqRes.body.request.id;
    expect(reqRes.body.approvalInstance.id).toBeTruthy();

    // Separation of Duties: Analyst (requester) cannot approve own request (403)
    await request(app.getHttpServer())
      .post(`/data-inventory/reuse-requests/${reuseRequestId}/decide`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ action: 'APPROVE', comment: 'Self approval attempt' })
      .expect(403);

    // Admin approves via Approval Engine -> automatically adds CLINICAL_RESEARCH to element
    const approved = await request(app.getHttpServer())
      .post(`/data-inventory/reuse-requests/${reuseRequestId}/decide`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ action: 'APPROVE', comment: 'DPO approved secondary research use' })
      .expect(201);
    expect(approved.body.request.outcome).toBe('APPROVED');
    expect(approved.body.request.element.purposeCodes).toContain('CLINICAL_RESEARCH');
  });

  it('4. H2 CSV import dry-run, apply, PII rejection, formula neutralization export, and Healthcare template pack', async () => {
    // Reject CSV containing PII column header
    await request(app.getHttpServer())
      .post('/data-inventory/elements/import')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        csv: 'name,category,sensitivity,aadhaar\nBad Row,IDENTITY,RESTRICTED,123456789012',
        dryRun: true,
      })
      .expect(400);

    // Reject CSV row containing PII value
    const piiRowDry = await request(app.getHttpServer())
      .post('/data-inventory/elements/import')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        csv: 'name,category,sensitivity\nContact patient@example.org,CONTACT,CONFIDENTIAL',
        dryRun: true,
      })
      .expect(201);
    expect(piiRowDry.body.errorCount).toBe(1);

    // Valid dry-run + apply (including =formula cell sanitization on export)
    const validCsv = [
      'name,category,sensitivity,assetName,purposeCodes,retentionScheduleName,crossBorder,source',
      '=Child Vaccine Ledger,CHILDREN,RESTRICTED,Patient EHR Billing Store,CARE_COMMUNICATIONS,PH Approval Retention 30d,false,TOOL',
    ].join('\n');

    const dryRes = await request(app.getHttpServer())
      .post('/data-inventory/elements/import')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ csv: validCsv, dryRun: true })
      .expect(201);
    expect(dryRes.body.validCount).toBe(1);
    expect(dryRes.body.willCreate).toBe(1);

    const applyRes = await request(app.getHttpServer())
      .post('/data-inventory/elements/import')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ csv: validCsv, dryRun: false })
      .expect(201);
    expect(applyRes.body.createdCount).toBe(1);

    // Export CSV neutralizes leading =
    const exportRes = await request(app.getHttpServer())
      .get('/data-inventory/elements/export')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(exportRes.text).toContain("'=Child Vaccine Ledger");

    // Healthcare template pack applies cleanly
    const tplRes = await request(app.getHttpServer())
      .post('/data-inventory/templates/healthcare/apply')
      .set('Authorization', `Bearer ${adminAToken}`)
      .expect(201);
    expect(tplRes.body.schedulesCreated).toBeGreaterThanOrEqual(1);
    expect(tplRes.body.elementsCreated).toBeGreaterThanOrEqual(1);
  });

  it('5. H3 Retention scheduler sweep creates ComplianceTask & RetentionReview; completion blocks unscanned/EICAR and requires CLEAN proof + approval', async () => {
    const oldDate = new Date(Date.now() - 45 * 86_400_000).toISOString();
    const elRes = await request(app.getHttpServer())
      .post('/data-inventory/elements')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        name: 'Biometric Kiosk Cache',
        category: 'BIOMETRIC',
        sensitivity: 'RESTRICTED',
        assetId: assetAId,
        retentionScheduleId: schedApprovalId,
        retentionReferenceDate: oldDate,
      })
      .expect(201);
    lapsedElementId = elRes.body.id;

    // Run scheduler sweep (uses SchedulerLockService advisory lock)
    const sweep1 = await dataGovService.runRetentionReviewSweep(orgAId);
    expect(sweep1.executed).toBe(true);
    expect(sweep1.reviewsCreated).toBeGreaterThanOrEqual(1);
    expect(sweep1.tasksCreated).toBeGreaterThanOrEqual(1);

    // Second sweep is deduplicated (0 duplicates)
    const sweep2 = await dataGovService.runRetentionReviewSweep(orgAId);
    expect(sweep2.reviewsCreated).toBe(0);

    // Element must still exist (no automatic deletion!)
    await request(app.getHttpServer())
      .get(`/data-inventory/elements/${lapsedElementId}`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);

    const revList = await request(app.getHttpServer())
      .get('/data-inventory/retention-reviews')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    const rev = revList.body.find((r: any) => r.elementId === lapsedElementId);
    expect(rev).toBeTruthy();
    expect(rev.complianceTaskId).toBeTruthy();
    lapsedReviewId = rev.id;
    lapsedTaskId = rev.complianceTaskId;

    // Reject completion without evidence
    await request(app.getHttpServer())
      .post(`/data-inventory/retention-reviews/${lapsedReviewId}/complete`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ notes: 'Missing evidence attempt' })
      .expect(400);

    // Reject EICAR virus upload when completing
    await request(app.getHttpServer())
      .post(`/data-inventory/retention-reviews/${lapsedReviewId}/complete`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .attach('file', Buffer.from(EICAR, 'utf8'), 'eicar.txt')
      .expect(400);

    // Attach clean PDF proof -> transitions to IN_REVIEW (since schedule.requiresApproval=true)
    const cleanPdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n', 'utf8');
    const submitted = await request(app.getHttpServer())
      .post(`/data-inventory/retention-reviews/${lapsedReviewId}/complete`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .attach('file', cleanPdf, 'retention-review-proof.pdf')
      .field('notes', 'Reviewed and verified by privacy steward')
      .expect(201);
    expect(submitted.body.requiresApproval).toBe(true);
    expect(submitted.body.review.status).toBe('IN_REVIEW');
    cleanEvidenceId = submitted.body.review.evidenceId;
    expect(cleanEvidenceId).toBeTruthy();

    // Analyst cannot self-approve
    await request(app.getHttpServer())
      .post(`/data-inventory/retention-reviews/${lapsedReviewId}/decide`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ action: 'APPROVE' })
      .expect(403);

    // Admin approves -> review COMPLETED and linked ComplianceTask COMPLETE
    const decided = await request(app.getHttpServer())
      .post(`/data-inventory/retention-reviews/${lapsedReviewId}/decide`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ action: 'APPROVE', comment: 'Verified archival completion' })
      .expect(201);
    expect(decided.body.review.status).toBe('COMPLETED');

    const taskAfter = await prisma.complianceTask.findUnique({ where: { id: lapsedTaskId } });
    expect(taskAfter?.status).toBe('COMPLETE');
  });

  it('6. H6 Dashboard computes counts, missing gaps, unbound purposes, and high-risk repositories', async () => {
    const dash = await request(app.getHttpServer())
      .get('/data-inventory/dashboard')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);

    expect(dash.body.totalElements).toBeGreaterThanOrEqual(4);
    expect(dash.body.childrensDataCount).toBeGreaterThanOrEqual(1);
    expect(dash.body.elementsWithoutPurposeCount).toBeGreaterThanOrEqual(1);
    expect(dash.body.consentLicensed).toBe(true);
    expect(dash.body.purposesWithNoElements.some((p: any) => p.code === 'UNBOUND_UNUSED_PURPOSE')).toBe(true);
    expect(dash.body.highRiskRepositories.length).toBeGreaterThanOrEqual(1);
    expect(dash.body.highRiskRepositories[0].assetId).toBe(assetAId);
    expect(dash.body.highRiskRepositories[0].openRisksCount).toBe(1);
  });

  it('7. Cross-tenant isolation via API (404/empty) and direct restricted-role Postgres RLS verification', async () => {
    // Org B cannot read Org A's element or dashboard
    await request(app.getHttpServer())
      .get(`/data-inventory/elements/${elementAId}`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(404);

    const orgBDash = await request(app.getHttpServer())
      .get('/data-inventory/dashboard')
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(200);
    expect(orgBDash.body.totalElements).toBe(0);

    // Direct Postgres RLS check using restricted role omnigrc_app (ephemeral password)
    const rUrl = ephemeralAppPassword ? restrictedRoleDbUrl(ephemeralAppPassword) : null;
    if (rUrl) {
      const restrictedPrisma = new PrismaClient({ datasources: { db: { url: rUrl } } });
      try {
        const roles = await restrictedPrisma.$queryRaw<
          Array<{ rolname: string; rolsuper: boolean; rolbypassrls: boolean }>
        >`SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'omnigrc_app'`;
        expect(roles[0]?.rolsuper).toBe(false);
        expect(roles[0]?.rolbypassrls).toBe(false);

        const rlsCheckB = await restrictedPrisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true)`, orgBId);
          return tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM data_elements WHERE id = $1`,
            elementAId,
          );
        });
        expect(rlsCheckB.length).toBe(0);

        const rlsCheckA = await restrictedPrisma.$transaction(async (tx) => {
          await tx.$executeRawUnsafe(`SELECT set_config('app.current_tenant', $1, true)`, orgAId);
          return tx.$queryRawUnsafe<Array<{ id: string }>>(
            `SELECT id FROM data_elements WHERE id = $1`,
            elementAId,
          );
        });
        expect(rlsCheckA.length).toBe(1);
      } finally {
        await restrictedPrisma.$disconnect();
      }
    }
  });
});
