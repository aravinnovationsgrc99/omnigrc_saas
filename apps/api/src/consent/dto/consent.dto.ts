import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  IsArray,
  IsEnum,
  Min,
  Max,
  IsDateString,
  IsObject,
} from 'class-validator';
import { Type } from 'class-transformer';

export enum PurposeStatusDto {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  RETIRED = 'RETIRED',
}

export enum NoticeStatusDto {
  DRAFT = 'DRAFT',
  ACTIVE = 'ACTIVE',
  RETIRED = 'RETIRED',
}

export enum WithdrawalActionDto {
  STOP_PROCESSING = 'STOP_PROCESSING',
  ANONYMISE = 'ANONYMISE',
  DELETE = 'DELETE',
  QUARANTINE = 'QUARANTINE',
  ARCHIVE = 'ARCHIVE',
}

export enum ConsentActionDto {
  GRANT = 'GRANT',
  DENY = 'DENY',
  WITHDRAW = 'WITHDRAW',
  EXPIRE = 'EXPIRE',
}

export class CreatePurposeDto {
  @IsString()
  code: string;

  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsString()
  legalBasis: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dataCategories?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  retentionDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  consentValidityDays?: number | null;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsEnum(WithdrawalActionDto)
  withdrawalAction?: WithdrawalActionDto;

  @IsOptional()
  @IsString()
  exceptionNote?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  processorVendorIds?: string[];

  @IsOptional()
  @IsEnum(PurposeStatusDto)
  status?: PurposeStatusDto;
}

export class UpdatePurposeDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsString()
  legalBasis?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  dataCategories?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  retentionDays?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  consentValidityDays?: number | null;

  @IsOptional()
  @IsBoolean()
  required?: boolean;

  @IsOptional()
  @IsEnum(WithdrawalActionDto)
  withdrawalAction?: WithdrawalActionDto;

  @IsOptional()
  @IsString()
  exceptionNote?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  processorVendorIds?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  @IsOptional()
  @IsEnum(PurposeStatusDto)
  status?: PurposeStatusDto;
}

export class CreateNoticeDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsArray()
  @IsString({ each: true })
  purposeIds: string[];

  @IsOptional()
  @IsString()
  language?: string;

  @IsString()
  text: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  @IsOptional()
  @IsEnum(NoticeStatusDto)
  status?: NoticeStatusDto;

  @IsOptional()
  @IsBoolean()
  materialChange?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  reconsentGraceDays?: number;
}

export class UpdateNoticeDto {
  @IsOptional()
  @IsString()
  title?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  purposeIds?: string[];

  @IsOptional()
  @IsString()
  language?: string;

  @IsOptional()
  @IsString()
  text?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  version?: number;

  @IsOptional()
  @IsEnum(NoticeStatusDto)
  status?: NoticeStatusDto;

  @IsOptional()
  @IsBoolean()
  materialChange?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  reconsentGraceDays?: number;
}

export enum ConsentActorTypeDto {
  SUBJECT = 'SUBJECT',
  GUARDIAN = 'GUARDIAN',
  SYSTEM = 'SYSTEM',
  STAFF = 'STAFF',
}

export class RecordConsentEventDto {
  @IsString()
  subjectExternalRef: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  identifierHashes?: string[];

  @IsOptional()
  @IsString()
  subjectLanguage?: string;

  @IsOptional()
  @IsBoolean()
  isMinor?: boolean;

  @IsOptional()
  @IsString()
  guardianSubjectExternalRef?: string;

  @IsOptional()
  @IsEnum(ConsentActorTypeDto)
  actorType?: ConsentActorTypeDto;

  @IsOptional()
  @IsString()
  guardianVerificationMethod?: string;

  @IsOptional()
  @IsDateString()
  guardianAssertedAt?: string;

  @IsOptional()
  @IsString()
  purposeId?: string;

  @IsOptional()
  @IsString()
  purposeCode?: string;

  @IsOptional()
  @IsString()
  noticeId?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  noticeVersion?: number;

  @IsEnum(ConsentActionDto)
  action: ConsentActionDto;

  @IsString()
  channel: string;

  @IsOptional()
  @IsDateString()
  occurredAt?: string;

  @IsOptional()
  @IsString()
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  proofTextHash?: string;

  @IsOptional()
  @IsString()
  proofPayloadHash?: string;

  @IsOptional()
  @IsObject()
  proofMetadata?: Record<string, any>;

  @IsOptional()
  @IsString()
  proofText?: string;

  @IsOptional()
  @IsString()
  actorUserId?: string;

  @IsOptional()
  @IsEnum(['API', 'PORTAL', 'STAFF', 'IMPORTED'])
  source?: 'API' | 'PORTAL' | 'STAFF' | 'IMPORTED';

  @IsOptional()
  @IsString()
  batchId?: string;

  @IsOptional()
  @IsString()
  proofEvidenceId?: string;

  @IsOptional()
  @IsString()
  proofEvidenceHash?: string;
}

