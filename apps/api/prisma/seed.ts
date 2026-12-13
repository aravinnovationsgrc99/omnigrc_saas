import { PrismaClient } from '@prisma/client';
import {
  Role,
  PodRegion,
  PodStatus,
  FrameworkCode,
  AssetType,
  AssetCriticality,
  AssetEnvironment,
  RiskStatus,
  MappingStatus,
  ModelTier,
  TaskStatus,
  ObligationCadence,
  EntitlementStatus,
  ProductAccessStatus,
  AuditPlanStatus,
  AuditScheduleStatus,
  AuditAssessmentStatus,
  AuditCheckResult,
  FindingStatus,
  CapaStatus,
  CapaApplicability,
  AuditFindingLifecycleAction,
  VulnerabilitySeverity,
  IncidentSeverity,
  IncidentStatus,
  EvidenceType,
  EvidenceStatus,
  EvidenceScanStatus,
  PolicyStatus,
  PolicyExceptionStatus,
  generateDevSignedLicenseArtifact,
} from '@omnigrc/shared';
import * as bcrypt from 'bcrypt';
import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';

const prisma = new PrismaClient();

async function main() {
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_DEMO_SEED !== 'true') {
    console.error('REFUSED: demo seed.ts cannot run when NODE_ENV=production unless ALLOW_DEMO_SEED=true.');
    process.exit(1);
  }
  console.log('Seeding OMNiGRC database...');

  // Create demo Organization
  const org = await prisma.organization.upsert({
    where: { id: '00000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Meridian Health Pvt. Ltd.',
      primaryRegion: 'India',
    },
  });

  // Create demo users and organization memberships for Meridian Health
  const demoPassword =
    process.env.DEMO_PASSWORD ||
    (process.env.NODE_ENV === 'development' ? 'Admin@123456' : '');
  if (!demoPassword) {
    console.error(
      'ERROR: DEMO_PASSWORD environment variable is required unless NODE_ENV=development.',
    );
    process.exit(1);
  }
  const passwordHash = await bcrypt.hash(demoPassword, 10);
  const demoUsers = [
    {
      id: '00000000-0000-0000-0000-000000000002',
      name: 'Priya Nair',
      email: 'admin@meridian.com',
      role: Role.ADMIN,
      status: ProductAccessStatus.ACTIVE,
    },
    {
      id: '00000000-0000-0000-0000-000000000003',
      name: 'Rahul Sharma',
      email: 'compliance@meridian.com',
      role: Role.ANALYST,
      status: ProductAccessStatus.ACTIVE,
    },
    {
      id: '00000000-0000-0000-0000-000000000004',
      name: 'Ananya Rao',
      email: 'secops@meridian.com',
      role: Role.ANALYST,
      status: ProductAccessStatus.ACTIVE,
    },
    {
      id: '00000000-0000-0000-0000-000000000005',
      name: 'Vikram Patel',
      email: 'devops@meridian.com',
      role: Role.ANALYST,
      status: ProductAccessStatus.ACTIVE,
    },
    {
      id: '00000000-0000-0000-0000-000000000006',
      name: 'Rajesh Gupta',
      email: 'rajesh.gupta@meridian.com',
      role: Role.ANALYST,
      status: ProductAccessStatus.REVOKED,
    },
  ];

  let adminUser: any = null;
  for (const u of demoUsers) {
    const createdUser = await prisma.user.upsert({
      where: { email: u.email },
      update: {
        name: u.name,
        role: u.role,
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

    if (u.role === Role.ADMIN && !adminUser) {
      adminUser = createdUser;
    }

    await prisma.organizationMembership.upsert({
      where: {
        organizationId_userId: {
          organizationId: org.id,
          userId: createdUser.id,
        },
      },
      update: {
        role: u.role,
        status: u.status,
        revokedAt: u.status === ProductAccessStatus.REVOKED ? new Date() : null,
      },
      create: {
        organizationId: org.id,
        userId: createdUser.id,
        role: u.role,
        status: u.status,
        revokedAt: u.status === ProductAccessStatus.REVOKED ? new Date() : null,
      },
    });
  }

  // Seed 4 RegionalPods (India = ACTIVE, others = INACTIVE)
  const pods = [
    { region: PodRegion.INDIA, status: PodStatus.ACTIVE },
    { region: PodRegion.UK, status: PodStatus.INACTIVE },
    { region: PodRegion.EU, status: PodStatus.INACTIVE },
    { region: PodRegion.AUSTRALIA, status: PodStatus.INACTIVE },
  ];

  for (const pod of pods) {
    await prisma.regionalPod.upsert({
      where: {
        organizationId_region: {
          organizationId: org.id,
          region: pod.region,
        },
      },
      update: { status: pod.status },
      create: {
        organizationId: org.id,
        region: pod.region,
        status: pod.status,
      },
    });
  }

  // Seed Frameworks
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

  const frameworkMap = new Map<string, string>();

  for (const fw of frameworksData) {
    const createdFw = await prisma.framework.upsert({
      where: { code: fw.code },
      update: { name: fw.name },
      create: {
        code: fw.code,
        name: fw.name,
      },
    });
    frameworkMap.set(fw.code, createdFw.id);
  }

  // Seed 15-20 Verified Clauses per Framework
  const clausesData: Partial<Record<FrameworkCode, Array<{ code: string; title: string }>>> = {
    [FrameworkCode.ISO27001]: [
      { code: 'A.5.1', title: 'Policies for information security' },
      { code: 'A.5.15', title: 'Access control' },
      { code: 'A.5.19', title: 'Information security in supplier relationships' },
      { code: 'A.5.23', title: 'Information security for use of cloud services' },
      { code: 'A.5.24', title: 'Information security incident management planning and preparation' },
      { code: 'A.5.30', title: 'ICT readiness for business continuity' },
      { code: 'A.7.2', title: 'Personnel screening' },
      { code: 'A.7.4', title: 'Physical security monitoring' },
      { code: 'A.8.1', title: 'User endpoint devices' },
      { code: 'A.8.7', title: 'Protection against malware' },
      { code: 'A.8.8', title: 'Management of technical vulnerabilities' },
      { code: 'A.8.9', title: 'Configuration management' },
      { code: 'A.8.12', title: 'Data leakage prevention' },
      { code: 'A.8.16', title: 'Monitoring activities' },
      { code: 'A.8.20', title: 'Network security' },
      { code: 'A.8.24', title: 'Use of cryptography' },
      { code: 'A.8.28', title: 'Secure coding' },
      { code: 'A.8.31', title: 'Separation of development, test and production environments' },
    ],
    [FrameworkCode.ISO42001]: [
      { code: 'Clause 5.1', title: 'Leadership and commitment for AI management' },
      { code: 'Clause 6.1', title: 'Actions to address risks and opportunities for AI systems' },
      { code: 'Clause 6.2', title: 'AI objectives and planning to achieve them' },
      { code: 'Clause 7.2', title: 'Competence of personnel operating AI systems' },
      { code: 'Clause 8.2', title: 'AI risk assessment' },
      { code: 'Clause 8.4', title: 'AI system lifecycle management' },
      { code: 'Annex A.2', title: 'AI policy and organizational alignment' },
      { code: 'Annex A.3', title: 'Internal organization and AI governance' },
      { code: 'Annex A.4', title: 'Resources for AI systems' },
      { code: 'Annex A.5', title: 'Assessing impacts of AI systems' },
      { code: 'Annex A.6', title: 'AI system lifecycle controls' },
      { code: 'Annex A.7', title: 'Data for AI systems' },
      { code: 'Annex A.8', title: 'Information for interested parties of AI systems' },
      { code: 'Annex A.9', title: 'Use of AI systems' },
      { code: 'Annex A.10', title: 'Third-party and supplier relationships for AI systems' },
    ],
    [FrameworkCode.SOC2]: [
      { code: 'CC1.1', title: 'COSO Principle 1 - Commitment to Integrity and Ethical Values' },
      { code: 'CC2.1', title: 'COSO Principle 6 - Internal and External Communication' },
      { code: 'CC3.1', title: 'COSO Principle 7 - Risk Identification and Assessment' },
      { code: 'CC5.1', title: 'COSO Principle 12 - Control Activity Deployment' },
      { code: 'CC6.1', title: 'Logical Access Controls and User Authentication' },
      { code: 'CC6.2', title: 'User Registration and Authorization Management' },
      { code: 'CC6.3', title: 'Access Revocation and Role Modification' },
      { code: 'CC6.6', title: 'Boundary Protection and Network Security' },
      { code: 'CC6.7', title: 'Transmission Encryption and Data Security' },
      { code: 'CC6.8', title: 'Unauthorized and Malicious Code Prevention' },
      { code: 'CC7.1', title: 'Infrastructure Vulnerability Management and Monitoring' },
      { code: 'CC7.2', title: 'Security Incident Detection and Response' },
      { code: 'CC8.1', title: 'Change Management and Code Deployment' },
      { code: 'CC9.2', title: 'Risk Mitigation and Vendor Risk Management' },
    ],
    [FrameworkCode.GDPR]: [
      { code: 'Art. 5', title: 'Principles relating to processing of personal data' },
      { code: 'Art. 6', title: 'Lawfulness of processing' },
      { code: 'Art. 12', title: 'Transparent information and communication for data subjects' },
      { code: 'Art. 15', title: 'Right of access by the data subject' },
      { code: 'Art. 17', title: 'Right to erasure (right to be forgotten)' },
      { code: 'Art. 24', title: 'Responsibility of the controller' },
      { code: 'Art. 25', title: 'Data protection by design and by default' },
      { code: 'Art. 28', title: 'Data processor obligations and contracts' },
      { code: 'Art. 30', title: 'Records of processing activities (ROPA)' },
      { code: 'Art. 32', title: 'Security of processing and technical measures' },
      { code: 'Art. 33', title: 'Notification of a personal data breach to supervisory authority' },
      { code: 'Art. 35', title: 'Data protection impact assessment (DPIA)' },
      { code: 'Art. 37', title: 'Designation of Data Protection Officer (DPO)' },
      { code: 'Art. 44', title: 'General principle for international data transfers' },
    ],
    [FrameworkCode.DPDP]: [
      { code: 'Sec. 4', title: 'Grounds for processing digital personal data' },
      { code: 'Sec. 5', title: 'Notice requirements before data processing' },
      { code: 'Sec. 6', title: 'Consent requirements and withdrawal mechanism' },
      { code: 'Sec. 7', title: 'Certain legitimate uses of personal data' },
      { code: 'Sec. 8', title: 'Obligations of Data Fiduciary (security safeguards & breach notification)' },
      { code: 'Sec. 9', title: 'Processing of personal data of children' },
      { code: 'Sec. 10', title: 'Additional obligations of Significant Data Fiduciary' },
      { code: 'Sec. 11', title: 'Right to access information about personal data' },
      { code: 'Sec. 12', title: 'Right to correction and erasure of personal data' },
      { code: 'Sec. 16', title: 'Processing of personal data outside India (cross-border transfers)' },
    ],
    [FrameworkCode.HIPAA]: [
      { code: '§ 164.308(a)(1)', title: 'Security Management Process (Risk Analysis & Risk Management)' },
      { code: '§ 164.308(a)(3)', title: 'Workforce Security (Authorization & Clearance)' },
      { code: '§ 164.308(a)(4)', title: 'Information Access Management' },
      { code: '§ 164.308(a)(5)', title: 'Security Awareness and Training' },
      { code: '§ 164.308(a)(6)', title: 'Security Incident Procedures' },
      { code: '§ 164.308(a)(7)', title: 'Contingency Plan and Disaster Recovery' },
      { code: '§ 164.308(a)(8)', title: 'Evaluation and Periodic Assessment' },
      { code: '§ 164.310(a)(1)', title: 'Facility Access Controls' },
      { code: '§ 164.310(d)(1)', title: 'Device and Media Controls' },
      { code: '§ 164.312(a)(1)', title: 'Access Control (Unique User ID & Encryption)' },
      { code: '§ 164.312(b)', title: 'Audit Controls and Logging' },
      { code: '§ 164.312(c)(1)', title: 'Integrity Controls for ePHI' },
      { code: '§ 164.312(e)(1)', title: 'Transmission Security (In-Transit Encryption)' },
      { code: '§ 164.502', title: 'Uses and Disclosures of Protected Health Information (PHI)' },
    ],
  };

  const clauseMap = new Map<string, string>(); // key: `${frameworkCode}_${code}` -> clauseId

  for (const [fwCode, clauses] of Object.entries(clausesData)) {
    const fwId = frameworkMap.get(fwCode);
    if (!fwId || !clauses) continue;

    for (const c of clauses) {
      const existingClause = await prisma.frameworkClause.findFirst({
        where: { frameworkId: fwId, code: c.code },
      });

      if (existingClause) {
        clauseMap.set(`${fwCode}_${c.code}`, existingClause.id);
      } else {
        const created = await prisma.frameworkClause.create({
          data: {
            frameworkId: fwId,
            code: c.code,
            title: c.title,
          },
        });
        clauseMap.set(`${fwCode}_${c.code}`, created.id);
      }
    }
  }

  // Ensure FrameworkVersion baseline records carry cited official sourceUrls and unverified initial state
  const versionSeeds: Array<{
    code: FrameworkCode;
    version: string;
    name: string;
    publisher: string;
    effectiveDate: Date;
    sourceUrl: string;
  }> = [
    { code: FrameworkCode.ISO27001, version: '2022', name: 'ISO/IEC 27001:2022', publisher: 'ISO/IEC', effectiveDate: new Date('2022-10-25'), sourceUrl: 'https://www.iso.org/standard/27001' },
    { code: FrameworkCode.ISO42001, version: '2023', name: 'ISO/IEC 42001:2023', publisher: 'ISO/IEC', effectiveDate: new Date('2023-12-18'), sourceUrl: 'https://www.iso.org/standard/81230.html' },
    { code: FrameworkCode.SOC2, version: '2017', name: 'SOC 2 Trust Services Criteria (2017)', publisher: 'AICPA', effectiveDate: new Date('2017-12-15'), sourceUrl: 'https://www.aicpa-cima.com/resources/landing/system-and-organization-controls-soc-suite-of-services' },
    { code: FrameworkCode.GDPR, version: '2016', name: 'EU General Data Protection Regulation (2016/679)', publisher: 'EU Parliament', effectiveDate: new Date('2018-05-25'), sourceUrl: 'https://eur-lex.europa.eu/eli/reg/2016/679/oj' },
    { code: FrameworkCode.DPDP, version: '2023', name: 'Digital Personal Data Protection Act 2023', publisher: 'Government of India', effectiveDate: new Date('2023-08-11'), sourceUrl: 'https://www.meity.gov.in/data-protection-framework' },
    { code: FrameworkCode.HIPAA, version: '1996', name: 'Health Insurance Portability and Accountability Act', publisher: 'US HHS', effectiveDate: new Date('1996-08-21'), sourceUrl: 'https://www.hhs.gov/hipaa/for-professionals/security/index.html' },
  ];

  for (const vs of versionSeeds) {
    const fwId = frameworkMap.get(vs.code);
    if (!fwId) continue;
    await prisma.frameworkVersion.upsert({
      where: { frameworkId_version: { frameworkId: fwId, version: vs.version } },
      update: {
        sourceUrl: vs.sourceUrl,
      },
      create: {
        frameworkId: fwId,
        version: vs.version,
        name: vs.name,
        publisher: vs.publisher,
        effectiveDate: vs.effectiveDate,
        sourceUrl: vs.sourceUrl,
        verifiedById: null,
        verifiedAt: null,
      },
    });
  }

  // Seed Active Framework Entitlements for Meridian Health
  // Meridian Health is licensed for ISO 27001, SOC 2, GDPR, DPDP, ISO 42001, NIST 800-53, and NIST AI RMF (not HIPAA)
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

    const existingEntitlement = await prisma.organizationFrameworkEntitlement.findFirst({
      where: {
        organizationId: org.id,
        frameworkId: fwId,
        versionId: null,
      },
      select: { id: true, status: true },
    });

    if (existingEntitlement) {
      await prisma.organizationFrameworkEntitlement.update({
        where: { id: existingEntitlement.id },
        data: {
          status: EntitlementStatus.ACTIVE,
          source: 'ARAV_CONTROL_PLANE',
        },
        select: { id: true },
      });
    } else {
      await prisma.organizationFrameworkEntitlement.create({
        data: {
          organizationId: org.id,
          frameworkId: fwId,
          versionId: null,
          status: EntitlementStatus.ACTIVE,
          source: 'ARAV_CONTROL_PLANE',
        },
        select: { id: true },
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
  ];

  const demoLicenseArtifact = generateDevSignedLicenseArtifact({
    licenseId: 'demo-license-meridian-001',
    licenseFormatVersion: '2.0',
    organizationId: org.id,
    deploymentId: process.env.DEPLOYMENT_ID || 'deploy-dev-100',
    entitlements: [
      ...entitledFrameworkCodes.map((code) => ({ code, name: code, enabled: true })),
      ...demoServiceCapabilities.map((cap) => ({
        code: `service:${cap}`,
        name: cap,
        enabled: true,
      })),
    ],
  });

  await prisma.systemLicenseState.upsert({
    where: { organizationId: org.id },
    update: {
      deploymentId: demoLicenseArtifact.payload.deploymentId,
      signedArtifactJson: demoLicenseArtifact as any,
      verifiedAt: new Date(),
    },
    create: {
      organizationId: org.id,
      deploymentId: demoLicenseArtifact.payload.deploymentId,
      signedArtifactJson: demoLicenseArtifact as any,
      verifiedAt: new Date(),
    },
  });

  // Seed 7 Realistic Demo Assets
  const demoAssets = [
    {
      id: 'a0000000-0000-0000-0000-000000000001',
      name: 'AWS Production Cloud Infrastructure',
      type: AssetType.SOFTWARE,
      description: 'Primary cloud hosting environment for patient portal and API services.',
      owner: 'Vikram Patel',
      criticality: AssetCriticality.HIGH,
      vendorName: 'Amazon Web Services',
      dataResidencyRegion: 'India (ap-south-1)',
      environment: AssetEnvironment.PRODUCTION,
      isManaged: true,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000002',
      name: 'Patient Health Records DB (PostgreSQL)',
      type: AssetType.DATA_STORE,
      description: 'Encrypted relational database containing electronic health records (EHR).',
      owner: 'Priya Nair',
      criticality: AssetCriticality.HIGH,
      vendorName: 'Amazon RDS',
      dataResidencyRegion: 'India (Mumbai)',
      environment: AssetEnvironment.PRODUCTION,
      isManaged: true,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000003',
      name: 'Razorpay Payment Gateway Integration',
      type: AssetType.VENDOR,
      description: 'Third-party payment processor for online patient consultations.',
      owner: 'Finance & Operations',
      criticality: AssetCriticality.HIGH,
      vendorName: 'Razorpay Software Pvt Ltd',
      dataResidencyRegion: 'India',
      environment: AssetEnvironment.PRODUCTION,
      isManaged: true,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000004',
      name: 'Corporate Laptops & MacBooks',
      type: AssetType.HARDWARE,
      description: 'Employee workstations managed via MDM with disk encryption enabled.',
      owner: 'Rahul Sharma',
      criticality: AssetCriticality.MEDIUM,
      vendorName: 'Apple / Dell',
      dataResidencyRegion: 'On-Premise / Remote',
      environment: AssetEnvironment.PRODUCTION,
      isManaged: false,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000005',
      name: 'HubSpot Sales & Marketing CRM',
      type: AssetType.VENDOR,
      description: 'Customer relationship management platform for patient outreach.',
      owner: 'Ananya Rao',
      criticality: AssetCriticality.MEDIUM,
      vendorName: 'HubSpot Inc.',
      dataResidencyRegion: 'United States',
      environment: AssetEnvironment.STAGING,
      isManaged: true,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000006',
      name: 'Staging Kubernetes Microservices Cluster',
      type: AssetType.SOFTWARE,
      description: 'Pre-production testing cluster for new microservices and integration verification.',
      owner: 'Internal IT',
      criticality: AssetCriticality.LOW,
      vendorName: 'Amazon EKS',
      dataResidencyRegion: 'India (ap-south-1)',
      environment: AssetEnvironment.STAGING,
      isManaged: true,
    },
    {
      id: 'a0000000-0000-0000-0000-000000000007',
      name: 'Local Developer Sandbox & Emulators',
      type: AssetType.HARDWARE,
      description: 'Development environment sandbox machines used for offline API mocking.',
      owner: 'Physical Security Team',
      criticality: AssetCriticality.LOW,
      vendorName: 'Custom Build',
      dataResidencyRegion: 'India (Bangalore)',
      environment: AssetEnvironment.DEVELOPMENT,
      isManaged: false,
    },
  ];

  for (const asset of demoAssets) {
    await prisma.asset.upsert({
      where: { id: asset.id },
      update: {
        name: asset.name,
        type: asset.type,
        description: asset.description,
        owner: asset.owner,
        criticality: asset.criticality,
        vendorName: asset.vendorName,
        dataResidencyRegion: asset.dataResidencyRegion,
        environment: asset.environment,
        isManaged: asset.isManaged,
      },
      create: {
        id: asset.id,
        organizationId: org.id,
        name: asset.name,
        type: asset.type,
        description: asset.description,
        owner: asset.owner,
        criticality: asset.criticality,
        vendorName: asset.vendorName,
        dataResidencyRegion: asset.dataResidencyRegion,
        environment: asset.environment,
        isManaged: asset.isManaged,
        createdById: adminUser.id,
      },
    });
  }

  // Date helper
  const now = new Date();
  const days = (d: number) => new Date(now.getTime() + d * 24 * 60 * 60 * 1000);

  // Seed 12 Realistic Demo Risks across likelihood x impact grid (1-5) and statuses
  const demoRisks = [
    {
      id: 'r0000000-0000-0000-0000-000000000001',
      title: 'Unencrypted Patient Health Data in Transit',
      description: 'Legacy internal API endpoints communicating over unencrypted HTTP.',
      category: 'Information Security',
      frameworkCode: FrameworkCode.HIPAA,
      referenceIdentifier: '§ 164.312(e)(1)',
      likelihood: 4,
      impact: 5,
      status: RiskStatus.OPEN,
      owner: adminUser.name,
      assetId: 'a0000000-0000-0000-0000-000000000002',
      treatmentPlan: 'Enforce mandatory TLS 1.3 across all internal and public services by Q3.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000002',
      title: 'AWS S3 Bucket Public Access Misconfiguration',
      description: 'Risk of diagnostic images being stored in publicly accessible cloud buckets.',
      category: 'Operational',
      frameworkCode: FrameworkCode.ISO27001,
      referenceIdentifier: 'A.5.23',
      likelihood: 3,
      impact: 5,
      status: RiskStatus.IN_TREATMENT,
      owner: 'Vikram Patel',
      assetId: 'a0000000-0000-0000-0000-000000000001',
      treatmentPlan: 'Enable AWS S3 Block Public Access globally and deploy automated guardrails.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000003',
      title: 'Payment Gateway Integration Outage',
      description: 'Downtime in payment gateway processing during peak consultation hours.',
      category: 'Operational',
      frameworkCode: FrameworkCode.SOC2,
      referenceIdentifier: 'CC7.2',
      likelihood: 3,
      impact: 4,
      status: RiskStatus.OPEN,
      owner: adminUser.name,
      assetId: 'a0000000-0000-0000-0000-000000000003',
      treatmentPlan: 'Implement secondary backup gateway failover (BillDesk / PayU).',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000004',
      title: 'Unpatched OS Vulnerabilities on Workstations',
      description: 'Outdated operating system patches on employee laptops exposing endpoints to malware.',
      category: 'Information Security',
      frameworkCode: FrameworkCode.ISO27001,
      referenceIdentifier: 'A.8.8',
      likelihood: 4,
      impact: 3,
      status: RiskStatus.IN_TREATMENT,
      owner: 'Rahul Sharma',
      assetId: 'a0000000-0000-0000-0000-000000000004',
      treatmentPlan: 'Configure automated patch management via MDM with 7-day enforcement window.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000005',
      title: 'Insufficient Data Audit Retention for DPDP Compliance',
      description: 'Audit logs retained for only 90 days instead of mandatory 1-year compliance window.',
      category: 'Compliance',
      frameworkCode: FrameworkCode.DPDP,
      referenceIdentifier: 'Sec. 8',
      likelihood: 2,
      impact: 4,
      status: RiskStatus.ACCEPTED,
      owner: adminUser.name,
      treatmentPlan: 'Formal risk acceptance signed off by CISO pending cloud log archive deployment.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000006',
      title: 'Stale User Access Permissions in Marketing CRM',
      description: 'Former sales employees retaining active CRM login credentials.',
      category: 'Information Security',
      frameworkCode: FrameworkCode.ISO27001,
      referenceIdentifier: 'A.5.15',
      likelihood: 3,
      impact: 3,
      status: RiskStatus.IN_TREATMENT,
      owner: 'Rahul Sharma',
      assetId: 'a0000000-0000-0000-0000-000000000005',
      treatmentPlan: 'Enforce automated Okta SAML de-provisioning sync.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000007',
      title: 'Missing Multi-Factor Authentication on Slack Workspace',
      description: 'Sub-contractors accessing team communication channels without mandatory 2FA.',
      category: 'Information Security',
      frameworkCode: FrameworkCode.SOC2,
      referenceIdentifier: 'CC6.1',
      likelihood: 2,
      impact: 3,
      status: RiskStatus.OPEN,
      owner: 'Rahul Sharma',
      assetId: 'a0000000-0000-0000-0000-000000000006',
      treatmentPlan: 'Enforce mandatory 2FA on Slack Workspace via Okta SAML enterprise integration.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000008',
      title: 'Physical Tampering of HQ Camera Storage Recorder',
      description: 'Unrestricted physical access to server rack housing CCTV video recorder.',
      category: 'Operational',
      frameworkCode: FrameworkCode.HIPAA,
      referenceIdentifier: '§ 164.310(a)(1)',
      likelihood: 1,
      impact: 3,
      status: RiskStatus.CLOSED,
      owner: 'Rahul Sharma',
      assetId: 'a0000000-0000-0000-0000-000000000007',
      treatmentPlan: 'Installed biometric access lock on HQ server room. Risk resolved.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000009',
      title: 'Phishing & Executive Impersonation Campaign',
      description: 'Targeted spear-phishing attempts soliciting wire transfers.',
      category: 'Reputational',
      frameworkCode: FrameworkCode.ISO27001,
      referenceIdentifier: 'A.7.2',
      likelihood: 4,
      impact: 4,
      status: RiskStatus.OPEN,
      owner: adminUser.name,
      treatmentPlan: 'Deploy email security filtering and conduct quarterly simulated phishing tests.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000010',
      title: 'Ransomware Infection via Email Attachment',
      description: 'Malicious attachment execution locking local hospital file shares.',
      category: 'Operational',
      frameworkCode: FrameworkCode.HIPAA,
      referenceIdentifier: '§ 164.308(a)(6)',
      likelihood: 3,
      impact: 5,
      status: RiskStatus.IN_TREATMENT,
      owner: 'Ananya Rao',
      treatmentPlan: 'Deploy CrowdStrike EDR agents across all enterprise endpoints.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000011',
      title: 'API Rate Limiting Absence on Public Auth Endpoints',
      description: 'Lack of IP throttling on authentication endpoints leading to brute-force risks.',
      category: 'Information Security',
      frameworkCode: FrameworkCode.SOC2,
      referenceIdentifier: 'CC6.7',
      likelihood: 2,
      impact: 2,
      status: RiskStatus.IN_TREATMENT,
      owner: 'Vikram Patel',
      assetId: 'a0000000-0000-0000-0000-000000000001',
      treatmentPlan: 'Deploying NestJS ThrottlerGuard on all public API routes.',
    },
    {
      id: 'r0000000-0000-0000-0000-000000000012',
      title: 'Staging Environment Transient Secret Variable Propagation Delay',
      description: 'Critical clinical billing integration vendor attestation renewal expiring in 30 days.',
      category: 'Third Party',
      frameworkCode: FrameworkCode.ISO27001,
      referenceIdentifier: 'A.5.19',
      likelihood: 1,
      impact: 2,
      status: RiskStatus.OPEN,
      owner: adminUser.name,
      treatmentPlan: 'Configured automated secret invalidation cache webhook in CI/CD pipeline.',
    },
  ];

  for (const risk of demoRisks) {
    const score = risk.likelihood * risk.impact;
    const targetFwId = risk.frameworkCode ? frameworkMap.get(risk.frameworkCode) : null;
    await prisma.risk.upsert({
      where: { id: risk.id },
      update: {
        title: risk.title,
        description: risk.description,
        likelihood: risk.likelihood,
        impact: risk.impact,
        score,
        status: risk.status,
        owner: risk.owner,
        assetId: risk.assetId || null,
        treatmentPlan: risk.treatmentPlan,
        category: risk.category || null,
        frameworkId: targetFwId || null,
      },
      create: {
        id: risk.id,
        organizationId: org.id,
        title: risk.title,
        description: risk.description,
        likelihood: risk.likelihood,
        impact: risk.impact,
        score,
        status: risk.status,
        owner: risk.owner,
        assetId: risk.assetId || null,
        treatmentPlan: risk.treatmentPlan,
        category: risk.category || null,
        frameworkId: targetFwId || null,
        createdById: adminUser.id,
      },
    });
  }

  // Seed 4 Realistic Demo Security Incidents for Meridian Health
  const demoIncidents = [
    {
      id: 'inc-00000000-0000-0000-0000-000000000001',
      title: 'Phishing Campaign Targeting Clinical Portal Administrative Credentials',
      description: 'Suspicious spear-phishing emails observed with spoofed HR domain attempting credential harvesting against clinical staff.',
      category: 'PHISHING',
      priority: 'HIGH',
      severity: IncidentSeverity.HIGH,
      status: 'OPEN' as any,
      owner: adminUser.name,
      businessUnit: 'SecOps',
      affectedAssetId: 'a0000000-0000-0000-0000-000000000001',
      detectedAt: days(-1),
      dueDate: days(4),
    },
    {
      id: 'inc-00000000-0000-0000-0000-000000000002',
      title: 'Transient TLS Protocol Cipher Mismatch on Public Ingress Gateway',
      description: 'WAF logs triggered automated alert for legacy TLS 1.0 handshake probes originating from external scanner.',
      category: 'VULNERABILITY',
      priority: 'MEDIUM',
      severity: IncidentSeverity.MEDIUM,
      status: 'IN_PROGRESS' as any,
      owner: 'Vikram Patel',
      businessUnit: 'DevOps / SRE',
      affectedAssetId: 'a0000000-0000-0000-0000-000000000001',
      detectedAt: days(-2),
      dueDate: days(6),
      investigationDetails: 'External network probes blocked by CloudFront WAF. Verifying cipher suites on ALB.',
    },
    {
      id: 'inc-00000000-0000-0000-0000-000000000003',
      title: 'Unauthenticated API Token Spike on Telehealth Staging Cluster',
      description: 'Automated rate-limiter throttled rapid repeated 401 responses on staging patient telemetry integration test suite.',
      category: 'SYSTEM_OUTAGE',
      priority: 'LOW',
      severity: IncidentSeverity.LOW,
      status: 'CONTAINED' as any,
      owner: 'Rahul Sharma',
      businessUnit: 'Engineering',
      affectedAssetId: 'a0000000-0000-0000-0000-000000000006',
      detectedAt: days(-4),
      containedAt: days(-4),
      dueDate: days(7),
      rootCause: 'Automated integration test runner had expired API test secret in Github Actions runner.',
      investigationDetails: 'Test runner IP restricted to VPN CIDR. Token rotated.',
    },
    {
      id: 'inc-00000000-0000-0000-0000-000000000004',
      title: 'Physical Access Badge Reader Timeout at Diagnostic Imaging Center',
      description: 'Diagnostic MRI server room magnetic lock registered door-held-open sensor alarm during routine maintenance.',
      category: 'POLICY_VIOLATION',
      priority: 'MEDIUM',
      severity: IncidentSeverity.MEDIUM,
      status: 'RESOLVED' as any,
      owner: adminUser.name,
      businessUnit: 'Facilities & Security',
      affectedAssetId: 'a0000000-0000-0000-0000-000000000007',
      detectedAt: days(-7),
      containedAt: days(-7),
      resolvedAt: days(-7),
      dueDate: days(1),
      rootCause: 'HVAC technician held door propped with doorstop while transporting replacement compressor unit.',
      investigationDetails: 'CCTV footage audited. No unauthorized personnel entered. Technician rebriefed on physical security protocol.',
    },
  ];

  for (const inc of demoIncidents) {
    await prisma.incident.upsert({
      where: { id: inc.id },
      update: {
        title: inc.title,
        description: inc.description,
        category: inc.category,
        priority: inc.priority,
        severity: inc.severity,
        status: inc.status,
        owner: inc.owner,
        businessUnit: inc.businessUnit,
        affectedAssetId: inc.affectedAssetId,
        detectedAt: inc.detectedAt,
        containedAt: inc.containedAt || null,
        resolvedAt: inc.resolvedAt || null,
        dueDate: inc.dueDate,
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
        status: inc.status,
        owner: inc.owner,
        businessUnit: inc.businessUnit,
        affectedAssetId: inc.affectedAssetId,
        detectedAt: inc.detectedAt,
        containedAt: inc.containedAt || null,
        resolvedAt: inc.resolvedAt || null,
        dueDate: inc.dueDate,
        rootCause: inc.rootCause || null,
        investigationDetails: inc.investigationDetails || null,
        createdById: adminUser.id,
      },
    });
  }

  // Seed 9 Demo Controls with a realistic spread of APPROVED, SUGGESTED, and OVERRIDDEN mappings
  const demoControls = [
    {
      id: 'c0000000-0000-0000-0000-000000000001',
      name: 'Mandatory TLS 1.3 Data Encryption In-Transit',
      description: 'Enforce cryptographic TLS 1.3 protocol across all API endpoints, microservices, and web portals carrying sensitive data.',
      category: 'Data Protection & Cryptography',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.24', status: MappingStatus.APPROVED, score: 0.94, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC6.7', status: MappingStatus.APPROVED, score: 0.96, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.GDPR, clauseCode: 'Art. 32', status: MappingStatus.APPROVED, score: 0.91, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.DPDP, clauseCode: 'Sec. 8', status: MappingStatus.APPROVED, score: 0.89, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.HIPAA, clauseCode: '§ 164.312(e)(1)', status: MappingStatus.APPROVED, score: 0.95, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000002',
      name: 'Role-Based Access Control & Quarterly Permission Reviews',
      description: 'Implement strict least-privilege RBAC policies and conduct quarterly access reviews across enterprise applications.',
      category: 'Identity & Access Management',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.15', status: MappingStatus.APPROVED, score: 0.92, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.1', status: MappingStatus.APPROVED, score: 0.90, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.7.2', status: MappingStatus.APPROVED, score: 0.88, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC6.1', status: MappingStatus.APPROVED, score: 0.95, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.HIPAA, clauseCode: '§ 164.312(a)(1)', status: MappingStatus.APPROVED, score: 0.93, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.GDPR, clauseCode: 'Art. 25', status: MappingStatus.SUGGESTED, score: 0.78, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000003',
      name: 'Automated Database Backup & Disaster Recovery Replication',
      description: 'Execute automated daily encrypted snapshot backups of relational databases with multi-region replication for RTO/RPO SLA compliance.',
      category: 'Infrastructure & Resilience',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.30', status: MappingStatus.APPROVED, score: 0.88, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.23', status: MappingStatus.APPROVED, score: 0.90, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.9', status: MappingStatus.APPROVED, score: 0.87, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC7.2', status: MappingStatus.SUGGESTED, score: 0.82, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.HIPAA, clauseCode: '§ 164.308(a)(7)', status: MappingStatus.APPROVED, score: 0.94, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000004',
      name: 'AI Model Risk & Impact Assessment (DPIA / AIMS)',
      description: 'Perform systematic risk assessments and data protection impact assessments before deploying artificial intelligence algorithms into production.',
      category: 'AI Governance & Privacy',
      mappings: [
        { fwCode: FrameworkCode.ISO42001, clauseCode: 'Clause 8.2', status: MappingStatus.APPROVED, score: 0.97, tier: ModelTier.TIER_2 },
        { fwCode: FrameworkCode.GDPR, clauseCode: 'Art. 35', status: MappingStatus.APPROVED, score: 0.92, tier: ModelTier.TIER_2 },
        { fwCode: FrameworkCode.ISO42001, clauseCode: 'Annex A.5', status: MappingStatus.SUGGESTED, score: 0.86, tier: ModelTier.TIER_2 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000005',
      name: 'Centralized Security Event Auditing & SIEM Monitoring',
      description: 'Aggregate application, system, and network authentication audit logs into a SIEM dashboard for threat detection.',
      category: 'Logging & Monitoring',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.16', status: MappingStatus.APPROVED, score: 0.91, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.7.4', status: MappingStatus.APPROVED, score: 0.89, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.12', status: MappingStatus.APPROVED, score: 0.90, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC7.1', status: MappingStatus.APPROVED, score: 0.93, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.HIPAA, clauseCode: '§ 164.312(b)', status: MappingStatus.OVERRIDDEN, score: null, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000006',
      name: 'Third-Party Vendor Due Diligence & Contractual Audits',
      description: 'Screen all third-party software and cloud suppliers against security frameworks prior to procurement.',
      category: 'Vendor Management',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.19', status: MappingStatus.APPROVED, score: 0.90, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC9.2', status: MappingStatus.APPROVED, score: 0.89, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.GDPR, clauseCode: 'Art. 28', status: MappingStatus.SUGGESTED, score: 0.77, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000007',
      name: 'Data Breach Response & 72-Hour Authority Notification',
      description: 'Establish operational incident response playbooks for notifying supervisory authorities within mandated timeframes following a confirmed personal data breach.',
      category: 'Incident Response & Governance',
      mappings: [
        { fwCode: FrameworkCode.GDPR, clauseCode: 'Art. 33', status: MappingStatus.APPROVED, score: 0.96, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.DPDP, clauseCode: 'Sec. 8', status: MappingStatus.APPROVED, score: 0.94, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.5.24', status: MappingStatus.SUGGESTED, score: 0.84, tier: ModelTier.TIER_1 },
      ],
    },
    {
      id: 'c0000000-0000-0000-0000-000000000008',
      name: 'Endpoint Workstation Full Disk Encryption & MDM',
      description: 'Deploy hardware disk encryption (BitLocker / FileVault) across corporate laptops managed via centralized MDM policy.',
      category: 'Endpoint Security',
      mappings: [
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.1', status: MappingStatus.APPROVED, score: 0.93, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.7', status: MappingStatus.APPROVED, score: 0.91, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.ISO27001, clauseCode: 'A.8.8', status: MappingStatus.APPROVED, score: 0.90, tier: ModelTier.TIER_1 },
        { fwCode: FrameworkCode.SOC2, clauseCode: 'CC6.8', status: MappingStatus.SUGGESTED, score: 0.81, tier: ModelTier.TIER_1 },
      ],
    },
  ];

  for (const ctrl of demoControls) {
    const createdCtrl = await prisma.control.upsert({
      where: { id: ctrl.id },
      update: {
        name: ctrl.name,
        description: ctrl.description,
        category: ctrl.category,
      },
      create: {
        id: ctrl.id,
        organizationId: org.id,
        name: ctrl.name,
        description: ctrl.description,
        category: ctrl.category,
        createdById: adminUser.id,
      },
    });

    for (const m of ctrl.mappings) {
      const clauseId = clauseMap.get(`${m.fwCode}_${m.clauseCode}`);
      if (!clauseId) continue;

      await prisma.controlFrameworkMapping.upsert({
        where: {
          controlId_frameworkClauseId: {
            controlId: createdCtrl.id,
            frameworkClauseId: clauseId,
          },
        },
        update: {
          status: m.status,
          confidenceScore: m.score,
          modelTier: m.tier,
          reviewedById: m.status !== MappingStatus.SUGGESTED ? adminUser.id : null,
          reviewedAt: m.status !== MappingStatus.SUGGESTED ? new Date() : null,
        },
        create: {
          controlId: createdCtrl.id,
          frameworkClauseId: clauseId,
          status: m.status,
          confidenceScore: m.score,
          modelTier: m.tier,
          reviewedById: m.status !== MappingStatus.SUGGESTED ? adminUser.id : null,
          reviewedAt: m.status !== MappingStatus.SUGGESTED ? new Date() : null,
        },
        select: { id: true },
      });
    }
  }

  // Seed 11 Demo Compliance Tasks across all 4 status columns and 30/60/90 day buckets
  const demoTasks = [
    {
      id: 't0000000-0000-0000-0000-000000000001',
      title: 'Enforce TLS 1.3 Minimum Cryptographic Version on Cloud Gateway',
      description: 'Disable legacy TLS 1.0/1.1 protocols and mandate TLS 1.3 across all AWS ALB listeners.',
      status: TaskStatus.COMPLETE,
      owner: 'Vikram Patel',
      dueDate: days(-10), // Completed in past
      controlId: 'c0000000-0000-0000-0000-000000000001',
      cadence: ObligationCadence.QUARTERLY,
      obligationReference: 'ISO-A.8.24',
    },
    {
      id: 't0000000-0000-0000-0000-000000000002',
      title: 'Conduct Q2 Quarterly RBAC User Access Permission Audit',
      description: 'Review active Okta directory permissions and revoke non-essential administrative access.',
      status: TaskStatus.IN_PROGRESS,
      owner: 'Ananya Rao',
      dueDate: days(-3), // OVERDUE (3 days ago)
      controlId: 'c0000000-0000-0000-0000-000000000002',
      cadence: ObligationCadence.QUARTERLY,
      obligationReference: 'SOC2-CC6.3',
    },
    {
      id: 't0000000-0000-0000-0000-000000000003',
      title: 'Verify Encrypted Database Snapshot Failover to Secondary Region',
      description: 'Execute periodic disaster recovery drill validating RDS snapshot restoration in ap-southeast-1.',
      status: TaskStatus.NOT_STARTED,
      owner: 'Vikram Patel',
      dueDate: days(-1), // OVERDUE (1 day ago)
      controlId: 'c0000000-0000-0000-0000-000000000003',
      cadence: ObligationCadence.MONTHLY,
      obligationReference: 'HIPAA-164.308(a)(7)',
    },
    {
      id: 't0000000-0000-0000-0000-000000000004',
      title: 'Perform AI Model Data Protection Impact Assessment (DPIA)',
      description: 'Document diagnostic AI algorithm training data sources and privacy impact report.',
      status: TaskStatus.UNDER_REVIEW,
      owner: 'Rahul Sharma',
      dueDate: days(4), // Due in 4 days (<= 30D)
      controlId: 'c0000000-0000-0000-0000-000000000004',
      cadence: ObligationCadence.ANNUAL,
      obligationReference: 'ISO-42001-A.5',
    },
    {
      id: 't0000000-0000-0000-0000-000000000005',
      title: 'Deploy SIEM Log Ingestion Forwarders to All Kubernetes Nodes',
      description: 'Install Fluentd log collection daemons across production EKS clusters.',
      status: TaskStatus.IN_PROGRESS,
      owner: 'Ananya Rao',
      dueDate: days(14), // Due in 14 days (<= 30D)
      controlId: 'c0000000-0000-0000-0000-000000000005',
      cadence: ObligationCadence.MONTHLY,
      obligationReference: 'ISO-A.8.16',
    },
    {
      id: 't0000000-0000-0000-0000-000000000006',
      title: 'Execute Vendor SOC 2 Audit Report Review for Razorpay & HubSpot',
      description: 'Collect annual SOC 2 Type II compliance attestations from critical cloud vendors.',
      status: TaskStatus.NOT_STARTED,
      owner: 'Rahul Sharma',
      dueDate: days(22), // Due in 22 days (<= 30D)
      controlId: 'c0000000-0000-0000-0000-000000000006',
      cadence: ObligationCadence.ANNUAL,
      obligationReference: 'SOC2-CC9.2',
    },
    {
      id: 't0000000-0000-0000-0000-000000000007',
      title: 'Review 72-Hour Data Breach Incident Notification Playbook',
      description: 'Validate reporting procedures with external legal counsel for DPDP and GDPR breach requirements.',
      status: TaskStatus.UNDER_REVIEW,
      owner: 'Rahul Sharma',
      dueDate: days(45), // Due in 45 days (30D - 60D)
      controlId: 'c0000000-0000-0000-0000-000000000007',
      cadence: ObligationCadence.ANNUAL,
      obligationReference: 'GDPR-Art33',
    },
    {
      id: 't0000000-0000-0000-0000-000000000008',
      title: 'Mandate MDM BitLocker Encryption Enforcement on Corporate Workstations',
      description: 'Configure automated remote wipe and full-disk encryption policies for corporate laptops.',
      status: TaskStatus.IN_PROGRESS,
      owner: 'Vikram Patel',
      dueDate: days(58), // Due in 58 days (30D - 60D)
      controlId: 'c0000000-0000-0000-0000-000000000008',
      cadence: ObligationCadence.MONTHLY,
      obligationReference: 'HIPAA-164.312(a)(1)',
    },
    {
      id: 't0000000-0000-0000-0000-000000000009',
      title: 'Annual ISO 27001 Internal Audit Preparation & Evidence Gathering',
      description: 'Gather audit evidence files and control documentation for stage 2 recertification audit.',
      status: TaskStatus.NOT_STARTED,
      owner: 'Priya Nair',
      dueDate: days(72), // Due in 72 days (60D - 90D)
      cadence: ObligationCadence.ANNUAL,
      obligationReference: 'ISO-27001-Stage2',
    },
    {
      id: 't0000000-0000-0000-0000-000000000010',
      title: 'Conduct Employee Phishing Awareness Simulation Training',
      description: 'Launch quarterly simulated spear-phishing campaigns to test employee reporting capabilities.',
      status: TaskStatus.COMPLETE,
      owner: 'Ananya Rao',
      dueDate: days(-15),
      cadence: ObligationCadence.QUARTERLY,
      obligationReference: 'SOC2-CC2.1',
    },
    {
      id: 't0000000-0000-0000-0000-000000000011',
      title: 'Establish DPDP Data Protection Officer (DPO) Public Notice',
      description: 'Publish DPO contact information on patient health portal per DPDP Section 10 obligations.',
      status: TaskStatus.NOT_STARTED,
      owner: 'Rahul Sharma',
      dueDate: days(88), // Due in 88 days (60D - 90D)
      cadence: ObligationCadence.ANNUAL,
      obligationReference: 'DPDP-Sec10',
    },
  ];

  for (const t of demoTasks) {
    await prisma.complianceTask.upsert({
      where: { id: t.id },
      update: {
        title: t.title,
        description: t.description,
        status: t.status,
        owner: t.owner,
        dueDate: t.dueDate,
        controlId: t.controlId || null,
        cadence: t.cadence,
        obligationReference: t.obligationReference,
      },
      create: {
        id: t.id,
        organizationId: org.id,
        title: t.title,
        description: t.description,
        status: t.status,
        owner: t.owner,
        dueDate: t.dueDate,
        controlId: t.controlId || null,
        cadence: t.cadence,
        obligationReference: t.obligationReference,
        createdById: adminUser.id,
      },
    });
  }

  // --- Seed Phase 3 Demo Audit Scenario (ISO 27001 / SOC 2 Security Audit) ---
  console.log('Seeding Phase 3 Demo Audit Lifecycle Scenario...');
  const demoPlanId = 'p0000000-0000-0000-0000-000000000001';
  const demoScheduleId = 's0000000-0000-0000-0000-000000000001';
  const demoAssessmentId = 'a0000000-0000-0000-0000-000000000001';
  const demoCheck1Id = 'k0000000-0000-0000-0000-000000000001';
  const demoCheck2Id = 'k0000000-0000-0000-0000-000000000002';
  const demoFindingId = 'f0000000-0000-0000-0000-000000000001';
  const demoCapaId = 'c0000000-0000-0000-0000-000000000001';
  const demoEvidence1Id = 'e0000000-0000-0000-0000-000000000001';
  const demoEvidence2Id = 'e0000000-0000-0000-0000-000000000002';

  const isoFrameworkId = frameworkMap.get(FrameworkCode.ISO27001);

  // 1. Audit Plan
  await prisma.auditPlan.upsert({
    where: { id: demoPlanId },
    update: {
      title: 'FY2026 ISO 27001:2022 Stage 2 Information Security Management Audit',
      objective: 'Comprehensive evaluation of technical security controls, data encryption, access governance, and cloud infrastructure compliance.',
      scope: 'Production EKS clusters, Supabase PostgreSQL data stores, Vault KMS, and developer CI/CD pipelines.',
      frameworkCode: 'ISO27001',
      frameworkId: isoFrameworkId || null,
      status: AuditPlanStatus.IN_PROGRESS,
      ownerId: adminUser.id,
      version: 1,
      plannedStartDate: days(-30),
      plannedEndDate: days(30),
    },
    create: {
      id: demoPlanId,
      organizationId: org.id,
      title: 'FY2026 ISO 27001:2022 Stage 2 Information Security Management Audit',
      objective: 'Comprehensive evaluation of technical security controls, data encryption, access governance, and cloud infrastructure compliance.',
      scope: 'Production EKS clusters, Supabase PostgreSQL data stores, Vault KMS, and developer CI/CD pipelines.',
      frameworkCode: 'ISO27001',
      frameworkId: isoFrameworkId || null,
      status: AuditPlanStatus.IN_PROGRESS,
      ownerId: adminUser.id,
      createdById: adminUser.id,
      version: 1,
      plannedStartDate: days(-30),
      plannedEndDate: days(30),
    },
  });

  // 2. Audit Schedule
  await prisma.auditSchedule.upsert({
    where: { id: demoScheduleId },
    update: {
      scheduledStartDate: days(-14),
      scheduledEndDate: days(14),
      leadAuditorId: '00000000-0000-0000-0000-000000000003',
      status: AuditScheduleStatus.IN_PROGRESS,
    },
    create: {
      id: demoScheduleId,
      organizationId: org.id,
      auditPlanId: demoPlanId,
      scheduledStartDate: days(-14),
      scheduledEndDate: days(14),
      leadAuditorId: '00000000-0000-0000-0000-000000000003',
      status: AuditScheduleStatus.IN_PROGRESS,
    },
  });

  // 3. Audit Assessment
  await prisma.auditAssessment.upsert({
    where: { id: demoAssessmentId },
    update: {
      status: AuditAssessmentStatus.IN_PROGRESS,
      score: 87.5,
      summary: 'Evaluation of ISO 27001 Annex A cryptographic and network controls. 1 finding identified and in verification.',
      auditorId: '00000000-0000-0000-0000-000000000003',
    },
    create: {
      id: demoAssessmentId,
      organizationId: org.id,
      auditPlanId: demoPlanId,
      scheduleId: demoScheduleId,
      auditorId: '00000000-0000-0000-0000-000000000003',
      status: AuditAssessmentStatus.IN_PROGRESS,
      score: 87.5,
      summary: 'Evaluation of ISO 27001 Annex A cryptographic and network controls. 1 finding identified and in verification.',
      startedAt: days(-10),
      createdById: '00000000-0000-0000-0000-000000000003',
    },
  });

  // 4. Checklist Items
  await prisma.auditCheckItem.upsert({
    where: { id: demoCheck1Id },
    update: {
      controlId: 'c0000000-0000-0000-0000-000000000002',
      result: AuditCheckResult.COMPLIANT,
      notes: 'Okta Adaptive MFA and role-based least privilege strictly enforced across all production environments.',
    },
    create: {
      id: demoCheck1Id,
      organizationId: org.id,
      assessmentId: demoAssessmentId,
      controlId: 'c0000000-0000-0000-0000-000000000002',
      title: 'A.5.15 - User Access Control & Mandatory Multi-Factor Authentication',
      description: 'Verify that privileged administrative accounts require hardware-backed or push MFA with biometric verification.',
      result: AuditCheckResult.COMPLIANT,
      notes: 'Okta Adaptive MFA and role-based least privilege strictly enforced across all production environments.',
      createdById: '00000000-0000-0000-0000-000000000003',
    },
  });

  await prisma.auditCheckItem.upsert({
    where: { id: demoCheck2Id },
    update: {
      controlId: 'c0000000-0000-0000-0000-000000000001',
      result: AuditCheckResult.NON_COMPLIANT,
      notes: 'Staging and legacy replica pools accepted TLS 1.1 handshake negotiations.',
    },
    create: {
      id: demoCheck2Id,
      organizationId: org.id,
      assessmentId: demoAssessmentId,
      controlId: 'c0000000-0000-0000-0000-000000000001',
      title: 'A.8.24 - Use of Cryptography & Strict Transport Layer Security (TLS 1.3)',
      description: 'Ensure all data in transit across internal service meshes and external database gateways mandates TLS 1.3 cipher suites.',
      result: AuditCheckResult.NON_COMPLIANT,
      notes: 'Staging and legacy replica pools accepted TLS 1.1 handshake negotiations.',
      createdById: '00000000-0000-0000-0000-000000000003',
    },
  });

  // 5. Audit Finding (READY_FOR_VERIFICATION)
  await prisma.auditFinding.upsert({
    where: { id: demoFindingId },
    update: {
      title: 'Database Cluster Ingress Lacks Mandatory TLS 1.3 Cipher Negotiation',
      description: 'During penetration inspection, database connection pooler endpoints permitted legacy TLS 1.1 handshakes on port 5432, violating ISO 27001 A.8.24 and SOC 2 CC6.6 requirements.',
      severity: VulnerabilitySeverity.HIGH,
      status: FindingStatus.READY_FOR_VERIFICATION,
      ownerId: '00000000-0000-0000-0000-000000000005',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Mandatory corrective action required to harden all database connection gateways.',
      version: 2,
    },
    create: {
      id: demoFindingId,
      organizationId: org.id,
      assessmentId: demoAssessmentId,
      checkItemId: demoCheck2Id,
      title: 'Database Cluster Ingress Lacks Mandatory TLS 1.3 Cipher Negotiation',
      description: 'During penetration inspection, database connection pooler endpoints permitted legacy TLS 1.1 handshakes on port 5432, violating ISO 27001 A.8.24 and SOC 2 CC6.6 requirements.',
      severity: VulnerabilitySeverity.HIGH,
      status: FindingStatus.READY_FOR_VERIFICATION,
      ownerId: '00000000-0000-0000-0000-000000000005',
      createdById: '00000000-0000-0000-0000-000000000003',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Mandatory corrective action required to harden all database connection gateways.',
      version: 2,
    },
  });

  // Additional Realistic Demo Findings across all Severity bands for Dashboard Visual Reporting
  const additionalDemoFindings = [
    {
      id: 'f0000000-0000-0000-0000-000000000002',
      title: 'Unauthenticated Administrative Exposure on Production Monitoring Port',
      description: 'Prometheus metrics exporter endpoint exposed without authentication on public subnet.',
      severity: VulnerabilitySeverity.CRITICAL,
      status: FindingStatus.OPEN,
      ownerId: '00000000-0000-0000-0000-000000000005',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Urgent firewall rule update required to restrict ingress to private VPC peering.',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000003',
      title: 'Missing Automated Key Rotation for Primary KMS Customer Master Keys',
      description: 'Customer managed encryption keys in AWS KMS lack automatic annual rotation flag.',
      severity: VulnerabilitySeverity.HIGH,
      status: FindingStatus.IN_REMEDIATION,
      ownerId: '00000000-0000-0000-0000-000000000005',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Enable kms:EnableKeyRotation on Terraform KMS module.',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000004',
      title: 'Audit Log Ingestion Pipeline Buffer Overflows during Peak Batches',
      description: 'Logstash buffer drops syslog frames during high-concurrency ingestion periods.',
      severity: VulnerabilitySeverity.MEDIUM,
      status: FindingStatus.OPEN,
      ownerId: '00000000-0000-0000-0000-000000000004',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Increase Kafka consumer buffer allocation.',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000005',
      title: 'Contractor Access Lifecycle De-provisioning Exceeds 24-Hour SLA',
      description: 'Audit sample revealed 3 contractor accounts active 48 hours post-contract expiry.',
      severity: VulnerabilitySeverity.MEDIUM,
      status: FindingStatus.IN_REMEDIATION,
      ownerId: '00000000-0000-0000-0000-000000000003',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Automate HR webhook triggers to HRMS offboarding queue.',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000006',
      title: 'Weak Password Complexity Policy on Legacy Internal Service Accounts',
      description: 'Service accounts in staging Active Directory lack 16-character entropy enforcement.',
      severity: VulnerabilitySeverity.MEDIUM,
      status: FindingStatus.OPEN,
      ownerId: '00000000-0000-0000-0000-000000000005',
      capaApplicability: CapaApplicability.REQUIRED,
      capaRationale: 'Migrate legacy service accounts to Managed Service Identities (MSI).',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000007',
      title: 'Development SSL Certificate Common Name / SAN Subject Inconsistency',
      description: 'Dev wildcard cert subject name references legacy domain namespace.',
      severity: VulnerabilitySeverity.LOW,
      status: FindingStatus.OPEN,
      ownerId: '00000000-0000-0000-0000-000000000005',
      capaApplicability: CapaApplicability.NOT_REQUIRED,
      capaRationale: 'Internal non-production naming hygiene only.',
    },
    {
      id: 'f0000000-0000-0000-0000-000000000008',
      title: 'Verbose Information Disclosure via X-Powered-By HTTP Response Headers',
      description: 'Express framework banner emitted in response headers on public documentation subdomains.',
      severity: VulnerabilitySeverity.LOW,
      status: FindingStatus.OPEN,
      ownerId: '00000000-0000-0000-0000-000000000004',
      capaApplicability: CapaApplicability.NOT_REQUIRED,
      capaRationale: 'Helmet disablePoweredBy configuration enabled.',
    },
  ];

  for (const f of additionalDemoFindings) {
    await prisma.auditFinding.upsert({
      where: { id: f.id },
      update: {
        title: f.title,
        description: f.description,
        severity: f.severity,
        status: f.status,
        ownerId: f.ownerId,
        capaApplicability: f.capaApplicability,
        capaRationale: f.capaRationale,
        version: 1,
      },
      create: {
        id: f.id,
        organizationId: org.id,
        assessmentId: demoAssessmentId,
        checkItemId: demoCheck2Id,
        title: f.title,
        description: f.description,
        severity: f.severity,
        status: f.status,
        ownerId: f.ownerId,
        createdById: '00000000-0000-0000-0000-000000000003',
        capaApplicability: f.capaApplicability,
        capaRationale: f.capaRationale,
        version: 1,
      },
    });
  }

  // 6. Audit CAPA (COMPLETED)
  await prisma.auditCapa.upsert({
    where: { id: demoCapaId },
    update: {
      title: 'Enforce ssl_min_protocol_version = TLSv1.3 and deploy hardened cipher suite in Terraform',
      correctiveAction: 'Updated RDS parameter group to enforce TLSv1.3 exclusively across all environments. Validated with automated testssl.sh pipeline.',
      preventiveAction: 'Configured tfsec and checkov automated static analysis rules in GitHub Actions to block PRs defining SSL protocol versions lower than TLS 1.3.',
      ownerId: '00000000-0000-0000-0000-000000000005',
      status: CapaStatus.COMPLETED,
      completedAt: days(-1),
      version: 2,
    },
    create: {
      id: demoCapaId,
      organizationId: org.id,
      findingId: demoFindingId,
      title: 'Enforce ssl_min_protocol_version = TLSv1.3 and deploy hardened cipher suite in Terraform',
      correctiveAction: 'Updated RDS parameter group to enforce TLSv1.3 exclusively across all environments. Validated with automated testssl.sh pipeline.',
      preventiveAction: 'Configured tfsec and checkov automated static analysis rules in GitHub Actions to block PRs defining SSL protocol versions lower than TLS 1.3.',
      ownerId: '00000000-0000-0000-0000-000000000005',
      status: CapaStatus.COMPLETED,
      completedAt: days(-1),
      version: 2,
    },
  });

  // 7. Relational Verification History
  await prisma.auditFindingVerificationHistory.upsert({
    where: { id: 'h0000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: 'h0000000-0000-0000-0000-000000000001',
      organizationId: org.id,
      findingId: demoFindingId,
      capaId: demoCapaId,
      action: AuditFindingLifecycleAction.STATUS_TRANSITIONED,
      priorStatus: FindingStatus.IN_REMEDIATION,
      newStatus: FindingStatus.READY_FOR_VERIFICATION,
      actorId: '00000000-0000-0000-0000-000000000005',
      reason: 'All corrective actions completed and verified in CI',
      notes: 'CAPA c0000000-0000-0000-0000-000000000001 completed. Automated synchronization advanced parent finding to READY_FOR_VERIFICATION.',
    },
  });

  // 8. Physical Proof File & Canonical Evidence
  const samplePdfBytes = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Title (TLS 1.3 Verification Report) >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
  const samplePdfSha256 = crypto.createHash('sha256').update(samplePdfBytes).digest('hex');
  const storageDir = path.resolve(process.cwd(), 'uploads', 'evidence', org.id);
  if (!fs.existsSync(storageDir)) {
    fs.mkdirSync(storageDir, { recursive: true });
  }
  const cleanStorageKey = `${org.id}/${demoEvidence1Id}-TLS_1_3_Verification_Report.pdf`;
  const cleanPhysicalPath = path.resolve(process.cwd(), 'uploads', 'evidence', cleanStorageKey);
  fs.writeFileSync(cleanPhysicalPath, samplePdfBytes);

  await prisma.evidence.upsert({
    where: { id: demoEvidence1Id },
    update: {
      title: 'TLS 1.3 Gateway Configuration Verification & Penetration Attestation Report',
      fileName: 'TLS_1_3_Verification_Report.pdf',
      fileSize: samplePdfBytes.length,
      checksum: samplePdfSha256,
      status: EvidenceStatus.ACTIVE,
      scanStatus: EvidenceScanStatus.CLEAN,
    },
    create: {
      id: demoEvidence1Id,
      organizationId: org.id,
      title: 'TLS 1.3 Gateway Configuration Verification & Penetration Attestation Report',
      description: 'Formal cryptographic scan results and automated testssl.sh test execution attestation confirming TLS 1.3 enforcement on port 5432.',
      evidenceType: EvidenceType.DOCUMENT,
      fileName: 'TLS_1_3_Verification_Report.pdf',
      fileSize: samplePdfBytes.length,
      mimeType: 'application/pdf',
      storageKey: cleanStorageKey,
      checksum: samplePdfSha256,
      status: EvidenceStatus.ACTIVE,
      scanStatus: EvidenceScanStatus.CLEAN,
      uploadedById: '00000000-0000-0000-0000-000000000005',
    },
  });

  // Associate Evidence with Finding
  await prisma.auditFindingEvidence.upsert({
    where: {
      findingId_evidenceId: {
        findingId: demoFindingId,
        evidenceId: demoEvidence1Id,
      },
    },
    update: {},
    create: {
      organizationId: org.id,
      findingId: demoFindingId,
      evidenceId: demoEvidence1Id,
    },
  });

  // 9. Quarantined Evidence Record (for Security Demonstration)
  const quarantinedStorageKey = `${org.id}/${demoEvidence2Id}-untrusted_vendor_macro.docm`;
  await prisma.evidence.upsert({
    where: { id: demoEvidence2Id },
    update: {
      status: EvidenceStatus.QUARANTINED,
      scanStatus: EvidenceScanStatus.QUARANTINED,
    },
    create: {
      id: demoEvidence2Id,
      organizationId: org.id,
      title: 'Vendor Compliance Questionnaire Attachment with Suspicious VBA Macro',
      description: 'Uploaded file automatically quarantined by malware scanner upon detection of suspicious embedded macro script signature.',
      evidenceType: EvidenceType.DOCUMENT,
      fileName: 'untrusted_vendor_macro.docm',
      fileSize: 18450,
      mimeType: 'application/vnd.ms-word.document.macroEnabled.12',
      storageKey: quarantinedStorageKey,
      checksum: 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855',
      status: EvidenceStatus.QUARANTINED,
      scanStatus: EvidenceScanStatus.QUARANTINED,
      uploadedById: '00000000-0000-0000-0000-000000000005',
    },
  });

  const cleanControlEvidenceLinks = [
    { controlId: 'c0000000-0000-0000-0000-000000000002', evidenceId: 'e2000000-0000-0000-0000-000000000003', title: 'Q4 Okta RBAC Access Review Sign-Off', fileName: 'Q4_Okta_RBAC_Review.pdf' },
    { controlId: 'c0000000-0000-0000-0000-000000000003', evidenceId: 'e2000000-0000-0000-0000-000000000004', title: 'Multi-Region DR Failover Verification Log', fileName: 'DR_Failover_Log.pdf' },
    { controlId: 'c0000000-0000-0000-0000-000000000005', evidenceId: 'e2000000-0000-0000-0000-000000000005', title: 'SIEM Alerting & Log Retention Attestation', fileName: 'SIEM_Retention_Attestation.pdf' },
    { controlId: 'c0000000-0000-0000-0000-000000000007', evidenceId: 'e2000000-0000-0000-0000-000000000006', title: 'Incident Response Tabletop Exercise Summary', fileName: 'IR_Tabletop_Summary.pdf' },
    { controlId: 'c0000000-0000-0000-0000-000000000008', evidenceId: 'e2000000-0000-0000-0000-000000000007', title: 'MDM Full-Disk Encryption Fleet Export', fileName: 'MDM_Encryption_Posture.pdf' },
  ];
  for (const link of cleanControlEvidenceLinks) {
    const key = `${org.id}/${link.evidenceId}-${link.fileName}`;
    fs.writeFileSync(path.resolve(process.cwd(), 'uploads', 'evidence', key), samplePdfBytes);
    await prisma.evidence.upsert({
      where: { id: link.evidenceId },
      update: { title: link.title, status: EvidenceStatus.ACTIVE, scanStatus: EvidenceScanStatus.CLEAN },
      create: {
        id: link.evidenceId,
        organizationId: org.id,
        title: link.title,
        description: `Verified operational evidence artifact for ${link.title}.`,
        evidenceType: EvidenceType.DOCUMENT,
        fileName: link.fileName,
        fileSize: samplePdfBytes.length,
        mimeType: 'application/pdf',
        storageKey: key,
        checksum: samplePdfSha256,
        status: EvidenceStatus.ACTIVE,
        scanStatus: EvidenceScanStatus.CLEAN,
        uploadedById: '00000000-0000-0000-0000-000000000005',
      },
    });
    await prisma.controlEvidence.upsert({
      where: { controlId_evidenceId: { controlId: link.controlId, evidenceId: link.evidenceId } },
      update: {},
      create: { organizationId: org.id, controlId: link.controlId, evidenceId: link.evidenceId },
    });
  }
  await prisma.controlEvidence.upsert({
    where: { controlId_evidenceId: { controlId: 'c0000000-0000-0000-0000-000000000001', evidenceId: demoEvidence1Id } },
    update: {},
    create: { organizationId: org.id, controlId: 'c0000000-0000-0000-0000-000000000001', evidenceId: demoEvidence1Id },
  });
  await prisma.controlEvidence.upsert({
    where: { controlId_evidenceId: { controlId: 'c0000000-0000-0000-0000-000000000006', evidenceId: demoEvidence2Id } },
    update: {},
    create: { organizationId: org.id, controlId: 'c0000000-0000-0000-0000-000000000006', evidenceId: demoEvidence2Id },
  });

  // Ensure organizational departments & projects referenced by seeded policies exist
  const seedDepartments = [
    { id: 'f769a52c-6e80-4960-8f00-9b8ad8935272', name: 'Global Infosec', code: 'SEC' },
    { id: '61a2ffe5-ea78-4796-8f3a-020bc30792cb', name: 'Legal & Privacy', code: 'LGL' },
    { id: 'a59ae98d-3fea-4fe3-8463-1d9378db250f', name: 'DevOps / SRE', code: 'SRE' },
    { id: '1b0cab51-3133-401f-962b-3a18a0182868', name: 'Procurement & Risk', code: 'TPRM' },
    { id: '30b7e55f-002f-4326-bc6c-1e32b0be925c', name: 'HR Operations', code: 'HR' },
  ];
  for (const d of seedDepartments) {
    await prisma.department.upsert({
      where: { id: d.id },
      update: { name: d.name, code: d.code },
      create: { id: d.id, organizationId: org.id, name: d.name, code: d.code },
    });
  }

  const seedProjects = [
    { id: '8c664ac7-56bf-45da-8bd1-cd8a0c5f1406', departmentId: 'f769a52c-6e80-4960-8f00-9b8ad8935272', name: 'Cloud & Security Baseline', code: 'CSB' },
    { id: '637ad495-3a20-449c-8948-f589e1ac1e6d', departmentId: '61a2ffe5-ea78-4796-8f3a-020bc30792cb', name: 'DPDP & AI Privacy Program', code: 'DAP' },
    { id: 'fd913d71-7b81-4368-bbe9-6f8d0a67e95b', departmentId: '1b0cab51-3133-401f-962b-3a18a0182868', name: 'Vendor Risk Modernization', code: 'VRM' },
    { id: '4c122b46-671b-4106-aa87-aa2218a30197', departmentId: '30b7e55f-002f-4326-bc6c-1e32b0be925c', name: 'Workforce Endpoint Standards', code: 'WES' },
  ];
  for (const pr of seedProjects) {
    await prisma.project.upsert({
      where: { id: pr.id },
      update: { name: pr.name, code: pr.code },
      create: {
        id: pr.id,
        organizationId: org.id,
        departmentId: pr.departmentId,
        name: pr.name,
        code: pr.code,
      },
    });
  }

  // 10. Corporate Policies, Versions, Exceptions, Attestations, and Control Mappings
  const nowTime = new Date();
  const policyDaysAgo = (d: number) => new Date(nowTime.getTime() - d * 24 * 60 * 60 * 1000);
  const policyDaysAhead = (d: number) => new Date(nowTime.getTime() + d * 24 * 60 * 60 * 1000);

  const demoSeedPolicies = [
    {
      id: 'p0000000-0000-0000-0000-000000000001',
      code: 'POL-SEC-001',
      title: 'Enterprise Information Security Policy',
      description: 'Foundational security directives establishing administrative, technical, and physical safeguards across corporate cloud environments and clinical data boundaries.',
      category: 'Information Security',
      status: PolicyStatus.PUBLISHED,
      ownerId: adminUser.id,
      businessUnit: 'Global Infosec',
      departmentId: 'f769a52c-6e80-4960-8f00-9b8ad8935272',
      projectId: '8c664ac7-56bf-45da-8bd1-cd8a0c5f1406',
      effectiveDate: policyDaysAgo(180),
      reviewDate: policyDaysAhead(185),
      reviewCadenceDays: 365,
      version: 2,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000001',
          versionNumber: '1.0.0',
          changeLog: 'Initial baseline information security policy release.',
          content: '# Enterprise Information Security Policy v1.0.0\n\n## 1. Purpose\nEstablishes mandatory baseline security measures for all clinical systems.\n\n## 2. Scope\nApplies to all employees, contractors, and computing facilities.',
          createdAt: policyDaysAgo(365),
          isPublished: false,
        },
        {
          id: 'pv000000-0000-0000-0000-000000000002',
          versionNumber: '2.0.0',
          changeLog: 'Annual revision: Added multi-factor authentication mandates, zero-trust network boundaries, and DPDP data localization requirements.',
          content: '# Enterprise Information Security Policy v2.0.0\n\n## 1. Executive Summary\nMeridian Health safeguards protected health information (PHI) and clinical records through defense-in-depth.\n\n## 2. Core Security Mandates\n- All production cloud services must enforce MFA and FIDO2 keys.\n- Cryptographic protocols must meet TLS 1.3 and AES-256-GCM standards.\n- Zero-trust network microsegmentation applies to all microservices.\n\n## 3. Compliance and Audit Oversight\nAnnual third-party SOC 2 Type II and ISO 27001 recertification is mandatory.',
          createdAt: policyDaysAgo(180),
          isPublished: true,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000001',
          rationale: 'Mandatory zero-trust identity and MFA enforcement across all user sessions.',
        },
        {
          controlId: 'c0000000-0000-0000-0000-000000000002',
          rationale: 'Cryptographic data-at-rest and in-transit requirements enforced for patient databases.',
        },
        {
          controlId: 'c0000000-0000-0000-0000-000000000005',
          rationale: 'Centralized SIEM monitoring and audit event logging required for 365 days retention.',
        },
      ],
      attestations: [
        { userId: adminUser.id, ip: '10.0.1.15', daysAgoAttested: 170 },
        { userId: '00000000-0000-0000-0000-000000000003', ip: '10.0.1.18', daysAgoAttested: 165 },
        { userId: '00000000-0000-0000-0000-000000000004', ip: '10.0.2.22', daysAgoAttested: 160 },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000002',
      code: 'POL-IAM-001',
      title: 'Identity & Access Management (IAM) Policy',
      description: 'Governs role-based access control (RBAC), privileged account security, quarterly entitlement certifications, and credential lifecycle.',
      category: 'Access Control',
      status: PolicyStatus.PUBLISHED,
      ownerId: adminUser.id,
      businessUnit: 'Security Operations',
      departmentId: 'f769a52c-6e80-4960-8f00-9b8ad8935272',
      projectId: '8c664ac7-56bf-45da-8bd1-cd8a0c5f1406',
      effectiveDate: policyDaysAgo(395),
      reviewDate: policyDaysAgo(30), // OVERDUE REVIEW (30 days past due)
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000003',
          versionNumber: '1.0.0',
          changeLog: 'Initial IAM and password complexity policy release.',
          content: '# Identity & Access Management (IAM) Policy\n\n## 1. Principles\nAccess is granted strictly based on least privilege and need-to-know.\n\n## 2. Password & Key Requirements\n- Passwords must be at least 14 characters with high entropy.\n- Privileged administrative accounts require hardware MFA tokens.',
          createdAt: policyDaysAgo(395),
          isPublished: true,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000001',
          rationale: 'Directly specifies authentication controls and credential complexity standards.',
        },
      ],
      exception: {
        id: 'pe000000-0000-0000-0000-000000000001',
        title: 'Legacy FTP analyzer system exception for biometric laboratory hardware',
        reason: 'Laboratory analyzer firmware does not support multi-factor authentication. Device is isolated on an air-gapped laboratory VLAN behind a bastioned jump proxy.',
        requestedById: '00000000-0000-0000-0000-000000000004',
        status: PolicyExceptionStatus.PENDING,
        expiresAt: policyDaysAhead(90),
      },
    },
    {
      id: 'p0000000-0000-0000-0000-000000000003',
      code: 'POL-PRIV-001',
      title: 'Data Protection & DPDP Privacy Policy',
      description: 'Directives on collecting, processing, storing, and disposing personal healthcare and employee data pursuant to India DPDP Act and HIPAA standards.',
      category: 'Data Privacy',
      status: PolicyStatus.PUBLISHED,
      ownerId: '00000000-0000-0000-0000-000000000003',
      businessUnit: 'Privacy Office',
      departmentId: '61a2ffe5-ea78-4796-8f3a-020bc30792cb',
      projectId: '637ad495-3a20-449c-8948-f589e1ac1e6d',
      effectiveDate: policyDaysAgo(90),
      reviewDate: policyDaysAhead(275),
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000004',
          versionNumber: '1.0.0',
          changeLog: 'Adopted comprehensive DPDP compliance standards and patient consent frameworks.',
          content: '# Data Protection & DPDP Privacy Policy\n\n## 1. Scope & Applicability\nAll electronic health records (EHR) and personally identifiable information (PII) processed across Meridian facilities.\n\n## 2. Data Principal Rights\nMechanisms for data access, rectification, erasure, and consent withdrawal.',
          createdAt: policyDaysAgo(90),
          isPublished: true,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000002',
          rationale: 'Mandates AES-256 database-level encryption for all stored personal health records.',
        },
        {
          controlId: 'c0000000-0000-0000-0000-000000000007',
          rationale: 'Defines regulatory breach notification protocols under DPDP Section 8.',
        },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000004',
      code: 'POL-IR-001',
      title: 'Cyber Incident Response & Crisis Management Policy',
      description: 'Standardized operational procedures for incident detection, triage, containment, forensic eradication, and post-incident lessons learned.',
      category: 'Incident Response',
      status: PolicyStatus.APPROVED,
      ownerId: '00000000-0000-0000-0000-000000000004',
      businessUnit: 'SecOps',
      departmentId: 'f769a52c-6e80-4960-8f00-9b8ad8935272',
      projectId: '8c664ac7-56bf-45da-8bd1-cd8a0c5f1406',
      effectiveDate: policyDaysAgo(15),
      reviewDate: policyDaysAhead(350),
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000005',
          versionNumber: '1.0.0',
          changeLog: 'Approved by Information Security Committee.',
          content: '# Cyber Incident Response Policy\n\n## 1. Incident Severity Levels\nClassifies Severity 1 (Critical Ransomware/Breach) through Severity 4 (Low anomaly).\n\n## 2. Notification Timelines\nExecutive leadership notified within 1 hour; supervisory authorities within 72 hours.',
          createdAt: policyDaysAgo(15),
          isPublished: false,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000007',
          rationale: 'Prescribes mandatory 72-hour regulatory notification procedures for data breaches.',
        },
        {
          controlId: 'c0000000-0000-0000-0000-000000000003',
          rationale: 'Requires emergency standby recovery protocols and periodic disaster drills.',
        },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000005',
      code: 'POL-BCP-001',
      title: 'Business Continuity & Immutable Backup Framework',
      description: 'Recovery Time Objective (RTO) and Recovery Point Objective (RPO) targets with immutable air-gapped backup schedules for disaster preparedness.',
      category: 'Business Continuity',
      status: PolicyStatus.UNDER_REVIEW,
      ownerId: '00000000-0000-0000-0000-000000000005',
      businessUnit: 'DevOps / SRE',
      departmentId: 'a59ae98d-3fea-4fe3-8463-1d9378db250f',
      projectId: null,
      effectiveDate: null,
      reviewDate: policyDaysAhead(60),
      reviewCadenceDays: 180,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000006',
          versionNumber: '0.9.0',
          changeLog: 'Submitted for legal and compliance review.',
          content: '# Business Continuity & Disaster Recovery Framework\n\n## 1. Target Metrics\n- RTO: 2 hours for tier-1 patient platform services.\n- RPO: 15 minutes via continuous journal streaming.',
          createdAt: policyDaysAgo(10),
          isPublished: false,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000003',
          rationale: 'Enforces immutable WORM backups and automated quarterly failover rehearsals.',
        },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000006',
      code: 'POL-TPRM-001',
      title: 'Third-Party Vendor Risk & Supply Chain Management',
      description: 'Vendor pre-procurement due diligence, ongoing risk tiering, contractual security covenants, and mandatory periodic audit evaluations.',
      category: 'Vendor Management',
      status: PolicyStatus.DRAFT,
      ownerId: adminUser.id,
      businessUnit: 'Procurement & Risk',
      departmentId: '1b0cab51-3133-401f-962b-3a18a0182868',
      projectId: 'fd913d71-7b81-4368-bbe9-6f8d0a67e95b',
      effectiveDate: null,
      reviewDate: null,
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000007',
          versionNumber: '0.1.0',
          changeLog: 'Initial working draft created by Procurement Security team.',
          content: '# Third-Party Vendor Risk Management Policy\n\n## 1. Classification\nCritical SaaS vendors, data center providers, and clinical diagnostic suppliers.',
          createdAt: policyDaysAgo(5),
          isPublished: false,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000006',
          rationale: 'Standardizes screening questionnaires and contractual security clauses.',
        },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000007',
      code: 'POL-AIMS-001',
      title: 'Responsible AI Governance & Machine Learning Safety Policy',
      description: 'Guidelines for evaluating AI/LLM models, clinical diagnostic algorithms, training data integrity, bias mitigation, and ISO 42001 certification compliance.',
      category: 'Compliance',
      status: PolicyStatus.PUBLISHED,
      ownerId: '00000000-0000-0000-0000-000000000003',
      businessUnit: 'AI Safety Office',
      departmentId: '61a2ffe5-ea78-4796-8f3a-020bc30792cb',
      projectId: '637ad495-3a20-449c-8948-f589e1ac1e6d',
      effectiveDate: policyDaysAgo(60),
      reviewDate: policyDaysAhead(305),
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000008',
          versionNumber: '1.0.0',
          changeLog: 'Published following external AI ethics and safety committee audit.',
          content: '# Responsible AI Governance & Safety Policy\n\n## 1. Purpose\nGovern ethical application of machine learning in clinical diagnosis and triage.\n\n## 2. Invariant Rules\nHuman clinician in-the-loop oversight is legally mandatory for all diagnostic recommendations.',
          createdAt: policyDaysAgo(60),
          isPublished: true,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000004',
          rationale: 'Mandatory algorithmic risk and impact assessments (AIMS/DPIA) prior to deployment.',
        },
      ],
    },
    {
      id: 'p0000000-0000-0000-0000-000000000008',
      code: 'POL-LEG-001',
      title: 'Legacy BYOD & Remote Work Access Policy',
      description: 'Superceded telework requirements from 2021 now replaced by Enterprise Zero-Trust Endpoint Protection standard.',
      category: 'Acceptable Use',
      status: PolicyStatus.RETIRED,
      ownerId: adminUser.id,
      businessUnit: 'HR Operations',
      departmentId: '30b7e55f-002f-4326-bc6c-1e32b0be925c',
      projectId: '4c122b46-671b-4106-aa87-aa2218a30197',
      effectiveDate: policyDaysAgo(1000),
      reviewDate: policyDaysAgo(400),
      reviewCadenceDays: 365,
      version: 1,
      versions: [
        {
          id: 'pv000000-0000-0000-0000-000000000009',
          versionNumber: '1.1.0',
          changeLog: 'Archived and marked RETIRED; superseded by POL-SEC-001 and MDM standards.',
          content: '# Legacy BYOD Guidelines (RETIRED)\n\nThis policy is obsolete. Consult current Endpoint MDM configuration guidelines.',
          createdAt: policyDaysAgo(1000),
          isPublished: true,
        },
      ],
      mappings: [
        {
          controlId: 'c0000000-0000-0000-0000-000000000008',
          rationale: 'Historical mapping superseded by mandatory hardware-managed workstation controls.',
        },
      ],
    },
  ];

  for (const p of demoSeedPolicies) {
    const policy = await prisma.policy.upsert({
      where: { id: p.id },
      update: {
        code: p.code,
        title: p.title,
        description: p.description,
        category: p.category,
        status: p.status,
        ownerId: p.ownerId,
        businessUnit: p.businessUnit,
        departmentId: p.departmentId,
        projectId: p.projectId,
        effectiveDate: p.effectiveDate,
        reviewDate: p.reviewDate,
        reviewCadenceDays: p.reviewCadenceDays,
        version: p.version,
      },
      create: {
        id: p.id,
        organizationId: org.id,
        code: p.code,
        title: p.title,
        description: p.description,
        category: p.category,
        status: p.status,
        ownerId: p.ownerId,
        businessUnit: p.businessUnit,
        departmentId: p.departmentId,
        projectId: p.projectId,
        effectiveDate: p.effectiveDate,
        reviewDate: p.reviewDate,
        reviewCadenceDays: p.reviewCadenceDays,
        createdById: adminUser.id,
        version: p.version,
      },
    });

    let publishedVersionId: string | null = null;

    for (const v of p.versions) {
      const pVer = await prisma.policyVersion.upsert({
        where: {
          policyId_versionNumber: {
            policyId: policy.id,
            versionNumber: v.versionNumber,
          },
        },
        update: {
          content: v.content,
          changeLog: v.changeLog,
        },
        create: {
          id: v.id,
          policyId: policy.id,
          versionNumber: v.versionNumber,
          content: v.content,
          changeLog: v.changeLog,
          createdById: p.ownerId,
          createdAt: v.createdAt,
        },
      });

      if (v.isPublished) {
        publishedVersionId = pVer.id;
      }
    }

    if (publishedVersionId) {
      await prisma.policy.update({
        where: { id: policy.id },
        data: { publishedVersionId },
      });
    }

    if (p.mappings) {
      for (const m of p.mappings) {
        await prisma.policyControl.upsert({
          where: {
            policyId_controlId: {
              policyId: policy.id,
              controlId: m.controlId,
            },
          },
          update: {
            rationale: m.rationale,
            status: MappingStatus.APPROVED,
          },
          create: {
            organizationId: org.id,
            policyId: policy.id,
            controlId: m.controlId,
            rationale: m.rationale,
            status: MappingStatus.APPROVED,
            version: 1,
            createdById: adminUser.id,
          },
        });
      }
    }

    if (p.exception) {
      await prisma.policyException.upsert({
        where: { id: p.exception.id },
        update: {
          title: p.exception.title,
          reason: p.exception.reason,
          status: p.exception.status,
          expiresAt: p.exception.expiresAt,
        },
        create: {
          id: p.exception.id,
          organizationId: org.id,
          policyId: policy.id,
          title: p.exception.title,
          reason: p.exception.reason,
          status: p.exception.status,
          requestedById: p.exception.requestedById,
          expiresAt: p.exception.expiresAt,
        },
      });
    }

    if (p.attestations && publishedVersionId) {
      for (const a of p.attestations) {
        await prisma.policyAttestation.upsert({
          where: {
            policyVersionId_userId: {
              policyVersionId: publishedVersionId,
              userId: a.userId,
            },
          },
          update: {},
          create: {
            organizationId: org.id,
            policyVersionId: publishedVersionId,
            userId: a.userId,
            ipAddress: a.ip,
            attestedAt: policyDaysAgo(a.daysAgoAttested),
          },
        });
      }
    }
  }

  console.log('Seeding completed successfully with 7 assets, 11 demo risks, 8 demo controls, 8 corporate policies, and 11 compliance tasks.');
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
