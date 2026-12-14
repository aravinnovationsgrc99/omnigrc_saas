import { IsString, IsNotEmpty, IsOptional, IsEnum, IsNumber, Min, Max, IsArray, ValidateNested } from 'class-validator';
import { Type } from 'class-transformer';
import { MappingStatus, AuditCheckResult } from '@omnigrc/shared';

export class CreateControlDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  code?: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  owner?: string;

  @IsString()
  @IsOptional()
  departmentId?: string;

  @IsString()
  @IsOptional()
  projectId?: string;
}


export class UpdateControlDto {
  @IsString()
  @IsOptional()
  name?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  departmentId?: string;

  @IsString()
  @IsOptional()
  projectId?: string;
}

export class ControlQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number;

  @IsString()
  @IsOptional()
  search?: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsEnum(MappingStatus)
  @IsOptional()
  status?: MappingStatus;

  @IsString()
  @IsOptional()
  frameworkId?: string;

  @IsString()
  @IsOptional()
  frameworkVersionId?: string;

  @IsString()
  @IsOptional()
  frameworkReferenceId?: string;
}

export class CreateControlMappingDto {
  @IsString()
  @IsOptional()
  frameworkReferenceId?: string;

  @IsString()
  @IsOptional()
  frameworkClauseId?: string;
}

export class SuggestMappingsDto {
  @IsString()
  @IsOptional()
  frameworkId?: string;

  @IsString()
  @IsOptional()
  frameworkVersionId?: string;

  @IsString()
  @IsOptional()
  frameworkReferenceId?: string;
}

export class SignOffMappingDto {
  @IsString()
  @IsNotEmpty()
  decision: 'APPROVE' | 'OVERRIDE';

  @IsString()
  @IsOptional()
  overrideReferenceId?: string;

  @IsString()
  @IsOptional()
  overrideClauseId?: string;

  @IsString()
  @IsOptional()
  note?: string;
}

export class AttachControlEvidenceDto {
  @IsString()
  @IsNotEmpty()
  evidenceId: string;
}

export class ControlEvidenceQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number;

  @IsString()
  @IsOptional()
  search?: string;
}

export class CreateControlTestDto {
  @IsString()
  @IsNotEmpty()
  assessmentId: string;

  @IsString()
  @IsOptional()
  title?: string;

  @IsString()
  @IsOptional()
  description?: string;

  @IsEnum(AuditCheckResult)
  @IsOptional()
  result?: AuditCheckResult;

  @IsString()
  @IsOptional()
  notes?: string;
}

export class ControlTestQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number;

  @IsString()
  @IsOptional()
  search?: string;

  @IsEnum(AuditCheckResult)
  @IsOptional()
  result?: AuditCheckResult;

  @IsString()
  @IsOptional()
  assessmentId?: string;
}

export class AnalyzeControlsImportQueryDto {
  @IsString()
  @IsNotEmpty()
  frameworkId: string;

  @IsString()
  @IsOptional()
  frameworkVersionId?: string;
}

export class PersistImportedControlItemDto {
  @IsString()
  @IsOptional()
  externalId?: string;

  @IsString()
  @IsNotEmpty()
  name: string;

  @IsString()
  @IsNotEmpty()
  description: string;

  @IsString()
  @IsOptional()
  category?: string;

  @IsString()
  @IsOptional()
  frameworkReferenceId?: string;

  @IsString()
  @IsOptional()
  frameworkClauseId?: string;

  @IsEnum(MappingStatus)
  @IsOptional()
  status?: MappingStatus;

  @IsNumber()
  @IsOptional()
  @Min(0)
  @Max(1)
  confidenceScore?: number;
}

export class PersistImportedControlsDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PersistImportedControlItemDto)
  controls: PersistImportedControlItemDto[];
}
