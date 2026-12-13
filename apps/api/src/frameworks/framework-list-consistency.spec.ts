import * as fs from 'fs';
import * as path from 'path';
import { PrismaClient } from '@prisma/client';
import {
  ALL_FRAMEWORK_CODES,
  FRAMEWORK_METADATA,
  FrameworkCode,
  SUPPORTED_FRAMEWORKS,
} from '@omnigrc/shared';

const EXPECTED_EIGHT_FRAMEWORKS = [
  'ISO27001',
  'SOC2',
  'GDPR',
  'DPDP',
  'ISO42001',
  'HIPAA',
  'NIST_800_53',
  'NIST_AI_RMF',
].sort();

describe('Framework List Consistency (Single Source of Truth)', () => {
  const repoRoot = path.resolve(__dirname, '../../../..');

  it('shared FrameworkCode, SUPPORTED_FRAMEWORKS, ALL_FRAMEWORK_CODES, and FRAMEWORK_METADATA match the exact 8 frameworks', () => {
    expect(Object.values(FrameworkCode).sort()).toEqual(EXPECTED_EIGHT_FRAMEWORKS);
    expect([...ALL_FRAMEWORK_CODES].sort()).toEqual(EXPECTED_EIGHT_FRAMEWORKS);
    expect(SUPPORTED_FRAMEWORKS.map((f) => f.code).sort()).toEqual(EXPECTED_EIGHT_FRAMEWORKS);
    expect(Object.keys(FRAMEWORK_METADATA).sort()).toEqual(EXPECTED_EIGHT_FRAMEWORKS);
  });

  it('Prisma schema enum FrameworkCode matches the exact 8 frameworks', () => {
    const schema = fs.readFileSync(path.join(repoRoot, 'apps/api/prisma/schema.prisma'), 'utf8');
    const match = schema.match(/enum FrameworkCode\s*\{([^}]+)\}/);
    expect(match).not.toBeNull();
    const values = match![1]
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith('//'))
      .sort();
    expect(values).toEqual(EXPECTED_EIGHT_FRAMEWORKS);
  });

  it('control-plane-api, control-panel-web, AI knowledge base, and web components use shared list without static fallbacks', () => {
    const cpFrameworks = fs.readFileSync(
      path.join(repoRoot, 'apps/control-plane-api/src/frameworks/frameworks.service.ts'),
      'utf8',
    );
    expect(cpFrameworks).toContain("from '@omnigrc/shared'");
    expect(cpFrameworks).toContain('FRAMEWORK_METADATA');

    const cpLicensePage = fs.readFileSync(
      path.join(repoRoot, 'apps/control-panel-web/src/app/licensing/[licenseId]/page.tsx'),
      'utf8',
    );
    expect(cpLicensePage).toContain("from '@omnigrc/shared'");
    expect(cpLicensePage).toContain('SUPPORTED_FRAMEWORKS');

    const aiKb = fs.readFileSync(
      path.join(repoRoot, 'apps/api/src/controls/ai/grc-knowledge-base.ts'),
      'utf8',
    );
    expect(aiKb).toContain("from '@omnigrc/shared'");
    expect(aiKb).toContain('SUPPORTED_FRAMEWORKS');

    const aiNlp = fs.readFileSync(
      path.join(repoRoot, 'apps/api/src/controls/ai/grc-nlp.service.ts'),
      'utf8',
    );
    expect(aiNlp).toContain("'NIST 800-53'");
    expect(aiNlp).toContain("'NIST AI RMF'");

    const demoFallback = fs.readFileSync(
      path.join(repoRoot, 'apps/web/src/lib/demo-fallback.tsx'),
      'utf8',
    );
    expect(demoFallback).not.toContain('DEMO_FRAMEWORKS');
  });

  it('every framework in database has exactly one ACTIVE version with references > 0', async () => {
    const prisma = new PrismaClient();
    try {
      const fws = await prisma.framework.findMany({
        include: {
          versions: {
            where: { status: 'ACTIVE' },
            include: { _count: { select: { references: true } } },
          },
        },
        orderBy: { code: 'asc' },
      });
      expect(fws.length).toBe(8);
      for (const fw of fws) {
        expect(fw.versions.length).toBe(1);
        expect(fw.versions[0]._count.references).toBeGreaterThan(0);
      }
    } finally {
      await prisma.$disconnect();
    }
  });
});
