import * as crypto from 'crypto';

const ephemeralTestSecrets = new Map<string, string>();

/**
 * Reads a required secret from environment variables (`name`, then `altNames`).
 * Throws when unset outside `NODE_ENV=test` and never returns a hardcoded default string.
 * Inside `NODE_ENV=test`, generates and caches a per-process random CSPRNG secret when unset.
 */
export function getRequiredSecret(name: string, ...altNames: string[]): string {
  const candidates = [name, ...altNames];
  for (const key of candidates) {
    const val = process.env[key];
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }

  if (process.env.NODE_ENV === 'test') {
    for (const key of candidates) {
      const existing = ephemeralTestSecrets.get(key);
      if (existing) {
        return existing;
      }
    }
    const ephemeral = crypto.randomBytes(32).toString('hex');
    for (const key of candidates) {
      ephemeralTestSecrets.set(key, ephemeral);
    }
    return ephemeral;
  }

  throw new Error(
    `FATAL SECURITY ERROR: Required secret environment variable (${candidates.join(' or ')}) is not set.`,
  );
}

/**
 * Standard RFC 8785 JSON Canonicalization Scheme (JCS) serializer.
 * Guarantees identical UTF-8 string output across all platforms for identical logical JSON values.
 */
export function jcsCanonicalize(object: any): string {
  if (object === null || typeof object !== 'object') {
    if (typeof object === 'function' || typeof object === 'symbol' || typeof object === 'undefined') {
      throw new Error('JCS Canonicalization failed: object contains un-serializable values');
    }
    return JSON.stringify(object);
  }

  if (Array.isArray(object)) {
    const elements = object.map((item) => jcsCanonicalize(item));
    return `[${elements.join(',')}]`;
  }

  const keys = Object.keys(object).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const parts: string[] = [];
  for (const key of keys) {
    const val = object[key];
    if (typeof val === 'function' || typeof val === 'symbol') {
      throw new Error(`JCS Canonicalization failed: property "${key}" is un-serializable`);
    }
    if (val !== undefined) {
      parts.push(`${JSON.stringify(key)}:${jcsCanonicalize(val)}`);
    }
  }

  return `{${parts.join(',')}}`;
}

export enum OrgType {
  STANDALONE = "STANDALONE",
  MSSP_PROVIDER = "MSSP_PROVIDER",
  CLIENT_TENANT = "CLIENT_TENANT",
}

export const ERROR_CODES = {
  ORGANIZATION_NOT_LICENSED: "ORGANIZATION_NOT_LICENSED",
  ORGANIZATION_CREATION_RESTRICTED: "ORGANIZATION_CREATION_RESTRICTED",
  LICENSE_EXPIRED: "LICENSE_EXPIRED",
  PRODUCT_ACCESS_REVOKED: "PRODUCT_ACCESS_REVOKED",
  FRAMEWORK_NOT_ENTITLED: "FRAMEWORK_NOT_ENTITLED",
} as const;

export enum Role {
  ADMIN = "ADMIN",
  ANALYST = "ANALYST",
  PRIVACY_OFFICER = "PRIVACY_OFFICER",
  EXTERNAL_AUDITOR = "EXTERNAL_AUDITOR",
  MSSP_ADMIN = "MSSP_ADMIN",
  MSSP_ANALYST = "MSSP_ANALYST",
}

export enum OperatorRole {
  PLATFORM_SUPER_ADMIN = "PLATFORM_SUPER_ADMIN",
  COMMERCIAL_OPERATOR = "COMMERCIAL_OPERATOR",
  OPERATIONS_ENGINEER = "OPERATIONS_ENGINEER",
  SUPPORT_ENGINEER = "SUPPORT_ENGINEER",
  SECURITY_AUDIT = "SECURITY_AUDIT",
  READ_ONLY_AUDITOR = "READ_ONLY_AUDITOR",
}

export enum ProductAccessStatus {
  ACTIVE = "ACTIVE",
  SUSPENDED = "SUSPENDED",
  REVOKED = "REVOKED",
}

export enum ResourceScopeType {
  ORGANIZATION = "ORGANIZATION",
  DEPARTMENT = "DEPARTMENT",
  PROJECT = "PROJECT",
}

export enum PodRegion {
  INDIA = "INDIA",
  UK = "UK",
  EU = "EU",
  AUSTRALIA = "AUSTRALIA",
  UAE = "UAE",
}

export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const DEFAULT_CLAUDE_MODEL = "claude-haiku-5-5";

export function isWithdrawnFrameworkReference(ref: {
  provenance?: any;
  title?: string | null;
  description?: string | null;
  normativeText?: string | null;
}): boolean {
  return Boolean(ref.provenance && typeof ref.provenance === 'object' && ref.provenance.isWithdrawn === true);
}

export enum PodStatus {
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
}

export enum FrameworkCode {
  ISO27001 = "ISO27001",
  SOC2 = "SOC2",
  GDPR = "GDPR",
  DPDP = "DPDP",
  ISO42001 = "ISO42001",
  HIPAA = "HIPAA",
  NIST_800_53 = "NIST_800_53",
  NIST_AI_RMF = "NIST_AI_RMF",
}

export interface SupportedFrameworkDefinition {
  code: FrameworkCode;
  name: string;
  shortLabel: string;
  category: string;
  jurisdiction: string;
  issuingAuthority: string;
  instrumentType: string;
  officialReferenceUrl: string;
  accent: {
    bg: string;
    color: string;
    border: string;
    pillBg: string;
    pillBorder: string;
    pillColor: string;
  };
}

export const SUPPORTED_FRAMEWORKS: readonly SupportedFrameworkDefinition[] = [
  {
    code: FrameworkCode.ISO27001,
    name: "ISO/IEC 27001:2022 Information Security",
    shortLabel: "ISO 27001",
    category: "Information Security",
    jurisdiction: "Global / International",
    issuingAuthority: "International Organization for Standardization (ISO / IEC)",
    instrumentType: "International Standard",
    officialReferenceUrl: "https://www.iso.org/standard/27001",
    accent: {
      bg: "#E4F1F0",
      color: "#0C5A56",
      border: "#B8DFDB",
      pillBg: "rgba(16, 185, 129, 0.2)",
      pillBorder: "#10B981",
      pillColor: "#34D399",
    },
  },
  {
    code: FrameworkCode.SOC2,
    name: "SOC 2 Trust Services Criteria",
    shortLabel: "SOC 2",
    category: "Cloud Security & Assurance",
    jurisdiction: "United States (US AICPA)",
    issuingAuthority: "American Institute of CPAs (AICPA)",
    instrumentType: "Trust Services Criteria (TSC 2017)",
    officialReferenceUrl: "https://www.aicpa-cima.com/resources/landing/system-and-organization-controls-soc-suite-of-services",
    accent: {
      bg: "#EFF6FF",
      color: "#1E40AF",
      border: "#BFDBFE",
      pillBg: "rgba(14, 165, 233, 0.2)",
      pillBorder: "#0EA5E9",
      pillColor: "#38BDF8",
    },
  },
  {
    code: FrameworkCode.GDPR,
    name: "EU General Data Protection Regulation",
    shortLabel: "GDPR",
    category: "Data Privacy & Protection",
    jurisdiction: "European Union (EU)",
    issuingAuthority: "European Parliament and Council of the European Union",
    instrumentType: "Statutory Regulation (Regulation (EU) 2016/679)",
    officialReferenceUrl: "https://eur-lex.europa.eu/eli/reg/2016/679/oj",
    accent: {
      bg: "#F3E8FF",
      color: "#7C3AED",
      border: "#DDD6FE",
      pillBg: "rgba(168, 85, 247, 0.2)",
      pillBorder: "#A855F7",
      pillColor: "#C084FC",
    },
  },
  {
    code: FrameworkCode.DPDP,
    name: "India Digital Personal Data Protection Act",
    shortLabel: "DPDP",
    category: "Data Privacy & Governance",
    jurisdiction: "India",
    issuingAuthority: "Ministry of Electronics and Information Technology (MeitY) / DPBI",
    instrumentType: "Primary Legislation (Act No. 22 of 2023)",
    officialReferenceUrl: "https://www.meity.gov.in/data-protection-framework",
    accent: {
      bg: "#FEF3C7",
      color: "#B5750A",
      border: "#FDE68A",
      pillBg: "rgba(245, 158, 11, 0.2)",
      pillBorder: "#F59E0B",
      pillColor: "#FBBF24",
    },
  },
  {
    code: FrameworkCode.ISO42001,
    name: "ISO/IEC 42001:2023 Artificial Intelligence",
    shortLabel: "ISO 42001",
    category: "AI Governance & Safety",
    jurisdiction: "Global / International",
    issuingAuthority: "International Organization for Standardization (ISO / IEC)",
    instrumentType: "International Standard",
    officialReferenceUrl: "https://www.iso.org/standard/81230.html",
    accent: {
      bg: "#ECFDF5",
      color: "#059669",
      border: "#A7F3D0",
      pillBg: "rgba(20, 184, 166, 0.2)",
      pillBorder: "#14B8A6",
      pillColor: "#2DD4BF",
    },
  },
  {
    code: FrameworkCode.HIPAA,
    name: "HIPAA Security & Privacy Rule",
    shortLabel: "HIPAA",
    category: "Healthcare Security & Privacy",
    jurisdiction: "United States (US Federal)",
    issuingAuthority: "U.S. Department of Health and Human Services (HHS / OCR)",
    instrumentType: "Federal Statutory Regulation (45 CFR Parts 160, 162, 164)",
    officialReferenceUrl: "https://www.hhs.gov/hipaa/for-professionals/security/index.html",
    accent: {
      bg: "#FFE4E6",
      color: "#E11D48",
      border: "#FECDD3",
      pillBg: "rgba(244, 63, 94, 0.2)",
      pillBorder: "#F43F5E",
      pillColor: "#FB7185",
    },
  },
  {
    code: FrameworkCode.NIST_800_53,
    name: "NIST SP 800-53 Security and Privacy Controls",
    shortLabel: "NIST 800-53",
    category: "Security & Privacy Controls",
    jurisdiction: "United States (US Federal) / Global",
    issuingAuthority: "National Institute of Standards and Technology (NIST)",
    instrumentType: "Special Publication (SP 800-53 Rev. 5 / 5.2.0)",
    officialReferenceUrl: "https://csrc.nist.gov/publications/detail/sp/800-53/rev-5/final",
    accent: {
      bg: "#EEF2FF",
      color: "#3730A3",
      border: "#C7D2FE",
      pillBg: "rgba(99, 102, 241, 0.2)",
      pillBorder: "#6366F1",
      pillColor: "#818CF8",
    },
  },
  {
    code: FrameworkCode.NIST_AI_RMF,
    name: "NIST AI Risk Management Framework (AI RMF 1.0)",
    shortLabel: "NIST AI RMF",
    category: "AI Governance & Risk Management",
    jurisdiction: "United States (US Federal) / Global",
    issuingAuthority: "National Institute of Standards and Technology (NIST)",
    instrumentType: "NIST Artificial Intelligence Framework (AI 100-1)",
    officialReferenceUrl: "https://www.nist.gov/itl/ai-risk-management-framework",
    accent: {
      bg: "#ECFEFF",
      color: "#0E7490",
      border: "#A5F3FC",
      pillBg: "rgba(6, 182, 212, 0.2)",
      pillBorder: "#06B6D4",
      pillColor: "#22D3EE",
    },
  },
] as const;

export const ALL_FRAMEWORK_CODES: readonly FrameworkCode[] = SUPPORTED_FRAMEWORKS.map(
  (f) => f.code,
);

export const FRAMEWORK_METADATA: Record<FrameworkCode, SupportedFrameworkDefinition> =
  Object.fromEntries(SUPPORTED_FRAMEWORKS.map((f) => [f.code, f])) as Record<
    FrameworkCode,
    SupportedFrameworkDefinition
  >;

export enum AssetType {
  HARDWARE = "HARDWARE",
  SOFTWARE = "SOFTWARE",
  VENDOR = "VENDOR",
  DATA_STORE = "DATA_STORE",
  OTHER = "OTHER",
}

export enum AssetCriticality {
  LOW = "LOW",
  MEDIUM = "MEDIUM",
  HIGH = "HIGH",
  CRITICAL = "CRITICAL",
}

export enum RiskStatus {
  OPEN = "OPEN",
  IN_TREATMENT = "IN_TREATMENT",
  ACCEPTED = "ACCEPTED",
  CLOSED = "CLOSED",
}

export enum RiskScoreBand {
  LOW = "LOW",
  MEDIUM = "MEDIUM",
  HIGH = "HIGH",
}

export enum MappingStatus {
  SUGGESTED = "SUGGESTED",
  APPROVED = "APPROVED",
  OVERRIDDEN = "OVERRIDDEN",
  REJECTED = "REJECTED",
  NEEDS_REVIEW = "NEEDS_REVIEW",
}

export const EFFECTIVE_APPROVED_MAPPING_STATUSES = [
  MappingStatus.APPROVED,
  MappingStatus.OVERRIDDEN,
] as const;

export function isEffectivelyApproved(status?: MappingStatus | string | null): boolean {
  return status === MappingStatus.APPROVED || status === MappingStatus.OVERRIDDEN;
}

export enum ModelTier {
  TIER_1 = "TIER_1",
  TIER_2 = "TIER_2",
}

export enum TaskStatus {
  NOT_STARTED = "NOT_STARTED",
  IN_PROGRESS = "IN_PROGRESS",
  UNDER_REVIEW = "UNDER_REVIEW",
  COMPLETE = "COMPLETE",
}

export enum AssetEnvironment {
  PRODUCTION = "PRODUCTION",
  STAGING = "STAGING",
  DEVELOPMENT = "DEVELOPMENT",
  OTHER = "OTHER",
}

export enum VulnerabilitySeverity {
  CRITICAL = "CRITICAL",
  HIGH = "HIGH",
  MEDIUM = "MEDIUM",
  LOW = "LOW",
}

export enum VulnerabilityStatus {
  OPEN = "OPEN",
  IN_REMEDIATION = "IN_REMEDIATION",
  RESOLVED = "RESOLVED",
  RISK_ACCEPTED = "RISK_ACCEPTED",
}

export enum PolicyStatus {
  DRAFT = "DRAFT",
  UNDER_REVIEW = "UNDER_REVIEW",
  APPROVED = "APPROVED",
  PUBLISHED = "PUBLISHED",
  RETIRED = "RETIRED",
}

export enum PolicyExceptionStatus {
  PENDING = "PENDING",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
  EXPIRED = "EXPIRED",
}

export enum VendorCriticality {
  CRITICAL = "CRITICAL",
  HIGH = "HIGH",
  MEDIUM = "MEDIUM",
  LOW = "LOW",
}

export enum VendorStatus {
  ACTIVE = "ACTIVE",
  UNDER_REVIEW = "UNDER_REVIEW",
  INACTIVE = "INACTIVE",
}

export enum VendorAssessmentStatus {
  SCHEDULED = "SCHEDULED",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  OVERDUE = "OVERDUE",
}

export enum ObligationCadence {
  ONE_OFF = "ONE_OFF",
  MONTHLY = "MONTHLY",
  QUARTERLY = "QUARTERLY",
  ANNUAL = "ANNUAL",
}

export interface UserDto {
  id: string;
  organizationId: string;
  name: string;
  email: string;
  role: Role;
  emailNotifications: boolean;
  passwordSetupRequired?: boolean;
  createdAt: string;
}

export interface OrganizationDto {
  id: string;
  name: string;
  type?: OrgType;
  parentOrganizationId?: string | null;
  primaryRegion: string;
  primaryFramework?: string | null;
  onboardingCompleted?: boolean;
  createdAt: string;
}

export interface RegionalPodDto {
  id: string;
  region: PodRegion;
  status: PodStatus;
  organizationId: string;
}

export interface AssetDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  name: string;
  type: AssetType;
  description?: string | null;
  owner: string;
  criticality: AssetCriticality;
  vendorName?: string | null;
  dataResidencyRegion?: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string;
  deletedAt?: string | null;
}

export interface CreateAssetDto {
  name: string;
  type: AssetType;
  description?: string;
  owner: string;
  criticality: AssetCriticality;
  vendorName?: string;
  dataResidencyRegion?: string;
  departmentId?: string;
  projectId?: string;
}

