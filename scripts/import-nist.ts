import * as fs from 'fs';
import * as path from 'path';
import * as crypto from 'crypto';
import { NestFactory } from '@nestjs/core';
import { FrameworkCode, FrameworkReferenceType } from '@omnigrc/shared';
import { AppModule } from '../apps/api/src/app.module';
import { PrismaService } from '../apps/api/src/prisma/prisma.service';
import { FrameworksService } from '../apps/api/src/frameworks/frameworks.service';

interface CprtElement {
  element_type: string;
  element_identifier: string;
  title?: string;
  text?: string;
}

interface CprtRelationship {
  source_element_identifier: string;
  dest_element_identifier: string;
  relationship_identifier: string;
}

interface ManifestEntry {
  frameworkCode: FrameworkCode;
  file: string;
  docIdentifier: string;
  version: string;
  officialUrl: string;
  sha256: string;
}

const stripHtml = (s: string) => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

function buildCprtReferences(frameworkCode: FrameworkCode, raw: any) {
  const root = raw?.response?.elements || raw;
  const elements: CprtElement[] = root.elements || [];
  const relationships: CprtRelationship[] = root.relationships || [];
  const byId = new Map<string, CprtElement[]>();
  for (const el of elements) {
    const arr = byId.get(el.element_identifier) || [];
    arr.push(el);
    byId.set(el.element_identifier, arr);
  }
  const childrenMap = new Map<string, string[]>();
  const parentMap = new Map<string, string>();
  const baselines: Record<string, string[]> = {};
  const baselineIds: Record<string, string> = { 'SB-Low': 'low', 'SB-Moderate': 'moderate', 'SB-High': 'high' };

  for (const rel of relationships) {
    if (rel.relationship_identifier !== 'projection') continue;
    const list = childrenMap.get(rel.source_element_identifier) || [];
    list.push(rel.dest_element_identifier);
    childrenMap.set(rel.source_element_identifier, list);
    if (baselineIds[rel.dest_element_identifier]) {
      const b = (baselines[rel.source_element_identifier] ||= []);
      if (!b.includes(baselineIds[rel.dest_element_identifier])) b.push(baselineIds[rel.dest_element_identifier]);
    }
  }

  const collectStatement = (rootId: string): string => {
    const lines: string[] = [];
    const visit = (id: string, depth: number) => {
      const cst = (byId.get(id) || []).find((e) => e.element_type === 'control_statement');
      if (cst?.text) lines.push(`${'  '.repeat(depth)}${cst.title ? `${cst.title}. ` : ''}${cst.text.trim()}`);
      for (const childId of childrenMap.get(id) || []) {
        if (childId.startsWith('CST-')) visit(childId, depth + 1);
      }
    };
    visit(`CST-${rootId}`, 0);
    return lines.join('\n').trim();
  };

  const targetTypes =
    frameworkCode === FrameworkCode.NIST_800_53
      ? new Set(['family', 'control', 'control_enhancement'])
      : new Set(['function', 'category', 'subcategory']);
  const typeMap: Record<string, FrameworkReferenceType> = {
    family: FrameworkReferenceType.DOMAINS,
    control: FrameworkReferenceType.CONTROL,
    control_enhancement: FrameworkReferenceType.SUBCLAUSE,
    function: FrameworkReferenceType.DOMAINS,
    category: FrameworkReferenceType.SECTION,
    subcategory: FrameworkReferenceType.REQUIREMENT,
  };

  for (const rel of relationships) {
    if (rel.relationship_identifier !== 'projection') continue;
    const srcEl = (byId.get(rel.source_element_identifier) || []).find((e) => targetTypes.has(e.element_type));
    const dstEl = (byId.get(rel.dest_element_identifier) || []).find((e) => targetTypes.has(e.element_type));
    if (srcEl && dstEl && srcEl.element_identifier !== dstEl.element_identifier) {
      parentMap.set(dstEl.element_identifier, srcEl.element_identifier);
    }
  }

  const seen = new Set<string>();
  const references: Array<{
    identifier: string;
    title: string;
    description: string;
    normativeText: string;
    type: FrameworkReferenceType;
    parentIdentifier?: string;
    sortOrder: number;
    provenance: { isWithdrawn: boolean; withdrawReason?: string };
  }> = [];

  for (const el of elements) {
    if (!targetTypes.has(el.element_type) || seen.has(el.element_identifier)) continue;
    seen.add(el.element_identifier);
    const discussion = (byId.get(`D-${el.element_identifier}`) || []).find((e) => e.element_type === 'discussion')?.text;
    const withdrawEl = (byId.get(`WR-${el.element_identifier}`) || []).find((e) => e.element_type === 'withdraw_reason');
    const withdraw = withdrawEl?.text;
    const isWithdrawn = Boolean(withdrawEl);
    const statement = frameworkCode === FrameworkCode.NIST_800_53 ? collectStatement(el.element_identifier) : (el.text || '').trim();
    const title = (el.title || el.element_identifier).trim();
    const normativeText = statement || (withdraw ? stripHtml(withdraw) : '') || (el.text || '').trim() || title;
    const description = (discussion ? stripHtml(discussion) : (el.text || '').trim()) || title;
    references.push({
      identifier: el.element_identifier,
      title,
      description,
      normativeText,
      type: typeMap[el.element_type] || FrameworkReferenceType.CLAUSE,
      parentIdentifier: parentMap.get(el.element_identifier),
      sortOrder: references.length + 1,
      provenance: { isWithdrawn, ...(withdraw ? { withdrawReason: stripHtml(withdraw) } : {}) },
    });
  }

  return { doc: (root.documents || [])[0] || {}, references, baselines };
}

