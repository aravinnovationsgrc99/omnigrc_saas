import { ServiceUnavailableException } from '@nestjs/common';
import { AiRouterService } from './ai-router.service';
import { GeminiProvider } from './gemini.provider';
import { MockAiProvider } from './mock-ai.provider';
import { AnalysisQueueService } from '../../document-intelligence/analysis-queue.service';

describe('AI Fail-Closed & Feature Gating', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
  });

  it('AiRouterService fails closed with ServiceUnavailableException outside NODE_ENV=test when no provider is configured', async () => {
    process.env.NODE_ENV = 'production';
    delete process.env.GEMINI_API_KEY;
    const gemini = new GeminiProvider();
    const mock = new MockAiProvider();
    const auditLogs = { log: jest.fn() } as any;
    const router = new AiRouterService(gemini, mock, auditLogs);

    await expect(
      router.executeMapping({
        organizationId: 'org-1',
        actorId: 'user-1',
        controlId: 'ctrl-1',
        controlName: 'Access Control',
        controlDescription: 'Manage access',
        candidates: [{ id: 'ref-1', frameworkCode: 'NIST_800_53', code: 'AC-01', title: 'Policy' }],
      }),
    ).rejects.toThrow(ServiceUnavailableException);
  });

  it('AI_ENABLED=false disables GeminiProvider even when GEMINI_API_KEY is set', () => {
    process.env.GEMINI_API_KEY = 'test-key';
    process.env.AI_ENABLED = 'false';
    const gemini = new GeminiProvider();
    expect(gemini.isAvailable()).toBe(false);
  });

  it('MockAiProvider runs only when NODE_ENV=test', async () => {
    process.env.NODE_ENV = 'test';
    delete process.env.GEMINI_API_KEY;
    const gemini = new GeminiProvider();
    const mock = new MockAiProvider();
    const auditLogs = { log: jest.fn() } as any;
    const router = new AiRouterService(gemini, mock, auditLogs);

    const res = await router.executeMapping({
      organizationId: 'org-1',
      actorId: 'user-1',
      controlId: 'ctrl-1',
      controlName: 'Encryption',
      controlDescription: 'Encrypt data at rest',
      candidates: [{ id: 'ref-1', frameworkCode: 'ISO27001', code: 'A.8.24', title: 'Cryptography' }],
    });
    expect(res.providerName).toBe('MockAiProvider');
    expect(res.isFallback).toBe(true);
  });

  it('AnalysisQueueService fails closed and creates NO findings when DOC_INTELLIGENCE_EXTERNAL_AI=false outside test mode', async () => {
    process.env.NODE_ENV = 'production';
    process.env.DOC_INTELLIGENCE_EXTERNAL_AI = 'false';

    const docUpdate = jest.fn().mockResolvedValue({});
    const runUpdate = jest.fn().mockResolvedValue({});
    const tx = jest.fn();

    const prisma = {
      organizationControlStateProjection: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      documentAnalysis: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'ana-1',
          organizationId: 'org-1',
          evidenceFileName: 'policy.pdf',
          evidence: { storageKey: 'org-1/policy.pdf', fileName: 'policy.pdf', mimeType: 'application/pdf', scanStatus: 'CLEAN', status: 'ACTIVE' },
        }),
        update: docUpdate,
      },
      analysisRun: {
        create: jest.fn().mockResolvedValue({ id: 'run-1' }),
        update: runUpdate,
      },
      $transaction: tx,
    } as any;

    const extractionService = {
      extract: jest.fn().mockResolvedValue({
        fullText: 'Sample policy text',
        sections: [{ page: 1, text: 'Sample policy text' }],
        extractionStatus: 'EXTRACTED',
        extractionMethod: 'PDF_PARSE',
        isTruncated: false,
      }),
    } as any;

    const service = new AnalysisQueueService(
      prisma,
      { log: jest.fn() } as any,
      {} as any,
      extractionService,
      {} as any,
      { resolveEffectiveState: jest.fn().mockResolvedValue({ isAvailable: true }) } as any,
      { isAvailable: jest.fn().mockReturnValue(true) } as any,
    );

    await service.processJob({
      analysisId: 'ana-1',
      organizationId: 'org-1',
      userId: 'user-1',
      evidenceId: 'ev-1',
      isDurable: false,
    });

    expect(tx).not.toHaveBeenCalled();
    expect(docUpdate).toHaveBeenLastCalledWith({
      where: { id: 'ana-1' },
      data: {
        status: 'FAILED',
        errorMessage: 'AI unavailable: external AI is disabled or no AI provider is configured.',
      },
    });
  });
});
