import {
  PrismaClient,
  RegulatoryObligationStatus,
  ObligationExtractionMethod,
  ObligationConfidence,
  ObligationMappingMethod,
  ControlGapOutcome,
  EvidenceSufficiencyOutcome,
  RegulatoryRemediationStatus,
  RemediationPriority,
} from '@prisma/client';
import {
  Role,
  PodRegion,
  PodStatus,
  FrameworkCode,
  MappingStatus,
  ModelTier,
  ObligationCadence,
  EntitlementStatus,
  AuditPlanStatus,
  AuditScheduleStatus,
  AuditAssessmentStatus,
  AuditCheckResult,
  FindingStatus,
  CapaStatus,
  CapaApplicability,
  AuditFindingLifecycleAction,
  EvidenceStatus,
  EvidenceScanStatus,
  EvidenceType,
  PolicyStatus,
  TaskStatus,
  RiskStatus,
  VulnerabilitySeverity,
  generateDevSignedLicenseArtifact,
} from '@omnigrc/shared';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { seedConsentDemoSample } from './consent-demo-seed';
import { EvidenceStorageService } from '../src/evidence/evidence-storage.service';
import { EvidenceScannerService } from '../src/evidence/evidence-scanner.service';
import { ClamAvScannerEngine } from '../src/evidence/clamav-scanner.engine';
import {
  DEMO_ORG_ID,
  DEMO_USERS,
  DEMO_VENDORS,
  DEMO_ASSETS,
  DEMO_RISKS,
  DEMO_INCIDENTS,
  DEMO_CONTROLS,
  DEMO_POLICIES,
  DEMO_TASKS,
  DEMO_DPDP_OBLIGATIONS,
  daysFromNow,
} from './bank-demo-data';
import {
  DEMO_DATA_ELEMENTS,
  seedDataGovernanceDemoData,
} from './data-governance-demo-data';

const prisma = new PrismaClient();

function createMinimalPdfBuffer(title: string, code: string): Buffer {
  const body = [
    '%PDF-1.4',
    '1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj',
    '2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj',
    '3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >> endobj',
    `4 0 obj << /Length ${64 + title.length + code.length} >> stream`,
    `BT /F1 12 Tf 72 720 Td (${code}: ${title.replace(/[()\\]/g, '')}) Tj ET`,
    'endstream endobj',
    '5 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj',
    'xref',
    '0 6',
    '0000000000 65535 f ',
    'trailer << /Size 6 /Root 1 0 R >>',
    'startxref',
    '0',
    '%%EOF',
  ].join('\n');
  return Buffer.from(body, 'utf-8');
}

