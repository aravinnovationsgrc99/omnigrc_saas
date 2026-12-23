import {
  PrismaClient as ConsentPrismaClient,
  ConsentAction,
  ConsentActorType,
  ConsentEventSource,
  DeliveryStatus,
  DsrStatus,
  DsrType,
  IntegrationStatus,
  IntegrationType,
  NoticeStatus,
  PurposeStatus,
} from '@prisma/consent-client';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import {
  computeConsentEventHash,
  encryptWebhookSecret,
  hmacTaggedIdentifier,
  hmacTenantValue,
} from '../src/consent/consent-crypto.util';

export async function seedConsentDemoSample(organizationId: string, adminUserId?: string) {
  const consentUrl =
    process.env.CONSENT_DATABASE_URL ||
    (process.env.DATABASE_URL
      ? process.env.DATABASE_URL.replace('schema=public', 'schema=consent')
      : undefined);

  const consentPrisma = new ConsentPrismaClient(
    consentUrl ? { datasources: { db: { url: consentUrl } } } : undefined,
  );

  try {
    // Idempotent reset for demo org consent records (child tables first)
    await consentPrisma.consentExport.deleteMany({ where: { organizationId } });
    await consentPrisma.consentAcknowledgement.deleteMany({ where: { organizationId } });
    await consentPrisma.consentDelivery.deleteMany({ where: { organizationId } });
    await consentPrisma.consentOutboxEvent.deleteMany({ where: { organizationId } });
    await consentPrisma.consentIntegration.deleteMany({ where: { organizationId } });
    await consentPrisma.consentDsrRequest.deleteMany({ where: { organizationId } });
    await consentPrisma.consentOrgSettings.deleteMany({ where: { organizationId } });
    await consentPrisma.consentApiKey.deleteMany({ where: { organizationId } });
    await consentPrisma.consentTokenNonce.deleteMany({ where: { organizationId } });
    await consentPrisma.consentAuditOutbox.deleteMany({ where: { organizationId } });
    await consentPrisma.consentState.deleteMany({ where: { organizationId } });
    await consentPrisma.consentEvent.deleteMany({ where: { organizationId } });
    await consentPrisma.subject.deleteMany({ where: { organizationId } });
    await consentPrisma.notice.deleteMany({ where: { organizationId } });
    await consentPrisma.purpose.deleteMany({ where: { organizationId } });

    const healthcarePackPath = path.resolve(__dirname, '../../../docs/cmp-templates/healthcare.json');
    const healthcarePack = fs.existsSync(healthcarePackPath)
      ? JSON.parse(fs.readFileSync(healthcarePackPath, 'utf8'))
      : null;

    const legalBasisOverrides: Record<string, string> = {
      CARE_COMMUNICATIONS: 'CONSENT',
      BILLING_PAYMENTS: 'CONTRACT',
      CLINICAL_RESEARCH: 'CONSENT',
      INSURER_SHARING: 'CONSENT',
      MARKETING_OUTREACH: 'CONSENT',
    };

    const purposeDefs = healthcarePack?.purposes?.length
      ? healthcarePack.purposes.map((p: any) => ({
          code: p.code,
          name: p.name,
          description: p.description,
          legalBasis: legalBasisOverrides[p.code] || p.legalBasis || 'CONSENT',
          dataCategories: Array.isArray(p.dataCategories) ? p.dataCategories : [],
          retentionDays: p.retentionDays || 365,
          required: Boolean(p.required),
          processorVendorIds: [],
        }))
      : [
          {
            code: 'CARE_COMMUNICATIONS',
            name: 'Care & Appointment Communications',
            description: 'Appointment reminders, diagnostic report alerts, and care follow-up messages.',
            legalBasis: 'CONSENT',
            dataCategories: ['contact', 'appointment_metadata'],
            retentionDays: 365,
            required: true,
            processorVendorIds: [],
          },
          {
            code: 'BILLING_PAYMENTS',
            name: 'Billing, Claims & Receipts',
            description: 'Patient invoicing, payment settlement, and statutory accounting retention.',
            legalBasis: 'CONTRACT',
            dataCategories: ['financial', 'billing_identifiers'],
            retentionDays: 2555,
            required: true,
            processorVendorIds: [],
          },
          {
            code: 'CLINICAL_RESEARCH',
            name: 'Clinical Research & Outcomes Study',
            description: 'Voluntary participation in IRB-approved pseudonymised clinical research studies.',
            legalBasis: 'CONSENT',
            dataCategories: ['clinical_outcomes', 'demographics'],
            retentionDays: 1825,
            required: false,
            processorVendorIds: [],
          },
          {
            code: 'INSURER_SHARING',
            name: 'Insurer & TPA Claim Coordination',
            description: 'Sharing discharge summaries and claim records with your designated insurer or TPA.',
            legalBasis: 'CONSENT',
            dataCategories: ['clinical_summary', 'policy_number'],
            retentionDays: 1095,
            required: false,
            processorVendorIds: [],
          },
          {
            code: 'MARKETING_OUTREACH',
            name: 'Preventive Health Newsletters',
            description: 'Optional wellness campaigns, vaccination drives, and health camp announcements.',
            legalBasis: 'CONSENT',
            dataCategories: ['email', 'phone'],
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

    const packNotice = healthcarePack?.notices?.[0];
    const activeNotice = await consentPrisma.notice.create({
      data: {
        organizationId,
        title: packNotice?.title || 'Healthcare Patient Privacy Notice (Approved)',
        purposeIds: createdPurposes.map((p) => p.id),
        language: packNotice?.language || 'en',
        text:
          packNotice?.text ||
          'Meridian Healthcare Portal Notice — Data Collected: [DATA_COLLECTED]. Specific Purposes: [PURPOSES]. How to Withdraw Consent: [HOW_TO_WITHDRAW]. How to Exercise Rights: [HOW_TO_EXERCISE_RIGHTS]. How to Complain: [HOW_TO_COMPLAIN].',
        version: Number(packNotice?.version || 1),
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
    let sampleWithdrawEvent: any = null;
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
          if (i === 3 && action === ConsentAction.WITHDRAW && !sampleWithdrawEvent) {
            sampleWithdrawEvent = {
              id: ev.id,
              subjectId: subject.id,
              externalRef,
              seq,
              purposeCode: purpose.code,
              occurredAt,
              noticeVersion: activeNotice.version,
            };
          }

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

    // Minor subject managed by an adult guardian
    const guardianSubject = await consentPrisma.subject.create({
      data: {
        organizationId,
        externalRef: 'DEMO-GUARDIAN-0001',
        identifierHashes: [
          hmacTaggedIdentifier(organizationId, 'email:synthetic-guardian-0001@example.invalid'),
        ],
        language: 'en',
        isMinor: false,
      },
    });
    const minorSubject = await consentPrisma.subject.create({
      data: {
        organizationId,
        externalRef: 'DEMO-MINOR-0001',
        identifierHashes: [
          hmacTaggedIdentifier(organizationId, 'email:synthetic-minor-0001@example.invalid'),
        ],
        language: 'en',
        isMinor: true,
        guardianSubjectId: guardianSubject.id,
      },
    });

    const researchPurpose = createdPurposes.find((p) => p.code === 'CLINICAL_RESEARCH') || createdPurposes[0];
    const minorOccurredAt = new Date(Date.now() - 86400000 * 4);
    const minorPayloadHmac = hmacTenantValue(
      organizationId,
      JSON.stringify({ externalRef: 'DEMO-MINOR-0001', code: researchPurpose.code, action: 'GRANT', actorType: 'GUARDIAN' }),
    );
    const minorEventHash = computeConsentEventHash({
      organizationId,
      subjectId: minorSubject.id,
      purposeId: researchPurpose.id,
      seq: 1,
      noticeVersion: activeNotice.version,
      action: ConsentAction.GRANT,
      channel: 'PORTAL',
      actorType: ConsentActorType.GUARDIAN,
      guardianSubjectId: guardianSubject.id,
      guardianVerificationMethod: 'DIGILOCKER_EKYC_ASSERTED',
      guardianAssertedAtIso: minorOccurredAt.toISOString(),
      occurredAtIso: minorOccurredAt.toISOString(),
      proofTextHash: noticeHmac,
      proofPayloadHash: minorPayloadHmac,
      prevHash: 'GENESIS',
    });
    const minorEvent = await consentPrisma.consentEvent.create({
      data: {
        organizationId,
        subjectId: minorSubject.id,
        purposeId: researchPurpose.id,
        seq: 1,
        noticeId: activeNotice.id,
        noticeVersion: activeNotice.version,
        action: ConsentAction.GRANT,
        channel: 'PORTAL',
        actorType: ConsentActorType.GUARDIAN,
        guardianSubjectId: guardianSubject.id,
        guardianVerificationMethod: 'DIGILOCKER_EKYC_ASSERTED',
        guardianAssertedAt: minorOccurredAt,
        occurredAt: minorOccurredAt,
        recordedAt: minorOccurredAt,
        idempotencyKey: 'seed-DEMO-MINOR-0001-GUARDIAN-GRANT',
        proofTextHash: noticeHmac,
        proofPayloadHash: minorPayloadHmac,
        proofMetadata: { synthetic: true, guardianRef: 'DEMO-GUARDIAN-0001' },
        prevHash: 'GENESIS',
        hash: minorEventHash,
      },
    });
    await consentPrisma.consentState.create({
      data: {
        organizationId,
        subjectId: minorSubject.id,
        purposeId: researchPurpose.id,
        status: ConsentAction.GRANT,
        noticeVersion: activeNotice.version,
        lastEventId: minorEvent.id,
        lastEventHash: minorEventHash,
        channel: 'PORTAL',
      },
    });
    eventTotal++;

    // DSRs: 1 pending ERASURE due in 5 days, 1 overdue ACCESS DSR
    await consentPrisma.consentDsrRequest.createMany({
      data: [
        {
          organizationId,
          type: DsrType.ERASURE,
          subjectRef: 'DEMO-SUBJ-0002',
          status: DsrStatus.OPEN,
          dueAt: new Date(Date.now() + 5 * 86400000),
          details: 'Pending demo erasure request due in 5 days (pseudonymise identifiers on close).',
        },
        {
          organizationId,
          type: DsrType.ACCESS,
          subjectRef: 'DEMO-SUBJ-0004',
          status: DsrStatus.IN_PROGRESS,
          dueAt: new Date(Date.now() - 3 * 86400000),
          details: 'Overdue demo access request (3 days past target SLA).',
        },
      ],
    });

    // Failed webhook delivery currently retrying with exponential backoff
    const demoWebhook = await consentPrisma.consentIntegration.create({
      data: {
        organizationId,
        name: 'Patient Portal & EHR Stop-Processing Hook (Demo)',
        type: IntegrationType.WEBHOOK,
        endpointUrl: 'https://ehr-demo.example.invalid/webhooks/consent',
        signingSecretPrefix: 'cmp_whsec_demo01',
        signingSecretEncrypted: encryptWebhookSecret(
          organizationId,
          'whsec_demo_synthetic_placeholder_not_real_secret',
        ),
        subscribedPurposes: ['MARKETING_OUTREACH', 'CLINICAL_RESEARCH'],
        subscribedEvents: ['consent.withdrawn', 'consent.granted'],
        slaHours: 24,
        status: IntegrationStatus.ACTIVE,
      },
    });

    if (sampleWithdrawEvent) {
      const outboxEv = await consentPrisma.consentOutboxEvent.create({
        data: {
          organizationId,
          eventType: 'consent.withdrawn',
          consentEventId: sampleWithdrawEvent.id,
          subjectId: sampleWithdrawEvent.subjectId,
          subjectRef: sampleWithdrawEvent.externalRef,
          subjectSeq: sampleWithdrawEvent.seq,
          purposeCode: sampleWithdrawEvent.purposeCode,
          action: 'WITHDRAW',
          noticeVersion: sampleWithdrawEvent.noticeVersion,
          occurredAt: sampleWithdrawEvent.occurredAt,
          payload: {
            eventType: 'consent.withdrawn',
            subjectRef: sampleWithdrawEvent.externalRef,
            purposeCode: sampleWithdrawEvent.purposeCode,
            action: 'WITHDRAW',
            noticeVersion: sampleWithdrawEvent.noticeVersion,
            subjectSeq: sampleWithdrawEvent.seq,
          },
        },
      });
      await consentPrisma.consentDelivery.create({
        data: {
          organizationId,
          integrationId: demoWebhook.id,
          outboxEventId: outboxEv.id,
          subjectId: sampleWithdrawEvent.subjectId,
          subjectSeq: sampleWithdrawEvent.seq,
          eventType: 'consent.withdrawn',
          status: DeliveryStatus.FAILED,
          attempts: 2,
          maxAttempts: 5,
          lastStatusCode: 502,
          lastError: '502 Bad Gateway from downstream endpoint; retry scheduled.',
          nextAttemptAt: new Date(Date.now() + 10 * 60 * 1000),
          slaDueAt: new Date(Date.now() + 12 * 3600000),
        },
      });
    }

    // Phase C: Imported subjects + IMPORTED legacy consent events (batchId)
    const marketingPurpose =
      createdPurposes.find((p) => p.code === 'MARKETING_OUTREACH') || createdPurposes[0];
    const importedBatchId = 'imp_demo_batch_001';
    const importedRefs = ['DEMO-IMP-0001', 'DEMO-IMP-0002'];
    const importedWithdrawEvents: Array<{
      id: string;
      subjectId: string;
      externalRef: string;
      seq: number;
      occurredAt: Date;
    }> = [];
    for (let idx = 0; idx < importedRefs.length; idx++) {
      const extRef = importedRefs[idx];
      const impSubj = await consentPrisma.subject.create({
        data: {
          organizationId,
          externalRef: extRef,
          identifierHashes: [],
          language: 'en',
        },
      });
      const impOccurredAt = new Date(Date.now() - 86400000 * (15 + idx));
      const impRecordedAt = new Date(Date.now() - 86400000 * 2 + idx * 1000);
      const impAction = idx === 0 ? ConsentAction.WITHDRAW : ConsentAction.GRANT;
      const impPayloadHash = hmacTenantValue(
        organizationId,
        JSON.stringify({ externalRef: extRef, batchId: importedBatchId, action: impAction }),
      );
      const impHash = computeConsentEventHash({
        organizationId,
        subjectId: impSubj.id,
        purposeId: marketingPurpose.id,
        seq: 1,
        noticeVersion: activeNotice.version,
        action: impAction,
        channel: 'IMPORT:LegacyClinicBinder',
        actorType: ConsentActorType.SYSTEM,
        actorUserId: adminUserId || null,
        source: ConsentEventSource.IMPORTED,
        batchId: importedBatchId,
        occurredAtIso: impOccurredAt.toISOString(),
        recordedAtIso: impRecordedAt.toISOString(),
        proofTextHash: noticeHmac,
        proofPayloadHash: impPayloadHash,
        prevHash: 'GENESIS',
      });
      const impEv = await consentPrisma.consentEvent.create({
        data: {
          organizationId,
          subjectId: impSubj.id,
          purposeId: marketingPurpose.id,
          seq: 1,
          noticeId: activeNotice.id,
          noticeVersion: activeNotice.version,
          action: impAction,
          channel: 'IMPORT:LegacyClinicBinder',
          actorType: ConsentActorType.SYSTEM,
          actorUserId: adminUserId || null,
          source: ConsentEventSource.IMPORTED,
          batchId: importedBatchId,
          occurredAt: impOccurredAt,
          recordedAt: impRecordedAt,
          idempotencyKey: `seed-${extRef}-IMPORTED`,
          proofTextHash: noticeHmac,
          proofPayloadHash: impPayloadHash,
          proofMetadata: { synthetic: true, sourceLabel: 'LegacyClinicBinder', batchId: importedBatchId },
          prevHash: 'GENESIS',
          hash: impHash,
        },
      });
      await consentPrisma.consentState.create({
        data: {
          organizationId,
          subjectId: impSubj.id,
          purposeId: marketingPurpose.id,
          status: impAction,
          noticeVersion: activeNotice.version,
          lastEventId: impEv.id,
          lastEventHash: impHash,
          channel: 'IMPORT:LegacyClinicBinder',
        },
      });
      eventTotal++;
      if (impAction === ConsentAction.WITHDRAW) {
        importedWithdrawEvents.push({
          id: impEv.id,
          subjectId: impSubj.id,
          externalRef: extRef,
          seq: 1,
          occurredAt: impOccurredAt,
        });
      }
    }

    // Phase C: Staff-assisted event (IN_PERSON, actorType STAFF)
    const staffSubj = await consentPrisma.subject.create({
      data: {
        organizationId,
        externalRef: 'DEMO-STAFF-0001',
        identifierHashes: [],
        language: 'en',
      },
    });
    const staffOccurredAt = new Date(Date.now() - 86400000);
    const staffPayloadHash = hmacTenantValue(
      organizationId,
      JSON.stringify({ externalRef: 'DEMO-STAFF-0001', channel: 'IN_PERSON', actorType: 'STAFF' }),
    );
    const staffHash = computeConsentEventHash({
      organizationId,
      subjectId: staffSubj.id,
      purposeId: marketingPurpose.id,
      seq: 1,
      noticeVersion: activeNotice.version,
      action: ConsentAction.WITHDRAW,
      channel: 'IN_PERSON',
      actorType: ConsentActorType.STAFF,
      actorUserId: adminUserId || null,
      source: ConsentEventSource.STAFF,
      occurredAtIso: staffOccurredAt.toISOString(),
      recordedAtIso: staffOccurredAt.toISOString(),
      proofTextHash: noticeHmac,
      proofPayloadHash: staffPayloadHash,
      prevHash: 'GENESIS',
    });
    const staffEv = await consentPrisma.consentEvent.create({
      data: {
        organizationId,
        subjectId: staffSubj.id,
        purposeId: marketingPurpose.id,
        seq: 1,
        noticeId: activeNotice.id,
        noticeVersion: activeNotice.version,
        action: ConsentAction.WITHDRAW,
        channel: 'IN_PERSON',
        actorType: ConsentActorType.STAFF,
        actorUserId: adminUserId || null,
        source: ConsentEventSource.STAFF,
        occurredAt: staffOccurredAt,
        recordedAt: staffOccurredAt,
        idempotencyKey: 'seed-DEMO-STAFF-0001-IN_PERSON',
        proofTextHash: noticeHmac,
        proofPayloadHash: staffPayloadHash,
        proofMetadata: { synthetic: true, confirmedNoticeShown: true, channel: 'IN_PERSON' },
        prevHash: 'GENESIS',
        hash: staffHash,
      },
    });
    await consentPrisma.consentState.create({
      data: {
        organizationId,
        subjectId: staffSubj.id,
        purposeId: marketingPurpose.id,
        status: ConsentAction.WITHDRAW,
        noticeVersion: activeNotice.version,
        lastEventId: staffEv.id,
        lastEventHash: staffHash,
        channel: 'IN_PERSON',
      },
    });
    eventTotal++;

    // Phase C: MANUAL integration with 1 pending (within SLA) + 1 overdue PENDING_ACTION delivery
    const demoManualInt = await consentPrisma.consentIntegration.create({
      data: {
        organizationId,
        name: 'Branch Ops Manual Queue (Demo)',
        type: IntegrationType.MANUAL,
        endpointUrl: null,
        signingSecretPrefix: 'cmp_manual_demo1',
        signingSecretEncrypted: encryptWebhookSecret(
          organizationId,
          'whsec_demo_manual_not_used_for_http',
        ),
        subscribedPurposes: ['MARKETING_OUTREACH'],
        subscribedEvents: ['consent.withdrawn', 'consent.expired'],
        slaHours: 24,
        status: IntegrationStatus.ACTIVE,
        assigneeUserId: adminUserId || null,
        assigneeRole: 'ADMIN',
        notifyEmail: false,
      },
    });

    // Pending manual action (due in 18h)
    const pendingOutbox = await consentPrisma.consentOutboxEvent.create({
      data: {
        organizationId,
        eventType: 'consent.withdrawn',
        consentEventId: staffEv.id,
        subjectId: staffSubj.id,
        subjectRef: 'DEMO-STAFF-0001',
        subjectSeq: 1,
        purposeCode: marketingPurpose.code,
        action: 'WITHDRAW',
        noticeVersion: activeNotice.version,
        occurredAt: staffOccurredAt,
        payload: {
          eventType: 'consent.withdrawn',
          subjectRef: 'DEMO-STAFF-0001',
          purposeCode: marketingPurpose.code,
          action: 'WITHDRAW',
          noticeVersion: activeNotice.version,
          seq: 1,
        },
      },
    });
    await consentPrisma.consentDelivery.create({
      data: {
        organizationId,
        integrationId: demoManualInt.id,
        outboxEventId: pendingOutbox.id,
        subjectId: staffSubj.id,
        subjectSeq: 1,
        eventType: 'consent.withdrawn',
        status: DeliveryStatus.PENDING_ACTION,
        assignedToUserId: adminUserId || null,
        assignedToRole: 'ADMIN',
        slaDueAt: new Date(Date.now() + 18 * 3600000),
      },
    });

    // Overdue manual action (SLA missed 8h ago)
    const overdueSource = importedWithdrawEvents[0];
    if (overdueSource) {
      const overdueOutbox = await consentPrisma.consentOutboxEvent.create({
        data: {
          organizationId,
          eventType: 'consent.withdrawn',
          consentEventId: overdueSource.id,
          subjectId: overdueSource.subjectId,
          subjectRef: overdueSource.externalRef,
          subjectSeq: overdueSource.seq,
          purposeCode: marketingPurpose.code,
          action: 'WITHDRAW',
          noticeVersion: activeNotice.version,
          occurredAt: overdueSource.occurredAt,
          payload: {
            eventType: 'consent.withdrawn',
            subjectRef: overdueSource.externalRef,
            purposeCode: marketingPurpose.code,
            action: 'WITHDRAW',
            noticeVersion: activeNotice.version,
            seq: overdueSource.seq,
          },
        },
      });
      await consentPrisma.consentDelivery.create({
        data: {
          organizationId,
          integrationId: demoManualInt.id,
          outboxEventId: overdueOutbox.id,
          subjectId: overdueSource.subjectId,
          subjectSeq: overdueSource.seq,
          eventType: 'consent.withdrawn',
          status: DeliveryStatus.PENDING_ACTION,
          assignedToUserId: adminUserId || null,
          assignedToRole: 'ADMIN',
          slaDueAt: new Date(Date.now() - 8 * 3600000),
        },
      });
    }

    // Phase C: One Do-Not-Process ConsentExport record
    const dnpRows = [
      `DEMO-STAFF-0001,WITHDRAW,${staffOccurredAt.toISOString()}`,
      ...(overdueSource
        ? [`${overdueSource.externalRef},WITHDRAW,${overdueSource.occurredAt.toISOString()}`]
        : []),
    ];
    const exportCsv = ['externalRef,state,since', ...dnpRows].join('\n');
    const exportSha256 = crypto.createHash('sha256').update(exportCsv, 'utf8').digest('hex');
    await consentPrisma.consentExport.create({
      data: {
        organizationId,
        exportedById: adminUserId || 'SYSTEM_SEED',
        exportType: 'DO_NOT_PROCESS',
        format: 'CSV',
        filtersJson: { exportType: 'DO_NOT_PROCESS', purposeCode: marketingPurpose.code },
        rowCount: dnpRows.length,
        sha256: exportSha256,
        filename: `do-not-process-${marketingPurpose.code.toLowerCase()}-demo.csv`,
        contentText: exportCsv,
        expiresAt: new Date(Date.now() + 7 * 86400000),
      },
    });

    console.log(
      `Consent demo sample seeded: ${createdPurposes.length} healthcare purposes (ACTIVE), 2 notices (en ACTIVE + hi DRAFT), 25 adults + guardian + minor + 2 imported + 1 staff-assisted, 2 DSRs (pending erasure +5d, overdue -3d), 1 retrying FAILED webhook delivery, 1 MANUAL integration (1 pending + 1 overdue action), 1 DO_NOT_PROCESS export record, ${eventTotal} hash-chained events.`,
    );
  } finally {
    await consentPrisma.$disconnect();
  }
}