export class CreateConsentApiKeyDto {
  @IsString()
  name: string;

  @IsEnum(['PUBLISHABLE', 'SECRET'])
  type: 'PUBLISHABLE' | 'SECRET';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  allowedOrigins?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  registeredPurposes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  scopes?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  rateLimitPerMin?: number;
}

export class CheckConsentDto {
  @IsOptional()
  @IsString()
  subjectRef?: string;

  @IsOptional()
  @IsString()
  purposeCode?: string;

  @IsOptional()
  @IsArray()
  checks?: Array<{ subjectRef: string; purposeCode: string }>;
}

export class MintSubjectTokenDto {
  @IsString()
  subjectRef: string;

  @IsOptional()
  @IsString()
  guardianRef?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(30)
  ttlSeconds?: number;

  @IsOptional()
  @IsEnum(['CAPTURE', 'PREFERENCES'])
  scope?: 'CAPTURE' | 'PREFERENCES';
}

export class CapturePurposeItemDto {
  @IsString()
  code: string;

  @IsEnum(ConsentActionDto)
  action: ConsentActionDto;
}

export class CaptureConsentDto {
  @IsString()
  subjectToken: string;

  @IsArray()
  purposes: CapturePurposeItemDto[];

  @Type(() => Number)
  @IsInt()
  @Min(1)
  noticeVersion: number;

  @IsString()
  channel: string;

  @IsOptional()
  @IsString()
  idempotencyKey?: string;

  @IsOptional()
  @IsString()
  subjectLanguage?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  identifierHashes?: string[];

  @IsOptional()
  @IsBoolean()
  isMinor?: boolean;

  @IsOptional()
  @IsString()
  guardianVerificationMethod?: string;

  @IsOptional()
  @IsString()
  subjectRef?: string;

  @IsOptional()
  @IsDateString()
  guardianAssertedAt?: string;
}

export enum IntegrationTypeDto {
  WEBHOOK = 'WEBHOOK',
  PULL = 'PULL',
  MANUAL = 'MANUAL',
}

export enum IntegrationStatusDto {
  ACTIVE = 'ACTIVE',
  PAUSED = 'PAUSED',
  DISABLED = 'DISABLED',
}

export enum AckStatusDto {
  APPLIED = 'APPLIED',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
  FAILED = 'FAILED',
}

export class CreateConsentIntegrationDto {
  @IsString()
  name: string;

  @IsEnum(IntegrationTypeDto)
  type: IntegrationTypeDto;

  @IsOptional()
  @IsString()
  endpointUrl?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subscribedPurposes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subscribedEvents?: string[];

  @Type(() => Number)
  @IsInt()
  @Min(1)
  slaHours: number;

  @IsOptional()
  @IsEnum(IntegrationStatusDto)
  status?: IntegrationStatusDto;

  @IsOptional()
  @IsString()
  assigneeUserId?: string;

  @IsOptional()
  @IsString()
  assigneeRole?: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;
}

export class UpdateConsentIntegrationDto {
  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsEnum(IntegrationTypeDto)
  type?: IntegrationTypeDto;

  @IsOptional()
  @IsString()
  endpointUrl?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subscribedPurposes?: string[];

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subscribedEvents?: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  slaHours?: number;

  @IsOptional()
  @IsEnum(IntegrationStatusDto)
  status?: IntegrationStatusDto;

  @IsOptional()
  @IsString()
  assigneeUserId?: string;

  @IsOptional()
  @IsString()
  assigneeRole?: string;

  @IsOptional()
  @IsBoolean()
  notifyEmail?: boolean;
}

export class AckConsentEventDto {
  @IsOptional()
  @IsString()
  integrationId?: string;

  @IsEnum(AckStatusDto)
  status: AckStatusDto;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsDateString()
  appliedAt?: string;
}

export enum DsrTypeDto {
  ACCESS = 'ACCESS',
  CORRECTION = 'CORRECTION',
  ERASURE = 'ERASURE',
  WITHDRAWAL = 'WITHDRAWAL',
  GRIEVANCE = 'GRIEVANCE',
  NOMINATION = 'NOMINATION',
}

export enum DsrStatusDto {
  OPEN = 'OPEN',
  RECEIVED = 'RECEIVED',
  NEEDS_SYSTEM_SELECTION = 'NEEDS_SYSTEM_SELECTION',
  VERIFYING = 'VERIFYING',
  IN_PROGRESS = 'IN_PROGRESS',
  RESPONDED = 'RESPONDED',
  COMPLETED = 'COMPLETED',
  REJECTED = 'REJECTED',
  CLOSED = 'CLOSED',
}

export class SelectDsrSystemsDto {
  @IsArray()
  @IsString({ each: true })
  systemIds: string[];

  @IsOptional()
  @IsBoolean()
  rememberForPurposes?: boolean;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(720)
  @Type(() => Number)
  slaHours?: number;
}

export class CreateRegisteredSystemDto {
  @IsString()
  name: string;

  @IsOptional()
  @IsString()
  owner?: string;

