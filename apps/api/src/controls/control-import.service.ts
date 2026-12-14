import { Injectable, Logger, BadRequestException, ForbiddenException } from '@nestjs/common';
import * as path from 'path';
import * as fs from 'fs';
import { fork } from 'child_process';
import * as ExcelJS from 'exceljs';
import { Readable } from 'stream';
import { PrismaService } from '../prisma/prisma.service';
import { AiRouterService } from './ai/ai-router.service';
import { FrameworkEntitlementsService } from '../frameworks/framework-entitlements.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ResourceAuthContext } from '../auth/resource-authorization.service';
import { CandidateClause } from './ai/ai-provider.interface';
import {
  AnalyzeControlsImportResponseDto,
  ExtractedControlSuggestionDto,
  PersistImportedControlsDto,
  PersistImportedControlsResponseDto,
  MappingStatus,
  isWithdrawnFrameworkReference,
} from '@omnigrc/shared';

const MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_CONTROLS_PER_IMPORT = 50;

interface RawExtractedControl {
  controlId?: string;
  owner?: string;
  title: string;
  description: string;
  category?: string;
  sourceLocation: string;
}

@Injectable()
export class ControlImportService {
  private readonly logger = new Logger(ControlImportService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly aiRouterService: AiRouterService,
    private readonly frameworkEntitlementsService: FrameworkEntitlementsService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /**
   * Safe extraction of controls from uploaded spreadsheet or text PDF
   */
  async analyzeImportFile(
    authCtx: ResourceAuthContext,
    file: any,
    frameworkId: string,
    frameworkVersionId?: string,
  ): Promise<AnalyzeControlsImportResponseDto> {
    if (!file || !file.buffer) {
      throw new BadRequestException('No file uploaded or file payload is empty.');
    }

    if (file.size > MAX_FILE_SIZE_BYTES) {
      throw new BadRequestException(`File size exceeds maximum permitted limit of 10 MB (${(file.size / (1024 * 1024)).toFixed(1)} MB uploaded).`);
    }

    const originalName = file.originalname || 'uploaded-document';
    const ext = path.extname(originalName).toLowerCase().replace('.', '');
    const allowedExts = ['xlsx', 'xls', 'csv', 'pdf'];

    if (!allowedExts.includes(ext)) {
      throw new BadRequestException(
        `Unsupported document format (.${ext}). Supported formats are: XLSX, XLS, CSV, and text-based PDF.`,
      );
    }

    // Check framework existence and tenant entitlement
    const fw = await this.prisma.framework.findUnique({
      where: { id: frameworkId },
      select: { id: true, code: true, name: true },
    });
    if (!fw) {
      throw new BadRequestException(`Selected compliance framework with ID "${frameworkId}" does not exist.`);
    }

    const isEntitled = await this.frameworkEntitlementsService.isEntitled(
      authCtx.organizationId,
      frameworkId,
      frameworkVersionId,
    );
    if (!isEntitled) {
      throw new ForbiddenException(
        `Organization is not entitled to compliance framework "${fw.code} — ${fw.name}".`,
      );
    }

    // 1. Extract raw controls from document
    let rawControls: RawExtractedControl[] = [];
    let requiresOcr = false;
    let extractionMessage: string | undefined;

    if (['xlsx', 'xls', 'csv'].includes(ext)) {
      rawControls = await this.extractFromSpreadsheet(file.buffer, ext);
    } else if (ext === 'pdf') {
      const pdfResult = await this.extractFromPdf(file.buffer);
      rawControls = pdfResult.controls;
      requiresOcr = pdfResult.requiresOcr;
      extractionMessage = pdfResult.message;
    }

    if (requiresOcr) {
      return {
        fileName: originalName,
        fileType: ext.toUpperCase(),
        totalControlsDetected: 0,
        requiresOcr: true,
        extractionMessage:
          extractionMessage ||
          'This PDF document contains scanned raster images without an embedded text layer. Scanned documents require OCR. Please provide a text-readable PDF or spreadsheet (XLSX/CSV).',
        coverage: {
          totalExtracted: 0,
          matchedCount: 0,
          unmatchedCount: 0,
          highConfidenceCount: 0,
        },
        suggestions: [],
      };
    }

    if (rawControls.length === 0) {
      return {
        fileName: originalName,
        fileType: ext.toUpperCase(),
        totalControlsDetected: 0,
        requiresOcr: false,
        extractionMessage:
          extractionMessage ||
          'No recognizable control records or rows could be parsed from this document. Ensure column headers such as "Control Name", "Description", or "Requirement" are present.',
        coverage: {
          totalExtracted: 0,
          matchedCount: 0,
          unmatchedCount: 0,
          highConfidenceCount: 0,
        },
        suggestions: [],
      };
    }

    // Deduplicate and cap to max batch
    const deduplicated: RawExtractedControl[] = [];
    const seen = new Set<string>();
    for (const item of rawControls) {
      const key = `${item.title.toLowerCase().trim()}|${item.description.toLowerCase().trim()}`;
      if (!seen.has(key)) {
        seen.add(key);
        deduplicated.push(item);
      }
      if (deduplicated.length >= MAX_CONTROLS_PER_IMPORT) break;
    }

    // 2. Query target framework candidate references
    const whereRef: any = {};
    if (frameworkVersionId) {
      whereRef.frameworkVersionId = frameworkVersionId;
    } else {
      whereRef.frameworkVersion = { frameworkId };
    }

    const rawCandidateRefs = await this.prisma.frameworkReference.findMany({
      where: whereRef,
      include: {
        frameworkVersion: {
          include: { framework: { select: { code: true } } },
        },
      },
      take: 120,
    });
    const candidateRefs = rawCandidateRefs.filter((r) => !isWithdrawnFrameworkReference(r));

    const candidateClauses: CandidateClause[] = candidateRefs.map((r) => ({
      id: r.id,
      frameworkCode: r.frameworkVersion.framework.code,
      code: r.identifier,
      title: r.title,
    }));

    // 3. Analyze each control against candidates with bounded concurrency (4), preserving order and without retries
    const IMPORT_CONCURRENCY = 4;
    const suggestions: ExtractedControlSuggestionDto[] = new Array(deduplicated.length);
    let nextIdx = 0;

    const analyzeOne = async (i: number): Promise<void> => {
      const ctrl = deduplicated[i];
      const tempId = `imp-ctrl-${i + 1}`;

      try {
        const aiResult = await this.aiRouterService.executeMapping({
          organizationId: authCtx.organizationId,
          actorId: authCtx.userId,
          controlId: tempId,
          controlName: ctrl.title,
          controlDescription: ctrl.description,
          candidates: candidateClauses,
        });

        const bestSuggestion = aiResult.acceptedSuggestions && aiResult.acceptedSuggestions[0];
        if (bestSuggestion && bestSuggestion.confidenceScore >= 0.50) {
          const matchedRef = candidateRefs.find((r) => r.id === bestSuggestion.clauseId);
          const score = bestSuggestion.confidenceScore;
          const status = score >= 0.75 ? 'MATCHED' : 'AMBIGUOUS';

          suggestions[i] = {
            tempId,
            controlId: ctrl.controlId,
            owner: ctrl.owner,
            sourceLocation: ctrl.sourceLocation,
            originalTitle: ctrl.title,
            originalDescription: ctrl.description,
            suggestedCategory: ctrl.category || 'Custom Control',
            suggestedFrameworkReferenceId: matchedRef?.id,
            suggestedReferenceIdentifier: matchedRef?.identifier || bestSuggestion.clauseCode,
            suggestedReferenceTitle: matchedRef?.title,
            confidenceScore: Number(score.toFixed(2)),
            rationale:
              bestSuggestion.reasoning ||
              `AI match with ${matchedRef?.identifier || bestSuggestion.clauseCode} based on control scope and requirements.`,
            status,
            gapsOrNotes:
              score < 0.75
                ? 'Ambiguous alignment: verify whether this control satisfies the full scope of the standard.'
                : undefined,
          };
        } else {
          suggestions[i] = {
            tempId,
            controlId: ctrl.controlId,
            owner: ctrl.owner,
            sourceLocation: ctrl.sourceLocation,
            originalTitle: ctrl.title,
            originalDescription: ctrl.description,
            suggestedCategory: ctrl.category || 'Custom Control',
            confidenceScore: 0,
            rationale:
              'No strong corresponding reference identified in the selected framework catalogue.',
            status: 'UNMATCHED',
            gapsOrNotes: 'Requirement may represent an organization-specific policy.',
          };
        }
      } catch (err: any) {
        this.logger.warn(`AI mapping failed for control "${ctrl.title}": ${err.message}`);
        suggestions[i] = {
          tempId,
          controlId: ctrl.controlId,
          owner: ctrl.owner,
          sourceLocation: ctrl.sourceLocation,
          originalTitle: ctrl.title,
          originalDescription: ctrl.description,
          suggestedCategory: ctrl.category || 'Custom Control',
          confidenceScore: 0,
          rationale: 'AI analysis could not complete for this item; review manually.',
          status: 'UNMATCHED',
          gapsOrNotes: err.message,
        };
      }
    };

    const workerCount = Math.min(IMPORT_CONCURRENCY, deduplicated.length);
    await Promise.all(
      Array.from({ length: workerCount }, async () => {
        while (true) {
          const i = nextIdx++;
          if (i >= deduplicated.length) break;
          await analyzeOne(i);
        }
      }),
    );

    // 4. Compute coverage report
    const totalExtracted = suggestions.length;
    const matchedCount = suggestions.filter((s) => s.status === 'MATCHED').length;
    const unmatchedCount = suggestions.filter((s) => s.status === 'UNMATCHED').length;
    const highConfidenceCount = suggestions.filter((s) => s.confidenceScore >= 0.85).length;

    return {
      fileName: originalName,
      fileType: ext.toUpperCase(),
      totalControlsDetected: totalExtracted,
      requiresOcr: false,
      extractionMessage:
        totalExtracted > 0
          ? `Successfully parsed ${totalExtracted} control(s) from "${originalName}".`
          : undefined,
      coverage: {
        totalExtracted,
        matchedCount,
        unmatchedCount,
        highConfidenceCount,
      },
      suggestions,
    };
  }

  /**
   * Persist accepted controls & mappings into database
   */
  async persistImportedControls(
    authCtx: ResourceAuthContext,
    dto: PersistImportedControlsDto,
  ): Promise<PersistImportedControlsResponseDto> {
    if (!dto.controls || !Array.isArray(dto.controls) || dto.controls.length === 0) {
      throw new BadRequestException('No controls provided for persistence.');
    }

    const existingControls: { id: string; name: string }[] = this.prisma.control.findMany
      ? await this.prisma.control.findMany({
          where: { organizationId: authCtx.organizationId, deletedAt: null },
          select: { id: true, name: true },
        })
      : [];

    const existingNames = new Set(existingControls.map((c) => c.name.trim().toLowerCase()));
    const createdIds: string[] = [];
    const skippedNames: string[] = [];
    let mappedCount = 0;

    for (const item of dto.controls) {
      if (!item.name || !item.description) continue;

      const trimmedName = item.name.trim();
      const normalizedName = trimmedName.toLowerCase();
      const extId = item.externalId?.trim();
      const extIdUpper = extId?.toUpperCase();
      const matchesExternalId =
        Boolean(extIdUpper) &&
        existingControls.some((c) => {
          const upper = c.name.trim().toUpperCase();
          return (
            upper === extIdUpper ||
            upper.startsWith(`${extIdUpper}:`) ||
            upper.startsWith(`${extIdUpper} `) ||
            upper.includes(`[${extIdUpper}]`)
          );
        });

      if (existingNames.has(normalizedName) || matchesExternalId) {
        skippedNames.push(trimmedName);
        continue;
      }
      existingNames.add(normalizedName);

      // 1. Create Control
      const control = await this.prisma.control.create({
        data: {
          organizationId: authCtx.organizationId,
          name: trimmedName,
          description: item.description.trim(),
          category: item.category ? item.category.trim() : 'Custom Control',
          createdById: authCtx.userId,
        },
      });

      existingControls.push({ id: control.id, name: control.name });
      createdIds.push(control.id);

      await this.auditLogsService.log({
        organizationId: authCtx.organizationId,
        actorId: authCtx.userId,
        action: 'CONTROL_CREATED',
        entityType: 'Control',
        entityId: control.id,
        metadata: {
          name: control.name,
          category: control.category,
          source: 'FILE_IMPORT',
        },
      });

      // 2. Persist AI-derived import mapping as SUGGESTED until explicit human governance sign-off
      if (item.frameworkReferenceId) {
        try {
          const mapping = await this.prisma.controlFrameworkMapping.create({
            data: {
              controlId: control.id,
              frameworkReferenceId: item.frameworkReferenceId,
              status: MappingStatus.SUGGESTED,
              confidenceScore: (item as any).confidenceScore ?? null,
              reviewedById: null,
              reviewedAt: null,
            },
          });
          mappedCount++;

          await this.auditLogsService.log({
            organizationId: authCtx.organizationId,
            actorId: authCtx.userId,
            action: 'CONTROL_MAPPING_CREATED',
            entityType: 'ControlFrameworkMapping',
            entityId: mapping.id,
            metadata: {
              controlId: control.id,
              frameworkReferenceId: item.frameworkReferenceId,
              status: mapping.status,
              source: 'AI_IMPORT_REVIEW',
            },
          });
        } catch (err: any) {
          this.logger.warn(`Failed to create mapping for imported control "${control.id}": ${err.message}`);
        }
      }
    }

    const skippedCount = skippedNames.length;
    const message =
      skippedCount > 0 && createdIds.length === 0
        ? `Skipped ${skippedCount} duplicate control(s) already present in your register (no duplicates created).`
        : skippedCount > 0
        ? `Imported ${createdIds.length} control(s); skipped ${skippedCount} duplicate control(s) already in your register.`
        : `Imported ${createdIds.length} control(s) with ${mappedCount} suggested mapping(s).`;

    return {
      createdCount: createdIds.length,
      mappedCount,
      controlIds: createdIds,
      skippedCount,
      skippedNames,
      message,
    };
  }

  /**
   * Safe spreadsheet parsing with ExcelJS (pure data, formula execution strictly prevented)
   */
  private async extractFromSpreadsheet(buffer: Buffer, ext: string): Promise<RawExtractedControl[]> {
    const workbook = new ExcelJS.Workbook();
    if (ext === 'csv') {
      const stream = new Readable();
      stream.push(buffer);
      stream.push(null);
      await workbook.csv.read(stream);
    } else {
      await workbook.xlsx.load(buffer as any);
    }

    const controls: RawExtractedControl[] = [];

    for (const worksheet of workbook.worksheets) {
      if (worksheet.state === 'hidden') continue;

      let idColIdx = -1;
      let titleColIdx = -1;
      let descColIdx = -1;
      let catColIdx = -1;
      let headerRowIdx = -1;

      // Scan rows 1..6 for header row
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (headerRowIdx !== -1 || rowNumber > 6) return;

        const cellValues = (row.values as any[]).map((v) => {
          if (!v) return '';
          if (typeof v === 'object' && 'result' in v) return String((v as any).result || '').toLowerCase();
          return String(v).toLowerCase();
        });

        cellValues.forEach((val, idx) => {
          if (val.includes('control id') || val.includes('external id') || val === 'id') {
            idColIdx = idx;
            headerRowIdx = rowNumber;
          } else if (
            val.includes('title') ||
            val.includes('control name') ||
            val.includes('control title') ||
            val.includes('requirement title') ||
            val.includes('policy name') ||
            val.includes('standard')
          ) {
            titleColIdx = idx;
            headerRowIdx = rowNumber;
          } else if (
            val.includes('description') ||
            val.includes('statement') ||
            val.includes('control text') ||
            val.includes('requirement text') ||
            val.includes('specification')
          ) {
            descColIdx = idx;
            headerRowIdx = rowNumber;
          } else if (val.includes('category') || val.includes('domain') || val.includes('family')) {
            catColIdx = idx;
          }
        });
      });

      // Extract rows
      worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
        if (headerRowIdx !== -1 && rowNumber <= headerRowIdx) return;
        if (controls.length >= MAX_CONTROLS_PER_IMPORT) return;

        const rowValues = row.values as any[];
        if (!rowValues || rowValues.length === 0) return;

        let controlId: string | undefined;
        let title = '';
        let description = '';
        let category = 'Custom Control';

        if (idColIdx !== -1 && rowValues[idColIdx]) {
          controlId = this.cleanCellValue(rowValues[idColIdx]) || undefined;
        }
        if (titleColIdx !== -1 && rowValues[titleColIdx]) {
          title = this.cleanCellValue(rowValues[titleColIdx]);
        }
        if (descColIdx !== -1 && rowValues[descColIdx]) {
          description = this.cleanCellValue(rowValues[descColIdx]);
        }
        if (catColIdx !== -1 && rowValues[catColIdx]) {
          category = this.cleanCellValue(rowValues[catColIdx]) || category;
        }

        // Fallback if no explicit header columns found
        if (!title && !description) {
          const textCells = rowValues
            .filter((v) => v !== undefined && v !== null)
            .map((v) => this.cleanCellValue(v))
            .filter((v) => v.length > 0);

          if (textCells.length >= 2) {
            title = textCells[0];
            description = textCells[1];
          } else if (textCells.length === 1 && textCells[0].length > 10) {
            title = textCells[0].slice(0, 60);
            description = textCells[0];
          }
        }

        if (title || description) {
          controls.push({
            controlId,
            title: title || description.slice(0, 50),
            description: description || title,
            category,
            sourceLocation: `${worksheet.name}: Row ${rowNumber}`,
          });
        }
      });
    }

    return controls;
  }

  /**
   * Safe text PDF extraction with OCR detection
   */
  private async extractFromPdf(buffer: Buffer): Promise<{
    controls: RawExtractedControl[];
    requiresOcr: boolean;
    message?: string;
  }> {
    let pdfText = '';
    const workerCandidates = [
      path.resolve(__dirname, '../document-intelligence/pdf-parser.worker.js'),
      path.resolve(process.cwd(), 'apps/api/src/document-intelligence/pdf-parser.worker.js'),
      path.resolve(process.cwd(), 'src/document-intelligence/pdf-parser.worker.js'),
    ];
    const workerScript = workerCandidates.find((p) => fs.existsSync(p));
    if (workerScript) {
      pdfText = await new Promise<string>((resolve) => {
        let settled = false;
        const child = fork(workerScript, [], {
          env: {
            NODE_ENV: process.env.NODE_ENV || 'production',
            PATH: process.env.PATH || '',
            SYSTEMROOT: process.env.SYSTEMROOT || '',
          },
          silent: true,
          execArgv: ['--max-old-space-size=256'],
        });
        const timer = setTimeout(() => {
          if (!settled) {
            settled = true;
            try { child.kill('SIGKILL'); } catch {}
            resolve('');
          }
        }, 10000);
        const done = (txt: string) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            try { if (!child.killed) child.kill('SIGKILL'); } catch {}
            resolve(txt);
          }
        };
        child.on('message', (msg: any) => {
          if (msg?.type === 'PDF_RESULT') done(String(msg.result?.fullText || '').trim());
          else if (msg?.type === 'PDF_ERROR') {
            this.logger.warn(`pdf-parser.worker failed: ${msg.error || 'Unknown error'}`);
            done('');
          }
        });
        child.on('error', () => done(''));
        child.on('exit', () => done(''));
        child.send({ type: 'PARSE_PDF', payload: { bufferBase64: buffer.toString('base64') } });
      });
    } else {
      try {
        // eslint-disable-next-line @typescript-eslint/no-var-requires
        const pdfParse = require('pdf-parse');
        const parsed = await pdfParse(buffer);
        pdfText = String(parsed?.text || '').trim();
      } catch (err: any) {
        this.logger.warn(`pdf-parse failed: ${err?.message || err}`);
        pdfText = '';
      }
    }

    // Fallback for uncompressed minimal PDFs if pdf-parse yielded < 30 chars
    if (pdfText.length < 30) {
      const rawContent = buffer.toString('utf8');
      const textMatches: string[] = [];
      const tjRegex = /\(([^)]+)\)\s*Tj/g;
      let match: RegExpExecArray | null;
      while ((match = tjRegex.exec(rawContent)) !== null) {
        if (match[1] && match[1].trim()) textMatches.push(match[1]);
      }
      pdfText = textMatches.join(' ').replace(/\\\(|\\\)/g, '').trim();
    }

    // Detect image-only / scanned PDF
    if (pdfText.length < 30) {
      return {
        controls: [],
        requiresOcr: true,
        message:
          'Scanned PDF detected without readable text stream. Please upload a searchable text-based PDF or use CSV/XLSX.',
      };
    }

    // Rule 1: If extracted text contains repeated "Control ID:" labels, parse labelled blocks
    // (Control ID, Control Title, Control Description, Owner) and ignore everything else.
    const controlIdLabelMatches = pdfText.match(/\bControl\s+ID\s*:/gi) || [];
    if (controlIdLabelMatches.length >= 2) {
      const blocks = pdfText.split(/(?=\bControl\s+ID\s*:)/i);
      const blockControls: RawExtractedControl[] = [];
      for (const block of blocks) {
        if (blockControls.length >= MAX_CONTROLS_PER_IMPORT) break;
        if (!/^\s*Control\s+ID\s*:/i.test(block)) continue;

        const idMatch = block.match(/Control\s+ID\s*:\s*([^\r\n]+)/i);
        const titleMatch = block.match(/Control\s+Title\s*:\s*([^\r\n]+)/i);
        const descMatch = block.match(/Control\s+Description\s*:\s*([\s\S]*?)(?=\n\s*Owner\s*:|\n\s*Control\s+ID\s*:|$)/i);
        const ownerMatch = block.match(/Owner\s*:\s*([^\r\n]+)/i);

        const controlId = idMatch?.[1]?.trim() || '';
        const title = titleMatch?.[1]?.trim() || '';
        const description = descMatch?.[1]?.replace(/\s*\r?\n\s*/g, ' ').trim() || '';
        const owner = ownerMatch?.[1]?.trim() || undefined;

        // Reject any block without an ID-like first field
        if (!/^[A-Z]{2,10}-\d{1,5}\b/i.test(controlId) || !title) {
          continue;
        }

        blockControls.push({
          controlId,
          owner,
          title,
          description: description || title,
          category: 'Custom Control',
          sourceLocation: `PDF: ${controlId}`,
        });
      }

      if (blockControls.length === 0) {
        return {
          controls: [],
          requiresOcr: false,
          message: 'Could not reliably parse control rows from this PDF table. Please use CSV or XLSX format.',
        };
      }

      return {
        controls: blockControls,
        requiresOcr: false,
      };
    }

    // Rule 2: Table-style PDFs (header with Control ID / Control Title / Control Description without repeated Control ID: labels)
    // cannot be reliably split into separate columns from flattened PDF text.
    if (/\bControl\s+ID\b/i.test(pdfText) && /\bControl\s+Title\b/i.test(pdfText) && /\bControl\s+Description\b/i.test(pdfText)) {
      return {
        controls: [],
        requiresOcr: false,
        message: 'Could not reliably parse control rows from this PDF table. Please use CSV or XLSX format.',
      };
    }

    // Split paragraphs or numbered control rows (e.g. MA-01, CTRL-01, Control 1)
    const rawParagraphs = pdfText
      .split(/(?:\r?\n){2,}|(?=(?:MA-\d+|CTRL-\d+|Control\s+\d+|REQ-\d+|\b\d+\.\d+\b))/i)
      .map((p) => p.trim())
      .filter((p) => p.length > 15);

    const idLikeFirstFieldRegex = /^(?:[A-Z]{2,10}-\d{1,5}|Control\s+\d+|REQ-\d+|CTRL-\d+)\b/i;
    const controls: RawExtractedControl[] = [];
    for (let i = 0; i < rawParagraphs.length; i++) {
      if (controls.length >= MAX_CONTROLS_PER_IMPORT) break;
      const text = rawParagraphs[i];
      const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
      const firstLine = lines[0] || '';
      if (!idLikeFirstFieldRegex.test(firstLine)) {
        continue;
      }
      const title = firstLine.slice(0, 100);
      const description = lines.length > 1 ? lines.slice(1).join(' ') : text;

      controls.push({
        title,
        description: description || title,
        category: 'Custom Control',
        sourceLocation: `PDF: Section ${i + 1}`,
      });
    }

    if (controls.length === 0) {
      return {
        controls: [],
        requiresOcr: false,
        message: 'Could not reliably parse control rows from this PDF table. Please use CSV or XLSX format.',
      };
    }

    return {
      controls,
      requiresOcr: false,
    };
  }

  private cleanCellValue(val: any): string {
    if (!val) return '';
    if (typeof val === 'object') {
      if ('result' in val) return String(val.result || '').trim();
      if ('text' in val) return String(val.text || '').trim();
      return JSON.stringify(val);
    }
    return String(val).trim();
  }
}
