import {
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { Type } from 'class-transformer';

export enum DataElementCategoryDto {
  IDENTITY = 'IDENTITY',
  CONTACT = 'CONTACT',
  HEALTH = 'HEALTH',
  FINANCIAL = 'FINANCIAL',
  BIOMETRIC = 'BIOMETRIC',
  CHILDREN = 'CHILDREN',
  OTHER = 'OTHER',
}

export enum DataSensitivityDto {
  PUBLIC = 'PUBLIC',
  INTERNAL = 'INTERNAL',
  CONFIDENTIAL = 'CONFIDENTIAL',
  RESTRICTED = 'RESTRICTED',
}

export enum DataElementSourceDto {
  MANUAL = 'MANUAL',
  IMPORT = 'IMPORT',
  TOOL = 'TOOL',
}

export enum RetentionTriggerDto {
  COLLECTION = 'COLLECTION',
  LAST_ACTIVITY = 'LAST_ACTIVITY',
  CONSENT_END = 'CONSENT_END',
  CONTRACT_END = 'CONTRACT_END',
}

export enum RetentionActionDto {
  REVIEW = 'REVIEW',
  ARCHIVE = 'ARCHIVE',
  DELETE = 'DELETE',
  ANONYMISE = 'ANONYMISE',
}

export enum DecideActionDto {
  APPROVE = 'APPROVE',
  REJECT = 'REJECT',
  REQUEST_CHANGES = 'REQUEST_CHANGES',
}

export class CreateRetentionScheduleDto {
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36500)
  periodDays!: number;

  @IsEnum(RetentionTriggerDto)
  trigger!: RetentionTriggerDto;

  @IsEnum(RetentionActionDto)
  action!: RetentionActionDto;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  legalSource?: string;

  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;
}

export class UpdateRetentionScheduleDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(36500)
  periodDays?: number;

  @IsOptional()
  @IsEnum(RetentionTriggerDto)
  trigger?: RetentionTriggerDto;

  @IsOptional()
  @IsEnum(RetentionActionDto)
  action?: RetentionActionDto;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  legalSource?: string | null;

  @IsOptional()
  @IsBoolean()
  requiresApproval?: boolean;
}

export class CreateDataElementDto {
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name!: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string;

  @IsEnum(DataElementCategoryDto)
  category!: DataElementCategoryDto;

  @IsEnum(DataSensitivityDto)
  sensitivity!: DataSensitivityDto;

  @IsOptional()
  @IsString()
  assetId?: string | null;

  @IsOptional()
  @IsString()
  ownerUserId?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  purposeCodes?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  legalBasisNote?: string;

  @IsOptional()
  @IsString()
  retentionScheduleId?: string | null;

  @IsOptional()
  @IsString()
  retentionReferenceDate?: string | null;

  @IsOptional()
  @IsBoolean()
  crossBorder?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  crossBorderRegions?: string;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  processorVendorIds?: string[];

  @IsOptional()
  @IsEnum(DataElementSourceDto)
  source?: DataElementSourceDto;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  externalToolRef?: string;
}

export class UpdateDataElementDto {
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(160)
  name?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  description?: string | null;

  @IsOptional()
  @IsEnum(DataElementCategoryDto)
  category?: DataElementCategoryDto;

  @IsOptional()
  @IsEnum(DataSensitivityDto)
  sensitivity?: DataSensitivityDto;

  @IsOptional()
  @IsString()
  assetId?: string | null;

  @IsOptional()
  @IsString()
  ownerUserId?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  purposeCodes?: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  legalBasisNote?: string | null;

  @IsOptional()
  @IsString()
  retentionScheduleId?: string | null;

  @IsOptional()
  @IsString()
  retentionReferenceDate?: string | null;

  @IsOptional()
  @IsBoolean()
  crossBorder?: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(240)
  crossBorderRegions?: string | null;

  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  processorVendorIds?: string[];

  @IsOptional()
  @IsEnum(DataElementSourceDto)
  source?: DataElementSourceDto;

  @IsOptional()
  @IsString()
  @MaxLength(160)
  externalToolRef?: string | null;
}

export class ImportDataElementsDto {
  @IsString()
  @MinLength(1)
  csv!: string;

  @IsOptional()
  @IsBoolean()
  dryRun?: boolean;
}

export class CreatePurposeReuseRequestDto {
  @IsString()
  @MinLength(2)
  @MaxLength(64)
  newPurposeCode!: string;

  @IsString()
  @MinLength(5)
  @MaxLength(1000)
  justification!: string;
}

export class DecideDataGovApprovalDto {
  @IsEnum(DecideActionDto)
  action!: DecideActionDto;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  comment?: string;
}

export class CompleteRetentionReviewDto {
  @IsOptional()
  @IsString()
  evidenceId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000)
  notes?: string;
}
