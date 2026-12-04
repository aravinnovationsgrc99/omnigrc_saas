'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { apiRequest } from '@/lib/api-client';
import {
  FrameworkItemDto,
  FrameworkCoverageResultDto,
  FrameworkReferenceCoverageDto,
  CoverageStatus,
  isEffectivelyApproved,
} from '@omnigrc/shared';
import {
  ShieldCheck,
  ShieldAlert,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Search,
  Filter,
  Layers,
  FileText,
  CheckSquare,
  FileArchive,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Lock,
  ClipboardCheck,
} from 'lucide-react';
import { isStaticFallbackAllowed, SampleDataBanner } from '@/lib/demo-fallback';

interface VersionItem {
  id: string;
  version: string;
  name: string;
}

const DEMO_FRAMEWORKS: FrameworkItemDto[] = [
  { id: 'fw-iso-27001', code: 'ISO27001', name: 'ISO/IEC 27001:2022 Information Security Management', clausesCount: 0, isSystem: true, version: '2022', createdAt: new Date().toISOString() },
  { id: 'fw-soc-2', code: 'SOC2', name: 'SOC 2 Type II AICPA Trust Services Criteria', clausesCount: 0, isSystem: true, version: '2017', createdAt: new Date().toISOString() },
  { id: 'fw-dpdp-2023', code: 'DPDP', name: 'Digital Personal Data Protection Act (India DPDP 2023)', clausesCount: 0, isSystem: true, version: '2023', createdAt: new Date().toISOString() },
  { id: 'fw-hipaa', code: 'HIPAA', name: 'Health Insurance Portability and Accountability Act Security Rule', clausesCount: 0, isSystem: true, version: '2013', createdAt: new Date().toISOString() },
];