export async function importNistFrameworks(frameworksService: FrameworksService, prisma: PrismaService, dataDir: string) {
  const manifestPath = path.join(dataDir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as { generatedAt: string; files: ManifestEntry[] };
  const results: Array<{ frameworkCode: string; action: string; versionId?: string; referenceCount?: number }> = [];

  for (const entry of manifest.files) {
    const filePath = path.join(dataDir, entry.file);
    const buf = fs.readFileSync(filePath);
    const checksum = crypto.createHash('sha256').update(buf).digest('hex');
    const raw = JSON.parse(buf.toString('utf8'));
    const { doc, references, baselines } = buildCprtReferences(entry.frameworkCode, raw);

    const fw = await prisma.framework.findUnique({ where: { code: entry.frameworkCode } });
    if (!fw) throw new Error(`Framework ${entry.frameworkCode} not found in database. Run seed first.`);

    const versions = await prisma.frameworkVersion.findMany({ where: { frameworkId: fw.id }, orderBy: { createdAt: 'desc' } });
    if (versions.some((v) => v.checksum === checksum)) {
      results.push({ frameworkCode: entry.frameworkCode, action: 'SKIPPED_UNCHANGED' });
      continue;
    }

    const baseVer = doc.version || entry.version;
    const versionStr = versions.some((v) => v.version === baseVer) ? `${baseVer}-${checksum.slice(0, 8)}` : baseVer;
    const draft = await frameworksService.createDraftVersion(entry.frameworkCode, {
      version: versionStr,
      name: doc.name || fw.name,
      publisher: 'National Institute of Standards and Technology (NIST)',
      sourceUrl: entry.officialUrl || doc.website,
      retrievedAt: manifest.generatedAt || fs.statSync(filePath).mtime.toISOString(),
      checksum,
      verifiedById: undefined,
      verifiedAt: undefined,
      provenance: { docIdentifier: entry.docIdentifier, sourceFile: entry.file, sha256: checksum, baselines },
      references,
    });

    if (!versions.some((v) => v.status === 'ACTIVE')) {
      await frameworksService.previewPublish(draft.id, entry.frameworkCode, true);
      await frameworksService.publishVersion(entry.frameworkCode, draft.id, { carryEntitlements: true });
      results.push({ frameworkCode: entry.frameworkCode, action: 'PUBLISHED', versionId: draft.id, referenceCount: references.length });
    } else {
      results.push({ frameworkCode: entry.frameworkCode, action: 'CREATED_DRAFT', versionId: draft.id, referenceCount: references.length });
    }
  }
  return results;
}

async function main() {
  if (process.env.NODE_ENV === 'production' && !process.argv.includes('--allow-prod')) {
    console.error('Refusing to run import-nist when NODE_ENV=production without --allow-prod.');
    process.exit(1);
  }
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const results = await importNistFrameworks(
      app.get(FrameworksService),
      app.get(PrismaService),
      path.resolve(__dirname, '../data/nist'),
    );
    console.log(JSON.stringify(results, null, 2));
  } finally {
    await app.close();
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