export interface UpdateAssetDto {
  name?: string;
  type?: AssetType;
  description?: string;
  owner?: string;
  criticality?: AssetCriticality;
  vendorName?: string;
  dataResidencyRegion?: string;
  departmentId?: string;
  projectId?: string;
}

export interface AssetQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  type?: AssetType;
  criticality?: AssetCriticality;
}

export interface PaginatedAssetsDto {
  items: AssetDto[];
  total: number;
  page: number;
  limit: number;
}

export interface AuditLogEntryDto {
  id: string;
  organizationId: string;
  actorId: string;
  action: string;
  entityType: string;
  entityId: string;
  metadata: Record<string, any>;
  createdAt: string;
}

export interface RiskDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  title: string;
  description?: string | null;
  category?: string | null;
  likelihood: number;
  impact: number;
  score: number;
  scoreBand: RiskScoreBand;
  residualLikelihood?: number | null;
  residualImpact?: number | null;
  residualScore?: number | null;
  residualScoreBand?: RiskScoreBand | null;
  status: RiskStatus;
  owner: string;
  assetId?: string | null;
  assetName?: string | null;
  frameworkId?: string | null;
  frameworkCode?: string | null;
  frameworkVersionId?: string | null;
  frameworkReferenceId?: string | null;
  referenceIdentifier?: string | null;
  referenceTitle?: string | null;
  treatmentPlan?: string | null;
  treatmentStrategy?: string | null;
  treatmentOwner?: string | null;
  treatmentDueDate?: string | null;
  treatmentStatus?: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string;
  deletedAt?: string | null;
}

export interface CreateRiskDto {
  title: string;
  description?: string;
  category?: string;
  likelihood: number;
  impact: number;
  residualLikelihood?: number;
  residualImpact?: number;
  status?: RiskStatus;
  owner: string;
  assetId?: string;
  departmentId?: string;
  projectId?: string;
  frameworkId?: string;
  frameworkReferenceId?: string;
  treatmentPlan?: string;
  treatmentStrategy?: string;
  treatmentOwner?: string;
  treatmentDueDate?: string;
  treatmentStatus?: string;
}

export interface UpdateRiskDto {
  title?: string;
  description?: string;
  category?: string;
  likelihood?: number;
  impact?: number;
  residualLikelihood?: number;
  residualImpact?: number;
  status?: RiskStatus;
  owner?: string;
  assetId?: string | null;
  departmentId?: string;
  projectId?: string;
  frameworkId?: string | null;
  frameworkReferenceId?: string | null;
  treatmentPlan?: string;
  treatmentStrategy?: string;
  treatmentOwner?: string;
  treatmentDueDate?: string;
  treatmentStatus?: string;
}

export interface RiskQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  category?: string;
  status?: RiskStatus;
  scoreBand?: RiskScoreBand;
  likelihood?: number;
  impact?: number;
  assetId?: string;
  frameworkId?: string;
  frameworkReferenceId?: string;
}

export interface PaginatedRisksDto {
  items: RiskDto[];
  total: number;
  page: number;
  limit: number;
}

export enum RiskControlMitigationType {
  PREVENTATIVE = 'PREVENTATIVE',
  DETECTIVE = 'DETECTIVE',
  CORRECTIVE = 'CORRECTIVE',
  COMPENSATING = 'COMPENSATING',
}

export interface RiskControlDto {
  id: string;
  organizationId: string;
  riskId: string;
  controlId: string;
  mitigationType: RiskControlMitigationType;
  notes?: string | null;
  createdAt: Date | string;
}

export interface AssociateRiskControlDto {
  controlId?: string;
  riskId?: string;
  mitigationType?: RiskControlMitigationType;
  notes?: string;
}

export interface RiskControlAssociationDto {
  id: string;
  controlId: string;
  controlName: string;
  controlDescription?: string;
  controlCategory?: string | null;
  mitigationType: RiskControlMitigationType;
  notes?: string | null;
  createdAt: Date | string;
}

export interface ControlRiskAssociationDto {
  id: string;
  riskId: string;
  riskTitle: string;
  riskScore: number;
  riskScoreBand: RiskScoreBand;
  riskStatus: RiskStatus;
  riskOwner: string;
  mitigationType: RiskControlMitigationType;
  notes?: string | null;
  createdAt: Date | string;
}

export interface PaginatedRiskControlAssociationsDto {
  items: RiskControlAssociationDto[];
  total: number;
  page: number;
  limit: number;
}

export interface PaginatedControlRiskAssociationsDto {
  items: ControlRiskAssociationDto[];
  total: number;
  page: number;
  limit: number;
}

export interface RiskHeatmapItemDto {
  id: string;
  title: string;
  score: number;
  likelihood: number;
  impact: number;
  status: string;
  owner: string;
  assetName?: string;
}

export interface HeatmapCellDto {
  likelihood: number;
  impact: number;
  count: number;
  score: number;
  scoreBand: RiskScoreBand;
  risks?: RiskHeatmapItemDto[];
}

export interface HeatmapSummaryDto {
  matrix: HeatmapCellDto[];
  totalOpenCount: number;
}

export interface HeatmapCellDetailsDto {
  likelihood: number;
  impact: number;
  total: number;
  items: RiskHeatmapItemDto[];
}

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface EffectiveCapabilityDto {
  capabilityCode: string;
  effectiveState: 'AVAILABLE' | 'DISABLED' | 'COMMERCIAL_DISABLED';
  isAvailable: boolean;
  reason?: string;
  source?: string;
}

export type EffectiveCapabilityMap = Record<string, EffectiveCapabilityDto>;

export interface AuthResponseDto {
  user: UserDto;
  organization: OrganizationDto;
  tokens: AuthTokens;
  capabilities?: EffectiveCapabilityMap;
}

export interface RegisterDto {
  organizationName: string;
  name: string;
  email: string;
  password: string;
  primaryRegion?: string;
}

export interface LoginDto {
  email: string;
  password: string;
}

export interface RefreshDto {
  refreshToken: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  organizationId: string;
  role: Role;
  actingViaMsspId?: string;
}

export interface SwitchContextDto {
  targetOrganizationId: string;
}

export interface SwitchContextResponseDto {
  accessToken: string;
  expiresIn: string;
  targetOrganization: OrganizationDto;
  actingViaMsspId: string;
  capabilities?: EffectiveCapabilityMap;
}

export enum EntitlementStatus {
  DRAFT = "DRAFT",
  ACTIVE = "ACTIVE",
  SUSPENDED = "SUSPENDED",
  EXPIRED = "EXPIRED",
  REVOKED = "REVOKED",
}

export interface OrganizationFrameworkEntitlementDto {
  id: string;
  organizationId: string;
  frameworkId: string;
  versionId?: string | null;
  frameworkCode?: FrameworkCode;
  frameworkName?: string;
  versionString?: string | null;
  status: EntitlementStatus;
  isEffectivelyActive: boolean;
  grantedAt: string;
  expiresAt?: string | null;
  provenance?: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
}

export interface GrantFrameworkEntitlementDto {
  organizationId: string;
  frameworkId: string;
  versionId?: string;
  status?: EntitlementStatus;
  expiresAt?: string;
  provenance?: Record<string, any>;
}

export interface UpdateFrameworkEntitlementDto {
  status?: EntitlementStatus;
  versionId?: string | null;
  expiresAt?: string | null;
  provenance?: Record<string, any>;
}

export enum FrameworkVersionStatus {
  DRAFT = "DRAFT",
  ACTIVE = "ACTIVE",
  SUPERSEDED = "SUPERSEDED",
  RETIRED = "RETIRED",
}

export enum FrameworkReferenceType {
  CLAUSE = "CLAUSE",
  SUBCLAUSE = "SUBCLAUSE",
  ARTICLE = "ARTICLE",
  PARAGRAPH = "PARAGRAPH",
  SECTION = "SECTION",
  CRITERION = "CRITERION",
  CONTROL = "CONTROL",
  FOCUS_POINT = "FOCUS_POINT",
  REQUIREMENT = "REQUIREMENT",
  IMPLEMENTATION_SPECIFICATION = "IMPLEMENTATION_SPECIFICATION",
  ANNEX = "ANNEX",
  DOMAINS = "DOMAINS",
}

export interface FrameworkVersionDto {
  id: string;
  frameworkId: string;
  version: string;
  name: string;
  status: FrameworkVersionStatus;
  publisher?: string | null;
  effectiveDate?: string | null;
  sourceUrl?: string | null;
  retrievedAt?: string | null;
  verifiedById?: string | null;
  verifiedAt?: string | null;
  checksum?: string | null;
  supersedesVersionId?: string | null;
  provenance?: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
  referencesCount?: number;
}

interface CreateDraftReferenceItemDto {
  identifier: string;
  title: string;
  description?: string;
  normativeText?: string;
  type?: FrameworkReferenceType;
  parentIdentifier?: string;
  sortOrder?: number;
  provenance?: Record<string, any>;
}

export interface CreateDraftFrameworkVersionDto {
  version: string;
  name?: string;
  publisher?: string;
  effectiveDate?: string;
  sourceUrl?: string;
  retrievedAt?: string;
  verifiedById?: string;
  verifiedAt?: string;
  checksum?: string;
  provenance?: Record<string, any>;
  references: CreateDraftReferenceItemDto[];
}

export interface FrameworkVersionDiffItemDto {
  identifier: string;
  type: FrameworkReferenceType | string;
  title: string;
  description?: string | null;
  normativeText?: string | null;
  previousTitle?: string | null;
  previousDescription?: string | null;
  previousNormativeText?: string | null;
  changedFields?: string[];
  hash: string;
  previousHash?: string;
}

export interface FrameworkVersionDiffDto {
  frameworkId: string;
  frameworkCode: FrameworkCode | string;
  frameworkName: string;
  versionA: { id: string; version: string; name: string; status: FrameworkVersionStatus | string };
  versionB: { id: string; version: string; name: string; status: FrameworkVersionStatus | string };
  counts: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
  };
  added: FrameworkVersionDiffItemDto[];
  removed: FrameworkVersionDiffItemDto[];
  changed: FrameworkVersionDiffItemDto[];
}

export interface PublishFrameworkVersionDto {
  carryEntitlements?: boolean;
}

export interface PublishFrameworkVersionResultDto {
  publishedVersion: FrameworkVersionDto;
  supersededVersionId: string | null;
  diffCounts: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
  };
  repointedMappingsCount?: number;
  flaggedMappingsCount: number;
  carriedEntitlementsCount?: number;
  affectedOrganizationIds: string[];
}

export interface RollbackFrameworkVersionDto {
  force?: boolean;
}

export interface RollbackPublishResultDto {
  rolledBackVersion: FrameworkVersionDto;
  restoredActiveVersionId: string | null;
  restoredMappingsCount: number;
  clearedFlagsCount: number;
  revokedEntitlementsCount: number;
  skippedRenewedEntitlementsCount?: number;
  forced?: boolean;
  postPublishChanges?: {
    resolvedOrEditedMappingsCount: number;
    newlyCreatedMappingsCount: number;
    totalAffectedCount: number;
  };
  affectedOrganizationIds: string[];
}

export interface PreviewPublishOrganizationImpactDto {
  organizationId: string;
  repointCount: number;
  flagCount: number;
  untouchedCount: number;
  carryEntitlementCount?: number;
}

export interface PreviewPublishResultDto {
  frameworkId: string;
  frameworkCode: FrameworkCode | string;
  frameworkName: string;
  targetVersionId: string;
  targetVersion: string;
  previousActiveVersionId: string | null;
  previousActiveVersion: string | null;
  diffCounts: {
    added: number;
    removed: number;
    changed: number;
    unchanged: number;
  };
  totals: {
    repointCount: number;
    flagCount: number;
    untouchedCount: number;
  };
  organizations: PreviewPublishOrganizationImpactDto[];
}

export interface MappingReviewQueueItemDto {
  id: string;
  controlId: string;
  controlName: string;
  controlCategory?: string | null;
  frameworkCode?: FrameworkCode | string | null;
  frameworkName?: string | null;
  frameworkVersionId?: string | null;
  frameworkVersion?: string | null;
  frameworkReferenceId?: string | null;
  referenceIdentifier?: string | null;
  referenceTitle?: string | null;
  activeVersionId?: string | null;
  activeVersion?: string | null;
  suggestedTargetReferenceId?: string | null;
  suggestedTargetReferenceTitle?: string | null;
  status: MappingStatus;
  reviewReason?: string | null;
  reviewFlaggedAt?: string | null;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export interface ResolveMappingReviewDto {
  action: 'CONFIRM' | 'REMAP' | 'REJECT';
  newFrameworkReferenceId?: string;
  note?: string;
}

export interface FrameworkReferenceDto {
  id: string;
  frameworkVersionId: string;
  parentRefId?: string | null;
  type: FrameworkReferenceType;
  identifier: string;
  title: string;
  description?: string | null;
  normativeText?: string | null;
  sortOrder: number;
  provenance?: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
  childRefs?: FrameworkReferenceDto[];
}

export interface FrameworkClauseDto {
  id: string;
  frameworkId: string;
  frameworkCode: FrameworkCode;
  code: string;
  title: string;
  createdAt: string;
}

export interface ControlFrameworkMappingDto {
  id: string;
  controlId: string;
  frameworkClauseId?: string | null;
  frameworkReferenceId?: string | null;
  clauseCode?: string;
  clauseTitle?: string;
  referenceIdentifier?: string;
  referenceTitle?: string;
  referenceType?: FrameworkReferenceType;
  frameworkCode?: FrameworkCode;
  status: MappingStatus;
  confidenceScore?: number | null;
  modelTier?: ModelTier | null;
  reviewReason?: string | null;
  reviewFlaggedAt?: string | null;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  createdAt: string;
}

export interface ControlDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  name: string;
  code?: string;
  description: string;
  category?: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string;
  deletedAt?: string | null;
  mappings?: ControlFrameworkMappingDto[];
}

export interface CreateControlDto {
  name: string;
  description: string;
  category?: string;
  departmentId?: string;
  projectId?: string;
  frameworkId?: string;
  frameworkReferenceId?: string;
  frameworkClauseId?: string;
}

export interface UpdateControlDto {
  name?: string;
  description?: string;
  category?: string;
  departmentId?: string;
  projectId?: string;
  frameworkId?: string;
  frameworkReferenceId?: string;
  frameworkClauseId?: string;
}

export interface ControlQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  category?: string;
  status?: MappingStatus;
  frameworkId?: string;
  frameworkVersionId?: string;
  frameworkReferenceId?: string;
}

export interface PaginatedControlsDto {
  items: ControlDto[];
  total: number;
  page: number;
  limit: number;
}

export interface SuggestMappingsResponseDto {
  jobId: string;
  status: string;
  message: string;
}

export interface MappingJobStatusDto {
  jobId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  progress?: number;
  mappings?: ControlFrameworkMappingDto[];
  error?: string;
}

export interface CreateControlMappingDto {
  frameworkReferenceId?: string;
  frameworkClauseId?: string;
}

export interface SuggestMappingsDto {
  frameworkId?: string;
  frameworkVersionId?: string;
  frameworkReferenceId?: string;
}

export interface SignOffMappingDto {
  decision: 'APPROVE' | 'OVERRIDE';
  overrideReferenceId?: string;
  overrideClauseId?: string;
  note?: string;
}

export interface ExtractedControlSuggestionDto {
  tempId: string;
  controlId?: string;
  owner?: string;
  sourceLocation: string;
  originalTitle: string;
  originalDescription: string;
  suggestedCategory?: string;
  suggestedFrameworkReferenceId?: string;
  suggestedReferenceIdentifier?: string;
  suggestedReferenceTitle?: string;
  confidenceScore: number;
  rationale: string;
  status: 'MATCHED' | 'UNMATCHED' | 'AMBIGUOUS';
  gapsOrNotes?: string;
}

export interface ControlImportCoverageDto {
  totalExtracted: number;
  matchedCount: number;
  unmatchedCount: number;
  highConfidenceCount: number;
}

export interface AnalyzeControlsImportResponseDto {
  fileName: string;
  fileType: string;
  totalControlsDetected: number;
  requiresOcr: boolean;
  extractionMessage?: string;
  coverage: ControlImportCoverageDto;
  suggestions: ExtractedControlSuggestionDto[];
}

export interface PersistImportedControlItemDto {
  externalId?: string;
  name: string;
  description: string;
  category?: string;
  frameworkReferenceId?: string;
  frameworkClauseId?: string;
  status?: MappingStatus;
  confidenceScore?: number;
}

