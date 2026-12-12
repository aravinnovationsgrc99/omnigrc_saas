import { DEFAULT_GEMINI_MODEL } from '@omnigrc/shared';
import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { IntegrationConnectorDto } from '@omnigrc/shared';

@Injectable()
export class IntegrationsHubService {
  constructor(private readonly prisma: PrismaService) {}

  async getConnectors(organizationId: string): Promise<IntegrationConnectorDto[]> {
    const isResendConfigured = !!process.env.RESEND_API_KEY || !!process.env.SMTP_HOST;
    const isSlackConfigured = !!process.env.SLACK_WEBHOOK_URL || !!process.env.DEFAULT_SLACK_WEBHOOK_URL;
    const isGeminiConfigured = !!process.env.GEMINI_API_KEY;

    const dirConfig = await this.prisma.directoryIntegrationConfig.findUnique({
      where: { organizationId },
    });
    const isEntraConfigured = !!dirConfig?.enabled;

    return [
      {
        id: 'resend-email',
        name: 'Resend Email Service',
        category: 'EMAIL',
        status: isResendConfigured ? 'CONFIGURED' : 'AVAILABLE',
        description: 'Transactional email notification delivery service for due-date reminders and digests.',
        details: { provider: isResendConfigured ? 'Resend API / SMTP' : 'Console Mock Provider' },
      },
      {
        id: 'slack-webhooks',
        name: 'Slack Notification Webhooks',
        category: 'COLLABORATION',
        status: isSlackConfigured ? 'CONFIGURED' : 'NOT_CONFIGURED',
        description: 'Real-time alert dispatching for high-severity risks, audit findings, and task assignments.',
        details: { activeWebhook: isSlackConfigured ? 'Webhook Configured (Masked)' : 'None' },
      },
      {
        id: 'google-gemini-ai',
        name: 'Google Gemini Pro LLM',
        category: 'AI_LLM',
        status: isGeminiConfigured ? 'CONFIGURED' : 'AVAILABLE',
        description: 'Primary AI LLM router model for compliance framework control mapping & GRC assistance.',
        details: { model: process.env.GEMINI_MODEL || DEFAULT_GEMINI_MODEL, tier: 'GEMINI_TIER_1' },
      },
      {
        id: 'jira-software',
        name: 'Atlassian Jira Software',
        category: 'COLLABORATION',
        status: 'NOT_CONFIGURED',
        description: 'Future Roadmap: Bi-directional issue sync for vulnerability remediation tasks and audit CAPA tracking.',
        details: { syncEnabled: false, capability: 'Future Architecture Item' },
      },
      {
        id: 'microsoft-entra-id',
        name: 'Microsoft Entra ID / Active Directory',
        category: 'COLLABORATION',
        status: isEntraConfigured ? 'CONFIGURED' : 'AVAILABLE',
        description: 'Enterprise directory identity synchronization, group-to-role provisioning, and automated lifecycle deactivation.',
        details: {
          tenantId: dirConfig?.tenantId || 'Not configured',
          syncSchedule: dirConfig?.syncSchedule || 'MANUAL',
          lastSyncStatus: dirConfig?.lastSyncStatus || 'NEVER',
        },
      },
      {
        id: 'google-workspace',
        name: 'Google Workspace Directory',
        category: 'COLLABORATION',
        status: 'NOT_CONFIGURED',
        description: 'Future Roadmap: User identity and organization directory synchronization service.',
        details: { syncEnabled: false, capability: 'Future Architecture Item' },
      },
    ];
  }
}
