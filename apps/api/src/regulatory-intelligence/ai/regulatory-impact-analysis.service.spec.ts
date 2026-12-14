import { UnprocessableEntityException } from '@nestjs/common';
import { RegulatoryImpactAnalysisService } from './regulatory-impact-analysis.service';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { GeminiProvider } from '../../controls/ai/gemini.provider';
import { MockAiProvider } from '../../controls/ai/mock-ai.provider';

describe('RegulatoryImpactAnalysisService (AI Regulatory Documentation & Impact Analysis)', () => {
  let service: RegulatoryImpactAnalysisService;
  let mockPrisma: any;
  let mockAuditLogs: any;
  let mockGeminiProvider: any;
  let mockMockAiProvider: any;

  const mockOrgId = '00000000-0000-0000-0000-000000000001';
  const mockActorId = 'actor-user-1';
  const mockPubId = 'pub-rbi-cyber-2024';

  beforeEach(() => {
    mockPrisma = {
      regulatoryPublication: {
        findUnique: jest.fn().mockResolvedValue({
          id: mockPubId,
          title: 'RBI IT Governance, Risk and Cyber Resilience Master Directions 2024',
          publicationNumber: 'RBI/2024-25/11',
          source: { regulatorCode: 'RBI', displayName: 'Reserve Bank of India' },
          currentVersionNumber: 1,
          versions: [],
          currentDocumentMetadata: {
            fullText: 'Section 5.3: Regulated Entities shall report all major cyber security incidents to the Reserve Bank within six (6) hours of detection.',
          },
        }),
      },
      control: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'ctrl-1', externalId: 'MB-01', category: 'INCIDENT', name: 'Incident Response Policy', description: 'Mandates incident reporting.' },
          { id: 'ctrl-2', externalId: 'MB-02', category: 'ACCESS', name: 'MFA Enforcement', description: 'Requires MFA on admin accounts.' },
        ]),
      },
      policy: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'pol-1', title: 'AI Use Policy', status: 'ACTIVE' },
        ]),
      },
      regulatoryRemediationTask: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'rem-1', title: 'Upgrade SOC alerting to 6-hour window', status: 'IN_PROGRESS', priority: 'HIGH' },
        ]),
      },
    };

    mockAuditLogs = {
      log: jest.fn().mockResolvedValue({} as any),
    };

    mockGeminiProvider = {
      isAvailable: jest.fn().mockReturnValue(false),
      generateText: jest.fn(),
    };

    mockMockAiProvider = {
      isAvailable: jest.fn().mockReturnValue(true),
    };

    service = new RegulatoryImpactAnalysisService(
      mockPrisma,
      mockAuditLogs,
      mockGeminiProvider,
      mockMockAiProvider,
    );
  });

  describe('1. analyzePublicationImpact', () => {
    it('should throw 422 when document text is not available for the publication', async () => {
      mockPrisma.regulatoryPublication.findUnique.mockResolvedValueOnce({
        id: 'pub-no-text',
        title: 'Guidance on Responsible Adoption of Artificial Intelligence (RAAI Guidance)',
        publicationNumber: 'RBI/2026-27/327',
        source: { regulatorCode: 'RBI', displayName: 'Reserve Bank of India' },
        currentVersionNumber: 1,
        versions: [],
        currentDocumentMetadata: {},
      });

      await expect(
        service.analyzePublicationImpact('pub-no-text', mockOrgId, mockActorId, { forceReanalysis: true }),
      ).rejects.toThrow(UnprocessableEntityException);
    });

    it('should return AI-off no-analysis response without inventing findings when Gemini is unavailable', async () => {
      const report = await service.analyzePublicationImpact(mockPubId, mockOrgId, mockActorId, {
        forceReanalysis: true,
      });

      expect(report.publicationId).toBe(mockPubId);
      expect(report.regulatorCode).toBe('RBI');
      expect(report.isFallback).toBe(true);
      expect(report.aiProviderUsed).toBe('AiUnavailableNoAnalysis');
      expect(report.overallComplianceRisk).toBe('Not assessed');
      expect(report.executiveSummary).toBe('AI unavailable: document text fetched, no analysis performed');
      expect(report.findings).toHaveLength(0);
      expect(report.humanReviewRequired).toBe(true);
      expect(report.status).toBe('PENDING_HUMAN_REVIEW');

      // Verify audit log call
      expect(mockAuditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REGULATORY_PUBLICATION_AI_ANALYSIS_GENERATED',
          organizationId: mockOrgId,
          entityId: mockPubId,
        }),
      );
    });

    it('should generate structured analysis via Gemini, filter missing refs, and label Guidance as advisory', async () => {
      mockPrisma.regulatoryPublication.findUnique.mockResolvedValueOnce({
        id: 'pub-raai-guidance',
        title: 'Guidance on Responsible Adoption of Artificial Intelligence (RAAI Guidance) in the Financial Sector, 2026',
        publicationNumber: 'RBI/2026-27/327',
        source: { regulatorCode: 'RBI', displayName: 'Reserve Bank of India' },
        currentVersionNumber: 1,
        versions: [],
        currentDocumentMetadata: {
          fullText: 'Guidance I – Foundational Principles: The Seven Sutras.\n\nTrust is the foundation of responsible AI adoption in financial services.',
        },
      });
      mockGeminiProvider.isAvailable.mockReturnValue(true);
      mockGeminiProvider.generateText.mockResolvedValueOnce(
        JSON.stringify({
          executiveSummary: 'Gemini evaluated RBI Guidance with advisory recommendations.',
          overallComplianceRisk: 'MEDIUM',
          findings: [
            {
              sourceTextExcerpt: 'Trust is the foundation of responsible AI adoption in financial services.',
              clauseReference: 'Guidance I (Sutra 1)',
              changeType: 'NEW',
              aiInterpretation: 'Advisory principle for trustworthy AI.',
              potentialOrganizationalImpact: 'AI governance review.',
              recommendedAction: 'Align AI Use Policy.',
              confidence: 'HIGH',
              confidenceScore: 0.95,
            },
            {
              sourceTextExcerpt: 'Missing clause ref should be dropped.',
              clauseReference: '',
              changeType: 'NEW',
              aiInterpretation: 'Should be rejected.',
              recommendedAction: 'None.',
            },
          ],
          affectedControls: [
            {
              controlId: 'ctrl-1',
              controlName: 'Incident Response Policy',
              impactNature: 'CONTROL_ENHANCEMENT_REQUIRED',
              rationale: 'Review AI incident triage.',
              suggestedAction: 'Update procedure.',
            },
          ],
          affectedRemediations: [],
        }),
      );

      const report = await service.analyzePublicationImpact('pub-raai-guidance', mockOrgId, mockActorId, {
        forceReanalysis: true,
      });

      expect(report.aiProviderUsed).toBe('GeminiProvider');
      expect(report.isFallback).toBe(false);
      expect(report.instrumentClassification).toBe('advisory / voluntary guidance');
      expect(report.findings).toHaveLength(1);
      expect(report.findings[0].clauseReference).toBe('Guidance I (Sutra 1)');
      expect(report.findings[0].impactType).toBe('GUIDANCE_ADVISORY');
      expect(report.findings[0].isHumanReviewed).toBe(false);
      expect(report.findings[0].reviewDecision).toBe('PENDING_REVIEW');
      expect(report.humanReviewRequired).toBe(true);
    });
  });

  describe('2. reviewFinding (Human Review Workflow)', () => {
    it('should record compliance officer review decision and update review status', async () => {
      mockGeminiProvider.isAvailable.mockReturnValue(true);
      mockGeminiProvider.generateText.mockResolvedValueOnce(
        JSON.stringify({
          executiveSummary: 'Gemini evaluated RBI circular with high compliance impact.',
          overallComplianceRisk: 'CRITICAL',
          findings: [
            {
              sourceTextExcerpt: 'Mandatory 6-hour reporting window.',
              clauseReference: 'Section 5.3',
              changeType: 'MODIFIED',
              aiInterpretation: 'Strict reporting window.',
              potentialOrganizationalImpact: 'SOC playbook update needed.',
              recommendedAction: 'Automate reporting script.',
              confidence: 'HIGH',
              confidenceScore: 0.98,
            },
          ],
          affectedControls: [],
          affectedRemediations: [],
        }),
      );
      // 1. Generate report
      const initialReport = await service.analyzePublicationImpact(mockPubId, mockOrgId, mockActorId, {
        forceReanalysis: true,
      });
      const findingId = initialReport.findings[0].id;

      // 2. Review first finding
      const reviewedReport = await service.reviewFinding(mockPubId, mockOrgId, mockActorId, {
        findingId,
        decision: 'ACCEPTED',
        reviewNotes: 'Verified with CISO. Proceeding with SOC playbook update.',
      });

      const reviewedFinding = reviewedReport.findings.find((f) => f.id === findingId);
      expect(reviewedFinding?.isHumanReviewed).toBe(true);
      expect(reviewedFinding?.humanReviewDecision).toBe('ACCEPTED');
      expect(reviewedFinding?.reviewNotes).toContain('Verified with CISO');
      expect(reviewedFinding?.reviewedById).toBe(mockActorId);

      // Verify audit log
      expect(mockAuditLogs.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'REGULATORY_AI_FINDING_REVIEWED',
          entityId: findingId,
        }),
      );
    });
  });
});