// Valid 1x1 transparent PNG
const MINIMAL_PNG_BUFFER = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('REFUSED: demo seed.ts cannot run when NODE_ENV=production unless ALLOW_DEMO_SEED=true.');
    process.exit(1);
  }
  // Offline RBI Snapshot path (--offline)
  if (process.env.OFFLINE_DEMO === 'true') {
    const snapshotPath = path.resolve(__dirname, '../../../docs/demo/rbi-snapshot.json');
    if (fs.existsSync(snapshotPath)) {
      const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      const snapDate = String(snapshot.retrievedAt || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
      const rbiCatalogue = await prisma.regulatoryCatalogueEntry.upsert({
        where: { code: 'IN_RBI_CYBER_RESILIENCE' },
        update: {},
        create: {
          code: 'IN_RBI_CYBER_RESILIENCE',
          displayName: 'RBI IT Governance, Risk, Controls and Cyber Resilience Directions',
          jurisdiction: 'India',
          issuingAuthority: 'Reserve Bank of India (RBI)',
          instrumentType: 'DIRECTIVE',
          officialSourceUrl: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          verificationStatus: 'VERIFIED',
          ingestionMethod: 'AUTOMATED_FEED',
          connectorStatus: 'ACTIVE',
        },
      });
      const rbiSource = await prisma.regulatorySource.upsert({
        where: {
          regulatorCode_configuredEndpoint: {
            regulatorCode: snapshot.source?.regulatorCode || 'RBI',
            configuredEndpoint: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          },
        },
        update: { catalogueEntryId: rbiCatalogue.id },
        create: {
          regulatorCode: snapshot.source?.regulatorCode || 'RBI',
          displayName: snapshot.source?.displayName || 'Reserve Bank of India — Official Notifications & Circulars Feed',
          catalogueEntryId: rbiCatalogue.id,
          officialDomain: snapshot.source?.officialDomain || 'rbi.org.in',
          configuredEndpoint: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          sourceType: 'RSS',
          isEnabled: true,
        },
      });
      for (const pub of snapshot.publications || []) {
        await prisma.regulatoryPublication.upsert({
          where: { sourceId_canonicalUrl: { sourceId: rbiSource.id, canonicalUrl: pub.canonicalUrl } },
          update: {
            title: `${pub.title} [snapshot from ${snapDate}]`,
            publicationNumber: `snapshot from ${snapDate}`,
            ...(pub.currentDocumentMetadata ? { currentDocumentMetadata: pub.currentDocumentMetadata } : {}),
          },
          create: {
            sourceId: rbiSource.id,
            catalogueEntryId: rbiCatalogue.id,
            externalId: pub.externalId,
            canonicalUrl: pub.canonicalUrl,
            title: `${pub.title} [snapshot from ${snapDate}]`,
            publicationNumber: `snapshot from ${snapDate}`,
            publicationDate: pub.publicationDate ? new Date(pub.publicationDate) : new Date(),
            contentHash: pub.contentHash || crypto.createHash('sha256').update(pub.canonicalUrl).digest('hex'),
            ...(pub.currentDocumentMetadata ? { currentDocumentMetadata: pub.currentDocumentMetadata } : {}),
          },
        });
      }
  console.log(`Loaded ${(snapshot.publications || []).length} RBI publications (snapshot from ${snapDate}).`);
    }
  }

  console.log('Seeding OMNiGRC Bank Demo database...');

  // 1. Demo Organization & Compliance Profile
  const org = await prisma.organization.upsert({
    where: { id: DEMO_ORG_ID },
    update: {
      name: 'Meridian Bank Ltd (Demo)',
      primaryRegion: 'India',
      primaryFramework: FrameworkCode.DPDP,
      onboardingCompleted: true,
    },
    create: {
      id: DEMO_ORG_ID,
      name: 'Meridian Bank Ltd (Demo)',
      primaryRegion: 'India',
      primaryFramework: FrameworkCode.DPDP,
      onboardingCompleted: true,
    },
  });

  await prisma.organizationComplianceProfile.upsert({
    where: { organizationId: org.id },
    update: {
      operatingJurisdictions: ['INDIA'],
      industrySector: 'Banking',
      regulatedEntityTypes: ['Scheduled Commercial Bank'],
      handlesPersonalData: true,
      handlesPaymentData: true,
      isSignificantDataFiduciary: false,
    },
    create: {
      organizationId: org.id,
      operatingJurisdictions: ['INDIA'],
      industrySector: 'Banking',
      regulatedEntityTypes: ['Scheduled Commercial Bank'],
      handlesPersonalData: true,
      handlesPaymentData: true,
      isSignificantDataFiduciary: false,
    },
  });

  // 2. Demo Users
  const demoPassword =
    process.env.DEMO_PASSWORD ||
    (process.env.NODE_ENV === 'development' ? 'Admin@123456' : '');
  if (!demoPassword) {
    console.error('ERROR: DEMO_PASSWORD environment variable is required unless NODE_ENV=development.');
    process.exit(1);
  }
  const passwordHash = await bcrypt.hash(demoPassword, 10);

  const createdUsers: any[] = [];
  for (const u of DEMO_USERS) {
    const createdUser = await prisma.user.upsert({
      where: { email: u.email },
      update: {
        name: u.name,
        role: u.role,
        passwordHash,
      },
      create: {
        id: u.id,
        organizationId: org.id,
        name: u.name,
        email: u.email,
        passwordHash,
        role: u.role,
      },
    });
    createdUsers.push(createdUser);

    await prisma.organizationMembership.upsert({
      where: { organizationId_userId: { organizationId: org.id, userId: createdUser.id } },
      update: { role: u.role, status: u.status },
      create: {
        userId: createdUser.id,
        organizationId: org.id,
        role: u.role,
        status: u.status,
      },
    });
  }
  const adminUser = createdUsers[0];

  // 3. Regional Pods
  const regionalPods = [
    { region: PodRegion.INDIA, status: PodStatus.ACTIVE },
    { region: PodRegion.UK, status: PodStatus.INACTIVE },
    { region: PodRegion.EU, status: PodStatus.INACTIVE },
    { region: PodRegion.AUSTRALIA, status: PodStatus.INACTIVE },
  ];
  for (const pod of regionalPods) {
    await prisma.regionalPod.upsert({
      where: { organizationId_region: { organizationId: org.id, region: pod.region } },
      update: { status: pod.status },
      create: { organizationId: org.id, region: pod.region, status: pod.status },
    });
  }

  // 4. Frameworks, Entitlements (7 frameworks, NOT HIPAA) & Scoped v2.0 Signed License
  const frameworksData = [
    { code: FrameworkCode.ISO27001, name: 'ISO/IEC 27001:2022 Information Security' },
    { code: FrameworkCode.ISO42001, name: 'ISO/IEC 42001:2023 Artificial Intelligence Management System' },
    { code: FrameworkCode.SOC2, name: 'SOC 2 Type II Trust Services Criteria' },
    { code: FrameworkCode.GDPR, name: 'General Data Protection Regulation (EU GDPR)' },
    { code: FrameworkCode.DPDP, name: 'Digital Personal Data Protection Act (India DPDP 2023)' },
    { code: FrameworkCode.HIPAA, name: 'Health Insurance Portability and Accountability Act (HIPAA)' },
    { code: FrameworkCode.NIST_800_53, name: 'NIST SP 800-53 Security and Privacy Controls' },
    { code: FrameworkCode.NIST_AI_RMF, name: 'NIST AI Risk Management Framework (AI RMF 1.0)' },
  ];
  const frameworkMap = new Map<FrameworkCode, string>();
  for (const fw of frameworksData) {
    const createdFw = await prisma.framework.upsert({
      where: { code: fw.code },
      update: { name: fw.name },
      create: { code: fw.code, name: fw.name },
    });
    frameworkMap.set(fw.code, createdFw.id);
  }

  const entitledFrameworkCodes = [
    FrameworkCode.ISO27001,
    FrameworkCode.SOC2,
    FrameworkCode.GDPR,
    FrameworkCode.DPDP,
    FrameworkCode.ISO42001,
    FrameworkCode.NIST_800_53,
    FrameworkCode.NIST_AI_RMF,
  ];
  for (const code of entitledFrameworkCodes) {
    const fwId = frameworkMap.get(code);
    if (!fwId) continue;
    const existing = await prisma.organizationFrameworkEntitlement.findFirst({
      where: { organizationId: org.id, frameworkId: fwId, versionId: null },
      select: { id: true },
    });
    if (existing) {
      await prisma.organizationFrameworkEntitlement.update({
        where: { id: existing.id },
        data: { status: EntitlementStatus.ACTIVE, source: 'ARAV_CONTROL_PLANE' },
      });
    } else {
      await prisma.organizationFrameworkEntitlement.create({
        data: { organizationId: org.id, frameworkId: fwId, versionId: null, status: EntitlementStatus.ACTIVE, source: 'ARAV_CONTROL_PLANE' },
      });
    }
  }

  const demoServiceCapabilities = [
    'GRC_CORE_ASSETS',
    'GRC_CORE_RISKS',
    'GRC_CORE_CONTROLS',
    'GRC_CORE_TASKS',
    'FRAMEWORK_LIBRARY',
    'FRAMEWORK_COVERAGE',
    'EVIDENCE_VAULT',
    'APPROVAL_ENGINE',
    'POLICIES_MODULE',
    'BUSINESS_AUDITS',
    'VENDOR_RISK',
    'INCIDENT_MGMT',
    'AI_DOC_INTELLIGENCE',
    'AI_GRC_CHAT',
    'AI_CONTROL_MAPPING',
    'REPORTING_MODULE',
    'REGULATORY_INTELLIGENCE',
    'CONSENT_MANAGEMENT',
    'DATA_GOVERNANCE',
    'ACCESS_GOVERNANCE',
  ];
  const demoLicenseArtifact = generateDevSignedLicenseArtifact({
    licenseId: 'demo-license-meridian-bank-001',
    licenseFormatVersion: '2.0',
    organizationId: org.id,
    deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
    entitlements: [
      ...entitledFrameworkCodes.map((code) => ({ code, name: code, enabled: true })),
      ...demoServiceCapabilities.map((cap) => ({ code: `service:${cap}`, name: cap, enabled: true })),
    ],
  });
  await prisma.systemLicenseState.upsert({
    where: { organizationId: org.id },
    update: { deploymentId: demoLicenseArtifact.payload.deploymentId, signedArtifactJson: demoLicenseArtifact as any, verifiedAt: new Date() },
    create: { organizationId: org.id, deploymentId: demoLicenseArtifact.payload.deploymentId, signedArtifactJson: demoLicenseArtifact as any, verifiedAt: new Date() },
  });

  // 5. Vendors (12)
  const vendorNameById = new Map<string, string>();
  for (const v of DEMO_VENDORS) {
    vendorNameById.set(v.id, v.name);
    await prisma.vendor.upsert({
      where: { id: v.id },
      update: {
        name: v.name,
        category: v.category,
        criticality: v.criticality,
        status: v.status,
        dueDiligenceStatus: v.dueDiligenceStatus,
        owner: v.owner,
        lastReviewedAt: daysFromNow(v.lastReviewedOffset),
        nextReviewDate: daysFromNow(v.nextReviewOffset),
        websiteUrl: v.websiteUrl,
        contactEmail: v.contactEmail,
        description: v.description,
      },
      create: {
        id: v.id,
        organizationId: org.id,
        name: v.name,
        category: v.category,
        criticality: v.criticality,
        status: v.status,
        dueDiligenceStatus: v.dueDiligenceStatus,
        owner: v.owner,
        lastReviewedAt: daysFromNow(v.lastReviewedOffset),
        nextReviewDate: daysFromNow(v.nextReviewOffset),
        websiteUrl: v.websiteUrl,
        contactEmail: v.contactEmail,
        description: v.description,
        createdById: adminUser.id,
      },
    });
  }

  // Overdue Vendor Assessments for the 2 overdue-review vendors (so metrics.vendors.assessmentsOverdueCount = 2)
  const overdueAssessments = [
    { id: 'a5000000-0000-0000-0000-000000000001', vendorId: 'a1000000-0000-0000-0000-000000000003', title: 'Annual KYC Sub-Processor & DPDP Security Review (Overdue)' },
    { id: 'a5000000-0000-0000-0000-000000000002', vendorId: 'a1000000-0000-0000-0000-000000000005', title: 'Annual SMS/SMTP Statement Relay Security Review (Overdue)' },
  ];
  for (const va of overdueAssessments) {
    await prisma.vendorAssessment.upsert({
      where: { id: va.id },
      update: { title: va.title, status: 'OVERDUE' },
      create: {
        id: va.id,
        organizationId: org.id,
        vendorId: va.vendorId,
        title: va.title,
        status: 'OVERDUE',
        evaluatorId: createdUsers[3].id,
      },
    });
  }

  // 6. Assets (28)
  for (let idx = 0; idx < DEMO_ASSETS.length; idx++) {
    const a = DEMO_ASSETS[idx];
    const vName = a.vendorId ? vendorNameById.get(a.vendorId) || null : null;
    await prisma.asset.upsert({
      where: { id: a.id },
      update: {
        name: a.name,
        type: a.type,
        description: a.description,
        owner: a.owner,
        criticality: a.criticality,
        vendorId: a.vendorId,
        vendorName: vName,
        dataResidencyRegion: a.dataResidencyRegion,
        department: a.department,
        environment: a.environment,
        isManaged: idx < 26,
        lastScannedAt: daysFromNow(-5),
        maintenanceDueDate: daysFromNow(30),
      },
      create: {
        id: a.id,
        organizationId: org.id,
        name: a.name,
        type: a.type,
        description: a.description,
        owner: a.owner,
        criticality: a.criticality,
        vendorId: a.vendorId,
        vendorName: vName,
        dataResidencyRegion: a.dataResidencyRegion,
        department: a.department,
        environment: a.environment,
        isManaged: idx < 26,
        lastScannedAt: daysFromNow(-5),
        maintenanceDueDate: daysFromNow(30),
        createdById: adminUser.id,
      },
    });
  }

  // 7. Controls (45) + Multi-Framework Mappings (against ACTIVE FrameworkVersion references)
  for (const c of DEMO_CONTROLS) {
    await prisma.control.upsert({
      where: { id: c.id },
      update: { name: `${c.code}: ${c.name}`, description: c.description, category: c.category },
      create: { id: c.id, organizationId: org.id, name: `${c.code}: ${c.name}`, description: c.description, category: c.category, createdById: adminUser.id },
    });
  }

  // Helper: fetch active non-withdrawn references per framework
  const refsByFramework = new Map<FrameworkCode, Array<{ id: string; identifier: string }>>();
  for (const fwCode of [
    FrameworkCode.DPDP,
    FrameworkCode.ISO27001,
    FrameworkCode.SOC2,
    FrameworkCode.GDPR,
    FrameworkCode.ISO42001,
    FrameworkCode.NIST_800_53,
    FrameworkCode.NIST_AI_RMF,
  ]) {
    const fwId = frameworkMap.get(fwCode);
    if (!fwId) continue;
    const activeVer = await prisma.frameworkVersion.findFirst({
      where: { frameworkId: fwId, status: 'ACTIVE', references: { some: {} } },
      orderBy: { createdAt: 'desc' },
    });
    if (!activeVer) continue;
    const refs = await prisma.frameworkReference.findMany({
      where: { frameworkVersionId: activeVer.id },
      orderBy: [{ sortOrder: 'asc' }, { identifier: 'asc' }],
      select: { id: true, identifier: true, provenance: true },
    });
    const nonWithdrawn = refs.filter((r) => !(r.provenance && (r.provenance as any).withdrawn));
    refsByFramework.set(fwCode, nonWithdrawn.map((r) => ({ id: r.id, identifier: r.identifier })));
  }

  // Target covered counts per framework:
  // DPDP: ~70% covered + ~6 partial (SUGGESTED/NEEDS_REVIEW), leaving ~7 NOT_COVERED visible gaps
  // ISO27001: ~60%, SOC2: ~40%, GDPR: ~35%, ISO42001: ~25%, NIST_800_53: starter (~24 refs)
  const dpdpRefs = refsByFramework.get(FrameworkCode.DPDP) || [];
  const isoRefs = refsByFramework.get(FrameworkCode.ISO27001) || [];
  const soc2Refs = refsByFramework.get(FrameworkCode.SOC2) || [];
  const gdprRefs = refsByFramework.get(FrameworkCode.GDPR) || [];
  const iso42Refs = refsByFramework.get(FrameworkCode.ISO42001) || [];
  const nistRefs = refsByFramework.get(FrameworkCode.NIST_800_53) || [];
  const nistAiRefs = refsByFramework.get(FrameworkCode.NIST_AI_RMF) || [];

  const dpdpCoveredCount = Math.round(dpdpRefs.length * 0.705);
  const dpdpPartialCount = Math.min(6, Math.max(0, dpdpRefs.length - dpdpCoveredCount - 7));
  const isoCoveredCount = Math.round(isoRefs.length * 0.602);
  const soc2CoveredCount = Math.round(soc2Refs.length * 0.41);
  const gdprCoveredCount = Math.round(gdprRefs.length * 0.354);
  const iso42CoveredCount = Math.round(iso42Refs.length * 0.253);
  const nistCoveredCount = Math.min(24, nistRefs.length);

  // Reserve controls 43 and 44 (indices 43, 44) for audit findings so open high findings don't turn covered DPDP refs into PARTIAL
  const cleanControlCount = DEMO_CONTROLS.length - 2; // 0..42

  const assignRefsToControls = async (
    refs: Array<{ id: string; identifier: string }>,
    coveredCount: number,
    partialCount: number,
    startCtrlOffset: number,
    useAllControls = true,
  ) => {
    const poolSize = useAllControls ? cleanControlCount : DEMO_CONTROLS.length;
    for (let i = 0; i < coveredCount + partialCount && i < refs.length; i++) {
      const ref = refs[i];
      const ctrl = DEMO_CONTROLS[(i + startCtrlOffset) % poolSize];
      const isCoveredTarget = i < coveredCount;
      const status = isCoveredTarget
        ? i % 7 === 0
          ? MappingStatus.OVERRIDDEN
          : MappingStatus.APPROVED
        : i % 2 === 0
          ? MappingStatus.SUGGESTED
          : MappingStatus.NEEDS_REVIEW;
      const confidence = status === MappingStatus.OVERRIDDEN ? null : isCoveredTarget ? 0.91 : 0.74;
      const modelTier = status === MappingStatus.OVERRIDDEN ? null : ModelTier.TIER_1;

      await prisma.controlFrameworkMapping.upsert({
        where: { controlId_frameworkReferenceId: { controlId: ctrl.id, frameworkReferenceId: ref.id } },
        update: {
          status,
          confidenceScore: confidence,
          modelTier,
          reviewedById: isCoveredTarget ? adminUser.id : null,
          reviewedAt: isCoveredTarget ? daysFromNow(-10) : null,
        },
        create: {
          controlId: ctrl.id,
          frameworkReferenceId: ref.id,
          status,
          confidenceScore: confidence,
          modelTier,
          reviewedById: isCoveredTarget ? adminUser.id : null,
          reviewedAt: isCoveredTarget ? daysFromNow(-10) : null,
        },
      });
    }
  };

  await assignRefsToControls(dpdpRefs, dpdpCoveredCount, dpdpPartialCount, 0, true);
  await assignRefsToControls(isoRefs, isoCoveredCount, 4, 2, true);
  await assignRefsToControls(soc2Refs, soc2CoveredCount, 3, 5, true);
  await assignRefsToControls(gdprRefs, gdprCoveredCount, 3, 9, true);
  await assignRefsToControls(iso42Refs, iso42CoveredCount, 2, 39, false);
  await assignRefsToControls(nistRefs, nistCoveredCount, 2, 0, true);
  // NIST AI RMF: 20% coverage (19 of 95) mapped from chatbot, fraud-model, and AI-use controls (indices 39..42)
  const aiControlIndices = [39, 40, 41, 42];
  for (let i = 0; i < Math.min(19, nistAiRefs.length); i++) {
    const ref = nistAiRefs[i];
    const ctrl = DEMO_CONTROLS[aiControlIndices[i % aiControlIndices.length]];
    const status = i % 5 === 0 ? MappingStatus.OVERRIDDEN : MappingStatus.APPROVED;
    await prisma.controlFrameworkMapping.upsert({
      where: { controlId_frameworkReferenceId: { controlId: ctrl.id, frameworkReferenceId: ref.id } },
      update: {
        status,
        confidenceScore: status === MappingStatus.OVERRIDDEN ? null : 0.9,
        modelTier: status === MappingStatus.OVERRIDDEN ? null : ModelTier.TIER_1,
        reviewedById: adminUser.id,
        reviewedAt: daysFromNow(-8),
      },
      create: {
        controlId: ctrl.id,
        frameworkReferenceId: ref.id,
        status,
        confidenceScore: status === MappingStatus.OVERRIDDEN ? null : 0.9,
        modelTier: status === MappingStatus.OVERRIDDEN ? null : ModelTier.TIER_1,
        reviewedById: adminUser.id,
        reviewedAt: daysFromNow(-8),
      },
    });
  }

  // 8. Risks (16: 4 HIGH, 6 MEDIUM, 6 LOW) + RiskControl links
  for (let i = 0; i < DEMO_RISKS.length; i++) {
    const r = DEMO_RISKS[i];
    const score = r.likelihood * r.impact;
    await prisma.risk.upsert({
      where: { id: r.id },
      update: {
        title: r.title,
        description: r.description,
        category: r.category,
        likelihood: r.likelihood,
        impact: r.impact,
        score,
        status: r.status as RiskStatus,
        owner: r.owner,
        assetId: r.assetId,
      },
      create: {
        id: r.id,
        organizationId: org.id,
        title: r.title,
        description: r.description,
        category: r.category,
        likelihood: r.likelihood,
        impact: r.impact,
        score,
        status: r.status as RiskStatus,
        owner: r.owner,
        assetId: r.assetId,
        createdById: adminUser.id,
      },
    });

    const linkedCtrl = DEMO_CONTROLS[i % DEMO_CONTROLS.length];
    await prisma.riskControl.upsert({
      where: { riskId_controlId: { riskId: r.id, controlId: linkedCtrl.id } },
      update: {},
      create: { organizationId: org.id, riskId: r.id, controlId: linkedCtrl.id },
    });
  }

  // 9. Incidents (8)
  for (const inc of DEMO_INCIDENTS) {
    await prisma.incident.upsert({
      where: { id: inc.id },
      update: {
        title: inc.title,
        description: inc.description,
        category: inc.category,
        priority: inc.priority,
        severity: inc.severity,
        status: inc.status as any,
        owner: inc.owner,
        businessUnit: inc.businessUnit,
        affectedAssetId: inc.affectedAssetId,
        detectedAt: daysFromNow(inc.detectedOffset),
        containedAt: inc.containedOffset ? daysFromNow(inc.containedOffset) : null,
        resolvedAt: inc.resolvedOffset ? daysFromNow(inc.resolvedOffset) : null,
        dueDate: daysFromNow(inc.dueOffset),
        rootCause: inc.rootCause || null,
        investigationDetails: inc.investigationDetails || null,
      },
      create: {
        id: inc.id,
        organizationId: org.id,
        title: inc.title,
        description: inc.description,
        category: inc.category,
        priority: inc.priority,
        severity: inc.severity,
        status: inc.status as any,
        owner: inc.owner,
        businessUnit: inc.businessUnit,
        affectedAssetId: inc.affectedAssetId,
        detectedAt: daysFromNow(inc.detectedOffset),
        containedAt: inc.containedOffset ? daysFromNow(inc.containedOffset) : null,
        resolvedAt: inc.resolvedOffset ? daysFromNow(inc.resolvedOffset) : null,
        dueDate: daysFromNow(inc.dueOffset),
        rootCause: inc.rootCause || null,
        investigationDetails: inc.investigationDetails || null,
        createdById: adminUser.id,
      },
    });
  }

  // 10. Evidence (30 synthetic PDFs/PNGs run through real EvidenceStorageService + EvidenceScannerService)
  const storageService = new EvidenceStorageService();
  const scannerEngine = process.env.CLAMAV_HOST ? new ClamAvScannerEngine() : undefined;
  const scannerService = new EvidenceScannerService(scannerEngine);

  let evCleanCount = 0;
  let evPendingCount = 0;
  for (let i = 0; i < 30; i++) {
    const ctrl = DEMO_CONTROLS[i];
    const isPng = i % 5 === 4; // 24 PDFs + 6 PNGs = 30 items
    const ext = isPng ? 'png' : 'pdf';
    const mime = isPng ? 'image/png' : 'application/pdf';
    const fileName = `${ctrl.code.toLowerCase()}-evidence-${String(i + 1).padStart(2, '0')}.${ext}`;
    const title = `${ctrl.code} Verification Artifact — ${ctrl.name.slice(0, 64)}`;
    const buf = isPng ? MINIMAL_PNG_BUFFER : createMinimalPdfBuffer(ctrl.name, ctrl.code);

    const saved = await storageService.saveFile({ originalname: fileName, buffer: buf, mimetype: mime }, org.id);
    const scanStatus = await scannerService.scanFile(saved.storageKey, buf);
    const status =
      scanStatus === EvidenceScanStatus.CLEAN
        ? EvidenceStatus.ACTIVE
        : scanStatus === EvidenceScanStatus.QUARANTINED || scanStatus === EvidenceScanStatus.SCAN_FAILED
          ? EvidenceStatus.QUARANTINED
          : EvidenceStatus.PENDING;

    if (scanStatus === EvidenceScanStatus.CLEAN) evCleanCount++;
    else evPendingCount++;

    const evId = `f1000000-0000-0000-0000-${String(i + 1).padStart(12, '0')}`;
    await prisma.evidence.upsert({
      where: { id: evId },
      update: {
        title,
        fileName: saved.originalFileName,
        fileSize: saved.fileSize,
        mimeType: saved.mimeType,
        storageKey: saved.storageKey,
        checksum: saved.checksum,
        status,
        scanStatus,
        uploadedById: adminUser.id,
      },
      create: {
        id: evId,
        organizationId: org.id,
        title,
        description: `Synthetic verification artifact for ${ctrl.code} (${ctrl.category}).`,
        evidenceType: isPng ? EvidenceType.IMAGE : EvidenceType.DOCUMENT,
        fileName: saved.originalFileName,
        fileSize: saved.fileSize,
        mimeType: saved.mimeType,
        storageKey: saved.storageKey,
        checksum: saved.checksum,
        status,
        scanStatus,
        uploadedById: adminUser.id,
      },
    });

    // Link evidence to primary control + wrap around so all 45 controls have evidence
    await prisma.controlEvidence.upsert({
      where: { controlId_evidenceId: { controlId: ctrl.id, evidenceId: evId } },
      update: {},
      create: { organizationId: org.id, controlId: ctrl.id, evidenceId: evId },
    });
    if (i + 30 < DEMO_CONTROLS.length) {
      const secondaryCtrl = DEMO_CONTROLS[i + 30];
      await prisma.controlEvidence.upsert({
        where: { controlId_evidenceId: { controlId: secondaryCtrl.id, evidenceId: evId } },
        update: {},
        create: { organizationId: org.id, controlId: secondaryCtrl.id, evidenceId: evId },
      });
    }
  }

  // 11. DPDP Readiness Audit (1 plan, 1 schedule, 1 assessment, 6 findings [2 open high], corrective actions)
  const auditPlanId = 'aud-plan-dpdp-2026-001';
  const auditSchedId = 'aud-sched-dpdp-2026-001';
  const auditAssessId = 'aud-assess-dpdp-2026-001';
  const dpdpFwId = frameworkMap.get(FrameworkCode.DPDP);

  await prisma.auditPlan.upsert({
    where: { id: auditPlanId },
    update: {
      title: 'DPDP Readiness Audit',
      objective: 'Pre-enforcement readiness assessment against DPDP Act 2023 and DPDP Rules 2025 across core banking, KYC vault, consent ledger, and vendor relays.',
      scope: 'ArthaCore, KYC Document Vault, Consent Management Ledger, Statement Dispatch Engine, and 12 critical/high vendors.',
      frameworkCode: 'DPDP',
      frameworkId: dpdpFwId || null,
      status: AuditPlanStatus.IN_PROGRESS,
      ownerId: adminUser.id,
      plannedStartDate: daysFromNow(-21),
      plannedEndDate: daysFromNow(21),
    },
    create: {
      id: auditPlanId,
      organizationId: org.id,
      title: 'DPDP Readiness Audit',
      objective: 'Pre-enforcement readiness assessment against DPDP Act 2023 and DPDP Rules 2025 across core banking, KYC vault, consent ledger, and vendor relays.',
      scope: 'ArthaCore, KYC Document Vault, Consent Management Ledger, Statement Dispatch Engine, and 12 critical/high vendors.',
      frameworkCode: 'DPDP',
      frameworkId: dpdpFwId || null,
      status: AuditPlanStatus.IN_PROGRESS,
      ownerId: adminUser.id,
      createdById: adminUser.id,
      version: 1,
      plannedStartDate: daysFromNow(-21),
      plannedEndDate: daysFromNow(21),
    },
  });

  await prisma.auditSchedule.upsert({
    where: { id: auditSchedId },
    update: { scheduledStartDate: daysFromNow(-14), scheduledEndDate: daysFromNow(14), leadAuditorId: createdUsers[4].id, status: AuditScheduleStatus.IN_PROGRESS },
    create: { id: auditSchedId, organizationId: org.id, auditPlanId, scheduledStartDate: daysFromNow(-14), scheduledEndDate: daysFromNow(14), leadAuditorId: createdUsers[4].id, status: AuditScheduleStatus.IN_PROGRESS },
  });

  await prisma.auditAssessment.upsert({
    where: { id: auditAssessId },
    update: { status: AuditAssessmentStatus.IN_PROGRESS, score: 74.0, summary: '6 findings logged (2 open high, 2 in progress, 2 closed/verified).' },
    create: { id: auditAssessId, organizationId: org.id, auditPlanId, scheduleId: auditSchedId, auditorId: createdUsers[4].id, status: AuditAssessmentStatus.IN_PROGRESS, score: 74.0, summary: '6 findings logged (2 open high, 2 in progress, 2 closed/verified).', startedAt: daysFromNow(-12), createdById: createdUsers[4].id },
  });

  const checkItem1Id = 'aud-chk-dpdp-001';
  const checkItem2Id = 'aud-chk-dpdp-002';
  await prisma.auditCheckItem.upsert({
    where: { id: checkItem1Id },
    update: { controlId: DEMO_CONTROLS[43].id, title: 'Statement Dispatch & Consent Webhook Check', result: AuditCheckResult.NON_COMPLIANT, notes: 'Outbound statement batch checksum and legacy consent webhook gaps.' },
    create: { id: checkItem1Id, organizationId: org.id, assessmentId: auditAssessId, controlId: DEMO_CONTROLS[43].id, title: 'Statement Dispatch & Consent Webhook Check', result: AuditCheckResult.NON_COMPLIANT, notes: 'Outbound statement batch checksum and legacy consent webhook gaps.', createdById: createdUsers[4].id },
  });
  await prisma.auditCheckItem.upsert({
    where: { id: checkItem2Id },
    update: { controlId: DEMO_CONTROLS[44].id, title: 'High-Value Transfer & Kiosk Notice Check', result: AuditCheckResult.COMPLIANT, notes: 'High-value transfer controls verified.' },
    create: { id: checkItem2Id, organizationId: org.id, assessmentId: auditAssessId, controlId: DEMO_CONTROLS[44].id, title: 'High-Value Transfer & Kiosk Notice Check', result: AuditCheckResult.COMPLIANT, notes: 'High-value transfer controls verified.', createdById: createdUsers[4].id },
  });

  const auditFindings = [
    { id: 'aud-fnd-dpdp-001', title: 'Missing Dual-Key Checksum on Monthly E-Statement Email Batch', severity: VulnerabilitySeverity.HIGH, status: FindingStatus.OPEN, checkId: checkItem1Id, capaTitle: 'Deploy recipient ID + email checksum verification before SMTP dispatch', capaStatus: CapaStatus.IN_PROGRESS, dueOffset: -3 },
    { id: 'aud-fnd-dpdp-002', title: 'Legacy Branch Onboarding Consent Withdrawal Sync Exceeds 24h SLA', severity: VulnerabilitySeverity.HIGH, status: FindingStatus.OPEN, checkId: checkItem1Id, capaTitle: 'Enable real-time webhook from Consent Ledger to CRM & SandeshReach', capaStatus: CapaStatus.OPEN, dueOffset: 14 },
    { id: 'aud-fnd-dpdp-003', title: 'VaaniAI Chatbot Failover Telemetry Routed to Non-India Region', severity: VulnerabilitySeverity.MEDIUM, status: FindingStatus.IN_REMEDIATION, checkId: checkItem1Id, capaTitle: 'Pin VaaniAI failover cluster strictly to Mumbai/Hyderabad regions', capaStatus: CapaStatus.IN_PROGRESS, dueOffset: 20 },
    { id: 'aud-fnd-dpdp-004', title: 'Two Tier-2 Vendors Past 365-Day Annual Due-Diligence Review', severity: VulnerabilitySeverity.MEDIUM, status: FindingStatus.IN_REMEDIATION, checkId: checkItem1Id, capaTitle: 'Complete overdue annual reviews for Pramana Identity & SandeshReach', capaStatus: CapaStatus.IN_PROGRESS, dueOffset: 7 },
    { id: 'aud-fnd-dpdp-005', title: 'Regional Language Privacy Notice Missing on Self-Service Kiosks', severity: VulnerabilitySeverity.LOW, status: FindingStatus.VERIFIED, checkId: checkItem2Id, capaTitle: 'Publish Eighth Schedule language notices on branch kiosks', capaStatus: CapaStatus.VERIFIED, dueOffset: -5 },
    { id: 'aud-fnd-dpdp-006', title: 'Closed-Account KYC Purge Job Lacked 48-Hour Advance Notice Hook', severity: VulnerabilitySeverity.LOW, status: FindingStatus.CLOSED, checkId: checkItem2Id, capaTitle: 'Add automated 48-hour pre-erasure SMS/email notice per DPDP Rule 8', capaStatus: CapaStatus.CLOSED, dueOffset: -10 },
  ];

  for (const f of auditFindings) {
    await prisma.auditFinding.upsert({
      where: { id: f.id },
      update: { title: f.title, severity: f.severity, status: f.status, checkItemId: f.checkId, dueDate: daysFromNow(f.dueOffset) },
      create: {
        id: f.id,
        organizationId: org.id,
        assessmentId: auditAssessId,
        checkItemId: f.checkId,
        title: f.title,
        description: `Identified during Meridian Bank Ltd (Demo) DPDP Readiness Audit.`,
        severity: f.severity,
        status: f.status,
        ownerId: createdUsers[0].id,
        createdById: createdUsers[4].id,
        dueDate: daysFromNow(f.dueOffset),
        capaApplicability: CapaApplicability.REQUIRED,
      },
    });

    await prisma.auditCapa.upsert({
      where: { id: `${f.id}-capa` },
      update: { title: f.capaTitle, status: f.capaStatus, dueDate: daysFromNow(f.dueOffset) },
      create: {
        id: `${f.id}-capa`,
        organizationId: org.id,
        findingId: f.id,
        title: f.capaTitle,
        correctiveAction: f.capaTitle,
        status: f.capaStatus,
        ownerId: createdUsers[0].id,
        dueDate: daysFromNow(f.dueOffset),
      },
    });
  }

  await prisma.auditFindingVerificationHistory.upsert({
    where: { id: 'aud-vhist-dpdp-001' },
    update: {},
    create: {
      id: 'aud-vhist-dpdp-001',
      organizationId: org.id,
      findingId: 'aud-fnd-dpdp-005',
      action: AuditFindingLifecycleAction.VERIFICATION_PASSED,
      priorStatus: FindingStatus.IN_REMEDIATION,
      newStatus: FindingStatus.VERIFIED,
      actorId: adminUser.id,
      notes: 'Verified multilingual notices across branch kiosk builds.',
    },
  });

  // 12. Compliance Tasks (24)
  for (let i = 0; i < DEMO_TASKS.length; i++) {
    const t = DEMO_TASKS[i];
    const owner = createdUsers[t.ownerIdx] || adminUser;
    const ctrl = DEMO_CONTROLS[t.controlIdx];
    const cadence =
      i % 3 === 0
        ? ObligationCadence.QUARTERLY
        : i % 3 === 1
          ? ObligationCadence.ANNUAL
          : ObligationCadence.MONTHLY;
    await prisma.complianceTask.upsert({
      where: { id: t.id },
      update: {
        title: t.title,
        description: t.description,
        status: t.status,
        dueDate: daysFromNow(t.dueOffset),
        owner: owner.name,
        controlId: ctrl.id,
        cadence,
        obligationReference: ctrl.code,
        lastCompletedAt: t.status === TaskStatus.COMPLETE ? daysFromNow(t.dueOffset + 1) : null,
      },
      create: {
        id: t.id,
        organizationId: org.id,
        title: t.title,
        description: t.description,
        status: t.status,
        dueDate: daysFromNow(t.dueOffset),
        owner: owner.name,
        createdById: adminUser.id,
        controlId: ctrl.id,
        cadence,
        obligationReference: ctrl.code,
        lastCompletedAt: t.status === TaskStatus.COMPLETE ? daysFromNow(t.dueOffset + 1) : null,
      },
    });
  }

  // 13. Policies (12) + Versions + Control links
  for (let i = 0; i < DEMO_POLICIES.length; i++) {
    const p = DEMO_POLICIES[i];
    const owner = createdUsers[p.ownerIdx] || adminUser;
    const policy = await prisma.policy.upsert({
      where: { id: p.id },
      update: {
        code: p.code,
        title: p.title,
        description: p.content,
        category: p.category,
        status: p.status,
        ownerId: owner.id,
        businessUnit: p.businessUnit,
        effectiveDate: daysFromNow(p.effectiveOffset),
        reviewDate: daysFromNow(p.reviewOffset),
        reviewCadenceDays: 365,
        version: 1,
      },
      create: {
        id: p.id,
        organizationId: org.id,
        code: p.code,
        title: p.title,
        description: p.content,
        category: p.category,
        status: p.status,
        ownerId: owner.id,
        businessUnit: p.businessUnit,
        effectiveDate: daysFromNow(p.effectiveOffset),
        reviewDate: daysFromNow(p.reviewOffset),
        reviewCadenceDays: 365,
        createdById: adminUser.id,
        version: 1,
      },
    });

    const pVer = await prisma.policyVersion.upsert({
      where: { policyId_versionNumber: { policyId: policy.id, versionNumber: '1.0' } },
      update: { content: p.content, changeLog: 'Initial bank policy baseline' },
      create: {
        id: `${p.id}-v1`,
        policyId: policy.id,
        versionNumber: '1.0',
        content: p.content,
        changeLog: 'Initial bank policy baseline',
        createdById: owner.id,
      },
    });

    if (p.status === PolicyStatus.PUBLISHED) {
      await prisma.policy.update({ where: { id: policy.id }, data: { publishedVersionId: pVer.id } });
    }

    const linkedCtrl = DEMO_CONTROLS[(i * 3) % DEMO_CONTROLS.length];
    await prisma.policyControl.upsert({
      where: { policyId_controlId: { policyId: policy.id, controlId: linkedCtrl.id } },
      update: {},
      create: { organizationId: org.id, policyId: policy.id, controlId: linkedCtrl.id },
    });
  }

  // 14. Regulatory: Keep real RBI feed; seed DPDP Rules 2025 (CANDIDATE) with gazette URL
  const dpdpCatalogue = await prisma.regulatoryCatalogueEntry.upsert({
    where: { code: 'IN_DPDP_ACT_2023' },
    update: {
      officialSourceUrl: 'https://pib.gov.in/PressReleasePage.aspx?PRID=2190655',
    },
    create: {
      code: 'IN_DPDP_ACT_2023',
      displayName: 'Digital Personal Data Protection Act, 2023 and DPDP Rules 2025',
      jurisdiction: 'India',
      issuingAuthority: 'Ministry of Electronics and Information Technology (MeitY)',
      instrumentType: 'REGULATION',
      officialSourceUrl: 'https://pib.gov.in/PressReleasePage.aspx?PRID=2190655',
      verificationStatus: 'VERIFIED',
      ingestionMethod: 'MANUAL_INTAKE',
      connectorStatus: 'ACTIVE',
    },
  });

  const dpdpSource = await prisma.regulatorySource.upsert({
    where: {
      regulatorCode_configuredEndpoint: {
        regulatorCode: 'IN_DPDP_RULES_2025',
        configuredEndpoint: 'https://pib.gov.in/PressReleasePage.aspx?PRID=2190655',
      },
    },
    update: { catalogueEntryId: dpdpCatalogue.id },
    create: {
      regulatorCode: 'IN_DPDP_RULES_2025',
      displayName: 'MeitY DPDP Rules 2025 Gazette',
      catalogueEntryId: dpdpCatalogue.id,
      officialDomain: 'meity.gov.in',
      configuredEndpoint: 'https://pib.gov.in/PressReleasePage.aspx?PRID=2190655',
      sourceType: 'MANUAL',
      isEnabled: true,
    },
  });

  const dpdpPubUrl = 'https://pib.gov.in/PressReleasePage.aspx?PRID=2190655';
  const dpdpPub = await prisma.regulatoryPublication.upsert({
    where: { sourceId_canonicalUrl: { sourceId: dpdpSource.id, canonicalUrl: dpdpPubUrl } },
    update: { catalogueEntryId: dpdpCatalogue.id },
    create: {
      sourceId: dpdpSource.id,
      catalogueEntryId: dpdpCatalogue.id,
      externalId: 'GSR-DPDP-RULES-2025',
      canonicalUrl: dpdpPubUrl,
      title: 'Digital Personal Data Protection Rules, 2025 (Gazette of India)',
      publicationNumber: 'G.S.R. DPDP Rules 2025',
      publicationDate: new Date('2025-11-13T00:00:00.000Z'),
      contentHash: crypto.createHash('sha256').update('dpdp-rules-2025-gazette').digest('hex'),
    },
  });

  for (const obl of DEMO_DPDP_OBLIGATIONS) {
    const fingerprint = crypto.createHash('sha256').update(obl.id).digest('hex');
    const createdObl = await prisma.regulatoryObligation.upsert({
      where: { id: obl.id },
      update: {
        obligationIdentifier: obl.identifier,
        title: obl.title,
        obligationWording: obl.obligationWording,
        requiredAction: obl.requiredAction,
        effectiveDate: obl.effectiveDate,
        complianceDeadline: obl.effectiveDate,
        status: RegulatoryObligationStatus.CANDIDATE,
      },
      create: {
        id: obl.id,
        organizationId: org.id,
        publicationId: dpdpPub.id,
        catalogueEntryId: dpdpCatalogue.id,
        sourceId: dpdpSource.id,
        obligationIdentifier: obl.identifier,
        title: obl.title,
        obligationWording: obl.obligationWording,
        requiredAction: obl.requiredAction,
        affectedActor: 'Data Fiduciary (Scheduled Commercial Bank)',
        effectiveDate: obl.effectiveDate,
        complianceDeadline: obl.effectiveDate,
        extractionMethod: ObligationExtractionMethod.MANUAL_ENTRY,
        extractionConfidence: ObligationConfidence.HIGH,
        fingerprint,
        status: RegulatoryObligationStatus.CANDIDATE,
        isHumanVerified: false,
      },
    });

    if (obl.controlIdx !== null) {
      const ctrl = DEMO_CONTROLS[obl.controlIdx];
      const mapping = await prisma.regulatoryObligationControlMapping.upsert({
        where: { organizationId_obligationId_controlId: { organizationId: org.id, obligationId: createdObl.id, controlId: ctrl.id } },
        update: { rationale: `Linked to ${ctrl.code}: ${ctrl.name}` },
        create: {
          organizationId: org.id,
          obligationId: createdObl.id,
          controlId: ctrl.id,
          publicationId: dpdpPub.id,
          mappingMethod: ObligationMappingMethod.HUMAN_AUTHORED,
          status: MappingStatus.APPROVED,
          confidence: ObligationConfidence.HIGH,
          rationale: `Linked to ${ctrl.code}: ${ctrl.name}`,
          reviewedById: adminUser.id,
          reviewedAt: daysFromNow(-3),
        },
      });

      if (obl.linkToRemediation && typeof obl.taskIdx === 'number') {
        const task = DEMO_TASKS[obl.taskIdx];
        const gap = await prisma.regulatoryControlGapAssessment.upsert({
          where: { organizationId_obligationId: { organizationId: org.id, obligationId: createdObl.id } },
          update: { controlId: ctrl.id, mappingId: mapping.id },
          create: {
            organizationId: org.id,
            obligationId: createdObl.id,
            mappingId: mapping.id,
            controlId: ctrl.id,
            publicationId: dpdpPub.id,
            gapOutcome: ControlGapOutcome.PARTIALLY_IMPLEMENTED,
            evidenceOutcome: EvidenceSufficiencyOutcome.INSUFFICIENT,
            gapRationale: `Operational hardening required for ${obl.identifier}.`,
            evidenceRationale: 'Follow-up verification artifact pending completion.',
            evaluatedRecords: { controlCode: ctrl.code },
            assessedById: adminUser.id,
          },
        });

        await prisma.regulatoryRemediationTask.upsert({
          where: { complianceTaskId: task.id },
          update: { assessmentId: gap.id, obligationId: createdObl.id, controlId: ctrl.id, mappingId: mapping.id },
          create: {
            organizationId: org.id,
            complianceTaskId: task.id,
            assessmentId: gap.id,
            obligationId: createdObl.id,
            controlId: ctrl.id,
            mappingId: mapping.id,
            publicationId: dpdpPub.id,
            status: RegulatoryRemediationStatus.IN_PROGRESS,
            priority: RemediationPriority.HIGH,
            initialGapOutcome: ControlGapOutcome.PARTIALLY_IMPLEMENTED,
            initialEvidenceOutcome: EvidenceSufficiencyOutcome.INSUFFICIENT,
            title: task.title,
            description: task.description,
            acceptanceCriteria: `Verify ${obl.identifier} compliance controls are tested and evidenced.`,
            internalDueDate: daysFromNow(task.dueOffset),
            regulatoryDeadline: obl.effectiveDate,
            assignedToId: adminUser.id,
            assignedById: adminUser.id,
          },
        });
      }
    }
  }

  // Offline RBI Snapshot path (--offline)
  if (process.env.OFFLINE_DEMO === 'true') {
    const snapshotPath = path.resolve(__dirname, '../../../docs/demo/rbi-snapshot.json');
    if (fs.existsSync(snapshotPath)) {
      const snapshot = JSON.parse(fs.readFileSync(snapshotPath, 'utf8'));
      const snapDate = String(snapshot.retrievedAt || '').slice(0, 10) || new Date().toISOString().slice(0, 10);
      const rbiCatalogue = await prisma.regulatoryCatalogueEntry.upsert({
        where: { code: 'IN_RBI_CYBER_RESILIENCE' },
        update: {},
        create: {
          code: 'IN_RBI_CYBER_RESILIENCE',
          displayName: 'RBI IT Governance, Risk, Controls and Cyber Resilience Directions',
          jurisdiction: 'India',
          issuingAuthority: 'Reserve Bank of India (RBI)',
          instrumentType: 'DIRECTIVE',
          officialSourceUrl: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          verificationStatus: 'VERIFIED',
          ingestionMethod: 'AUTOMATED_FEED',
          connectorStatus: 'ACTIVE',
        },
      });
      const rbiSource = await prisma.regulatorySource.upsert({
        where: {
          regulatorCode_configuredEndpoint: {
            regulatorCode: snapshot.source?.regulatorCode || 'RBI',
            configuredEndpoint: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          },
        },
        update: { catalogueEntryId: rbiCatalogue.id },
        create: {
          regulatorCode: snapshot.source?.regulatorCode || 'RBI',
          displayName: snapshot.source?.displayName || 'Reserve Bank of India — Official Notifications & Circulars Feed',
          catalogueEntryId: rbiCatalogue.id,
          officialDomain: snapshot.source?.officialDomain || 'rbi.org.in',
          configuredEndpoint: snapshot.source?.configuredEndpoint || 'https://www.rbi.org.in/notifications_rss.xml',
          sourceType: 'RSS',
          isEnabled: true,
        },
      });
      for (const pub of snapshot.publications || []) {
        await prisma.regulatoryPublication.upsert({
          where: { sourceId_canonicalUrl: { sourceId: rbiSource.id, canonicalUrl: pub.canonicalUrl } },
          update: {
            title: `${pub.title} [snapshot from ${snapDate}]`,
            publicationNumber: `snapshot from ${snapDate}`,
            ...(pub.currentDocumentMetadata ? { currentDocumentMetadata: pub.currentDocumentMetadata } : {}),
          },
          create: {
            sourceId: rbiSource.id,
            catalogueEntryId: rbiCatalogue.id,
            externalId: pub.externalId,
            canonicalUrl: pub.canonicalUrl,
            title: `${pub.title} [snapshot from ${snapDate}]`,
            publicationNumber: `snapshot from ${snapDate}`,
            publicationDate: pub.publicationDate ? new Date(pub.publicationDate) : new Date(),
            contentHash: pub.contentHash || crypto.createHash('sha256').update(pub.canonicalUrl).digest('hex'),
            ...(pub.currentDocumentMetadata ? { currentDocumentMetadata: pub.currentDocumentMetadata } : {}),
          },
        });
      }
  console.log(`Loaded ${(snapshot.publications || []).length} RBI publications (snapshot from ${snapDate}).`);
    }
  }

  await seedConsentDemoSample(org.id, createdUsers[0]?.id);
  await seedDataGovernanceDemoData(prisma, org.id, createdUsers);

  console.log(
    `Bank demo seed completed: ${DEMO_ASSETS.length} assets, ${DEMO_VENDORS.length} vendors, ` +
      `${DEMO_RISKS.length} risks, ${DEMO_CONTROLS.length} controls, ${DEMO_POLICIES.length} policies, ` +
      `${DEMO_INCIDENTS.length} incidents, 30 evidence items (CLEAN=${evCleanCount}, PENDING=${evPendingCount}), ` +
      `${DEMO_TASKS.length} compliance tasks, ${DEMO_DPDP_OBLIGATIONS.length} DPDP Rules 2025 obligations, ` +
      `${DEMO_DATA_ELEMENTS.length} data inventory elements.`,
  );
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
