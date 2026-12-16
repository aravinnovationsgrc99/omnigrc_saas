import { PrismaClient as ConsentPrismaClient, ConsentAction, NoticeStatus, PurposeStatus } from '@prisma/consent-client';
import {
  computeConsentEventHash,
  hmacTaggedIdentifier,
  hmacTenantValue,
} from '../src/consent/consent-crypto.util';

export async function seedConsentDemoSample(organizationId: string) {
  const consentUrl =
    process.env.CONSENT_DATABASE_URL ||
    (process.env.DATABASE_URL
      ? process.env.DATABASE_URL.replace('schema=public', 'schema=consent')
      : undefined);

  const consentPrisma = new ConsentPrismaClient(
    consentUrl ? { datasources: { db: { url: consentUrl } } } : undefined,
  );

  try {
    // Idempotent reset for demo org consent records
    await consentPrisma.consentTokenNonce.deleteMany({ where: { organizationId } });
    await consentPrisma.consentAuditOutbox.deleteMany({ where: { organizationId } });
    await consentPrisma.consentState.deleteMany({ where: { organizationId } });
    await consentPrisma.consentEvent.deleteMany({ where: { organizationId } });
    await consentPrisma.subject.deleteMany({ where: { organizationId } });
    await consentPrisma.notice.deleteMany({ where: { organizationId } });
    await consentPrisma.purpose.deleteMany({ where: { organizationId } });

    const purposeDefs = [
      {
        code: 'CARE_COMMUNICATIONS',
        name: 'Care Communications & Appointment Reminders (Sample)',
        description: 'Synthetic sample: appointment confirmations, follow-up care reminders, and portal alerts.',
        legalBasis: 'CONSENT',
        dataCategories: ['contact', 'demographics', 'scheduling'],
        retentionDays: 730,
        required: true,
        processorVendorIds: [],
      },
      {
        code: 'BILLING_PAYMENTS',
        name: 'Billing & Claims Settlement (Sample)',
        description: 'Synthetic sample: invoice generation, payment receipts, and statement reconciliation.',
        legalBasis: 'CONTRACT',
        dataCategories: ['financial', 'billing', 'contact'],
        retentionDays: 2555,
        required: true,
        processorVendorIds: [],
      },
      {
        code: 'CLINICAL_RESEARCH',
        name: 'Pseudonymised Research & Outcomes Analytics (Sample)',
        description: 'Synthetic sample: optional participation in outcomes studies after removing direct identifiers.',
        legalBasis: 'CONSENT',
        dataCategories: ['pseudonymised_records', 'telemetry'],
        retentionDays: 1825,
        required: false,
        processorVendorIds: [],
      },
      {
        code: 'INSURER_SHARING',
        name: 'Third-Party Insurer & TPA Sharing (Sample)',
        description: 'Synthetic sample: transmitting claim substantiation to designated insurer processors.',
        legalBasis: 'CONSENT',
        dataCategories: ['claims', 'identity_hash', 'billing'],
        retentionDays: 1095,
        required: false,
        processorVendorIds: [],
      },
      {
        code: 'MARKETING_OUTREACH',
        name: 'Wellness & Product Marketing Outreach (Sample)',
        description: 'Synthetic sample: promotional newsletters and optional service announcements.',
        legalBasis: 'CONSENT',
        dataCategories: ['contact', 'preferences'],
        retentionDays: 365,
        required: false,
        processorVendorIds: [],
      },
    ];

    const createdPurposes: any[] = [];
    for (const def of purposeDefs) {
      const p = await consentPrisma.purpose.create({
        data: {
          organizationId,
          code: def.code,
          name: def.name,
          description: def.description,
          legalBasis: def.legalBasis,
          dataCategories: def.dataCategories,
          retentionDays: def.retentionDays,
          required: def.required,
          processorVendorIds: def.processorVendorIds,
          version: 1,
          status: PurposeStatus.ACTIVE,
        },
      });
      createdPurposes.push(p);
    }

    const activeNotice = await consentPrisma.notice.create({
      data: {
        organizationId,
        title: 'Synthetic Healthcare-Style Consent Notice (English v1)',
        purposeIds: createdPurposes.map((p) => p.id),
        language: 'en',
        text: 'SYNTHETIC DEMO NOTICE: We request your consent to process personal data for Care Communications, Billing, optional Research, Insurer Sharing, and Marketing Outreach. You may withdraw optional consents at any time.',
        version: 1,
        status: NoticeStatus.ACTIVE,
        publishedAt: new Date(Date.now() - 86400000 * 30),
      },
    });

    await consentPrisma.notice.create({
      data: {
        organizationId,
        title: 'Synthetic Consent Notice Draft (Hindi v1)',
        purposeIds: createdPurposes.map((p) => p.id),
        language: 'hi',
        text: 'SYNTHETIC DEMO DRAFT (HI): देखभाल संचार, बिलिंग, अनुसंधान, बीमा साझाकरण और विपणन के लिए सहमति सूचना मसौदा।',
        version: 1,
        status: NoticeStatus.DRAFT,
      },
    });

    const noticeHmac = hmacTenantValue(organizationId, activeNotice.text);
    const channels = ['WEB', 'MOBILE', 'PORTAL', 'BRANCH'];

    let eventTotal = 0;
    for (let i = 1; i <= 25; i++) {
      const padded = String(i).padStart(4, '0');
      const externalRef = `DEMO-SUBJ-${padded}`;
      const idHash = hmacTaggedIdentifier(
        organizationId,
        `email:synthetic-subject-${padded}@example.invalid`,
      );

      const subject = await consentPrisma.subject.create({
        data: {
          organizationId,
          externalRef,
          identifierHashes: [idHash],
          language: i % 5 === 0 ? 'hi' : 'en',
        },
      });

      let prevHash = 'GENESIS';
      let seq = 0;
      let baseTime = Date.now() - (26 - i) * 3600000;

      for (let pIdx = 0; pIdx < createdPurposes.length; pIdx++) {
        const purpose = createdPurposes[pIdx];
        const channel = channels[(i + pIdx) % channels.length];

        const sequence: ConsentAction[] =
          pIdx === 4 && i % 3 === 0
            ? [ConsentAction.GRANT, ConsentAction.WITHDRAW]
            : pIdx === 2 && i % 4 === 0
              ? [ConsentAction.DENY]
              : pIdx === 3 && i % 7 === 0
                ? [ConsentAction.GRANT, ConsentAction.EXPIRE]
                : [ConsentAction.GRANT];

        for (const action of sequence) {
          seq++;
          baseTime += 60000;
          const occurredAt = new Date(baseTime);
          const recordedAt = new Date(baseTime + 500);
          const payloadHmac = hmacTenantValue(
            organizationId,
            JSON.stringify({ externalRef, code: purpose.code, action, channel }),
          );

          const hash = computeConsentEventHash({
            organizationId,
            subjectId: subject.id,
            purposeId: purpose.id,
            seq,
            noticeVersion: activeNotice.version,
            action,
            channel,
            occurredAtIso: occurredAt.toISOString(),
            proofTextHash: noticeHmac,
            proofPayloadHash: payloadHmac,
            prevHash,
          });

          const ev = await consentPrisma.consentEvent.create({
            data: {
              organizationId,
              subjectId: subject.id,
              purposeId: purpose.id,
              seq,
              noticeId: activeNotice.id,
              noticeVersion: activeNotice.version,
              action,
              channel,
              occurredAt,
              recordedAt,
              idempotencyKey: `seed-${externalRef}-${purpose.code}-${action}-${baseTime}`,
              proofTextHash: noticeHmac,
              proofPayloadHash: payloadHmac,
              proofMetadata: { synthetic: true, channel },
              prevHash,
              hash,
            },
          });

          prevHash = hash;
          eventTotal++;

          await consentPrisma.consentState.upsert({
            where: {
              organizationId_subjectId_purposeId: {
                organizationId,
                subjectId: subject.id,
                purposeId: purpose.id,
              },
            },
            update: {
              status: action,
              noticeVersion: activeNotice.version,
              lastEventId: ev.id,
              lastEventHash: hash,
              channel,
            },
            create: {
              organizationId,
              subjectId: subject.id,
              purposeId: purpose.id,
              status: action,
              noticeVersion: activeNotice.version,
              lastEventId: ev.id,
              lastEventHash: hash,
              channel,
            },
          });
        }
      }
    }

    console.log(
      `Consent demo sample seeded: ${createdPurposes.length} purposes, 2 notices, 25 fictional subjects, ${eventTotal} hash-chained events.`,
    );
  } finally {
    await consentPrisma.$disconnect();
  }
}
