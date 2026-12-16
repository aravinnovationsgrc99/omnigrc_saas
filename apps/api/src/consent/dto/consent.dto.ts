import {
  IsString,
  IsOptional,
  IsBoolean,
  IsInt,
  IsArray,
  IsEnum,
  Min,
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
  @IsBoolean()
  required?: boolean;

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
  @IsBoolean()
  required?: boolean;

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
  @IsString()
  guardianSubjectExternalRef?: string;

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
}
