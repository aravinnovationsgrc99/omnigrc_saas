import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { GeminiProvider } from './gemini.provider';
import { MockAiProvider } from './mock-ai.provider';
import { AiProvider, CandidateClause, AiMappingResponse, SuggestedMappingItem } from './ai-provider.interface';
import { ModelTier } from '@omnigrc/shared';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';

@Injectable()
export class AiRouterService {
  private readonly logger = new Logger(AiRouterService.name);

  constructor(
    private readonly geminiProvider: GeminiProvider,
    private readonly mockAiProvider: MockAiProvider,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  /**
   * Classify routine vs. ambiguous/high-stakes control with heuristic routing (~80% Tier 1, ~20% Tier 2)
   */
  public classifyTier(controlName: string, controlDescription: string): ModelTier {
    const desc = `${controlName} ${controlDescription}`.toLowerCase();
    const isAmbiguousOrHighStakes =
      desc.length > 250 ||
      desc.includes('may') ||
      desc.includes('depending') ||
      desc.includes('partial') ||
      desc.includes('ai system') ||
      desc.includes('machine learning') ||
      desc.includes('cross-border');

    return isAmbiguousOrHighStakes ? ModelTier.TIER_2 : ModelTier.TIER_1;
  }

  /**
   * Route and execute AI call based on tier classification and key availability
   */
  async executeMapping(params: {
    organizationId: string;
    actorId: string;
    controlId: string;
    controlName: string;
    controlDescription: string;
    candidates: CandidateClause[];
  }): Promise<{
    acceptedSuggestions: SuggestedMappingItem[];
    tierUsed: ModelTier;
    providerName: string;
    isFallback: boolean;
    fallbackReason?: string;
  }> {
    const { organizationId, actorId, controlId, controlName, controlDescription, candidates } = params;

    const targetTier = this.classifyTier(controlName, controlDescription);
    this.logger.log(`Tier classification for Control "${controlName}": ${targetTier}`);

    let provider: AiProvider;
    let isFallback = false;
    let fallbackReason: string | undefined;

    if (this.geminiProvider.isAvailable()) {
      provider = this.geminiProvider;
    } else if (process.env.NODE_ENV === 'test') {
      provider = this.mockAiProvider;
      isFallback = true;
      fallbackReason = 'MockAiProvider used in NODE_ENV=test';
    } else {
      throw new ServiceUnavailableException(
        'AI unavailable: no AI provider is configured or AI_ENABLED is false.',
      );
    }

    let rawResponse: AiMappingResponse;
    try {
      rawResponse = await provider.suggestMappings({ controlName, controlDescription, candidates });
    } catch (err: any) {
      if (process.env.NODE_ENV === 'test') {
        this.logger.error(`Primary provider ${provider.constructor.name} failed: ${err.message}. Falling back to MockAiProvider in test mode.`);
        isFallback = true;
        fallbackReason = err.message;
        rawResponse = await this.mockAiProvider.suggestMappings({ controlName, controlDescription, candidates });
      } else {
        throw new ServiceUnavailableException(`AI unavailable: ${err?.message || 'provider failed'}`);
      }
    }

    const actualTier = rawResponse.modelTier || targetTier;
    this.logger.log(`Job executed via provider: ${rawResponse.providerName} (${actualTier})${isFallback ? ' [FALLBACK]' : ''}`);

    // STAGE 2d: RESPONSE VALIDATOR
    const validCandidateIds = new Set(candidates.map((c) => c.id));
    const acceptedSuggestions: SuggestedMappingItem[] = [];

    for (const item of rawResponse.suggestions) {
      const isValidClause = validCandidateIds.has(item.clauseId);
      const isConfidenceValid = typeof item.confidenceScore === 'number' && item.confidenceScore >= 0.5;

      if (!isValidClause || !isConfidenceValid) {
        this.logger.warn(
          `REJECTED AI Suggestion for Control ${controlId}: Clause ${item.clauseCode} (${item.clauseId}), Confidence: ${item.confidenceScore}. Reason: ${
            !isValidClause ? 'Invalid clause ID not in candidates list' : 'Confidence score below 0.5 threshold'
          }`
        );

        // Audit Log for REJECTED suggestion (Metadata only)
        await this.auditLogsService.log({
          organizationId,
          actorId,
          action: 'MAPPING_REJECTED',
          entityType: 'Control',
          entityId: controlId,
          metadata: {
            controlId,
            frameworkCode: item.frameworkCode,
            clauseCode: item.clauseCode,
            clauseId: item.clauseId,
            confidenceScore: item.confidenceScore,
            modelTier: actualTier,
            rejectionReason: !isValidClause ? 'CLAUSE_NOT_IN_CANDIDATES' : 'CONFIDENCE_BELOW_THRESHOLD',
          },
        });
      } else {
        acceptedSuggestions.push(item);
      }
    }

    return {
      acceptedSuggestions,
      tierUsed: actualTier,
      providerName: rawResponse.providerName,
      isFallback,
      fallbackReason,
    };
  }
}