  @IsOptional()
  @IsString()
  type?: string;

  @IsOptional()
  @IsString()
  environment?: string;
}

export class CreateDsrRequestDto {
  @IsEnum(DsrTypeDto)
  type: DsrTypeDto;

  @IsOptional()
  @IsString()
  subjectRef?: string;

  @IsOptional()
  @IsString()
  subjectToken?: string;

  @IsOptional()
  @IsString()
  details?: string;

  @IsOptional()
  @IsDateString()
  dueAt?: string;

  @IsOptional()
  @IsString()
  assignee?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(720)
  slaHours?: number;
}

export class UpdateDsrRequestDto {
  @IsOptional()
  @IsEnum(DsrStatusDto)
  status?: DsrStatusDto;

  @IsOptional()
  @IsString()
  assignee?: string;

  @IsOptional()
  @IsString()
  resolutionNote?: string;

  @IsOptional()
  @IsEnum(['CLIENT_VERIFIED', 'STAFF_VERIFIED'])
  verificationMethod?: 'CLIENT_VERIFIED' | 'STAFF_VERIFIED';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  linkedEventIds?: string[];

  @IsOptional()
  @IsBoolean()
  recordWithdrawal?: boolean;
}

export class UpdateConsentOrgSettingsDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  dsrDefaultDueDays?: number;

  @IsOptional()
  @IsObject()
  dsrDueDaysByType?: Record<string, number>;

  @IsOptional()
  @IsObject()
  dsrResponseTemplates?: Record<string, string>;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  postErasureRetentionDays?: number;

  @IsOptional()
  @IsBoolean()
  noticeApprovalRequired?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(365)
  defaultLinkTtlDays?: number;

  @IsOptional()
  @IsEnum(['OFF', 'WARN', 'REJECT'])
  externalRefPiiMode?: 'OFF' | 'WARN' | 'REJECT';

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  supportedLanguages?: string[];

  @IsOptional()
  @IsObject()
  branding?: {
    logoDataUri?: string | null;
    logoEvidenceId?: string | null;
    primaryColor?: string | null;
    contactText?: string | null;
    grievanceText?: string | null;
    footerLinks?: Array<{ label: string; url: string }>;
  };
}

export class BulkRevokeLinksDto {
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  subjectRefs?: string[];

  @IsOptional()
  @IsBoolean()
  all?: boolean;
}

export class ReissuePreferenceLinkDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  ttlSeconds?: number;

  @IsOptional()
  @IsString()
  guardianRef?: string;

  @IsOptional()
  @IsBoolean()
  singleUse?: boolean;
}

export class ReportViolationIncidentDto {
  @IsString()
  subjectRef: string;

  @IsString()
  purposeCode: string;

  @IsOptional()
  @IsString()
  description?: string;

  @IsOptional()
  @IsEnum(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL'])
  severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
}

export class ImportCsvDto {
  @IsOptional()
  @IsString()
  csv?: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class GeneratePreferenceLinksDto {
  @IsArray()
  @IsString({ each: true })
  subjectRefs: string[];

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(60)
  ttlSeconds?: number;

  @IsOptional()
  @IsString()
  guardianRef?: string;

  @IsOptional()
  @IsEnum(['json', 'csv'])
  format?: 'json' | 'csv';

  @IsOptional()
  @IsBoolean()
  singleUse?: boolean;
}

export class ManualDeliveryActionDto {
  @IsEnum(AckStatusDto)
  status: AckStatusDto;

  @IsOptional()
  @IsString()
  reason?: string;

  @IsOptional()
  @IsDateString()
  appliedAt?: string;
}

export enum DsrSystemActionStatusDto {
  PENDING = 'PENDING',
  IN_PROGRESS = 'IN_PROGRESS',
  APPLIED = 'APPLIED',
  NOT_APPLICABLE = 'NOT_APPLICABLE',
  CLOSED = 'CLOSED',
  FAILED = 'FAILED',
}

export class UpdateDsrSystemActionDto {
  @IsOptional()
  @IsEnum(DsrSystemActionStatusDto)
  status?: DsrSystemActionStatusDto;

  @IsOptional()
  @IsString()
  assignee?: string;

  @IsOptional()
  @IsString()
  acknowledgementNote?: string;

  @IsOptional()
  @IsString()
  evidenceId?: string;
}

export class CreateConsentExportDto {
  @IsEnum(['DO_NOT_PROCESS', 'CHANGES_SINCE', 'NEEDS_RECONSENT', 'DSR_ACCESS_SUMMARY'])
  exportType: 'DO_NOT_PROCESS' | 'CHANGES_SINCE' | 'NEEDS_RECONSENT' | 'DSR_ACCESS_SUMMARY';

  @IsEnum(['CSV', 'JSON'])
  format: 'CSV' | 'JSON';

  @IsOptional()
  @IsString()
  purposeCode?: string;

  @IsOptional()
  @IsString()
  subjectRef?: string;

  @IsOptional()
  @IsDateString()
  since?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  cursor?: number;
}