export interface PersistImportedControlsDto {
  controls: PersistImportedControlItemDto[];
}

export interface PersistImportedControlsResponseDto {
  createdCount: number;
  mappedCount: number;
  controlIds: string[];
  skippedCount?: number;
  skippedNames?: string[];
  message?: string;
}

export interface ComplianceTaskDto {
  id: string;
  organizationId: string;
  title: string;
  description?: string | null;
  status: TaskStatus;
  owner: string;
  dueDate?: string | null;
  controlId?: string | null;
  controlName?: string | null;
  createdAt: string;
  updatedAt: string;
  createdById: string;
  deletedAt?: string | null;
}

export interface CreateComplianceTaskDto {
  title: string;
  description?: string;
  status?: TaskStatus;
  owner: string;
  dueDate?: string;
  controlId?: string;
}

export interface UpdateComplianceTaskDto {
  title?: string;
  description?: string;
  status?: TaskStatus;
  owner?: string;
  dueDate?: string | null;
  controlId?: string | null;
}

export interface ComplianceTaskQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  status?: TaskStatus;
  controlId?: string;
}

export interface PaginatedComplianceTasksDto {
  items: ComplianceTaskDto[];
  total: number;
  page: number;
  limit: number;
}

export interface ComplianceTaskSummaryDto {
  overdue: number;
  due30: number;
  due60: number;
  due90: number;
  totalOpen: number;
}

export interface AuditLogQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  entityType?: string;
  action?: string;
  actorId?: string;
  startDate?: string;
  endDate?: string;
}

