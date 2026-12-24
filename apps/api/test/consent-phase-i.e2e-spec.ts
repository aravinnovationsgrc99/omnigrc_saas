import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import * as request from 'supertest';
import * as bcrypt from 'bcrypt';
import { PrismaClient } from '@prisma/client';
import { PrismaClient as ConsentPrismaClient } from '@prisma/consent-client';
import { Role, generateDevSignedLicenseArtifact } from '@omnigrc/shared';
import { AppModule } from '../src/app.module';
import { ConsentGovernanceService } from '../src/consent/consent-governance.service';
import { EvidenceScannerService } from '../src/evidence/evidence-scanner.service';

function consentDbUrl(): string {
  const b =
    process.env.DIRECT_URL ||
    process.env.DATABASE_URL ||
    'postgresql://postgres:postgrespassword@localhost:5432/omnigrc';
  return b.includes('schema=') ? b.replace(/schema=[^&]+/, 'schema=consent') : `${b}?schema=consent`;
}

describe('CMP Phase I — DSR Fan-Out, Subject Data Map, Breach Impact, DPIA Pack & SDF Checklist E2E', () => {
  jest.setTimeout(60000);

  let app: INestApplication;
  let prisma: PrismaClient;
  let consentPrisma: ConsentPrismaClient;
  let consentGov: ConsentGovernanceService;

  const ts = Date.now();
  const orgAId = `pi-org-a-${ts}`;
  const orgBId = `pi-org-b-${ts}`;
  const password = `PiStrong!${ts}`;

  let adminAToken = '';
  let analystAToken = '';
  let auditorAToken = '';
  let adminBToken = '';

  let assetCareId = '';
  let assetBillingId = '';
  let vendorId = '';
  let riskId = '';
  let controlId = '';
  let dsrId = '';
  let dsrActionIds: string[] = [];
  let privacyIncidentId = '';
  let nonPrivacyIncidentId = '';
  let breachDecisionId = '';

  beforeAll(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
    await app.init();

    consentGov = moduleFixture.get<ConsentGovernanceService>(ConsentGovernanceService);
    const scannerService = moduleFixture.get<EvidenceScannerService>(EvidenceScannerService);
    process.env.ENABLE_MALWARE_SCANNER = 'true';
    scannerService.registerEngine({
      engineName: 'PhaseITestScanner',
      isConfigured: () => true,
      scan: async () => ({ status: 'CLEAN' as any, engineName: 'PhaseITestScanner' }),
    });

    prisma = new PrismaClient({
      datasources: { db: { url: process.env.DIRECT_URL || process.env.DATABASE_URL } },
    });
    consentPrisma = new ConsentPrismaClient({
      datasources: { db: { url: consentDbUrl() } },
    });
    await prisma.$connect();
    await consentPrisma.$connect();

    const hash = await bcrypt.hash(password, 10);
    const depId = process.env.DEPLOYMENT_ID || 'deploy-dev-100';

    for (const [oid, oname] of [
      [orgAId, `PI Org A ${ts}`],
      [orgBId, `PI Org B ${ts}`],
    ]) {
      await prisma.organization.create({
        data: { id: oid, name: oname, onboardingCompleted: true },
      });
      const caps = [
        'CONSENT_MANAGEMENT',
        'DATA_GOVERNANCE',
        'INCIDENT_MGMT',
        'GRC_CORE_ASSETS',
        'GRC_CORE_RISKS',
        'GRC_CORE_CONTROLS',
        'GRC_CORE_TASKS',
        'BUSINESS_AUDITS',
        'VENDOR_RISK',
        'APPROVAL_ENGINE',
      ];
      const lic = generateDevSignedLicenseArtifact({
        licenseId: `lic-${oid}`,
        licenseFormatVersion: '2.0',
        organizationId: oid,
        deploymentId: depId,
        entitlements: caps.map((c) => ({ code: `service:${c}`, name: c, enabled: true })),
      });
      await prisma.systemLicenseState.create({
        data: {
          organizationId: oid,
          deploymentId: depId,
          signedArtifactJson: lic as any,
          verifiedAt: new Date(),
          everLicensedCapabilities: caps,
        },
      });
    }

    const adminA = await prisma.user.create({
      data: {
        email: `pi-admin-a-${ts}@example.com`,
        name: 'PI DPO Admin',
        jobTitle: 'Data Protection Officer (DPO)',
        passwordHash: hash,
        role: Role.ADMIN,
        organizationId: orgAId,
      },
    });
    await prisma.user.create({
      data: {
        email: `pi-analyst-a-${ts}@example.com`,
        name: 'PI Analyst A',
        passwordHash: hash,
        role: Role.ANALYST,
        organizationId: orgAId,
      },
    });
    await prisma.user.create({
      data: {
        email: `pi-auditor-a-${ts}@example.com`,
        name: 'PI Auditor A',
        passwordHash: hash,
        role: Role.EXTERNAL_AUDITOR,
        organizationId: orgAId,
      },
    });
    await prisma.user.create({
      data: {
        email: `pi-admin-b-${ts}@example.com`,
        name: 'PI Admin B',
        passwordHash: hash,
        role: Role.ADMIN,
        organizationId: orgBId,
      },
    });

    // Systems, vendors, elements, risks, controls, compliance tasks & audit assessment
    const aCare = await prisma.asset.create({
      data: {
        organizationId: orgAId,
        name: 'Care EHR System',
        type: 'DATA_STORE',
        criticality: 'CRITICAL',
        owner: 'Care Steward',
        createdById: adminA.id,
      },
    });
    assetCareId = aCare.id;

    const aBill = await prisma.asset.create({
      data: {
        organizationId: orgAId,
        name: 'Billing Settlement DB',
        type: 'DATA_STORE',
        criticality: 'HIGH',
        owner: 'Finance Steward',
        createdById: adminA.id,
      },
    });
    assetBillingId = aBill.id;

    const vendor = await prisma.vendor.create({
      data: {
        organizationId: orgAId,
        name: 'SubProcessor Lab Cloud',
        category: 'Diagnostics',
        owner: adminA.name,
        createdById: adminA.id,
      },
    });
    vendorId = vendor.id;

    const ctrl = await prisma.control.create({
      data: {
        organizationId: orgAId,
        name: 'Appoint Data Protection Officer & Publish Contact',
        description: 'DPO governance control',
        category: 'Privacy Governance',
        createdById: adminA.id,
      },
    });
    controlId = ctrl.id;

    const risk = await prisma.risk.create({
      data: {
        organizationId: orgAId,
        title: 'Unauthorized Diagnostic Record Exposure',
        likelihood: 4,
        impact: 5,
        score: 20,
        status: 'OPEN',
        owner: adminA.name,
        assetId: assetCareId,
        createdById: adminA.id,
      },
    });
    riskId = risk.id;
    await prisma.riskControl.create({
      data: {
        organizationId: orgAId,
        riskId,
        controlId,
      },
    });

    const sched = await prisma.retentionSchedule.create({
      data: {
        organizationId: orgAId,
        name: 'Clinical 5Y Review',
        periodDays: 1825,
        trigger: 'COLLECTION',
        action: 'REVIEW',
        createdById: adminA.id,
      },
    });

    // Consent purposes + subjects + states
    const pCare = await consentPrisma.purpose.create({
      data: {
        organizationId: orgAId,
        code: 'CARE_COMMUNICATIONS',
        name: 'Care Communications',
        legalBasis: 'CONSENT',
        dataCategories: ['health'],
        retentionDays: 365,
        status: 'ACTIVE',
      },
    });
    const pBill = await consentPrisma.purpose.create({
      data: {
        organizationId: orgAId,
        code: 'BILLING_PAYMENTS',
        name: 'Billing Payments',
        legalBasis: 'CONTRACT',
        dataCategories: ['financial'],
        retentionDays: 2555,
        status: 'ACTIVE',
      },
    });

    // Subject 1: adult granted CARE_COMMUNICATIONS
    const s1 = await consentPrisma.subject.create({
      data: {
        organizationId: orgAId,
        externalRef: `PI-PAT-${ts}-1`,
        identifierHashes: [`h1-${ts}`],
      },
    });
    await consentPrisma.consentState.create({
      data: {
        organizationId: orgAId,
        subjectId: s1.id,
        purposeId: pCare.id,
        noticeVersion: 1,
        status: 'GRANT',
        lastEventId: `ev1-${ts}`,
        lastEventHash: `hv1-${ts}`,
        channel: 'WEB',
      },
    });

    // Subject 2: minor withdrawn CARE_COMMUNICATIONS
    const s2 = await consentPrisma.subject.create({
      data: {
        organizationId: orgAId,
        externalRef: `PI-MINOR-${ts}-2`,
        identifierHashes: [`h2-${ts}`],
        isMinor: true,
      },
    });
    await consentPrisma.consentState.createMany({
      data: [
        {
          organizationId: orgAId,
          subjectId: s2.id,
          purposeId: pCare.id,
          noticeVersion: 1,
          status: 'WITHDRAW',
          lastEventId: `ev2-${ts}`,
          lastEventHash: `hv2-${ts}`,
          channel: 'WEB',
        },
        {
          organizationId: orgAId,
          subjectId: s2.id,
          purposeId: pBill.id,
          noticeVersion: 1,
          status: 'GRANT',
          lastEventId: `ev3-${ts}`,
          lastEventHash: `hv3-${ts}`,
          channel: 'WEB',
        },
      ],
    });

    // Data Elements
    await prisma.dataElement.create({
      data: {
        organizationId: orgAId,
        name: 'PI_Care_EHR_Record',
        category: 'CHILDREN',
        sensitivity: 'RESTRICTED',
        assetId: assetCareId,
        purposeCodes: ['CARE_COMMUNICATIONS'],
        retentionScheduleId: sched.id,
        crossBorder: true,
        crossBorderRegions: 'EU Consortium',
        processorVendorIds: [vendorId],
        createdById: adminA.id,
      },
    });
    await prisma.dataElement.create({
      data: {
        organizationId: orgAId,
        name: 'PI_Billing_Ledger_Entry',
        category: 'FINANCIAL',
        sensitivity: 'CONFIDENTIAL',
        assetId: assetBillingId,
        purposeCodes: ['BILLING_PAYMENTS'],
        retentionScheduleId: sched.id,
        crossBorder: false,
        processorVendorIds: [],
        createdById: adminA.id,
      },
    });

    // Manual integration with 12h SLA for DSR fan-out SLA check
    await consentPrisma.consentIntegration.create({
      data: {
        organizationId: orgAId,
        name: 'Manual Privacy Desk',
        type: 'MANUAL',
        signingSecretPrefix: 'manual',
        signingSecretEncrypted: 'enc',
        subscribedPurposes: [],
        subscribedEvents: [],
        slaHours: 12,
        status: 'ACTIVE',
      },
    });

    // Seed completed DPIA task & audit assessment for I5 SDF checklist
    await prisma.complianceTask.create({
      data: {
        organizationId: orgAId,
        title: 'Complete Annual DPIA Review',
        status: 'COMPLETE',
        owner: adminA.name,
        category: 'DPIA',
        createdById: adminA.id,
        lastCompletedAt: new Date(),
      },
    });

    const plan = await prisma.auditPlan.create({
      data: {
        organizationId: orgAId,
        title: 'Independent DPDP Data Audit 2026',
        status: 'COMPLETED',
        ownerId: adminA.id,
        createdById: adminA.id,
      },
    });
    await prisma.auditAssessment.create({
      data: {
        organizationId: orgAId,
        auditPlanId: plan.id,
        auditorId: adminA.id,
        status: 'COMPLETED',
        score: 94,
        createdById: adminA.id,
        completedAt: new Date(),
      },
    });

    // Incidents: 1 privacy-breach + 1 non-privacy infra incident
    const bInc = await prisma.incident.create({
      data: {
        organizationId: orgAId,
        title: 'EHR Staging Bucket Privacy Breach',
        category: 'Data Breach',
        severity: 'CRITICAL',
        status: 'OPEN',
        owner: adminA.name,
        affectedAssetId: assetCareId,
        createdById: adminA.id,
      },
    });
    privacyIncidentId = bInc.id;

    const nonBInc = await prisma.incident.create({
      data: {
        organizationId: orgAId,
        title: 'UPS Battery Alarm',
        category: 'Availability Outage',
        severity: 'LOW',
        status: 'OPEN',
        owner: adminA.name,
        createdById: adminA.id,
      },
    });
    nonPrivacyIncidentId = nonBInc.id;

    const login = async (email: string) => {
      const r = await request(app.getHttpServer())
        .post('/auth/login')
        .send({ email, password })
        .expect(200);
      return r.body.accessToken || r.body.access_token || r.body.tokens?.accessToken;
    };
    adminAToken = await login(`pi-admin-a-${ts}@example.com`);
    analystAToken = await login(`pi-analyst-a-${ts}@example.com`);
    auditorAToken = await login(`pi-auditor-a-${ts}@example.com`);
    adminBToken = await login(`pi-admin-b-${ts}@example.com`);
  });

  afterAll(async () => {
    try {
      await prisma.breachDecisionLog.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.breachNotificationChecklistItem.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.incidentBreachAssessment.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.incident.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.auditAssessment.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.auditPlan.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.dataElement.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.retentionSchedule.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.riskControl.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.risk.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.control.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.vendor.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.asset.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.approvalDecision.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.approvalInstance.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.complianceTask.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.auditLogEntry.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.systemLicenseState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await prisma.organization.deleteMany({ where: { id: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentDsrSystemAction.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentIntegration.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.consentState.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.subject.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
      await consentPrisma.purpose.deleteMany({ where: { organizationId: { in: [orgAId, orgBId] } } });
    } finally {
      await consentPrisma.$disconnect();
      await prisma.$disconnect();
      await app.close();
    }
  });

  it('1. I1 DSR Fan-Out creates per-system actions from Data Inventory, blocks RESPONDED until all closed, escalates SLA (1x Task / 2x Risk), and exports CSV+PDF timelines', async () => {
    // Subject PI-PAT-ts-1 granted CARE_COMMUNICATIONS -> matches only Care EHR System (not Billing DB)
    const createRes = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        type: 'ACCESS',
        subjectRef: `PI-PAT-${ts}-1`,
        details: 'Need full copy of diagnostic processing',
      })
      .expect(201);
    dsrId = createRes.body.id;
    expect(createRes.body.systemActions.length).toBe(1);
    expect(createRes.body.systemActions[0].assetId).toBe(assetCareId);
    expect(createRes.body.systemActions[0].slaHours).toBe(12);
    dsrActionIds = createRes.body.systemActions.map((a: any) => a.id);

    // J0.1: Unknown subject -> does NOT fan out to every asset; enters NEEDS_SYSTEM_SELECTION with 0 actions
    const unknownDsr = await request(app.getHttpServer())
      .post('/consent/dsr')
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        type: 'ERASURE',
        subjectRef: `UNKNOWN-SUBJ-${ts}`,
      })
      .expect(201);
    expect(unknownDsr.body.status).toBe('NEEDS_SYSTEM_SELECTION');
    expect(unknownDsr.body.systemActions.length).toBe(0);

    // Moving ACCESS DSR to RESPONDED while action is PENDING must fail (400)
    await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrId}`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'RESPONDED', resolutionNote: 'Attempting premature respond' })
      .expect(400);

    // Simulate SLA breach at 1x (13h later) and 2x (26h later)
    const nowPlus13h = new Date(Date.now() + 13 * 3600_000);
    const sla1 = await consentGov.evaluateDsrActionSlaBreaches(orgAId, nowPlus13h);
    expect(sla1.tasksCreated).toBeGreaterThanOrEqual(1);
    expect(sla1.risksCreated).toBe(0);

    const nowPlus26h = new Date(Date.now() + 26 * 3600_000);
    const sla2 = await consentGov.evaluateDsrActionSlaBreaches(orgAId, nowPlus26h);
    expect(sla2.risksCreated).toBeGreaterThanOrEqual(1);

    // Closing action without note rejected (400)
    await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrId}/actions/${dsrActionIds[0]}`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ status: 'APPLIED' })
      .expect(400);

    // Close system action with acknowledgement note
    const closedAction = await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrId}/actions/${dsrActionIds[0]}`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        status: 'APPLIED',
        acknowledgementNote: 'Exported Care EHR package for subject.',
      })
      .expect(200);
    expect(closedAction.body.status).toBe('APPLIED');

    // Now DSR can move to RESPONDED
    const responded = await request(app.getHttpServer())
      .patch(`/consent/dsr/${dsrId}`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ status: 'RESPONDED', resolutionNote: 'All holding systems applied and responded.' })
      .expect(200);
    expect(responded.body.status).toBe('RESPONDED');

    // Timeline export CSV + PDF with timestamps
    const csvRes = await request(app.getHttpServer())
      .get(`/consent/dsr/${dsrId}/timeline?format=csv`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(csvRes.text).toContain('DSR_CREATED');
    expect(csvRes.text).toContain('SYSTEM_ACTION_CLOSED');

    const pdfRes = await request(app.getHttpServer())
      .get(`/consent/dsr/${dsrId}/timeline?format=pdf`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdfRes.body.slice(0, 8).toString('latin1')).toContain('%PDF-1.4');
  });

  it('2. I2 Where Is The Data returns per-subject purposes, inventory-indicated systems/processors, retention reviews, and not-scanned disclaimer', async () => {
    const mapRes = await request(app.getHttpServer())
      .get(`/data-inventory/subjects/PI-MINOR-${ts}-2/data-map`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);

    expect(mapRes.body.inventoryBased).toBe(true);
    expect(mapRes.body.automatedScan).toBe(false);
    expect(mapRes.body.disclaimer).toMatch(/inventory-based/i);
    expect(mapRes.body.disclaimer).toMatch(/not.*scan/i);
    expect(mapRes.body.purposes.some((p: any) => p.purposeCode === 'CARE_COMMUNICATIONS' && p.consentStatus === 'WITHDRAW')).toBe(true);
    expect(mapRes.body.systems.some((s: any) => s.assetId === assetCareId)).toBe(true);
    expect(mapRes.body.processors.some((v: any) => v.id === vendorId)).toBe(true);
    expect(mapRes.body.elements[0].nextReviewAt).toBeTruthy();
  });

  it('3. I3 Breach Impact: rejects non-privacy incident, rejects PII subject import, computes severity/minor/consent counts, generates checklist tasks, enforces Approval Engine SoD on decision log, and exports PDF/CSV', async () => {
    // Non-privacy incident rejected (400)
    await request(app.getHttpServer())
      .get(`/incidents/${nonPrivacyIncidentId}/breach-assessment`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .expect(400);

    // Reject PII in affected subject refs CSV
    await request(app.getHttpServer())
      .post(`/incidents/${privacyIncidentId}/breach-assessment/import-subjects`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ csv: `externalRef\nvictim@patient.com` })
      .expect(400);

    // Import valid opaque externalRefs (adult + minor) -> computes metrics & creates 3 checklist tasks
    const imp = await request(app.getHttpServer())
      .post(`/incidents/${privacyIncidentId}/breach-assessment/import-subjects`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        csv: `externalRef\nPI-PAT-${ts}-1\nPI-MINOR-${ts}-2\nUNKNOWN-REF-99`,
      })
      .expect(201);

    const ass = imp.body.assessment;
    expect(ass.subjectCount).toBe(3);
    expect(ass.matchedSubjectCount).toBe(2);
    expect(ass.minorCount).toBe(1);
    expect(ass.crossBorderElementCount).toBeGreaterThanOrEqual(1);
    expect(ass.severityScore).toBeGreaterThanOrEqual(30);
    expect(ass.byConsentState.GRANT).toBeGreaterThanOrEqual(1);
    expect(ass.byConsentState.WITHDRAW).toBeGreaterThanOrEqual(1);
    expect(ass.checklist.length).toBe(3);
    expect(ass.checklist.every((c: any) => Boolean(c.complianceTaskId))).toBe(true);
    expect(imp.body.counselDisclaimer).toMatch(/counsel/i);

    // Update 72h checklist item -> marks linked ComplianceTask COMPLETE
    const item72h = ass.checklist.find((c: any) => c.itemType === 'BOARD_DETAILED_72H');
    await request(app.getHttpServer())
      .patch(`/incidents/${privacyIncidentId}/breach-assessment/checklist/${item72h.id}`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ status: 'COMPLETED', notes: 'Filed detailed report within 72h SLA.' })
      .expect(200);
    const linkedTask = await prisma.complianceTask.findUnique({ where: { id: item72h.complianceTaskId } });
    expect(linkedTask?.status).toBe('COMPLETE');

    // Analyst logs notification decision -> creates ApprovalInstance
    const decRes = await request(app.getHttpServer())
      .post(`/incidents/${privacyIncidentId}/breach-assessment/decisions`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({
        notifyDecision: 'NOTIFY_BOARD_AND_PRINCIPALS',
        counselName: 'External Privacy Counsel LLP',
        reason: 'Confirmed unauthorised exposure of minor diagnostic metadata.',
      })
      .expect(201);
    breachDecisionId = decRes.body.decision.id;

    // SoD: Analyst cannot self-approve own decision log (403)
    await request(app.getHttpServer())
      .post(`/incidents/${privacyIncidentId}/breach-assessment/decisions/${breachDecisionId}/decide`)
      .set('Authorization', `Bearer ${analystAToken}`)
      .send({ action: 'APPROVE' })
      .expect(403);

    // Admin approves decision log
    const decApproved = await request(app.getHttpServer())
      .post(`/incidents/${privacyIncidentId}/breach-assessment/decisions/${breachDecisionId}/decide`)
      .set('Authorization', `Bearer ${adminAToken}`)
      .send({ action: 'APPROVE', comment: 'Counsel sign-off verified.' })
      .expect(201);
    expect(decApproved.body.decision.approvalStatus).toBe('APPROVED');

    // Export Breach Impact PDF & CSV
    const pdfRes = await request(app.getHttpServer())
      .get(`/incidents/${privacyIncidentId}/breach-assessment/report?format=pdf`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .buffer(true)
      .parse((res, cb) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    expect(pdfRes.body.slice(0, 8).toString('latin1')).toContain('%PDF-1.4');

    const csvRes = await request(app.getHttpServer())
      .get(`/incidents/${privacyIncidentId}/breach-assessment/report?format=csv`)
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(csvRes.text).toContain('NOTIFY_BOARD_AND_PRINCIPALS');
    expect(csvRes.text).toContain('PI_Care_EHR_Record');
  });

  it('4. I4 DPIA Input Pack (JSON/CSV/PDF without legal conclusions) & I5 SDF Checklist + Cross-Tenant Isolation', async () => {
    const dpiaJson = await request(app.getHttpServer())
      .get('/data-inventory/dpia-pack?purposeCode=CARE_COMMUNICATIONS&format=json')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(dpiaJson.body.elements.length).toBe(1);
    expect(dpiaJson.body.processors.length).toBe(1);
    expect(dpiaJson.body.linkedRisks.some((r: any) => r.id === riskId)).toBe(true);
    expect(dpiaJson.body.linkedControls.some((c: any) => c.id === controlId)).toBe(true);
    expect(dpiaJson.body.notice).toMatch(/no legal conclusions/i);

    const dpiaCsv = await request(app.getHttpServer())
      .get('/data-inventory/dpia-pack?purposeCode=CARE_COMMUNICATIONS&format=csv')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(dpiaCsv.text).toContain('PI_Care_EHR_Record');

    const sdf = await request(app.getHttpServer())
      .get('/data-inventory/sdf-checklist')
      .set('Authorization', `Bearer ${auditorAToken}`)
      .expect(200);
    expect(sdf.body.items.length).toBe(3);
    const dpiaItem = sdf.body.items.find((i: any) => i.key === 'DPIA_DONE');
    const auditItem = sdf.body.items.find((i: any) => i.key === 'INDEPENDENT_AUDIT_DONE');
    expect(dpiaItem?.status).toBe('EVIDENCED');
    expect(auditItem?.status).toBe('EVIDENCED');

    // Cross-tenant isolation: Org B cannot access Org A incident breach assessment or DSR
    await request(app.getHttpServer())
      .get(`/incidents/${privacyIncidentId}/breach-assessment`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(404);
    await request(app.getHttpServer())
      .get(`/consent/dsr/${dsrId}/actions`)
      .set('Authorization', `Bearer ${adminBToken}`)
      .expect(404);
  });
});