const DEMO_COVERAGE_DATA: FrameworkCoverageResultDto = {
  framework: {
    id: 'fw-iso-27001',
    code: 'ISO27001',
    name: 'ISO/IEC 27001:2022 Information Security Management',
  },
  version: { id: 'v-2022', version: '2022', name: '2022 Revision' },
  summary: {
    totalReferences: 28,
    covered: 21,
    partial: 5,
    notCovered: 2,
    coveragePercentage: 75,
  },
  references: [
    {
      referenceId: 'ref-a51',
      code: 'A.5.1',
      title: 'Policies for information security',
      type: 'CLAUSE',
      status: 'COVERED',
      normativeText: 'Information security policy and topic-specific policies shall be defined and approved by management.',
      mappedControlsCount: 2,
      mappedControls: [
        { controlId: 'ctrl-pol-01', name: 'CTRL-POL-01: Information Security Policy Maintenance', category: 'Governance', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
        { controlId: 'ctrl-pol-02', name: 'CTRL-POL-02: Annual Executive Policy Review Cadence', category: 'Governance', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 2, cleanActiveCount: 2, evidences: [
          { id: 'ev-1', title: 'Board Approved InfoSec Charter 2026', fileName: 'infosec_policy_signed.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
          { id: 'ev-2', title: 'Annual Policy Attestation Register', fileName: 'attestation_log_q3.xlsx', status: 'APPROVED', scanStatus: 'CLEAN' },
        ]
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-1', title: 'Annual CISO Information Security Policy Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 2, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-a824',
      code: 'A.8.24',
      title: 'Use of cryptography',
      type: 'CONTROL',
      status: 'COVERED',
      normativeText: 'Rules for the effective use of cryptography, including cryptographic key management, shall be defined and implemented.',
      mappedControlsCount: 2,
      mappedControls: [
        { controlId: 'ctrl-enc-01', name: 'CTRL-ENC-01: AES-256 Transport & Storage Encryption', category: 'Data Protection', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 2, cleanActiveCount: 2, evidences: [
          { id: 'ev-3', title: 'TLS 1.3 Strict Cipher Suite Verification Report', fileName: 'tls_cipher_audit.json', status: 'APPROVED', scanStatus: 'CLEAN' },
        ]
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-2', title: 'KMS Key Rotation & Cryptographic Standard', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-a816',
      code: 'A.8.16',
      title: 'Monitoring activities & SIEM ingestion',
      type: 'CONTROL',
      status: 'PARTIAL',
      normativeText: 'Networks, systems and applications shall be monitored for anomalous behavior and appropriate actions taken.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'ctrl-log-01', name: 'CTRL-LOG-01: Centralized Syslog & SIEM Log Aggregation', category: 'Security Operations', mappingStatus: 'APPROVED', latestTestResult: 'PARTIALLY_COMPLIANT', hasUnresolvedFinding: true },
      ],
      evidenceSummary: {
        totalCount: 1, cleanActiveCount: 1, evidences: [
          { id: 'ev-4', title: 'SOC 24/7 Monitoring Dashboard Proof', fileName: 'siem_retention_conf.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ]
      },
      approvalSummary: { hasApproval: true, status: 'PENDING', instances: [{ id: 'app-3', title: 'SIEM Ingestion SLA Approval', status: 'PENDING' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: true, latestTestResult: 'PARTIALLY_COMPLIANT' },
    },
    {
      referenceId: 'ref-a515',
      code: 'A.5.15',
      title: 'Access control & privileged identity',
      type: 'CLAUSE',
      status: 'COVERED',
      normativeText: 'Rules to control physical and logical access to information and other associated assets shall be established.',
      mappedControlsCount: 2,
      mappedControls: [
        { controlId: 'ctrl-iam-01', name: 'CTRL-IAM-01: Role-Based Access Control & Quarterly Recertification', category: 'Identity & Access', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1, cleanActiveCount: 1, evidences: [
          { id: 'ev-5', title: 'Q3 Okta Access Review Sign-off', fileName: 'q3_user_access_recert.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ]
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-4', title: 'Privileged Access Lifecycle Policy', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-a523',
      code: 'A.5.23',
      title: 'Information security for use of cloud services',
      type: 'CLAUSE',
      status: 'NOT_COVERED',
      normativeText: 'Processes for acquisition, use, management and exit from cloud services shall be established.',
      mappedControlsCount: 0,
      mappedControls: [],
      evidenceSummary: { totalCount: 0, cleanActiveCount: 0, evidences: [] },
      approvalSummary: { hasApproval: false, status: null, instances: [] },
      testingSummary: { isTestingAvailable: true, totalTests: 0, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: null },
    },
  ],
};

const DEMO_HIPAA_COVERAGE: FrameworkCoverageResultDto = {
  framework: {
    id: 'fw-hipaa',
    code: 'HIPAA',
    name: 'Health Insurance Portability and Accountability Act Security Rule',
  },
  version: { id: 'v-2013', version: '2013', name: 'HIPAA Final Omnibus Standard' },
  summary: {
    totalReferences: 14,
    covered: 12,
    partial: 2,
    notCovered: 0,
    coveragePercentage: 86,
  },
  references: [
    {
      referenceId: 'ref-h-164-312-a1',
      code: '§ 164.312(a)(1)',
      title: 'Access Control Requirements (Unique User ID & Auto Logoff)',
      type: 'SPECIFICATION',
      status: 'COVERED',
      normativeText: 'Implement technical policies and procedures for electronic information systems that maintain electronic protected health information (ePHI) to allow access only to those persons or software programs that have been granted access rights.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000002', name: 'Role-Based Access Control & Quarterly Permission Reviews', category: 'Identity & Access Management', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-h1', title: 'Q1 Clinical Staff User Access Audit', fileName: 'clinical_rbac_q1.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-h1', title: 'Access Control Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-h-164-312-e1',
      code: '§ 164.312(e)(1)',
      title: 'Transmission Security & In-Transit Cryptography',
      type: 'SPECIFICATION',
      status: 'COVERED',
      normativeText: 'Implement technical security measures to guard against unauthorized access to electronic protected health information that is being transmitted over an electronic communications network.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000001', name: 'Mandatory TLS 1.3 Data Encryption In-Transit', category: 'Data Protection & Cryptography', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-h2', title: 'TLS 1.3 Strict Cipher Configuration Audit', fileName: 'tls13_meridian_portal.json', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-h2', title: 'Cryptographic Standard Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-h-164-308-a7',
      code: '§ 164.308(a)(7)',
      title: 'Contingency Plan and Disaster Recovery Procedures',
      type: 'SPECIFICATION',
      status: 'COVERED',
      normativeText: 'Establish (and implement as needed) policies and procedures for responding to an emergency or other occurrence that damages systems that contain electronic protected health information.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000003', name: 'Automated Database Backup & Disaster Recovery Replication', category: 'Infrastructure & Resilience', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-h3', title: 'RDS PostgreSQL Daily Automated Snapshot Log', fileName: 'rds_snapshot_verification.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-h3', title: 'BCDR Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-h-164-312-b',
      code: '§ 164.312(b)',
      title: 'Audit Controls and Log Aggregation',
      type: 'SPECIFICATION',
      status: 'PARTIAL',
      normativeText: 'Implement hardware, software, and/or procedural mechanisms that record and examine activity in information systems that contain or use electronic protected health information.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000004', name: 'Centralized Security Event Auditing & SIEM Monitoring', category: 'Logging & Monitoring', mappingStatus: 'APPROVED', latestTestResult: 'PARTIALLY_COMPLIANT', hasUnresolvedFinding: true },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-h4', title: 'Datadog SIEM 1-Year Retention Verification Proof', fileName: 'siem_retention_proof.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'PENDING', instances: [{ id: 'app-h4', title: 'SIEM Review', status: 'PENDING' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: true, latestTestResult: 'PARTIALLY_COMPLIANT' },
    },
  ],
};

const DEMO_SOC2_COVERAGE: FrameworkCoverageResultDto = {
  framework: {
    id: 'fw-soc-2',
    code: 'SOC2',
    name: 'SOC 2 Type II AICPA Trust Services Criteria',
  },
  version: { id: 'v-2017', version: '2017', name: '2017 Trust Services Criteria' },
  summary: {
    totalReferences: 16,
    covered: 14,
    partial: 2,
    notCovered: 0,
    coveragePercentage: 88,
  },
  references: [
    {
      referenceId: 'ref-s-cc61',
      code: 'CC6.1',
      title: 'Logical Access Security Controls',
      type: 'CRITERIA',
      status: 'COVERED',
      normativeText: 'The entity implements logical access security software, infrastructure, and architectures over protected information assets to protect them from security events to meet the entity’s objectives.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000002', name: 'Role-Based Access Control & Quarterly Permission Reviews', category: 'Identity & Access Management', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-s1', title: 'Okta SAML Least-Privilege Role Configuration', fileName: 'okta_least_privilege.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-s1', title: 'Logical Access Approval', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-s-cc67',
      code: 'CC6.7',
      title: 'Transmission & Data Protection',
      type: 'CRITERIA',
      status: 'COVERED',
      normativeText: 'The entity restricts the transmission, movement, and removal of information to authorized internal and external users and processes.',
      mappedControlsCount: 1,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000001', name: 'Mandatory TLS 1.3 Data Encryption In-Transit', category: 'Data Protection & Cryptography', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-s2', title: 'API Gateway TLS 1.3 Transport Verification', fileName: 'api_tls13_check.json', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-s2', title: 'Transport Security Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
    {
      referenceId: 'ref-s-cc71',
      code: 'CC7.1',
      title: 'Vulnerability Management & Monitoring',
      type: 'CRITERIA',
      status: 'COVERED',
      normativeText: 'To meet its objectives, the entity uses detection and monitoring procedures to identify changes to configurations and newly discovered vulnerabilities.',
      mappedControlsCount: 2,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000004', name: 'Centralized Security Event Auditing & SIEM Monitoring', category: 'Logging & Monitoring', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
        { controlId: 'c0000000-0000-0000-0000-000000000008', name: 'Container & Vulnerability Patching SLA Enforcement', category: 'Vulnerability Management', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 2,
        cleanActiveCount: 2,
        evidences: [
          { id: 'ev-s3', title: 'Trivy Automated Container Scan Report', fileName: 'container_vuln_report.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-s3', title: 'Vulnerability SLA Sign-off', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
  ],
};

const DEMO_DPDP_COVERAGE: FrameworkCoverageResultDto = {
  framework: {
    id: 'fw-dpdp-2023',
    code: 'DPDP',
    name: 'Digital Personal Data Protection Act (India DPDP 2023)',
  },
  version: { id: 'v-2023', version: '2023', name: '2023 Act' },
  summary: {
    totalReferences: 10,
    covered: 8,
    partial: 2,
    notCovered: 0,
    coveragePercentage: 80,
  },
  references: [
    {
      referenceId: 'ref-d-sec8',
      code: 'Sec. 8',
      title: 'Obligations of Data Fiduciary (Security Safeguards & Breach Notification)',
      type: 'SECTION',
      status: 'COVERED',
      normativeText: 'A Data Fiduciary shall protect personal data in its possession or under its control by taking reasonable security safeguards to prevent personal data breach and notify the Data Protection Board of India.',
      mappedControlsCount: 2,
      mappedControls: [
        { controlId: 'c0000000-0000-0000-0000-000000000001', name: 'Mandatory TLS 1.3 Data Encryption In-Transit', category: 'Data Protection & Cryptography', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
        { controlId: 'c0000000-0000-0000-0000-000000000006', name: 'Data Breach Incident Response & Statutory Notification', category: 'Incident Response & Governance', mappingStatus: 'APPROVED', latestTestResult: 'COMPLIANT', hasUnresolvedFinding: false },
      ],
      evidenceSummary: {
        totalCount: 1,
        cleanActiveCount: 1,
        evidences: [
          { id: 'ev-d1', title: 'DPDP Data Fiduciary Breach Escalation SOP', fileName: 'dpdp_incident_escalation.pdf', status: 'APPROVED', scanStatus: 'CLEAN' },
        ],
      },
      approvalSummary: { hasApproval: true, status: 'APPROVED', instances: [{ id: 'app-d1', title: 'Data Protection Officer Approval', status: 'APPROVED' }] },
      testingSummary: { isTestingAvailable: true, totalTests: 1, hasFailures: false, hasUnresolvedFindings: false, latestTestResult: 'COMPLIANT' },
    },
  ],
};

function getDemoCoverage(fwIdOrCode: string): FrameworkCoverageResultDto {
  const clean = (fwIdOrCode || '').toUpperCase();
  if (clean.includes('SOC') || clean.includes('SOC-2')) {
    return DEMO_SOC2_COVERAGE;
  }
  if (clean.includes('HIPAA')) {
    return DEMO_HIPAA_COVERAGE;
  }
  if (clean.includes('DPDP')) {
    return DEMO_DPDP_COVERAGE;
  }
  return DEMO_COVERAGE_DATA;
}

export function FrameworkCoverageView() {
  const [frameworks, setFrameworks] = useState<FrameworkItemDto[]>([]);
  const [selectedFrameworkId, setSelectedFrameworkId] = useState<string>('');
  const [versions, setVersions] = useState<VersionItem[]>([]);
  const [selectedVersionId, setSelectedVersionId] = useState<string>('');

  const [coverageData, setCoverageData] = useState<FrameworkCoverageResultDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingSampleData, setUsingSampleData] = useState(false);

  // Filters
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [typeFilter, setTypeFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [expandedRefId, setExpandedRefId] = useState<string | null>(null);

  // 1. Fetch Entitled Frameworks
  const fetchEntitledFrameworks = async () => {
    setLoading(true);
    setError(null);
    try {
      const list = await apiRequest<FrameworkItemDto[]>('/frameworks');
      if (list && list.length > 0) {
        setFrameworks(list);
        setSelectedFrameworkId(list[0].id);
      } else if (isStaticFallbackAllowed()) {
        setFrameworks(DEMO_FRAMEWORKS);
        setSelectedFrameworkId(DEMO_FRAMEWORKS[0].id);
        setUsingSampleData(true);
      } else {
        setFrameworks([]);
        setSelectedFrameworkId('');
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        setFrameworks(DEMO_FRAMEWORKS);
        setSelectedFrameworkId(DEMO_FRAMEWORKS[0].id);
        setUsingSampleData(true);
      } else {
        setFrameworks([]);
        setSelectedFrameworkId('');
        setUsingSampleData(false);
        setError(err?.message || 'Unable to load frameworks.');
      }
    } finally {
      setLoading(false);
    }
  };

  // 2. Fetch Versions for Selected Framework
  const fetchVersions = useCallback(async (fwId: string) => {
    if (!fwId) return;
    try {
      const vList = await apiRequest<VersionItem[]>(`/frameworks/${fwId}/versions`);
      if (vList && vList.length > 0) {
        setVersions(vList);
        setSelectedVersionId(vList[0].id);
      } else {
        const defaultVer = [{ id: 'v-2022', version: '2022', name: '2022 Revision' }];
        setVersions(defaultVer);
        setSelectedVersionId(defaultVer[0].id);
      }
    } catch {
      const defaultVer = [{ id: 'v-2022', version: '2022', name: '2022 Revision' }];
      setVersions(defaultVer);
      setSelectedVersionId(defaultVer[0].id);
    }
  }, []);

  // 3. Fetch Coverage Data
  const fetchCoverage = useCallback(async (fwId: string, verId?: string) => {
    if (!fwId) return;
    setLoading(true);
    setError(null);
    try {
      let url = `/frameworks/${fwId}/coverage`;
      if (verId) {
        url += `?versionId=${encodeURIComponent(verId)}`;
      }

      const data = await apiRequest<FrameworkCoverageResultDto>(url);
      if (data && data.references && data.references.length > 0) {
        setCoverageData(data);
        setUsingSampleData(false);
      } else if (isStaticFallbackAllowed()) {
        setCoverageData(getDemoCoverage(fwId));
        setUsingSampleData(true);
      } else {
        setCoverageData(data || null);
        setUsingSampleData(false);
      }
    } catch (err: any) {
      if (isStaticFallbackAllowed()) {
        setCoverageData(getDemoCoverage(fwId));
        setUsingSampleData(true);
      } else {
        setCoverageData(null);
        setUsingSampleData(false);
        setError(err?.message || 'Unable to compute framework coverage.');
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEntitledFrameworks();
  }, []);

  useEffect(() => {
    if (selectedFrameworkId) {
      fetchVersions(selectedFrameworkId);
    }
  }, [selectedFrameworkId, fetchVersions]);

  useEffect(() => {
    if (selectedFrameworkId) {
      fetchCoverage(selectedFrameworkId, selectedVersionId || undefined);
    }
  }, [selectedFrameworkId, selectedVersionId, fetchCoverage]);

  // Handle filter changes
  const handleFrameworkChange = (fwId: string) => {
    setSelectedFrameworkId(fwId);
    setSelectedVersionId('');
    setExpandedRefId(null);
  };

  const handleVersionChange = (vId: string) => {
    setSelectedVersionId(vId);
    setExpandedRefId(null);
  };

  // Filter references for local UI display if query not sent to API
  const displayedReferences = (coverageData?.references || []).filter((ref) => {
    if (statusFilter !== 'ALL' && ref.status !== statusFilter) return false;
    const refType = (ref.type || 'CLAUSE').toUpperCase();
    if (typeFilter !== 'ALL' && refType !== typeFilter.toUpperCase()) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const matchesCode = (ref.code || '').toLowerCase().includes(q);
      const matchesTitle = (ref.title || '').toLowerCase().includes(q);
      if (!matchesCode && !matchesTitle) return false;
    }
    return true;
  });

  const referenceTypes = Array.from(
    new Set((coverageData?.references || []).map((r) => (r.type || 'CLAUSE').toUpperCase()).filter(Boolean)),
  );

  return (
    <div className="w-full space-y-6 omni-fade-in">
      {/* Header Controls */}
      <div className="bg-white border border-slate-200 rounded-2xl p-5 shadow-sm space-y-4">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-6 h-6 text-teal-700" />
              <h2 className="text-xl font-bold text-slate-900">Framework Coverage & Gap Analysis</h2>
              {usingSampleData && <SampleDataBanner />}
            </div>
            <p className="text-xs text-slate-600 mt-1">
              Real-time audit coverage measurement linking licensed framework references to controls, evidence, and approvals.
            </p>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={() => fetchCoverage(selectedFrameworkId, selectedVersionId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 transition"
              title="Refresh Coverage Analysis"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} /> Refresh
            </button>
          </div>
        </div>

        {/* Framework & Version Selector Bar */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Entitled Framework
            </label>
            <select
              value={selectedFrameworkId}
              onChange={(e) => handleFrameworkChange(e.target.value)}
              disabled={frameworks.length === 0}
              className="w-full px-3.5 py-2 text-sm font-semibold bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 transition"
            >
              {frameworks.length === 0 ? (
                <option value="">No Licensed Frameworks Available</option>
              ) : (
                frameworks.map((fw) => (
                  <option key={fw.id} value={fw.id}>
                    {fw.code} — {fw.name}
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Framework Version
            </label>
            <select
              value={selectedVersionId}
              onChange={(e) => handleVersionChange(e.target.value)}
              disabled={versions.length === 0}
              className="w-full px-3.5 py-2 text-sm font-semibold bg-white border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 transition"
            >
              {versions.length === 0 ? (
                <option value="">Default Active Version</option>
              ) : (
                versions.map((v) => (
                  <option key={v.id} value={v.id}>
                    Version {v.version} — {v.name}
                  </option>
                ))
              )}
            </select>
          </div>
        </div>
      </div>

      {/* Summary KPI Cards */}
      {coverageData && (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-4">
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-sm space-y-1">
            <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">Total References</span>
            <div className="text-2xl font-black text-slate-900">{coverageData.summary.totalReferences}</div>
            <div className="text-[11px] text-slate-500 font-medium">Standard requirements</div>
          </div>

          <div className="p-4 rounded-2xl bg-emerald-50/60 border border-emerald-200/80 shadow-sm space-y-1">
            <span className="text-xs font-bold text-emerald-800 uppercase tracking-wider flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Covered
            </span>
            <div className="text-2xl font-black text-emerald-950">{coverageData.summary.covered}</div>
            <div className="text-[11px] text-emerald-700 font-medium">Control + Evidence + Approval</div>
          </div>

          <div className="p-4 rounded-2xl bg-amber-50/60 border border-amber-200/80 shadow-sm space-y-1">
            <span className="text-xs font-bold text-amber-800 uppercase tracking-wider flex items-center gap-1">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> Partial
            </span>
            <div className="text-2xl font-black text-amber-950">{coverageData.summary.partial}</div>
            <div className="text-[11px] text-amber-700 font-medium">Incomplete sign-off/proof</div>
          </div>

          <div className="p-4 rounded-2xl bg-rose-50/60 border border-rose-200/80 shadow-sm space-y-1">
            <span className="text-xs font-bold text-rose-800 uppercase tracking-wider flex items-center gap-1">
              <XCircle className="w-3.5 h-3.5 text-rose-600" /> Not Covered
            </span>
            <div className="text-2xl font-black text-rose-950">{coverageData.summary.notCovered}</div>
            <div className="text-[11px] text-rose-700 font-medium">Zero active controls mapped</div>
          </div>

          <div className="p-4 rounded-2xl bg-teal-900 text-white shadow-sm space-y-1 col-span-2 sm:col-span-1">
            <span className="text-xs font-bold text-teal-200 uppercase tracking-wider">Coverage Rate</span>
            <div className="text-2xl font-black text-white">{coverageData.summary.coveragePercentage}%</div>
            <div className="w-full bg-teal-950 rounded-full h-1.5 mt-1 overflow-hidden">
              <div
                className="bg-teal-400 h-1.5 rounded-full transition-all duration-500"
                style={{ width: `${Math.min(100, Math.max(0, coverageData.summary.coveragePercentage))}%` }}
              />
            </div>
          </div>
        </div>
      )}

      {/* Filter and Search Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 shadow-sm flex flex-col md:flex-row md:items-center justify-between gap-4">
        {/* Search */}
        <div className="relative flex-1">
          <Search className="absolute left-3.5 top-2.5 h-4 w-4 text-slate-400" />
          <input
            type="text"
            placeholder="Filter by reference code (e.g. A.5.1) or title..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full pl-10 pr-4 py-2 text-sm bg-white border border-slate-300 rounded-xl text-slate-900 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-600/20 focus:border-teal-600 transition"
          />
        </div>

        {/* Filters */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5">
            <Filter className="w-3.5 h-3.5 text-slate-500" />
            <span className="text-xs font-bold text-slate-600 uppercase">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600"
            >
              <option value="ALL">All Statuses ({coverageData?.references.length || 0})</option>
              <option value="COVERED">Covered Only ({coverageData?.summary.covered || 0})</option>
              <option value="PARTIAL">Partial Only ({coverageData?.summary.partial || 0})</option>
              <option value="NOT_COVERED">Not Covered (Gaps) ({coverageData?.summary.notCovered || 0})</option>
            </select>
          </div>

          {referenceTypes.length > 1 && (
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-bold text-slate-600 uppercase">Type:</span>
              <select
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
                className="px-2.5 py-1.5 text-xs font-semibold bg-white border border-slate-300 rounded-lg text-slate-800 focus:outline-none focus:ring-1 focus:ring-teal-600"
              >
                <option value="ALL">All Types</option>
                {referenceTypes.map((t) => (
                  <option key={t} value={t}>
                    {t}
                  </option>
                ))}
              </select>
            </div>
          )}
        </div>
      </div>

      {/* Main Results Table & Drill Down */}
      {loading ? (
        <div className="py-20 text-center text-slate-500 font-medium bg-white border border-slate-200 rounded-2xl">
          Calculating framework reference coverage...
        </div>
      ) : error ? (
        <div className="p-6 rounded-2xl bg-rose-50 border border-rose-200 text-rose-900 space-y-2">
          <div className="font-bold text-base flex items-center gap-2">
            <ShieldAlert className="w-5 h-5 text-rose-600" /> Access or Entitlement Error
          </div>
          <p className="text-xs text-rose-700 font-medium">{error}</p>
        </div>
      ) : frameworks.length === 0 ? (
        <div className="py-16 text-center rounded-2xl bg-white border border-slate-200 p-8 space-y-3">
          <Lock className="w-10 h-10 text-slate-400 mx-auto" />
          <h3 className="text-base font-bold text-slate-900">No Licensed Framework Entitlements</h3>
          <p className="text-xs text-slate-600 max-w-md mx-auto">
            Your organization does not have an active commercial framework entitlement license for standard coverage analytics.
          </p>
        </div>
      ) : displayedReferences.length === 0 ? (
        <div className="py-12 text-center rounded-2xl bg-white border border-slate-200 p-8 text-slate-500 font-medium text-sm">
          No framework references match the active filters or search criteria.
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-2xl overflow-hidden shadow-sm">
          <div className="divide-y divide-slate-100">
            {displayedReferences.map((ref) => {
              const isExpanded = expandedRefId === ref.referenceId;
              return (
                <div key={ref.referenceId} className="transition hover:bg-slate-50/80">
                  {/* Summary Line Row */}
                  <div
                    onClick={() => setExpandedRefId(isExpanded ? null : ref.referenceId)}
                    className="p-4 cursor-pointer flex flex-col sm:flex-row sm:items-center justify-between gap-4"
                  >
                    <div className="flex items-start sm:items-center gap-3 min-w-0">
                      <span className="font-mono text-xs font-bold text-teal-900 bg-teal-100/80 border border-teal-300 px-2.5 py-1 rounded-md shrink-0">
                        {ref.code}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-slate-900 truncate">{ref.title}</div>
                        <div className="text-[11px] text-slate-500 font-medium flex items-center gap-2 mt-0.5 flex-wrap">
                          <span className="uppercase tracking-wider font-bold text-[10px] text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded">
                            {ref.type}
                          </span>
                          <span>•</span>
                          <span>{ref.mappedControlsCount ?? (ref.mappedControls || []).length} Controls</span>
                          <span>•</span>
                          <span>{ref.evidenceSummary?.cleanActiveCount ?? 0} Clean Evidence</span>
                          {ref.testingSummary && (
                            <>
                              <span>•</span>
                              {ref.testingSummary.hasFailures ? (
                                <span className="text-[10px] font-bold text-rose-700 bg-rose-100 border border-rose-300 px-1.5 py-0.5 rounded">
                                  Test Failures Detected
                                </span>
                              ) : ref.testingSummary.hasUnresolvedFindings ? (
                                <span className="text-[10px] font-bold text-amber-700 bg-amber-100 border border-amber-300 px-1.5 py-0.5 rounded">
                                  Open Deficiencies
                                </span>
                              ) : !ref.testingSummary.isTestingAvailable ? (
                                <span className="text-[10px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                  Audits Unlicensed
                                </span>
                              ) : ref.testingSummary.totalTests > 0 ? (
                                <span className="text-[10px] font-bold text-emerald-700 bg-emerald-100 border border-emerald-300 px-1.5 py-0.5 rounded">
                                  Tested: {ref.testingSummary.latestTestResult === 'COMPLIANT' ? 'Effective' : ref.testingSummary.latestTestResult}
                                </span>
                              ) : (
                                <span className="text-[10px] font-medium text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                  Untested
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-4 shrink-0 justify-between sm:justify-end">
                      {/* Status Badge */}
                      {ref.status === 'COVERED' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-emerald-100 text-emerald-900 border border-emerald-300">
                          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> COVERED
                        </span>
                      ) : ref.status === 'PARTIAL' ? (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-amber-100 text-amber-900 border border-amber-300">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600" /> PARTIAL
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-bold bg-rose-100 text-rose-900 border border-rose-300">
                          <XCircle className="w-3.5 h-3.5 text-rose-600" /> NOT COVERED
                        </span>
                      )}

                      <button className="text-slate-400 hover:text-slate-700 transition p-1">
                        {isExpanded ? <ChevronUp className="w-5 h-5" /> : <ChevronDown className="w-5 h-5" />}
                      </button>
                    </div>
                  </div>

                  {/* Expanded Drill Down Section */}
                  {isExpanded && (
                    <div className="px-5 pb-5 pt-2 bg-slate-50 border-t border-slate-100 space-y-4">
                      {/* Operational Testing Summary */}
                      {ref.testingSummary && (
                        <div className="p-3 bg-white border border-slate-200 rounded-lg text-xs space-y-2">
                          <div className="flex items-center justify-between">
                            <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider flex items-center gap-1.5">
                              <ClipboardCheck className="w-3.5 h-3.5 text-teal-700" /> Operational Testing Summary
                            </h4>
                            <span className="text-[11px] text-slate-500">
                              {ref.testingSummary.totalTests} Tests Recorded Across Controls
                            </span>
                          </div>

                          {!ref.testingSummary.isTestingAvailable ? (
                            <div className="text-[11px] text-slate-500 bg-slate-100 p-2 rounded flex items-center gap-1.5">
                              <Lock className="w-3.5 h-3.5 text-slate-400" />
                              Audit Management capability is disabled or unentitled. Testing evaluation inactive.
                            </div>
                          ) : ref.testingSummary.hasFailures ? (
                            <div className="text-[11px] text-rose-800 bg-rose-50 border border-rose-200 p-2 rounded flex items-center gap-2">
                              <XCircle className="w-4 h-4 text-rose-600 shrink-0" />
                              <div>
                                <strong>Operational Failures Detected:</strong> One or more mapped controls failed audit testing (NON_COMPLIANT), preventing full coverage.
                              </div>
                            </div>
                          ) : ref.testingSummary.hasUnresolvedFindings ? (
                            <div className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 p-2 rounded flex items-center gap-2">
                              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                              <div>
                                <strong>Unresolved Deficiencies:</strong> Mapped controls have open audit findings requiring remediation.
                              </div>
                            </div>
                          ) : ref.testingSummary.totalTests > 0 ? (
                            <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 p-2 rounded flex items-center gap-2">
                              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                              <div>
                                <strong>Operational Effectiveness Confirmed:</strong> Mapped controls have passed operational testing with zero unresolved deficiencies.
                              </div>
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-500 italic">
                              No operational tests have been conducted yet on mapped controls. Baseline compliance relies on evidence and approval sign-off.
                            </div>
                          )}
                        </div>
                      )}

                      {/* Mapped Controls Details */}
                      <div>
                        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                          <CheckSquare className="w-3.5 h-3.5 text-teal-700" /> Mapped Controls ({(ref.mappedControls || []).length})
                        </h4>
                        {(ref.mappedControls || []).length === 0 ? (
                          <p className="text-xs text-slate-500 italic">No active control mapped to this reference.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {(ref.mappedControls || []).map((c) => {
                              const isFailed = c.latestTestResult === 'NON_COMPLIANT';
                              const isPartial = c.latestTestResult === 'PARTIALLY_COMPLIANT';
                              const isCompliant = c.latestTestResult === 'COMPLIANT';
                              const isNotApplicable = c.latestTestResult === 'NOT_APPLICABLE';
                              const isUnevaluated = c.latestTestResult === 'NOT_EVALUATED';

                              return (
                                <div
                                  key={c.controlId}
                                  className={`p-2.5 bg-white border ${isFailed ? 'border-rose-300 bg-rose-50/20' : 'border-slate-200'} rounded-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs`}
                                >
                                  <div className="flex items-center gap-2 flex-wrap">
                                    <span className="font-bold text-slate-900">{c.name}</span>
                                    {c.category && (
                                      <span className="text-[10px] text-slate-500 bg-slate-100 px-1.5 py-0.5 rounded">
                                        {c.category}
                                      </span>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2 flex-wrap">
                                    {/* Mapping Status Badge */}
                                    <span
                                      className={`font-semibold px-2 py-0.5 rounded text-[10px] ${isEffectivelyApproved(c.mappingStatus)
                                        ? 'bg-emerald-100 text-emerald-800 border border-emerald-200'
                                        : c.mappingStatus === 'NEEDS_REVIEW'
                                        ? 'bg-rose-100 text-rose-800 border border-rose-200'
                                        : 'bg-amber-100 text-amber-800 border border-amber-200'
                                        }`}
                                    >
                                      Mapping: {c.mappingStatus}
                                    </span>

                                    {/* Operational Test Result & Effectiveness Badge */}
                                    {isFailed ? (
                                      <span className="font-bold px-2 py-0.5 rounded text-[10px] bg-rose-100 text-rose-800 border border-rose-300">
                                        Test: NON-COMPLIANT
                                      </span>
                                    ) : isPartial ? (
                                      <span className="font-bold px-2 py-0.5 rounded text-[10px] bg-amber-100 text-amber-800 border border-amber-300">
                                        Test: PARTIALLY COMPLIANT
                                      </span>
                                    ) : isCompliant ? (
                                      <span className="font-bold px-2 py-0.5 rounded text-[10px] bg-emerald-100 text-emerald-800 border border-emerald-300">
                                        Test: COMPLIANT
                                      </span>
                                    ) : isNotApplicable ? (
                                      <span className="font-medium px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-600 border border-slate-300">
                                        Test: NOT APPLICABLE
                                      </span>
                                    ) : isUnevaluated ? (
                                      <span className="font-semibold px-2 py-0.5 rounded text-[10px] bg-sky-100 text-sky-800 border border-sky-300">
                                        Test: IN PROGRESS
                                      </span>
                                    ) : (
                                      <span className="font-medium px-2 py-0.5 rounded text-[10px] bg-slate-100 text-slate-500 border border-slate-200">
                                        Untested
                                      </span>
                                    )}

                                    {/* Unresolved Finding Pill */}
                                    {c.hasUnresolvedFinding && (
                                      <span className="font-bold px-2 py-0.5 rounded text-[10px] bg-amber-100 text-amber-800 border border-amber-300 flex items-center gap-1">
                                        <AlertTriangle className="w-3 h-3 text-amber-600" /> Open Findings
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Supporting Evidence Details */}
                      <div>
                        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-2 flex items-center gap-1.5">
                          <FileArchive className="w-3.5 h-3.5 text-teal-700" /> Supporting Evidence Vault Proofs ({ref.evidenceSummary?.totalCount ?? (ref.evidenceSummary?.evidences || []).length})
                        </h4>
                        {(ref.evidenceSummary?.evidences || []).length === 0 ? (
                          <p className="text-xs text-slate-500 italic">No evidence uploaded or attached for mapped controls.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {(ref.evidenceSummary?.evidences || []).map((ev) => (
                              <div
                                key={ev.id}
                                className="p-2.5 bg-white border border-slate-200 rounded-lg flex items-center justify-between text-xs"
                              >
                                <div className="flex items-center gap-2">
                                  <FileText className="w-4 h-4 text-slate-400" />
                                  <span className="font-semibold text-slate-900">{ev.title}</span>
                                  <span className="text-[11px] text-slate-500 font-mono">({ev.fileName})</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-slate-100 text-slate-700">
                                    {ev.status}
                                  </span>
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-bold ${ev.scanStatus === 'CLEAN'
                                      ? 'bg-emerald-100 text-emerald-800'
                                      : 'bg-amber-100 text-amber-800'
                                      }`}
                                  >
                                    Scan: {ev.scanStatus}
                                  </span>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Approval Status */}
                      <div>
                        <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5 flex items-center gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-teal-700" /> Lifecycle Approval Sign-Off State
                        </h4>
                        {(ref.approvalSummary?.instances || []).length === 0 ? (
                          <p className="text-xs text-slate-500 italic">No formal approval workflow instance associated.</p>
                        ) : (
                          <div className="space-y-1.5">
                            {(ref.approvalSummary?.instances || []).map((app) => (
                              <div
                                key={app.id}
                                className="p-2.5 bg-white border border-slate-200 rounded-lg flex items-center justify-between text-xs"
                              >
                                <span className="font-semibold text-slate-900">{app.title}</span>
                                <span
                                  className={`px-2.5 py-0.5 rounded text-[10px] font-bold ${app.status === 'APPROVED'
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : app.status === 'REJECTED'
                                      ? 'bg-rose-100 text-rose-800'
                                      : 'bg-amber-100 text-amber-800'
                                    }`}
                                >
                                  {app.status}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