export interface PaginatedAuditLogsDto {
  items: AuditLogEntryDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface UpdateRegionalPodStatusDto {
  status: PodStatus;
}

export function hasRole(userRole: Role, allowedRoles: Role[]): boolean {
  return allowedRoles.includes(userRole);
}

export enum NotificationType {
  DUE_DATE_REMINDER = "DUE_DATE_REMINDER",
  MAPPING_OVERRIDDEN = "MAPPING_OVERRIDDEN",
  TASK_ASSIGNED = "TASK_ASSIGNED",
  POD_STATUS_CHANGED = "POD_STATUS_CHANGED",
  WEEKLY_DIGEST = "WEEKLY_DIGEST",
  RISK_ESCALATION = "RISK_ESCALATION",
  FRAMEWORK_VERSION_PUBLISHED = "FRAMEWORK_VERSION_PUBLISHED",
}

export interface NotificationDto {
  id: string;
  organizationId: string;
  userId: string;
  type: NotificationType;
  message: string;
  title?: string;
  body?: string;
  entityType: string;
  entityId: string;
  read: boolean;
  createdAt: string;
}

export interface PaginatedNotificationsDto {
  items: NotificationDto[];
  total: number;
  unreadCount: number;
  page: number;
  limit: number;
}

export interface UpdateSlackWebhookDto {
  webhookUrl: string;
}

export interface UpdateEmailPreferenceDto {
  emailNotifications: boolean;
}

export const OMNIGRC_VERSION = '1.0.0';

export interface HealthCheckDto {
  status: "ok" | "degraded" | "error";
  timestamp: string;
  version?: string;
  gitSha?: string;
  services: {
    database: { status: "up" | "down"; latencyMs?: number };
    redis: { status: "up" | "down" | "mocked"; latencyMs?: number };
    gemini: { status: "configured" | "mocked" };
    email: { status: "configured" | "console_mock" };
    slack: { status: "configured" | "not_configured" };
    sentry: { status: "configured" | "not_configured" };
  };
}

export interface OnboardingCompleteDto {
  primaryFramework?: string;
  assets?: Array<{
    name: string;
    type: AssetType;
    owner: string;
    criticality: AssetCriticality;
  }>;
}

export interface InviteTeamMemberDto {
  email: string;
  role: Role;
  name?: string;
}

export enum InvitationStatus {
  PENDING = "PENDING",
  ACCEPTED = "ACCEPTED",
  EXPIRED = "EXPIRED",
  REVOKED = "REVOKED",
}

export interface InvitationDto {
  id: string;
  organizationId: string;
  email: string;
  role: Role;
  status: InvitationStatus;
  invitedById: string;
  invitedByName?: string;
  expiresAt: string;
  acceptedAt?: string | null;
  revokedAt?: string | null;
  createdAt: string;
  inviteUrl?: string;
}

export interface CreateInvitationDto {
  email: string;
  role: Role;
  name?: string;
}

export interface AcceptInvitationDto {
  token: string;
  name?: string;
  password?: string;
}

export interface SetupPasswordDto {
  newPassword: string;
}

export interface ValidateInvitationResponseDto {
  valid: boolean;
  email?: string;
  organizationName?: string;
  role?: Role;
  expiresAt?: string;
  reason?: string;
}

export enum DeploymentModel {
  SAAS_MULTI_TENANT = "SAAS_MULTI_TENANT",
  MSSP_SHARED = "MSSP_SHARED",
  PRIVATE_MSSP = "PRIVATE_MSSP",
  SELF_HOSTED = "SELF_HOSTED",
}

export enum DeploymentEnvironment {
  PRODUCTION = "PRODUCTION",
  UAT = "UAT",
  DR = "DR",
  DEVELOPMENT = "DEVELOPMENT",
}

export enum ActivationState {
  PENDING = "PENDING",
  ACTIVE = "ACTIVE",
  SUSPENDED = "SUSPENDED",
  DECOMMISSIONED = "DECOMMISSIONED",
}

export enum InfrastructureOwner {
  ARAV = "ARAV",
  CUSTOMER = "CUSTOMER",
}

export interface CustomerDto {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CommercialAgreementDto {
  id: string;
  customerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentDto {
  id: string;
  organizationId: string;
  customerId?: string | null;
  commercialAgreementId?: string | null;
  deploymentModel: DeploymentModel;
  environment: DeploymentEnvironment;
  version: string;
  activationState: ActivationState;
  infrastructureOwner: InfrastructureOwner;
  licenseId?: string | null;
  lastCheckInAt?: string | null;
  createdAt: string;
  updatedAt: string;
  registrationSecret?: string;
}

export interface CreateDeploymentDto {
  organizationId: string;
  customerId?: string;
  commercialAgreementId?: string;
  deploymentModel: DeploymentModel;
  environment?: DeploymentEnvironment;
  version?: string;
}

export interface UpdateDeploymentStateDto {
  activationState: ActivationState;
  reason?: string;
}

export interface DeploymentCheckInDto {
  registrationSecret: string;
  version?: string;
}

export interface DeploymentCheckInResponseDto {
  success: boolean;
  deploymentId: string;
  lastCheckInAt: string;
  version: string;
  activationState: ActivationState;
  artifact?: SignedLicenseArtifact;
}

export enum LicenseProduct {
  OMNIGRC = "OMNIGRC",
}

export enum LicenseStatus {
  TRIAL = "TRIAL",
  ACTIVE = "ACTIVE",
  EXPIRED = "EXPIRED",
  SUSPENDED = "SUSPENDED",
  REVOKED = "REVOKED",
}

export interface EntitlementDto {
  id: string;
  licenseId: string;
  code: string;
  name: string;
  value?: any;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface CreateEntitlementDto {
  licenseId: string;
  code: string;
  name: string;
  value?: any;
  enabled?: boolean;
}

export interface LicenseDto {
  id: string;
  commercialAgreementId: string;
  product: LicenseProduct;
  status: LicenseStatus;
  issuedAt: string;
  startsAt: string;
  expiresAt: string;
  maxDeployments: number;
  createdAt: string;
  updatedAt: string;
  entitlements?: EntitlementDto[];
  deployments?: DeploymentDto[];
  deploymentsCount?: number;
}

export interface CreateLicenseDto {
  commercialAgreementId: string;
  product?: LicenseProduct;
  status?: LicenseStatus;
  startsAt: string;
  expiresAt: string;
  maxDeployments?: number;
}

export interface UpdateLicenseDto {
  startsAt?: string;
  expiresAt?: string;
  maxDeployments?: number;
  reason?: string;
}

export interface GrantEntitlementDto {
  code: string;
  name: string;
  enabled?: boolean;
  value?: any;
}

export interface AssociateLicenseDeploymentDto {
  deploymentId: string;
  licenseId: string;
}

export interface CreateCustomerDto {
  name: string;
}

export interface CreateCommercialAgreementDto {
  customerId: string;
}

export interface SignedLicenseEntitlement {
  code: string;
  name: string;
  enabled: boolean;
  value?: any;
}

export interface SignedLicensePayload {
  licenseId: string;
  licenseFormatVersion: string;
  product: LicenseProduct;
  status: LicenseStatus;
  sequence?: number;
  customerId: string;
  commercialAgreementId: string;
  deploymentId: string;
  organizationId: string;
  deploymentState?: ActivationState | string;
  startsAt: string;
  expiresAt: string;
  maxDeployments: number;
  entitlements: SignedLicenseEntitlement[];
  issuedAt: string;
  keyId: string;
}

export interface SignedLicenseArtifact {
  formatVersion: string;
  keyId: string;
  algorithm: 'Ed25519';
  payload: SignedLicensePayload;
  signature: string;
}

export interface ActivateDeploymentDto {
  registrationSecret: string;
}

export interface SignedLicenseArtifactResponseDto {
  success: boolean;
  deploymentId: string;
  activationState: ActivationState;
  artifact: SignedLicenseArtifact;
}

export type RuntimeLicenseState = 'VALID' | 'EXPIRED' | 'UNLICENSED' | 'SUSPENDED' | 'REVOKED' | 'INVALID_OR_UNAVAILABLE';

export interface EvaluatedLicenseState {
  state: RuntimeLicenseState;
  reason?: string;
  expiresAt?: string;
  startsAt?: string;
  payload?: SignedLicensePayload;
}

export interface LicenseExpiredErrorResponseDto {
  statusCode: number;
  error: string;
  message: string;
  code: 'LICENSE_EXPIRED';
  expiresAt?: string;
}

export interface LicenseUnavailableErrorResponseDto {
  statusCode: number;
  error: string;
  message: string;
  code: 'LICENSE_UNAVAILABLE';
}

export function evaluateLicenseStatus(
  payload: SignedLicensePayload | null | undefined,
  now: Date = new Date(),
): EvaluatedLicenseState {
  if (!payload || !payload.expiresAt || !payload.startsAt) {
    return {
      state: 'INVALID_OR_UNAVAILABLE',
      reason: 'Missing or malformed license payload',
    };
  }

  const startsAtDate = new Date(payload.startsAt);
  const expiresAtDate = new Date(payload.expiresAt);

  if (isNaN(startsAtDate.getTime()) || isNaN(expiresAtDate.getTime())) {
    return {
      state: 'INVALID_OR_UNAVAILABLE',
      reason: 'Invalid timestamp format in license payload',
    };
  }

  // 5-minute clock drift allowance for startsAt
  if (now.getTime() < startsAtDate.getTime() - 5 * 60 * 1000) {
    return {
      state: 'INVALID_OR_UNAVAILABLE',
      reason: 'License startsAt is in the future',
      startsAt: payload.startsAt,
      expiresAt: payload.expiresAt,
      payload,
    };
  }

  // Check deployment operational state precedence FIRST
  if (payload.deploymentState !== undefined && payload.deploymentState !== null) {
    const depState = String(payload.deploymentState);
    if (depState === 'SUSPENDED' || depState === ActivationState.SUSPENDED) {
      return {
        state: 'SUSPENDED',
        reason: 'Deployment has been operationally suspended by Control Plane',
        startsAt: payload.startsAt,
        expiresAt: payload.expiresAt,
        payload,
      };
    }

    if (depState === 'DECOMMISSIONED' || depState === ActivationState.DECOMMISSIONED) {
      return {
        state: 'REVOKED',
        reason: 'Deployment has been operationally decommissioned by Control Plane',
        startsAt: payload.startsAt,
        expiresAt: payload.expiresAt,
        payload,
      };
    }

    if (depState === 'PENDING' || depState === ActivationState.PENDING) {
      return {
        state: 'UNLICENSED',
        reason: 'Deployment is in PENDING activation state',
        startsAt: payload.startsAt,
        expiresAt: payload.expiresAt,
        payload,
      };
    }

    if (depState !== 'ACTIVE' && depState !== ActivationState.ACTIVE) {
      return {
        state: 'INVALID_OR_UNAVAILABLE',
        reason: `Unrecognized deployment operational state "${depState}"`,
        startsAt: payload.startsAt,
        expiresAt: payload.expiresAt,
        payload,
      };
    }
  }

  if (payload.status === LicenseStatus.SUSPENDED || (payload.status as any) === 'SUSPENDED') {
    return {
      state: 'SUSPENDED',
      reason: 'License has been suspended by Control Plane',
      startsAt: payload.startsAt,
      expiresAt: payload.expiresAt,
      payload,
    };
  }

  if (payload.status === LicenseStatus.REVOKED || (payload.status as any) === 'REVOKED') {
    return {
      state: 'REVOKED',
      reason: 'License has been revoked by Control Plane',
      startsAt: payload.startsAt,
      expiresAt: payload.expiresAt,
      payload,
    };
  }

  if (payload.status === LicenseStatus.EXPIRED || now.getTime() > expiresAtDate.getTime()) {
    return {
      state: 'EXPIRED',
      reason: 'License validity period has expired',
      startsAt: payload.startsAt,
      expiresAt: payload.expiresAt,
      payload,
    };
  }

  return {
    state: 'VALID',
    startsAt: payload.startsAt,
    expiresAt: payload.expiresAt,
    payload,
  };
}

export const DEV_LICENSE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEANIgAAK2sFhF0cEUhkO0hWrC3L+XBQ+FDe+mRXuaNHao=\n-----END PUBLIC KEY-----\n`;

function loadDevOnlySigningPrivateKey(): string {
  const isProdLike =
    typeof process !== 'undefined' &&
    (process.env.NODE_ENV === 'production' || process.env.NODE_ENV === 'staging');
  if (isProdLike && process.env.ALLOW_DEV_LICENSE_KEY !== 'true') {
    throw new Error(
      'Refusing to load dev licence signing key when NODE_ENV is production or staging.',
    );
  }
  const fromEnv =
    typeof process !== 'undefined' ? (process.env.DEV_LICENSE_PRIVATE_KEY || '').trim() : '';
  if (fromEnv) {
    return fromEnv.replace(/\\n/g, '\n');
  }
  if (typeof (globalThis as any).window !== 'undefined' || typeof process === 'undefined') {
    throw new Error('Dev licence signing key is not available in browser contexts.');
  }
  // Load via Node built-in module loader at runtime so bundlers (Next.js/webpack)
  // never statically resolve or embed packages/shared/dev/dev-license-key.ts.
  const getBuiltin = (process as any).getBuiltinModule;
  if (typeof getBuiltin !== 'function') {
    throw new Error('DEV_LICENSE_PRIVATE_KEY is unset and Node builtin loader is unavailable.');
  }
  const nodeFs = getBuiltin('node:fs');
  const nodePath = getBuiltin('node:path');
  const devFile = nodePath.resolve(__dirname, '..', 'dev', 'dev-license-key.ts');
  if (!nodeFs.existsSync(devFile)) {
    throw new Error(
      'Dev licence signing key file is absent (expected in production runtime images). Set DEV_LICENSE_PRIVATE_KEY for dev/test scripts.',
    );
  }
  const src = String(nodeFs.readFileSync(devFile, 'utf8'));
  const m = src.match(/-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/);
  if (!m) {
    throw new Error('Failed to read dev licence signing key from dev-only fixture.');
  }
  return `${m[0].replace(/\\n/g, '\n')}\n`;
}

export function generateDevSignedLicenseArtifact(
  overrides: Partial<SignedLicensePayload> = {},
): SignedLicenseArtifact {
  const payload: SignedLicensePayload = {
    licenseId: overrides.licenseId || 'dev-license-100',
    licenseFormatVersion: overrides.licenseFormatVersion || '1.0',
    product: LicenseProduct.OMNIGRC,
    status: overrides.status || LicenseStatus.ACTIVE,
    customerId: overrides.customerId || 'cust-dev-100',
    commercialAgreementId: overrides.commercialAgreementId || 'agr-dev-100',
    deploymentId: overrides.deploymentId || 'deploy-dev-100',
    organizationId: overrides.organizationId || 'org-dev-100',
    startsAt: overrides.startsAt || new Date(Date.now() - 86400000).toISOString(),
    expiresAt: overrides.expiresAt || new Date(Date.now() + 365 * 24 * 60 * 60 * 1000).toISOString(),
    maxDeployments: overrides.maxDeployments || 5,
    entitlements: overrides.entitlements || [
      { code: 'ISO27001', name: 'ISO 27001', enabled: true },
      { code: 'SOC2', name: 'SOC 2', enabled: true },
    ],
    issuedAt: overrides.issuedAt || new Date().toISOString(),
    keyId: overrides.keyId || 'arav-license-v1-2026',
  };

  const canonicalJson = jcsCanonicalize(payload);
  const devPrivKey = loadDevOnlySigningPrivateKey();
  const signature = crypto.sign(null, Buffer.from(canonicalJson, 'utf-8'), devPrivKey).toString('base64');

  return {
    formatVersion: '1.0',
    keyId: payload.keyId,
    algorithm: 'Ed25519',
    payload,
    signature,
  };
}

export interface VulnerabilityAssetDto {
  id: string;
  assetId: string;
  assetName?: string;
}

export interface PolicyCategoryDto {
  id: string;
  name: string;
  isDefault: boolean;
  policyCount: number;
}

export interface VulnerabilityDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  cveId?: string | null;
  title: string;
  description?: string | null;
  severity: VulnerabilitySeverity;
  status: VulnerabilityStatus;
  discoveredAt: Date | string;
  lastSeenAt: Date | string;
  remediationOwner: string;
  remediationOwnerId?: string | null;
  remediationOwnerName?: string | null;
  remediationOwnerEmail?: string | null;
  remediationOwnerRole?: string | null;
  remediationTeamName?: string | null;
  dueDate?: Date | string | null;
  remediationNotes?: string | null;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  affectedAssets?: VulnerabilityAssetDto[];
  evidences?: EvidenceDto[];
}

export interface PaginatedVulnerabilitiesDto {
  items: VulnerabilityDto[];
  total: number;
  page: number;
  limit: number;
}

export interface PolicyVersionDto {
  id: string;
  policyId: string;
  versionNumber: string;
  content: string;
  changeLog?: string | null;
  createdById: string;
  createdAt: Date | string;
}

export interface PolicyAttestationDto {
  id: string;
  organizationId: string;
  policyVersionId: string;
  userId: string;
  attestedAt: Date | string;
  ipAddress?: string | null;
}

export interface PolicyExceptionDto {
  id: string;
  organizationId: string;
  policyId: string;
  title: string;
  reason: string;
  requestedById: string;
  approvedById?: string | null;
  status: PolicyExceptionStatus;
  expiresAt?: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export type PolicyClassificationType = 'INTERNAL' | 'EXTERNAL' | 'PUBLIC' | 'PRIVATE';

export type PolicySharePermission = 'VIEW' | 'DOWNLOAD' | 'EDIT';

export interface PolicyShareDto {
  id: string;
  policyId: string;
  organizationId: string;
  sharedWithUserId: string;
  sharedWithUserName?: string;
  sharedWithUserEmail?: string;
  permission: PolicySharePermission;
  sharedByUserId: string;
  sharedByUserName?: string;
  createdAt: string;
  revokedAt?: string | null;
  revokedByUserId?: string | null;
  revokedByUserName?: string | null;
}

export interface PolicyDto {
  id: string;
  organizationId: string;
  code: string;
  title: string;
  description?: string | null;
  category: string;
  policyType?: PolicyClassificationType | string;
  status: PolicyStatus;
  ownerId: string;
  ownerName?: string | null;
  businessUnit?: string | null;
  departmentId?: string | null;
  targetFrameworks?: string[];
  publishedVersionId?: string | null;
  publishedVersion?: PolicyVersionDto | null;
  versions?: PolicyVersionDto[];
  effectiveDate?: Date | string | null;
  expiryDate?: Date | string | null;
  reviewDate?: Date | string | null;
  publishedAt?: Date | string | null;
  reviewCadenceDays: number;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface PaginatedPoliciesDto {
  items: PolicyDto[];
  total: number;
  page: number;
  limit: number;
}

export interface VendorAssessmentDto {
  id: string;
  organizationId: string;
  vendorId: string;
  title: string;
  score?: number | null;
  status: VendorAssessmentStatus;
  evaluatorId: string;
  riskId?: string | null;
  complianceTaskId?: string | null;
  completedAt?: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export type VendorLifecycleStage =
  | 'DRAFT'
  | 'INHERENT_RISK_ASSESSED'
  | 'DUE_DILIGENCE'
  | 'RISK_EVALUATION'
  | 'PENDING_APPROVAL'
  | 'APPROVED'
  | 'REJECTED'
  | 'ACTIVE_MONITORING'
  | 'REASSESSMENT'
  | 'OFFBOARDING'
  | 'DECOMMISSIONED';

export interface InherentRiskFactorsDto {
  dataSensitivity: 'PUBLIC' | 'INTERNAL' | 'CONFIDENTIAL' | 'RESTRICTED';
  dataVolume: 'NEGLIGIBLE' | 'MODERATE' | 'LARGE' | 'MASSIVE';
  systemAccess: 'NONE' | 'BATCH' | 'DIRECT_API' | 'PRIVILEGED_ADMIN';
  businessCriticality: 'NON_ESSENTIAL' | 'OPERATIONAL_SUPPORT' | 'SIGNIFICANT' | 'MISSION_CRITICAL';
  financialExposure: 'LOW' | 'MEDIUM' | 'HIGH' | 'VERY_HIGH';
  regulatoryExposure: 'UNREGULATED' | 'LOW' | 'MODERATE' | 'HIGH';
  subcontractorReliance: 'NONE' | 'LOW' | 'MODERATE' | 'HEAVY';
  serviceAvailabilityDependency?: 'STANDARD' | 'HIGH_AVAILABILITY' | 'REAL_TIME_CRITICAL';
  businessContinuityImpact?: 'NEGLIGIBLE' | 'MODERATE' | 'SEVERE';
  notes?: string;
}

export interface InherentRiskAssessmentResultDto {
  score: number;
  tier: VendorCriticality;
  factors: Record<string, { value: string; score: number; weight: number; contribution: number }>;
  rationale: string;
  recommendedDueDiligence: string;
  suggestedReviewCadenceDays: number;
  assessedAt: string;
  assessedBy?: string;
}

export interface ResidualRiskEvaluationResultDto {
  inherentRiskScore: number;
  inherentRiskTier: VendorCriticality;
  controlEffectivenessScore: number;
  residualRiskScore: number;
  residualRiskTier: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  justification: string;
  mitigatingControls: string[];
  findingsSummary: {
    total: number;
    open: number;
    resolved: number;
  };
  evaluatedAt: string;
  evaluatedBy?: string;
}

export interface VerifyVendorDocumentDto {
  verificationStatus: 'VERIFIED' | 'REJECTED';
  documentType?: 'SOC2' | 'ISO27001' | 'PEN_TEST' | 'BCP_DR' | 'CYBER_INSURANCE' | 'DPA' | 'OTHER';
  expiryDate?: string;
  reviewerNotes?: string;
  rejectionReason?: string;
}

export interface VendorOffboardingDto {
  accessRevoked: boolean;
  dataReturnedOrDestroyed: boolean;
  contractTerminated: boolean;
  auditEvidenceArchived: boolean;
  notes?: string;
  offboardedBy?: string;
}

export interface VerifyVendorAssessmentActionDto {
  verified: boolean;
  rejectionReason?: string;
  verificationNotes?: string;
}

export interface ApproveVendorRelationshipDto {
  approved: boolean;
  notes: string;
  conditionalTerms?: string;
}

export interface VendorDto {
  id: string;
  organizationId: string;
  name: string;
  description?: string | null;
  category?: string | null;
  criticality: VendorCriticality;
  status: VendorStatus;
  owner: string;
  department?: string | null;
  reviewCadenceDays: number;
  lastReviewedAt?: Date | string | null;
  nextReviewDate?: Date | string | null;
  websiteUrl?: string | null;
  dueDiligenceStatus?: string | null;
  businessPurpose?: string | null;
  serviceProvided?: string | null;
  countriesOfOperation?: string[] | null;
  dataClassification?: string | null;
  systemsAccessed?: string[] | null;
  contractValue?: number | null;
  contractRenewalDate?: string | null;
  subcontractors?: string[] | null;
  inherentRisk?: InherentRiskAssessmentResultDto | null;
  inherentRiskScore?: number | null;
  inherentRiskTier?: string | null;
  residualRiskScore?: number | null;
  residualRiskTier?: string | null;
  controlEffectivenessScore?: number | null;
  tprmData?: Record<string, any> | null;
  residualRisk?: ResidualRiskEvaluationResultDto | null;
  offboarding?: VendorOffboardingDto | null;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  assessments?: VendorAssessmentDto[];
  assetCount?: number;
  documentCount?: number;
  contactEmail?: string | null;
  contactPhone?: string | null;
  taxId?: string | null;
  importBatchId?: string | null;
}

export interface VendorDocumentDto {
  id: string;
  vendorId: string;
  evidenceId: string;
  attachedAt: Date | string;
  title: string;
  description?: string | null;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status: EvidenceStatus;
  scanStatus: EvidenceScanStatus;
  uploadedById: string;
  uploaderName?: string;
  verificationStatus?: 'PENDING_REVIEW' | 'VERIFIED' | 'REJECTED' | 'EXPIRED' | string | null;
  documentType?: string | null;
  expiryDate?: string | Date | null;
  expirationDate?: string | Date | null;
  verifiedByName?: string | null;
  reviewerNotes?: string | null;
  rejectionReason?: string | null;
  verifiedAt?: string | Date | null;
  verifiedById?: string | null;
}

export interface PaginatedVendorDocumentsDto {
  items: VendorDocumentDto[];
  total: number;
}

export type RagStatus = 'RED' | 'AMBER' | 'GREEN' | 'NEUTRAL';

export interface RagAssessment {
  status: RagStatus;
  label: string;
  score?: number | null;
  reason?: string;
  detail?: string;
  badgeClass?: string;
}

export interface PaginatedVendorsDto {
  items: VendorDto[];
  total: number;
  page: number;
  limit: number;
}

// Phase 12: Business Audit Management Enums & DTOs

export enum AuditPlanStatus {
  DRAFT = "DRAFT",
  PLANNED = "PLANNED",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  ARCHIVED = "ARCHIVED",
}

export enum AuditScheduleStatus {
  SCHEDULED = "SCHEDULED",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  CANCELLED = "CANCELLED",
}

export enum AuditAssessmentStatus {
  IN_PROGRESS = "IN_PROGRESS",
  UNDER_REVIEW = "UNDER_REVIEW",
  COMPLETED = "COMPLETED",
}

export enum AuditCheckResult {
  NOT_EVALUATED = "NOT_EVALUATED",
  COMPLIANT = "COMPLIANT",
  PARTIALLY_COMPLIANT = "PARTIALLY_COMPLIANT",
  NON_COMPLIANT = "NON_COMPLIANT",
  NOT_APPLICABLE = "NOT_APPLICABLE",
}

export enum FindingStatus {
  OPEN = "OPEN",
  IN_REMEDIATION = "IN_REMEDIATION",
  READY_FOR_VERIFICATION = "READY_FOR_VERIFICATION",
  VERIFIED = "VERIFIED",
  CLOSED = "CLOSED",
}

export enum CapaStatus {
  OPEN = "OPEN",
  IN_PROGRESS = "IN_PROGRESS",
  COMPLETED = "COMPLETED",
  VERIFIED = "VERIFIED",
  CLOSED = "CLOSED",
}

export enum CapaApplicability {
  UNASSESSED = "UNASSESSED",
  REQUIRED = "REQUIRED",
  NOT_REQUIRED = "NOT_REQUIRED",
}

export enum AuditFindingLifecycleAction {
  VERIFICATION_PASSED = "VERIFICATION_PASSED",
  VERIFICATION_REJECTED = "VERIFICATION_REJECTED",
  FINDING_REOPENED = "FINDING_REOPENED",
  STATUS_TRANSITIONED = "STATUS_TRANSITIONED",
}

export interface AuditFindingVerificationHistoryDto {
  id: string;
  organizationId: string;
  findingId: string;
  action: AuditFindingLifecycleAction;
  priorStatus: FindingStatus;
  newStatus: FindingStatus;
  actorId: string;
  actorName?: string | null;
  actorEmail?: string | null;
  reason?: string | null;
  notes?: string | null;
  createdAt: Date | string;
}

export interface AuditEvidenceDto {
  id: string;
  organizationId: string;
  checkItemId?: string | null;
  findingId?: string | null;
  fileName: string;
  fileUrl: string;
  fileSize?: number | null;
  mimeType?: string | null;
  uploadedById: string;
  createdAt: Date | string;
  scanStatus?: EvidenceScanStatus | string | null;
  status?: EvidenceStatus | string | null;
  checksum?: string | null;
}

export interface AuditCheckItemDto {
  id: string;
  organizationId: string;
  assessmentId: string;
  controlId?: string | null;
  controlName?: string | null;
  title: string;
  description?: string | null;
  result: AuditCheckResult;
  notes?: string | null;
  evidence?: AuditEvidenceDto[];
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface AuditCapaDto {
  id: string;
  organizationId: string;
  findingId: string;
  title: string;
  correctiveAction: string;
  preventiveAction?: string | null;
  ownerId: string;
  ownerName?: string | null;
  ownerEmail?: string | null;
  dueDate?: Date | string | null;
  status: CapaStatus;
  completedAt?: Date | string | null;
  verifiedById?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
}

export interface AuditFindingDto {
  id: string;
  organizationId: string;
  planId?: string | null;
  assessmentId: string;
  checkItemId?: string | null;
  title: string;
  description?: string | null;
  severity: VulnerabilitySeverity;
  status: FindingStatus;
  ownerId: string;
  ownerName?: string | null;
  ownerEmail?: string | null;
  dueDate?: Date | string | null;
  riskId?: string | null;
  remediationPlan?: string | null;
  capaRequired?: boolean;
  capaRationale?: string | null;
  verificationNotes?: string | null;
  verifiedById?: string | null;
  verifiedByName?: string | null;
  verifiedAt?: Date | string | null;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  capas?: AuditCapaDto[];
  evidence?: AuditEvidenceDto[];
  capaApplicability?: CapaApplicability;
  version?: number;
  verificationHistories?: AuditFindingVerificationHistoryDto[];
}

export interface AuditAssessmentDto {
  id: string;
  organizationId: string;
  auditPlanId: string;
  scheduleId?: string | null;
  title?: string | null;
  scopeDescription?: string | null;
  auditorId: string;
  auditorName?: string | null;
  auditorEmail?: string | null;
  status: AuditAssessmentStatus;
  score: number;
  summary?: string | null;
  startedAt: Date | string;
  completedAt?: Date | string | null;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  checkItems?: AuditCheckItemDto[];
  findings?: AuditFindingDto[];
  evidence?: AuditEvidenceDto[];
}

export interface AuditScheduleDto {
  id: string;
  organizationId: string;
  auditPlanId: string;
  scheduledStartDate: Date | string;
  scheduledEndDate: Date | string;
  leadAuditorId: string;
  status: AuditScheduleStatus;
  recurrence?: ObligationCadence | null;
  nextAuditDate?: Date | string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface AuditPlanScopeReferenceDto {
  id: string;
  frameworkReferenceId: string;
  identifier: string;
  title: string;
  type?: string;
  description?: string | null;
}

export interface AuditPlanDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  title: string;
  objective?: string | null;
  scope?: string | null;
  frameworkCode?: FrameworkCode | string | null;
  frameworkId?: string | null;
  frameworkVersionId?: string | null;
  frameworkName?: string | null;
  versionName?: string | null;
  ownerId: string;
  ownerName?: string | null;
  ownerEmail?: string | null;
  ownerRole?: string | null;
  teamName?: string | null;
  plannedStartDate?: Date | string | null;
  plannedEndDate?: Date | string | null;
  status: AuditPlanStatus;
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  schedules?: AuditScheduleDto[];
  assessments?: AuditAssessmentDto[];
  scopeReferences?: AuditPlanScopeReferenceDto[];
  version?: number;
}

/**
 * Resolves a human-readable display string for an owner, assignee, or auditor identity.
 * Fallbacks safely when owner is a raw UUID, unassigned, or external.
 */
export function formatOwnerDisplay(options: {
  ownerId?: string | null;
  ownerName?: string | null;
  ownerEmail?: string | null;
  teamName?: string | null;
  fallback?: string;
}): string {
  const { ownerId, ownerName, ownerEmail, teamName, fallback = 'Unassigned' } = options;
  if (ownerName && ownerName.trim()) {
    if (teamName && teamName.trim() && teamName.trim() !== ownerName.trim()) {
      return `${ownerName.trim()} (${teamName.trim()})`;
    }
    return ownerName.trim();
  }
  if (ownerEmail && ownerEmail.trim()) {
    if (teamName && teamName.trim()) {
      return `${ownerEmail.trim()} (${teamName.trim()})`;
    }
    return ownerEmail.trim();
  }
  if (teamName && teamName.trim()) {
    return teamName.trim();
  }
  if (!ownerId || !ownerId.trim()) {
    return fallback;
  }
  const trimmed = ownerId.trim();
  // Check if ownerId is a raw UUID (8-4-4-4-12 hex chars)
  const isUuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(trimmed);
  if (isUuid) {
    // If it's a UUID and was not resolved to a user name/email in the org, do not display raw UUID
    return fallback;
  }
  return trimmed;
}

export interface AuditPlanQueryDto {
  page?: number;
  limit?: number;
  status?: AuditPlanStatus;
  search?: string;
  frameworkId?: string;
  frameworkCode?: string;
  frameworkReferenceId?: string;
}

export interface PaginatedAuditPlansDto {
  items: AuditPlanDto[];
  total: number;
  page: number;
  limit: number;
}

export interface AuditSummaryDto {
  total: number;
  inProgress: number;
  completed: number;
  planned: number;
  draft: number;
  archived: number;
  findingsTotal: number;
  findingsOpen: number;
  capaOpen: number;
}

export interface PaginatedAuditFindingsDto {
  items: AuditFindingDto[];
  total: number;
  page: number;
  limit: number;
}

/**
 * Authoritative Audit Score Definition:
 * COMPLIANT / (TOTAL_CHECK_ITEMS - NOT_APPLICABLE_CHECK_ITEMS) * 100
 * Explicitly handles the zero-applicable-items case (returns 0).
 */
export function calculateAuditScore(items: { result: AuditCheckResult }[]): number {
  if (!items || items.length === 0) return 0;
  const applicableItems = items.filter((i) => i.result !== AuditCheckResult.NOT_APPLICABLE);
  if (applicableItems.length === 0) return 0;
  const compliantCount = items.filter((i) => i.result === AuditCheckResult.COMPLIANT).length;
  return Number(((compliantCount / applicableItems.length) * 100).toFixed(2));
}

// Phase 13: Authoritative Metrics DTO Interfaces

export interface AssetMetricsDto {
  total: number;
  criticalityHighCount: number;
  managedCount: number;
  unmanagedCount: number;
  byEnvironment: Record<string, number>;
  byType: Record<string, number>;
}

export interface VulnerabilityMetricsDto {
  total: number;
  openCount: number;
  overdueCount: number;
  resolvedCount: number;
  riskAcceptedCount: number;
  bySeverity: Record<string, number>;
  isAvailable?: boolean;
}

export interface PolicyMetricsDto {
  total: number;
  publishedCount: number;
  overdueReviewCount: number;
  pendingExceptionsCount?: number;
  byStatus: Record<string, number>;
  isAvailable?: boolean;
}

export interface VendorMetricsDto {
  total: number;
  requiringReviewCount: number;
  assessmentsOverdueCount: number;
  byCriticality: Record<string, number>;
  byStatus: Record<string, number>;
  isAvailable?: boolean;
}

export interface ObligationMetricsDto {
  total: number;
  upcomingCount: number;
  overdueCount: number;
  completedCount: number;
  completionRate: number;
  isAvailable?: boolean;
}

export interface ActiveAuditAssessmentDto {
  id: string;
  planTitle: string;
  status: string;
  score: number;
}

export interface AuditMetricsDto {
  totalPlans: number;
  assessmentCount: number;
  overallAuditScore: number;
  findingsTotal: number;
  findingsOpenCount: number;
  findingsOverdueCount: number;
  capaOpenCount: number;
  byPlanStatus: Record<string, number>;
  findingsBySeverity: Record<string, number>;
  byCapaStatus?: Record<string, number>;
  activeAssessments?: ActiveAuditAssessmentDto[];
  isAvailable?: boolean;
}

export interface RiskMetricsDto {
  totalOpen: number;
  byScoreBand: {
    HIGH: number;
    MEDIUM: number;
    LOW: number;
  };
  byStatus: Record<string, number>;
  heatmap?: HeatmapSummaryDto;
  highSeverityRisks?: RiskHeatmapItemDto[];
  isAvailable?: boolean;
}

export interface ControlCoverageMetricsDto {
  total: number;
  covered: number;
  partial: number;
  notCovered: number;
  coveragePercentage: number;
  isAvailable?: boolean;
}

export type FrameworkCalculationStatus = 'COMPLETE' | 'PARTIAL' | 'UNAVAILABLE' | 'EMPTY';

export interface EntitledFrameworkCoverageSummaryDto {
  frameworkId: string;
  code: string;
  name: string;
  totalReferences: number;
  covered: number;
  partial: number;
  notCovered: number;
  coveragePercentage: number;
  status?: FrameworkCalculationStatus;
  errorMessage?: string;
}

export interface AttentionItemDto {
  id: string;
  domain: 'VULNERABILITY' | 'OBLIGATION' | 'AUDIT_FINDING' | 'CAPA' | 'POLICY' | 'VENDOR';
  title: string;
  severityOrPriority: string;
  dueDate?: string | null;
  targetView: string;
}

export interface OverviewMetricsDto {
  timestamp: string;
  organizationId: string;
  assets: AssetMetricsDto;
  vulnerabilities: VulnerabilityMetricsDto;
  policies: PolicyMetricsDto;
  vendors: VendorMetricsDto;
  obligations: ObligationMetricsDto;
  audits: AuditMetricsDto;
  risks: RiskMetricsDto;
  controls: ControlCoverageMetricsDto;
  frameworkCoverage: EntitledFrameworkCoverageSummaryDto[];
  frameworkCoverageStatus?: FrameworkCalculationStatus;
  attentionRequired?: AttentionItemDto[];
}

// Phase 14: Executive Dashboard & Configurable Widget System DTOs

export interface WidgetLayoutItem {
  id: string;
  visible: boolean;
  position: number;
}

export interface UserDashboardPreferenceDto {
  id: string;
  userId: string;
  organizationId: string;
  configJson: {
    version: number;
    layout: WidgetLayoutItem[];
  };
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface UpdateDashboardPreferenceDto {
  layout: WidgetLayoutItem[];
}

export const DEFAULT_WIDGET_LAYOUT: WidgetLayoutItem[] = [
  { id: 'risk_overview', visible: true, position: 0 },
  { id: 'risk_heatmap', visible: true, position: 1 },
  { id: 'entitled_framework_coverage', visible: true, position: 2 },
  { id: 'open_findings_by_severity', visible: true, position: 3 },
  { id: 'compliance_obligations', visible: true, position: 4 },
  { id: 'audit_readiness', visible: true, position: 5 },
  { id: 'vulnerability_posture', visible: true, position: 6 },
  { id: 'policy_governance', visible: true, position: 7 },
  { id: 'vendor_risk', visible: true, position: 8 },
  { id: 'asset_inventory', visible: true, position: 9 },
];

// Phase 15: Reporting & Exports Enums & DTOs

export enum ReportType {
  EXECUTIVE_GRC_POSTURE = "executive_grc_posture",
  VULNERABILITY_REPORT = "vulnerability_report",
  ASSET_INVENTORY_REPORT = "asset_inventory_report",
  POLICY_GOVERNANCE_REPORT = "policy_governance_report",
  VENDOR_RISK_REPORT = "vendor_risk_report",
  COMPLIANCE_OBLIGATION_REPORT = "compliance_obligation_report",
  BUSINESS_AUDIT_REPORT = "business_audit_report",
  RISK_REGISTER_REPORT = "risk_register_report",

  // Phase 4B: Workbook-required reports (Reports sheet criteria)
  // Audit Management
  AUDIT_STATUS_SUMMARY = "audit_status_summary",
  AUDIT_FINDINGS = "audit_findings",
  AUDIT_COMPLIANCE_CLOSURE = "audit_compliance_closure",

  // Policy Management
  POLICY_STATUS = "policy_status",
  POLICY_REVIEW_EXPIRY = "policy_review_expiry",
  POLICY_ACKNOWLEDGEMENT = "policy_acknowledgement",

  // Risk Management
  RISK_HEATMAP = "risk_heatmap",
  RISK_TREATMENT_AGEING = "risk_treatment_ageing",

  // Vendor Management
  VENDOR_ASSESSMENT = "vendor_assessment",
  VENDOR_REVIEW_RENEWAL = "vendor_review_renewal",

  // Vulnerability Management
  VULNERABILITY_SUMMARY = "vulnerability_summary",
  VULNERABILITY_SLA_AGEING = "vulnerability_sla_ageing",

  // Incident Management
  INCIDENT_SUMMARY = "incident_summary",
  INCIDENT_SLA_AGEING = "incident_sla_ageing",
  INCIDENT_RCA_CLOSURE = "incident_rca_closure",
}

export type ExportFormat = "csv" | "xlsx";

export interface ReportColumnDto {
  key: string;
  header: string;
  dataType?: "string" | "number" | "date" | "boolean" | "badge";
}

export interface ReportMetaDto {
  id: ReportType;
  title: string;
  category: string;
  description: string;
  supportedFilters: string[];
  allowlistedSortFields: string[];
  defaultSortBy?: string;
  defaultSortDirection?: "asc" | "desc";
  exportFormats: ExportFormat[];
  columns: ReportColumnDto[];
}

export interface ReportQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  sortBy?: string;
  sortDirection?: "asc" | "desc";
  status?: string;
  severity?: VulnerabilitySeverity | string;
  criticality?: AssetCriticality | VendorCriticality | string;
  environment?: AssetEnvironment | string;
  type?: AssetType | string;
  cadence?: ObligationCadence | string;
  scoreBand?: RiskScoreBand | string;
  overdue?: boolean;
  upcoming?: boolean;
  overdueReview?: boolean;
  requiringReview?: boolean;
  assetId?: string;
  frameworkId?: string;
  frameworkCode?: string;
  frameworkReferenceId?: string;
  format?: ExportFormat;
}

export interface ReportResponseDto<T = any> {
  reportType: ReportType;
  generatedAt: string;
  organizationId: string;
  appliedFilters: Record<string, any>;
  total: number;
  page: number;
  limit: number;
  data: T[];
}

// Phase 17: GRC Workspace Expansion DTOs

export enum IncidentSeverity {
  CRITICAL = "CRITICAL",
  HIGH = "HIGH",
  MEDIUM = "MEDIUM",
  LOW = "LOW",
}

export enum IncidentStatus {
  OPEN = "OPEN",
  IN_INVESTIGATION = "IN_INVESTIGATION",
  IN_PROGRESS = "IN_PROGRESS",
  CONTAINED = "CONTAINED",
  RESOLVED = "RESOLVED",
  CLOSED = "CLOSED",
}

export interface IncidentDto {
  id: string;
  organizationId: string;
  departmentId?: string | null;
  projectId?: string | null;
  title: string;
  description?: string | null;
  category?: string | null;
  priority?: string | null;
  severity: IncidentSeverity;
  status: IncidentStatus;
  owner?: string | null;
  businessUnit?: string | null;
  detectedAt: Date | string;
  containedAt?: Date | string | null;
  resolvedAt?: Date | string | null;
  dueDate?: Date | string | null;
  rootCause?: string | null;
  investigationDetails?: string | null;
  affectedAssetId?: string | null;
  affectedAssetName?: string | null;
  actions?: IncidentActionDto[];
  createdById: string;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface IncidentActionDto {
  id: string;
  organizationId: string;
  incidentId: string;
  title: string;
  description?: string | null;
  actionType: string;
  owner: string;
  dueDate?: string | null;
  status: string;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateIncidentActionDto {
  title: string;
  description?: string;
  actionType?: string;
  owner: string;
  dueDate?: string;
  status?: string;
}

export interface UpdateIncidentActionDto {
  title?: string;
  description?: string;
  actionType?: string;
  owner?: string;
  dueDate?: string;
  status?: string;
}

export interface CreateIncidentDto {
  title: string;
  description?: string;
  category?: string;
  priority?: string;
  severity?: IncidentSeverity;
  status?: IncidentStatus;
  owner?: string;
  businessUnit?: string;
  detectedAt?: Date | string;
  containedAt?: Date | string;
  resolvedAt?: Date | string;
  dueDate?: Date | string;
  rootCause?: string;
  investigationDetails?: string;
  affectedAssetId?: string;
  departmentId?: string;
  projectId?: string;
}

export interface UpdateIncidentDto {
  title?: string;
  description?: string;
  category?: string;
  priority?: string;
  severity?: IncidentSeverity;
  status?: IncidentStatus;
  owner?: string;
  businessUnit?: string;
  detectedAt?: Date | string;
  containedAt?: Date | string | null;
  resolvedAt?: Date | string | null;
  dueDate?: Date | string | null;
  rootCause?: string;
  investigationDetails?: string;
  affectedAssetId?: string | null;
  departmentId?: string;
  projectId?: string;
}

export interface IncidentQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  category?: string;
  priority?: string;
  severity?: IncidentSeverity;
  status?: IncidentStatus;
}

export interface PaginatedIncidentsDto {
  items: IncidentDto[];
  total: number;
  page: number;
  limit: number;
}

export interface RemediationActionDto {
  id: string;
  sourceType: 'AUDIT_CAPA' | 'VULNERABILITY' | 'RISK_TREATMENT' | 'INCIDENT_ACTION' | 'VENDOR_ACTION';
  sourceId: string;
  title: string;
  description?: string | null;
  organizationId: string;
  owner?: string | null;
  status: string;
  priorityOrSeverity: string;
  dueDate?: Date | string | null;
  isOverdue: boolean;
  originatingDomain: 'Audit' | 'Vulnerability' | 'Risk' | 'Incident' | 'Vendor';
  sourceReferenceUrl: string;
}

export interface RemediationQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  status?: string;
  owner?: string;
  overdueOnly?: boolean;
  sourceType?: 'AUDIT_CAPA' | 'VULNERABILITY' | 'RISK_TREATMENT' | 'INCIDENT_ACTION' | 'VENDOR_ACTION';
}

export interface PaginatedRemediationActionsDto {
  items: RemediationActionDto[];
  total: number;
  page: number;
  limit: number;
}

export interface VendorQuestionnaireDto {
  id: string;
  organizationId: string;
  title: string;
  description?: string | null;
  version: string;
  status: string;
  questions: any[];
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateVendorQuestionnaireDto {
  title: string;
  description?: string;
  version?: string;
  questions: Array<{
    id: string;
    text: string;
    type: 'TEXT' | 'BOOLEAN' | 'CHOICE' | 'FILE';
    required: boolean;
    options?: string[];
  }>;
}

export interface VendorQuestionnaireSubmissionDto {
  id: string;
  organizationId: string;
  vendorId: string;
  questionnaireId: string;
  questionnaireTitle?: string;
  questionnaireVersion?: string;
  assessmentId?: string | null;
  status: string;
  answers: any;
  submittedAt?: string | null;
  submittedBy?: string | null;
  reviewedAt?: string | null;
  reviewedById?: string | null;
  reviewNotes?: string | null;
  score?: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface SubmitVendorQuestionnaireDto {
  answers: Array<{
    questionId: string;
    answer: any;
    comments?: string;
  }>;
  submittedBy?: string;
  assessmentId?: string;
}

export interface VendorAssessmentActionDto {
  id: string;
  organizationId: string;
  assessmentId: string;
  title: string;
  description?: string | null;
  actionType: string;
  owner: string;
  dueDate?: string | null;
  status: string;
  completedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface CreateVendorAssessmentActionDto {
  title: string;
  description?: string;
  actionType?: string;
  owner: string;
  dueDate?: string;
  status?: string;
}

export interface PolicyAttestationSummaryDto {
  policyId: string;
  policyCode: string;
  policyTitle: string;
  versionId: string;
  versionNumber: string;
  totalEligibleUsers: number;
  attestedUsersCount: number;
  pendingUsersCount: number;
  compliancePercentage: number;
  attestations: any[];
}

export interface EvidenceVaultItemDto {
  id: string;
  title: string;
  description?: string | null;
  sourceDomain: 'AUDIT' | 'CONTROL' | 'POLICY' | 'TASK' | 'INCIDENT';
  sourceEntityId?: string | null;
  evidenceUrl: string;
  fileSize?: number | null;
  mimeType?: string | null;
  uploadedById?: string | null;
  createdAt: Date | string;
  associatedReference?: string | null;
}

export interface EvidenceVaultQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  domain?: 'AUDIT' | 'CONTROL' | 'POLICY' | 'TASK' | 'INCIDENT' | 'VULNERABILITY' | 'VENDOR' | string;
  evidenceType?: EvidenceType;
  status?: EvidenceStatus;
  resourceType?: string;
  frameworkReferenceId?: string;
  frameworkId?: string;
}

export interface PaginatedEvidenceVaultDto {
  items: EvidenceVaultItemDto[];
  total: number;
  page: number;
  limit: number;
}

export interface FrameworkClauseItemDto {
  id: string;
  frameworkId: string;
  code: string;
  title: string;
  description?: string | null;
}

export interface FrameworkItemDto {
  id: string;
  code: string;
  name: string;
  description?: string | null;
  version?: string | null;
  isSystem: boolean;
  organizationId?: string | null;
  clausesCount: number;
  clauses?: FrameworkClauseItemDto[];
  createdAt: Date | string;
}

export interface CustomFrameworkImportDto {
  code: string;
  name: string;
  description?: string;
  version?: string;
  clauses: Array<{
    code: string;
    title: string;
    description?: string;
  }>;
}

export interface IntegrationConnectorDto {
  id: string;
  name: string;
  category: 'EMAIL' | 'COLLABORATION' | 'AI_LLM' | 'SIEM_LOGS';
  status: 'CONFIGURED' | 'AVAILABLE' | 'NOT_CONFIGURED';
  description: string;
  details?: Record<string, any>;
}

export interface MsspClientSummaryDto {
  id: string;
  name: string;
  type: OrgType;
  primaryRegion: string;
  primaryFramework?: string | null;
  createdAt: string;
  userCount: number;
  openRiskCount: number;
  openIncidentCount: number;
  complianceCompletionRate: number;
}

// Phase 2: Organization Hierarchy & Selective Access DTOs
export interface DepartmentDto {
  id: string;
  organizationId: string;
  name: string;
  code?: string | null;
  description?: string | null;
  createdAt: string;
  updatedAt: string;
  projectsCount?: number;
  membersCount?: number;
}

export interface CreateDepartmentDto {
  name: string;
  code?: string;
  description?: string;
}

export interface UpdateDepartmentDto {
  name?: string;
  code?: string;
  description?: string;
}

export interface ProjectDto {
  id: string;
  organizationId: string;
  departmentId: string;
  departmentName?: string;
  name: string;
  code?: string | null;
  description?: string | null;
  status: 'ACTIVE' | 'ARCHIVED' | 'COMPLETED';
  createdAt: string;
  updatedAt: string;
  assignedUsersCount?: number;
}

export interface CreateProjectDto {
  departmentId: string;
  name: string;
  code?: string;
  description?: string;
  status?: 'ACTIVE' | 'ARCHIVED' | 'COMPLETED';
}

export interface UpdateProjectDto {
  name?: string;
  code?: string;
  description?: string;
  status?: 'ACTIVE' | 'ARCHIVED' | 'COMPLETED';
}

export interface OrganizationMemberDto {
  id: string;
  userId: string;
  organizationId: string;
  name?: string;
  email?: string;
  role: Role;
  productAccessStatus: ProductAccessStatus;
  status: ProductAccessStatus;
  grantedAt: string;
  revokedAt?: string | null;
  revokedById?: string | null;
  user: {
    id: string;
    email: string;
    firstName?: string | null;
    lastName?: string | null;
  };
  departments: Array<{ id: string; name: string }>;
  projects: Array<{ id: string; name: string }>;
}

export interface UpdateMemberAccessDto {
  role?: Role;
  productAccessStatus?: ProductAccessStatus;
  departmentIds?: string[];
  projectIds?: string[];
}

export interface OrganizationEntitlementDetailDto {
  id: string;
  frameworkId: string;
  frameworkCode: string;
  frameworkName: string;
  versionId?: string | null;
  versionName?: string | null;
  status: string;
  expiresAt?: string | null;
  source?: string | null;
}

export interface OrganizationDetailsDto {
  id: string;
  name: string;
  type: OrgType | string;
  parentOrganizationId?: string | null;
  primaryRegion: string;
  primaryFramework?: string | null;
  slackWebhookUrl?: string | null;
  description?: string | null;
  industry?: string | null;
  businessActivities?: string | null;
  registeredAddress?: string | null;
  contactEmail?: string | null;
  contactPhone?: string | null;
  logoUrl?: string | null;
  onboardingCompleted: boolean;
  createdAt: string;
  licenseState: string;
  isReadOnly: boolean;
  activeMemberCount: number;
  departmentCount: number;
  projectCount: number;
  entitlements: OrganizationEntitlementDetailDto[];
}

export interface UpdateOrganizationDetailsDto {
  name?: string;
  primaryRegion?: string;
  primaryFramework?: string;
  slackWebhookUrl?: string;
  description?: string;
  industry?: string;
  businessActivities?: string;
  registeredAddress?: string;
  contactEmail?: string;
  contactPhone?: string;
  logoUrl?: string;
}


// --------------------------------------------------
// PHASE 3 — UNIVERSAL EVIDENCE & PROOF VAULT TYPES
// --------------------------------------------------

export enum EvidenceType {
  DOCUMENT = "DOCUMENT",
  SPREADSHEET = "SPREADSHEET",
  IMAGE = "IMAGE",
  CONFIG_EXPORT = "CONFIG_EXPORT",
  SYSTEM_LOG = "SYSTEM_LOG",
  CERTIFICATE = "CERTIFICATE",
  EXTERNAL_LINK = "EXTERNAL_LINK",
  OTHER = "OTHER",
}

export enum EvidenceStatus {
  PENDING = "PENDING",
  ACTIVE = "ACTIVE",
  QUARANTINED = "QUARANTINED",
  ARCHIVED = "ARCHIVED",
  DELETED = "DELETED",
}

export enum EvidenceScanStatus {
  PENDING_SCAN = "PENDING_SCAN",
  CLEAN = "CLEAN",
  QUARANTINED = "QUARANTINED",
  SCAN_FAILED = "SCAN_FAILED",
}

export interface ResourceAssociationDto {
  resourceType: 'CONTROL' | 'RISK' | 'POLICY' | 'AUDIT_CHECK' | 'AUDIT_FINDING' | 'VENDOR' | 'VULNERABILITY' | 'INCIDENT';
  resourceId: string;
  resourceTitle?: string;
}

export interface EvidenceDto {
  id: string;
  organizationId: string;
  title: string;
  description?: string | null;
  evidenceType: EvidenceType;
  fileName: string;
  fileSize: number;
  mimeType: string;
  storageKey: string;
  checksum?: string | null;
  status: EvidenceStatus;
  scanStatus: EvidenceScanStatus;
  uploadedById: string;
  uploaderName?: string;
  retentionUntil?: string | null;
  createdAt: string;
  updatedAt: string;
  associations: ResourceAssociationDto[];
  frameworkReferences?: Array<{ id: string; identifier: string; title: string; frameworkCode?: string; frameworkName?: string }>;
}

export interface CreateEvidenceUploadDto {
  title: string;
  description?: string;
  evidenceType?: EvidenceType;
  targetResourceType?: 'CONTROL' | 'RISK' | 'POLICY' | 'AUDIT_CHECK' | 'AUDIT_FINDING' | 'VENDOR' | 'VULNERABILITY' | 'INCIDENT';
  targetResourceId?: string;
  frameworkReferenceId?: string;
  retentionDays?: number;
}

export interface AttachEvidenceDto {
  evidenceId: string;
  resourceType: 'CONTROL' | 'RISK' | 'POLICY' | 'AUDIT_CHECK' | 'AUDIT_FINDING' | 'VENDOR' | 'VULNERABILITY' | 'INCIDENT';
  resourceId: string;
}

export interface TargetResourceItemDto {
  id: string;
  name: string;
  code?: string;
  type: string;
  details?: string;
}


export interface PaginatedEvidenceDto {
  items: EvidenceDto[];
  total: number;
  page: number;
  limit: number;
}

export interface ControlEvidenceAssociationDto {
  id: string;
  controlId: string;
  evidenceId: string;
  attachedAt: string;
  title: string;
  description?: string | null;
  evidenceType: EvidenceType;
  fileName: string;
  fileSize: number;
  mimeType: string;
  status: EvidenceStatus;
  scanStatus: EvidenceScanStatus;
  checksum?: string | null;
  uploadedById: string;
  uploaderName?: string;
  isValidComplianceEvidence: boolean;
}

export interface PaginatedControlEvidenceAssociationsDto {
  items: ControlEvidenceAssociationDto[];
  total: number;
  page: number;
  limit: number;
}

export interface AttachControlEvidenceDto {
  evidenceId: string;
}

export interface ControlEvidenceQueryDto {
  page?: number;
  limit?: number;
  search?: string;
}

// --------------------------------------------------
// PHASE 3 INCREMENT 4 — CONTROL TESTING TYPES
// --------------------------------------------------

export type ControlEffectivenessStatus =
  | 'EFFECTIVE'
  | 'PARTIALLY_EFFECTIVE'
  | 'INEFFECTIVE'
  | 'NOT_TESTED'
  | 'NOT_APPLICABLE';

export interface ControlTestFindingSummaryDto {
  id: string;
  title: string;
  severity: VulnerabilitySeverity;
  status: FindingStatus;
}

export interface ControlTestEvidenceSummaryDto {
  id: string;
  title: string;
  fileName: string;
  scanStatus: EvidenceScanStatus;
  status: EvidenceStatus;
}

export interface ControlTestExecutionDto {
  id: string;
  organizationId: string;
  controlId: string;
  assessmentId: string;
  assessmentTitle?: string;
  assessmentStatus: AuditAssessmentStatus;
  auditPlanId: string;
  auditPlanTitle: string;
  frameworkCode?: string | null;
  title: string;
  description?: string | null;
  result: AuditCheckResult;
  notes?: string | null;
  auditorId?: string | null;
  createdById: string;
  createdByName?: string | null;
  createdAt: string;
  updatedAt: string;
  findingsCount: number;
  evidenceCount: number;
  findings: ControlTestFindingSummaryDto[];
  evidence: ControlTestEvidenceSummaryDto[];
}

export interface ControlTestingSummaryDto {
  totalTests: number;
  effectiveCount: number;
  partiallyEffectiveCount: number;
  ineffectiveCount: number;
  notEvaluatedCount: number;
  notApplicableCount: number;
  overallEffectiveness: ControlEffectivenessStatus;
  latestTestResult: AuditCheckResult | null;
  latestTestedAt: string | null;
}

export interface PaginatedControlTestsDto {
  items: ControlTestExecutionDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  summary: ControlTestingSummaryDto;
}

export interface CreateControlTestDto {
  assessmentId: string;
  title?: string;
  description?: string;
  result?: AuditCheckResult;
  notes?: string;
}

export interface ControlTestQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  result?: AuditCheckResult;
  assessmentId?: string;
}


// --------------------------------------------------
// PHASE 4 — UNIVERSAL APPROVAL & DECISION ENGINE TYPES
// --------------------------------------------------

export enum ApprovalWorkflowStatus {
  ACTIVE = "ACTIVE",
  INACTIVE = "INACTIVE",
}

export enum ApprovalInstanceStatus {
  DRAFT = "DRAFT",
  PENDING = "PENDING",
  IN_REVIEW = "IN_REVIEW",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
  CHANGES_REQUESTED = "CHANGES_REQUESTED",
  CANCELLED = "CANCELLED",
}

export enum ApprovalStepStatus {
  PENDING = "PENDING",
  ACTIVE = "ACTIVE",
  APPROVED = "APPROVED",
  REJECTED = "REJECTED",
  CHANGES_REQUESTED = "CHANGES_REQUESTED",
  SKIPPED = "SKIPPED",
}

export enum ApproverType {
  ROLE = "ROLE",
  DEPARTMENT = "DEPARTMENT",
  PROJECT = "PROJECT",
  SPECIFIC_USER = "SPECIFIC_USER",
  ORGANIZATION_AUTHORITY = "ORGANIZATION_AUTHORITY",
}

export enum DecisionAction {
  APPROVE = "APPROVE",
  REJECT = "REJECT",
  REQUEST_CHANGES = "REQUEST_CHANGES",
}

export interface ApprovalWorkflowStepDto {
  id?: string;
  stepNumber: number;
  name: string;
  approverType: ApproverType;
  targetRole?: Role | null;
  targetDepartmentId?: string | null;
  targetProjectId?: string | null;
  specificUserId?: string | null;
  dueDays?: number | null;
}

export interface ApprovalWorkflowDto {
  id: string;
  organizationId: string;
  name: string;
  description?: string | null;
  applicableResourceType: string;
  status: ApprovalWorkflowStatus;
  allowSelfApproval: boolean;
  steps: ApprovalWorkflowStepDto[];
  createdAt: string;
  updatedAt: string;
}

export interface CreateApprovalWorkflowDto {
  name: string;
  description?: string;
  applicableResourceType: string;
  allowSelfApproval?: boolean;
  steps: Array<{
    stepNumber: number;
    name: string;
    approverType: ApproverType;
    targetRole?: Role;
    targetDepartmentId?: string;
    targetProjectId?: string;
    specificUserId?: string;
    dueDays?: number;
  }>;
}

export interface ApprovalInstanceStepDto {
  id: string;
  stepNumber: number;
  name: string;
  approverType: ApproverType;
  targetRole?: Role | null;
  targetDepartmentId?: string | null;
  targetProjectId?: string | null;
  specificUserId?: string | null;
  status: ApprovalStepStatus;
  activatedAt?: string | null;
  completedAt?: string | null;
}

export interface ApprovalDecisionDto {
  id: string;
  organizationId: string;
  approvalInstanceId: string;
  stepId?: string | null;
  actorId: string;
  actorName?: string;
  action: DecisionAction;
  comment?: string | null;
  createdAt: string;
}

export enum ApprovalPurpose {
  POLICY_APPROVAL = "POLICY_APPROVAL",
  POLICY_EXCEPTION = "POLICY_EXCEPTION",
  RISK_ACCEPTANCE = "RISK_ACCEPTANCE",
  RISK_TREATMENT = "RISK_TREATMENT",
  CONTROL_SIGNOFF = "CONTROL_SIGNOFF",
  FINDING_VERIFICATION = "FINDING_VERIFICATION",
  FINDING_CLOSURE = "FINDING_CLOSURE",
  VENDOR_ASSESSMENT = "VENDOR_ASSESSMENT",
  VULNERABILITY_REMEDIATION = "VULNERABILITY_REMEDIATION",
  VULNERABILITY_RISK_ACCEPTANCE = "VULNERABILITY_RISK_ACCEPTANCE",
  INCIDENT_RESOLUTION = "INCIDENT_RESOLUTION",
  INCIDENT_CLOSURE = "INCIDENT_CLOSURE",
  EVIDENCE_VERIFICATION = "EVIDENCE_VERIFICATION",
}

export interface ApprovalInstanceDto {
  id: string;
  organizationId: string;
  workflowId?: string | null;
  title: string;
  description?: string | null;
  resourceType: string;
  resourceId: string;
  resourceTitle?: string;
  requesterId: string;
  requesterName?: string;
  status: ApprovalInstanceStatus;
  purpose?: ApprovalPurpose | null;
  currentStepNumber: number;
  dueAt?: string | null;
  frameworkReferenceId?: string | null;
  createdAt: string;
  updatedAt: string;
  completedAt?: string | null;
  canUserApprove?: boolean;
  steps: ApprovalInstanceStepDto[];
  decisions: ApprovalDecisionDto[];
}

export interface CreateApprovalInstanceDto {
  workflowId?: string;
  title: string;
  description?: string;
  resourceType: 'CONTROL' | 'RISK' | 'POLICY' | 'AUDIT_FINDING' | 'AUDIT_ASSESSMENT' | 'EVIDENCE' | 'VENDOR_ASSESSMENT' | 'VULNERABILITY' | 'INCIDENT' | 'POLICY_EXCEPTION' | 'CONTROL_MAPPING' | 'CONSENT_NOTICE' | 'PURPOSE_REUSE' | 'RETENTION_REVIEW' | 'BREACH_DECISION' | 'DATA_FINDING_ACTION' | 'ACCESS_REQUEST';
  resourceId: string;
  purpose?: ApprovalPurpose;
  frameworkReferenceId?: string;
  dueDays?: number;
}

export interface MakeApprovalDecisionDto {
  action: DecisionAction;
  comment?: string;
}

export interface ApprovalQueryDto {
  page?: number;
  limit?: number;
  search?: string;
  status?: ApprovalInstanceStatus;
  resourceType?: string;
  assignedToMe?: boolean;
  submittedByMe?: boolean;
}

export interface PaginatedApprovalsDto {
  items: ApprovalInstanceDto[];
  total: number;
  page: number;
  limit: number;
}

// --------------------------------------------------
// PHASE 6 — END-TO-END WORKFLOW UNIFICATION DTOs
// --------------------------------------------------

export enum FindingConversionType {
  COMPLIANCE_TASK = "COMPLIANCE_TASK",
  RISK = "RISK",
  POLICY_EXCEPTION = "POLICY_EXCEPTION",
  CONTROL_MAPPING = "CONTROL_MAPPING",
  CONSENT_NOTICE = "CONSENT_NOTICE",
  PURPOSE_REUSE = "PURPOSE_REUSE",
  RETENTION_REVIEW = "RETENTION_REVIEW",
  BREACH_DECISION = "BREACH_DECISION",
  DATA_FINDING_ACTION = "DATA_FINDING_ACTION",
  ACCESS_REQUEST = "ACCESS_REQUEST",
}

export interface ConvertFindingToActionDto {
  conversionType: FindingConversionType;
  title?: string;
  description?: string;
  controlId?: string;
  frameworkReferenceId?: string;
  dueDate?: string;
  owner?: string;
  likelihood?: number;
  impact?: number;
}

export interface GrcLifecycleStageDto {
  stage: 'REQUIREMENT' | 'CONTROL_RISK_POLICY' | 'EVIDENCE' | 'AI_ANALYSIS' | 'HUMAN_REVIEW' | 'APPROVAL' | 'REMEDIATION' | 'AUTHORITATIVE_STATE' | 'CONTROL_TESTING';
  status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'BLOCKED' | 'NOT_APPLICABLE' | 'WARNING';
  label: string;
  details?: string | null;
  timestamp?: string | null;
  blockerReason?: string | null;
}

export interface GrcLifecycleDto {
  resourceType: string;
  resourceId: string;
  resourceTitle: string;
  organizationId: string;
  authoritativeStatus: string;
  isBlocked: boolean;
  blockedReason?: string | null;
  frameworkReference?: {
    id: string;
    identifier: string;
    title: string;
    frameworkCode: string;
  } | null;
  stages: GrcLifecycleStageDto[];
  evidences: Array<{
    id: string;
    title: string;
    fileName: string;
    scanStatus: string;
    status: string;
    isValidProof: boolean;
  }>;
  aiAnalyses: Array<{
    id: string;
    status: string;
    findingsCount: number;
    unreviewedCount: number;
  }>;
  approvals: Array<{
    id: string;
    title: string;
    status: string;
    purpose?: string | null;
  }>;
  remediations: Array<{
    id: string;
    title: string;
    status: string;
    owner?: string | null;
    dueDate?: string | null;
    isOverdue: boolean;
  }>;
  testing?: {
    isAvailable: boolean;
    totalTests: number;
    latestResult: AuditCheckResult | string | null;
    effectivenessStatus: ControlEffectivenessStatus | string;
    unresolvedFindingsCount: number;
  } | null;
  nextAction?: WorkflowNextActionDto | null;
  prerequisites?: WorkflowPrerequisitesDto | null;
}

export interface WorkflowNextActionDto {
  title: string;
  description: string;
  actionType:
    | 'RESOLVE_BLOCKER'
    | 'ATTACH_EVIDENCE'
    | 'AWAIT_APPROVAL'
    | 'COMPLETE_REMEDIATION'
    | 'EXECUTE_TEST'
    | 'MAP_FRAMEWORK'
    | 'ASSOCIATE_CONTROLS'
    | 'TESTING_UNAVAILABLE'
    | 'LIFECYCLE_COMPLETE';
  targetView?: string;
  targetId?: string;
  buttonLabel?: string;
  isBlocked: boolean;
  responsibleParty?: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface WorkflowPrerequisitesDto {
  totalCount: number;
  satisfiedCount: number;
  items: Array<{
    id: string;
    title: string;
    isSatisfied: boolean;
    reason?: string;
    responsibleParty?: string;
  }>;
}

export interface WorkflowAttentionItemDto {
  id: string;
  category: 'PENDING_APPROVAL' | 'OVERDUE_REMEDIATION' | 'UNREVIEWED_AI_FINDING' | 'UNSCANNED_EVIDENCE' | 'DUE_SOON_TASK';
  title: string;
  description: string;
  resourceType: string;
  resourceId: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  createdAt: string;
  dueDate?: string | null;
}

export interface WorkflowAttentionSummaryDto {
  items: WorkflowAttentionItemDto[];
  total: number;
  pendingApprovalsCount: number;
  overdueRemediationsCount: number;
  unreviewedAiFindingsCount: number;
}

// --------------------------------------------------
// PHASE 5 — AI DOCUMENT INTELLIGENCE DTOs & ENUMS
// --------------------------------------------------

export enum AnalysisStatus {
  QUEUED = "QUEUED",
  PROCESSING = "PROCESSING",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
  CANCELLED = "CANCELLED",
  PARTIAL = "PARTIAL",
}

export enum ExtractionStatus {
  SUCCESS = "SUCCESS",
  PARTIAL_TRUNCATED = "PARTIAL_TRUNCATED",
  OCR_UNAVAILABLE = "OCR_UNAVAILABLE",
  MALFORMED_DOCUMENT = "MALFORMED_DOCUMENT",
  UNSUPPORTED_FORMAT = "UNSUPPORTED_FORMAT",
  EMPTY_DOCUMENT = "EMPTY_DOCUMENT",
}

export enum AnalysisContextType {
  GENERAL = "GENERAL",
  FRAMEWORK = "FRAMEWORK",
  FRAMEWORK_REFERENCE = "FRAMEWORK_REFERENCE",
}

export enum FindingType {
  KEY_POINT = "KEY_POINT",
  OBLIGATION = "OBLIGATION",
  DEADLINE = "DEADLINE",
  REQUIREMENT = "REQUIREMENT",
  RISK = "RISK",
  CONTROL_IMPLICATION = "CONTROL_IMPLICATION",
  FRAMEWORK_REFERENCE = "FRAMEWORK_REFERENCE",
  ACTION = "ACTION",
  ENTITY = "ENTITY",
  CONTACT = "CONTACT",
  AMOUNT = "AMOUNT",
  DATE = "DATE",
}

export enum DateCategory {
  DOCUMENT_DATE = "DOCUMENT_DATE",
  EFFECTIVE_DATE = "EFFECTIVE_DATE",
  DEADLINE = "DEADLINE",
  REVIEW_DATE = "REVIEW_DATE",
  EXPIRY_DATE = "EXPIRY_DATE",
  REFERENCE_DATE = "REFERENCE_DATE",
}

export enum FindingConfidence {
  HIGH = "HIGH",
  MEDIUM = "MEDIUM",
  LOW = "LOW",
}

export enum FindingReviewStatus {
  UNREVIEWED = "UNREVIEWED",
  ACCEPTED = "ACCEPTED",
  REJECTED = "REJECTED",
  EDITED = "EDITED",
  DISMISSED = "DISMISSED",
}

export interface ExtractedFindingDto {
  id: string;
  documentAnalysisId: string;
  organizationId: string;
  findingType: FindingType;
  dateCategory?: DateCategory | null;

  // Immutable Original AI Output
  aiTitle: string;
  aiDescription: string;
  aiConfidence: FindingConfidence;
  aiRawScore?: number | null;
  aiSourceSnippet?: string | null;
  aiSourcePage?: number | null;
  aiSourceSection?: string | null;
  aiSourceSheet?: string | null;
  aiSourceCell?: string | null;
  aiSourceRow?: number | null;
  aiSourceCol?: number | null;
  aiCharOffsetStart?: number | null;
  aiCharOffsetEnd?: number | null;
  aiDueDate?: string | null;
  aiRelativeExpression?: string | null;
  aiResponsibleParty?: string | null;
  aiSuggestedFrameworkCode?: string | null;
  aiSuggestedReferenceId?: string | null;
  aiSuggestedControlId?: string | null;
  aiSuggestedRiskId?: string | null;
  aiRationale?: string | null;

  // Server-Validated Flags
  isValidatedControl?: boolean;
  isValidatedRisk?: boolean;
  isValidatedReference?: boolean;

  // Mutable Human Review Layer
  reviewStatus: FindingReviewStatus;
  reviewedById?: string | null;
  reviewedAt?: string | null;
  editedTitle?: string | null;
  editedDescription?: string | null;
  editedCategory?: FindingType | null;
  humanComment?: string | null;

  createdAt: string;
  updatedAt: string;
}

export interface AnalysisRunDto {
  id: string;
  documentAnalysisId: string;
  providerName: string;
  modelTier?: ModelTier | null;
  promptVersion: string;
  schemaVersion: string;
  promptTokens?: number | null;
  completionTokens?: number | null;
  totalTokens?: number | null;
  durationMs?: number | null;
  status: AnalysisStatus;
  errorMessage?: string | null;
  createdAt: string;
}

export interface DocumentAnalysisDto {
  id: string;
  organizationId: string;
  evidenceId?: string | null;
  evidenceFileName?: string | null;
  evidenceChecksum?: string | null;
  fingerprint: string;
  analysisVersionNumber: number;
  analysisContext: AnalysisContextType;
  frameworkId?: string | null;
  frameworkVersionId?: string | null;
  frameworkReferenceId?: string | null;
  status: AnalysisStatus;
  extractionStatus: ExtractionStatus;
  extractionMethod: string;
  isTruncated: boolean;
  truncationReason?: string | null;
  errorMessage?: string | null;
  requestedById: string;
  createdAt: string;
  updatedAt: string;
  runs?: AnalysisRunDto[];
  findings?: ExtractedFindingDto[];
}

export interface CreateAnalysisDto {
  analysisContext?: AnalysisContextType;
  frameworkId?: string;
  frameworkIds?: string[];
  frameworkVersionId?: string;
  frameworkReferenceId?: string;
}

export interface ReviewFindingDto {
  reviewStatus: FindingReviewStatus;
  editedTitle?: string;
  editedDescription?: string;
  editedCategory?: FindingType;
  humanComment?: string;
}

export interface SaasProvisioningDto {
  controlPlaneDeploymentId: string;
  subscriptionId: string;
  customerEmail: string;
  customerName?: string;
  organizationName: string;
  primaryRegion?: string;
  adminInitialPassword?: string;
  signedLicenseArtifact?: SignedLicenseArtifact;
}

export interface ControlPlaneProvisioningDto {
  controlPlaneDeploymentId: string;
  deploymentModel: DeploymentModel;
  organizationName: string;
  primaryRegion?: string;
  parentOrganizationId?: string;
  adminEmail: string;
  adminName?: string;
  adminInitialPassword?: string;
  signedLicenseArtifact?: SignedLicenseArtifact;
}

export interface ProvisioningResultDto {
  success: boolean;
  isExisting: boolean;
  organizationId: string;
  deploymentId: string;
  controlPlaneDeploymentId: string;
  adminUserId: string;
  adminEmail: string;
  licenseState: string;
}

// --------------------------------------------------
// PHASE C — FRAMEWORK COVERAGE & GAP ANALYSIS TYPES
// --------------------------------------------------

export type CoverageStatus = 'COVERED' | 'PARTIAL' | 'NOT_COVERED';

export interface MappedControlSummaryDto {
  controlId: string;
  name: string;
  description?: string | null;
  category?: string | null;
  mappingStatus: MappingStatus | string;
  departmentId?: string | null;
  projectId?: string | null;
  latestTestResult?: AuditCheckResult | string | null;
  effectivenessStatus?: ControlEffectivenessStatus | string;
  hasUnresolvedFinding?: boolean;
}

export interface EvidenceSummaryDto {
  totalCount: number;
  cleanActiveCount: number;
  evidences: Array<{
    id: string;
    title: string;
    fileName: string;
    status: string;
    scanStatus: string;
  }>;
}

export interface ApprovalSummaryDto {
  hasApproval: boolean;
  status: string | null;
  instances: Array<{
    id: string;
    title: string;
    status: string;
    purpose?: string | null;
  }>;
}

export interface ReferenceTestingSummaryDto {
  totalTests: number;
  latestTestResult: AuditCheckResult | string | null;
  hasFailures: boolean;
  hasUnresolvedFindings: boolean;
  isTestingAvailable: boolean;
}

export interface FrameworkReferenceCoverageDto {
  referenceId: string;
  code: string;
  title: string;
  type: string;
  status: CoverageStatus;
  normativeText: string | null;
  mappedControlsCount: number;
  mappedControls: MappedControlSummaryDto[];
  evidenceSummary: EvidenceSummaryDto;
  approvalSummary: ApprovalSummaryDto;
  testingSummary?: ReferenceTestingSummaryDto;
}

export interface FrameworkCoverageSummaryDto {
  totalReferences: number;
  covered: number;
  partial: number;
  notCovered: number;
  coveragePercentage: number;
}

export interface FrameworkCoverageResultDto {
  framework: {
    id: string;
    code: FrameworkCode | string;
    name: string;
  };
  version: {
    id: string;
    version: string;
    name: string;
  };
  summary: FrameworkCoverageSummaryDto;
  references: FrameworkReferenceCoverageDto[];
}

export interface FrameworkGapQueryDto {
  versionId?: string;
  status?: CoverageStatus;
  type?: string;
  search?: string;
}

// --------------------------------------------------
// CP-6.5 — BREAK-GLASS & ADVANCED OPERATIONS TYPES
// --------------------------------------------------

export enum BreakGlassStatus {
  REQUESTED = "REQUESTED",
  APPROVED = "APPROVED",
  EXECUTED = "EXECUTED",
  EXPIRED = "EXPIRED",
  REVOKED = "REVOKED",
  REJECTED = "REJECTED",
}

export enum BreakGlassOperation {
  EMERGENCY_ORG_SUSPEND = "EMERGENCY_ORG_SUSPEND",
  EMERGENCY_ORG_DISABLE = "EMERGENCY_ORG_DISABLE",
  EMERGENCY_SERVICE_KILL_SWITCH = "EMERGENCY_SERVICE_KILL_SWITCH",
  EMERGENCY_DEPLOYMENT_SUSPEND = "EMERGENCY_DEPLOYMENT_SUSPEND",
  EMERGENCY_LICENSE_RECONCILE = "EMERGENCY_LICENSE_RECONCILE",
}

export interface BreakGlassSessionDto {
  id: string;
  requesterOperatorId: string;
  requesterOperatorName?: string;
  approverOperatorId?: string | null;
  approverOperatorName?: string | null;
  executorOperatorId?: string | null;
  status: BreakGlassStatus;
  operation: BreakGlassOperation;
  reason: string;
  targetOrganizationId?: string | null;
  targetDeploymentId?: string | null;
  targetServiceCode?: string | null;
  scopeMetadata?: Record<string, any> | null;
  idempotencyKey?: string | null;
  expiresAt: string;
  approvedAt?: string | null;
  executedAt?: string | null;
  revokedAt?: string | null;
  revokedByOperatorId?: string | null;
  isSingleOperatorEmergency: boolean;
  postEventReviewStatus?: string | null;
  postEventReviewedBy?: string | null;
  postEventReviewedAt?: string | null;
  postEventNotes?: string | null;
  originatingIp?: string | null;
  userAgent?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RequestBreakGlassSessionDto {
  operation: BreakGlassOperation;
  reason: string;
  targetOrganizationId?: string;
  targetDeploymentId?: string;
  targetServiceCode?: string;
  durationMinutes?: number;
  isSingleOperatorEmergency?: boolean;
  emergencyConfirmationText?: string;
  totpCode: string;
  idempotencyKey?: string;
}

export interface ApproveBreakGlassSessionDto {
  totpCode: string;
  reason?: string;
}

export interface ExecuteBreakGlassActionDto {
  totpCode?: string;
  idempotencyKey?: string;
}

export interface ReviewBreakGlassSessionDto {
  postEventReviewStatus: 'REVIEWED_APPROVED' | 'REVIEWED_FLAGGED';
  notes: string;
}




// ============================================================================
// STAGE 3: GRC INTELLIGENCE & AI KNOWLEDGE SYSTEM CONTRACTS
// ============================================================================

export type GrcDomain =
  | 'governance'
  | 'risk'
  | 'compliance'
  | 'audit'
  | 'evidence'
  | 'vendor'
  | 'regulatory'
  | 'remediation'
  | 'general';

export interface GrcSourceCitation {
  id: string;
  title: string;
  domain: GrcDomain;
  recordType: string;
  viewTarget?: string;
  targetId?: string;
  statusOrDate?: string;
  snippet?: string;
}

export interface GrcMetricItem {
  label: string;
  value: string | number;
  trend?: 'good' | 'warning' | 'critical' | 'neutral';
}

export interface GrcAffectedEntity {
  type: string;
  name: string;
  id?: string;
  status?: string;
  viewTarget?: string;
}

export interface GrcStructuredAnalysis {
  summary: string;
  keyFindings: string[];
  metrics?: GrcMetricItem[];
  affectedEntities?: GrcAffectedEntity[];
  recommendations: string[];
}

export interface GrcChatPageContext {
  module?: string;
  resourceId?: string;
  resourceType?: string;
  resourceTitle?: string;
}

export interface GrcChatRequestDto {
  prompt: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  questionKey?: string;
  questionPillKey?: string;
  pageContext?: GrcChatPageContext;
}

export type GrcInferenceMode = 'LIVE_AI' | 'DETERMINISTIC_FALLBACK' | 'TEST_MODE' | 'DATA_GROUNDED' | 'HYBRID';
export type GrcGenerationMode = 'DATA_GROUNDED' | 'AI_GENERATED' | 'HYBRID';

export enum GrcQueryCategory {
  STRUCTURED_DATA = 'STRUCTURED_DATA',
  INTERPRETIVE = 'INTERPRETIVE',
  GENERAL_KNOWLEDGE = 'GENERAL_KNOWLEDGE',
  MIXED = 'MIXED',
}

export interface GrcVisualizationItem {
  label: string;
  value: number;
  color?: string;
  percentage?: number;
}

export interface GrcTableColumn {
  key: string;
  label: string;
}

export interface GrcVisualizationPayload {
  type: 'kpi' | 'table' | 'bar' | 'donut';
  title?: string;
  kpis?: { label: string; value: number | string; trend?: 'good' | 'neutral' | 'warning' | 'critical' }[];
  columns?: GrcTableColumn[];
  rows?: Record<string, any>[];
  chartData?: GrcVisualizationItem[];
}

export interface GrcDataSummary {
  summary: Record<string, any>;
  records?: Record<string, any>[];
  breakdown?: Record<string, any>[];
  [key: string]: any;
}

export interface GrcChatResponseDto {
  answer: string;
  generationMode?: GrcGenerationMode;
  provider?: string | null;
  data?: GrcDataSummary;
  visualizations?: GrcVisualizationPayload[];
  warnings?: string[];
  structuredAnalysis?: GrcStructuredAnalysis;
  sourcesUsed: string[];
  citations?: GrcSourceCitation[];
  suggestedFollowUps?: string[];
  intent?: string;
  entitiesDetected?: string[];
  inferenceMode: GrcInferenceMode;
  providerName: string;
  isLiveAi: boolean;
  disclaimer: string;
  allowRetry?: boolean;
}

export interface GrcSuggestedQuestion {
  key: string;
  category: string;
  label: string;
  prompt: string;
  domain: GrcDomain;
  description?: string;
}

export const EXACT_TEN_PREDEFINED_QUESTIONS: GrcSuggestedQuestion[] = [
  {
    key: 'q1-compliance-posture',
    category: 'Compliance',
    domain: 'compliance',
    label: 'Compliance Posture',
    prompt: 'What is our current compliance posture across all active frameworks?',
    description: 'Summarizes licensed framework entitlements, control coverage, and overall readiness.',
  },
  {
    key: 'q2-failing-controls',
    category: 'Controls',
    domain: 'compliance',
    label: 'Failing / Ineffective Controls',
    prompt: 'Which controls are ineffective, failing, or missing evidence?',
    description: 'Identifies security controls requiring testing, remediation, or evidence linkage.',
  },
  {
    key: 'q3-highest-risks',
    category: 'Risks',
    domain: 'risk',
    label: 'Highest Risk Items',
    prompt: 'What are the highest-risk areas and top risk scores across our organization?',
    description: 'Analyzes severe risks, likelihood, impact, and existing treatment plans.',
  },
  {
    key: 'q4-overdue-audit-findings',
    category: 'Audits',
    domain: 'audit',
    label: 'Overdue Audit Findings',
    prompt: 'Which audit findings are overdue or still unresolved?',
    description: 'Surfaces unresolved internal/external audit findings and overdue CAPAs.',
  },
  {
    key: 'q5-high-risk-vendors',
    category: 'Vendors',
    domain: 'vendor',
    label: 'High-Risk Vendors',
    prompt: 'Which vendors have high residual risk or expired evidence?',
    description: 'Tracks third-party inherent/residual risk tiers, due diligence, and expiring certifications.',
  },
  {
    key: 'q6-regulatory-updates',
    category: 'Regulatory',
    domain: 'regulatory',
    label: 'Applicable Regulatory Updates',
    prompt: 'What regulatory updates could affect our organization?',
    description: 'Scans published circulars, directives, and regulatory publications from authorities.',
  },
  {
    key: 'q7-unmapped-obligations',
    category: 'Regulatory',
    domain: 'regulatory',
    label: 'Unmapped Obligations',
    prompt: 'Which regulatory obligations are not yet mapped to controls?',
    description: 'Pinpoints compliance gaps where published obligations lack assigned security controls.',
  },
  {
    key: 'q8-overdue-remediation',
    category: 'Remediation',
    domain: 'remediation',
    label: 'Overdue Remediation Tasks',
    prompt: 'What remediation activities are overdue, and who owns them?',
    description: 'Lists past-due corrective actions across audits, vendors, and regulatory tasks.',
  },
  {
    key: 'q9-policy-governance',
    category: 'Governance',
    domain: 'governance',
    label: 'Policy Governance & Renewals',
    prompt: 'Which policies require review, approval, or renewal?',
    description: 'Audits organizational policies past their review cadence or awaiting executive sign-off.',
  },
  {
    key: 'q10-priority-actions',
    category: 'Executive Summary',
    domain: 'general',
    label: 'Weekly GRC Priorities',
    prompt: 'What are the most important GRC actions our organization should prioritize this week?',
    description: 'Synthesizes urgent risks, audit deadlines, evidence expirations, and critical tasks.',
  },
];

export const EXTENDED_GRC_PREDEFINED_QUESTIONS: GrcSuggestedQuestion[] = [
  ...EXACT_TEN_PREDEFINED_QUESTIONS,
  {
    key: 'q11-evidence-readiness',
    category: 'Controls',
    domain: 'compliance',
    label: 'Evidence Readiness & Expirations',
    prompt: 'Which security controls have expired or missing evidence attachments for upcoming audits?',
    description: 'Surfaces automated and manual evidence files that are outdated or missing links.',
  },
  {
    key: 'q12-critical-vulnerabilities',
    category: 'Risks',
    domain: 'risk',
    label: 'Critical Vulnerabilities & CVEs',
    prompt: 'What critical vulnerabilities and CVEs are currently open in our environment?',
    description: 'Scans open security findings, CVE identifiers, and overdue remediation deadlines.',
  },
  {
    key: 'q13-audit-capa-status',
    category: 'Audits',
    domain: 'audit',
    label: 'CAPA & Verification Status',
    prompt: 'Show the status of all open CAPAs and verification milestones for external audits.',
    description: 'Tracks corrective actions, audit verification readiness, and milestone progress.',
  },
  {
    key: 'q14-vendor-certifications',
    category: 'Vendors',
    domain: 'vendor',
    label: 'Vendor SOC 2 & ISO Certifications',
    prompt: 'Which third-party vendors are operating with expired SOC 2 or ISO certificates?',
    description: 'Audits vendor certifications, security questionnaires, and risk levels.',
  },
  {
    key: 'q15-policy-attestation',
    category: 'Governance',
    domain: 'governance',
    label: 'Policy Employee Attestation',
    prompt: 'What is the employee attestation progress on our published Code of Conduct and Security policies?',
    description: 'Tracks employee policy sign-offs, pending acknowledgments, and team completion.',
  },
  {
    key: 'q16-unmapped-risks',
    category: 'Risks',
    domain: 'risk',
    label: 'Unmitigated High Risks',
    prompt: 'Which high-impact risks currently lack an active or approved treatment plan?',
    description: 'Highlights organizational risks exceeding tolerance without mitigating controls.',
  },
  {
    key: 'q17-framework-gap-analysis',
    category: 'Compliance',
    domain: 'compliance',
    label: 'ISO 27001 & SOC 2 Gap Analysis',
    prompt: 'What are our primary control gaps against ISO 27001 and SOC 2 Trust Services Criteria?',
    description: 'Performs readiness mapping across controls to identify certification blockers.',
  },
  {
    key: 'q18-incident-history',
    category: 'Executive Summary',
    domain: 'general',
    label: 'Recent Incident & Threat Summary',
    prompt: 'What security incidents or compliance exceptions have been logged in the past 90 days?',
    description: 'Summarizes recent security incidents, post-mortem status, and corrective controls.',
  },
];

// Phase 4: Policy & Control Mapping Types
export interface PolicyControlDto {
  id: string;
  organizationId: string;
  policyId: string;
  controlId: string;
  status: MappingStatus;
  rationale?: string | null;
  createdById?: string | null;
  createdAt: Date | string;
  updatedAt: Date | string;
  version?: number;
  mappedControlCount?: number;
}

export interface AssociatePolicyControlDto {
  policyId?: string;
  controlId?: string;
  status?: MappingStatus;
  rationale?: string;
}

export interface PolicyControlAssociationDto {
  id: string;
  controlId: string;
  controlName: string;
  controlDescription?: string;
  controlCategory?: string | null;
  status: MappingStatus;
  rationale?: string | null;
  version: number;
  frameworkMappings?: {
    frameworkName: string;
    frameworkCode: string;
    clauseCode?: string;
    clauseTitle?: string;
  }[];
  createdAt: Date | string;
}

export interface ControlPolicyAssociationDto {
  id: string;
  policyId: string;
  policyCode: string;
  policyTitle: string;
  policyCategory: string;
  policyStatus: PolicyStatus;
  policyOwnerId: string;
  publishedVersionNumber?: string | null;
  status: MappingStatus;
  rationale?: string | null;
  version: number;
  createdAt: Date | string;
}

export interface PaginatedPolicyControlAssociationsDto {
  items: PolicyControlAssociationDto[];
  total: number;
  page: number;
  limit: number;
}

export interface PaginatedControlPolicyAssociationsDto {
  items: ControlPolicyAssociationDto[];
  total: number;
  page: number;
  limit: number;
}

// ============================================================================
// PHASE 5 — VENDOR RISK AUTOMATION & ACTIVE DIRECTORY / ENTRA ID INTEGRATION
// ============================================================================

export enum VendorImportStatus {
  PENDING = "PENDING",
  PROCESSING = "PROCESSING",
  COMPLETED = "COMPLETED",
  FAILED = "FAILED",
}

export interface VendorImportPreviewRowDto {
  rowNumber: number;
  rawData: Record<string, any>;
  mappedData: {
    name?: string;
    category?: string | null;
    criticality?: VendorCriticality;
    owner?: string;
    department?: string | null;
    websiteUrl?: string | null;
    description?: string | null;
    reviewCadenceDays?: number;
    dueDiligenceStatus?: string | null;
    contactEmail?: string | null;
    contactPhone?: string | null;
    taxId?: string | null;
  };
  isValid: boolean;
  errors: string[];
  isDuplicate: boolean;
  duplicateReason?: string;
  existingVendorId?: string;
}

export interface VendorImportPreviewResponseDto {
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  detectedColumns: string[];
  suggestedMapping: Record<string, string>;
  confidenceScores: Record<string, number>;
  previewRows: VendorImportPreviewRowDto[];
  sampleMaskedData?: Record<string, any>[];
}

export type DuplicateResolutionStrategy = 'SKIP' | 'UPDATE' | 'FLAG';

export interface VendorImportExecuteDto {
  fileName: string;
  fileType: 'XLSX' | 'CSV';
  rows: Record<string, any>[];
  columnMapping: Record<string, string>;
  duplicateResolution: DuplicateResolutionStrategy;
}

export interface VendorImportResultDto {
  batchId: string;
  totalRows: number;
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  errorCount: number;
  status: VendorImportStatus;
  errors: Array<{ rowNumber: number; vendorName?: string; error: string }>;
}

export interface VendorImportBatchDto {
  id: string;
  organizationId: string;
  fileName: string;
  fileType: string;
  totalRows: number;
  importedRows: number;
  updatedRows: number;
  skippedRows: number;
  errorRows: number;
  status: VendorImportStatus;
  columnMapping?: Record<string, string> | null;
  errorLog?: any;
  createdById: string;
  createdAt: Date | string;
  completedAt?: Date | string | null;
}

export interface PaginatedVendorImportBatchesDto {
  items: VendorImportBatchDto[];
  total: number;
  page: number;
  limit: number;
}

// Directory / Microsoft Entra ID Integration

export enum DirectoryProvider {
  ENTRA_ID = "ENTRA_ID",
  AZURE_AD = "AZURE_AD",
}

export enum DirectorySyncSchedule {
  MANUAL = "MANUAL",
  HOURLY = "HOURLY",
  DAILY = "DAILY",
}

export enum DirectorySyncStatus {
  SUCCESS = "SUCCESS",
  PARTIAL = "PARTIAL",
  FAILED = "FAILED",
}

export interface DirectoryGroupMappingDto {
  id: string;
  configId: string;
  organizationId: string;
  directoryGroupId: string;
  directoryGroupName: string;
  targetRole: Role;
  priority: number;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface CreateOrUpdateGroupMappingDto {
  directoryGroupId: string;
  directoryGroupName: string;
  targetRole: Role;
  priority?: number;
}

export interface DirectoryIntegrationConfigDto {
  id: string;
  organizationId: string;
  provider: DirectoryProvider;
  tenantId: string;
  clientId: string;
  clientSecretMasked: string;
  domain?: string | null;
  enabled: boolean;
  defaultRole: Role;
  syncSchedule: DirectorySyncSchedule;
  lastSyncAt?: Date | string | null;
  lastSyncStatus?: DirectorySyncStatus | null;
  lastSyncMessage?: string | null;
  autoDeactivateUsers: boolean;
  deactivationThresholdPct: number;
  groupMappings?: DirectoryGroupMappingDto[];
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface SaveDirectoryConfigDto {
  provider?: DirectoryProvider;
  tenantId: string;
  clientId: string;
  clientSecret?: string;
  domain?: string;
  enabled?: boolean;
  defaultRole?: Role;
  syncSchedule?: DirectorySyncSchedule;
  autoDeactivateUsers?: boolean;
  deactivationThresholdPct?: number;
}

export interface DirectoryTestConnectionResultDto {
  success: boolean;
  message: string;
  tenantDetails?: {
    tenantId: string;
    displayName?: string;
    defaultDomainName?: string;
  };
  discoveredUsersCount?: number;
  discoveredGroupsCount?: number;
  latencyMs: number;
}

export interface DirectorySyncLogDto {
  id: string;
  configId: string;
  organizationId: string;
  syncType: string;
  status: DirectorySyncStatus;
  discoveredCount: number;
  createdCount: number;
  updatedCount: number;
  deactivatedCount: number;
  skippedCount: number;
  errorCount: number;
  errorMessage?: string | null;
  errorDetails?: any;
  startedAt: Date | string;
  completedAt?: Date | string | null;
}

export interface PaginatedDirectorySyncLogsDto {
  items: DirectorySyncLogDto[];
  total: number;
  page: number;
  limit: number;
}

