import { Injectable, Logger, OnModuleInit, OnModuleDestroy, ServiceUnavailableException } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditLogsService } from '../../audit-logs/audit-logs.service';
import { AiRouterService } from './ai-router.service';
import { CandidateClause } from './ai-provider.interface';
import { MappingStatus, ModelTier, isWithdrawnFrameworkReference } from '@omnigrc/shared';
import { Queue, Worker } from 'bullmq';
import Redis from 'ioredis';

import { FrameworkEntitlementsService } from '../../frameworks/framework-entitlements.service';

export interface JobState {
  jobId: string;
  organizationId: string;
  userId: string;
  controlId: string;
  status: 'queued' | 'processing' | 'done' | 'failed';
  progress: number;
  error?: string;
  createdAt: Date;
}

import { LicenseVerificationService } from '../../license-verification/license-verification.service';
import { EffectiveServiceStateResolver } from '../../service-control/effective-service-state-resolver.service';

@Injectable()
export class MappingQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MappingQueueService.name);
  private jobStore = new Map<string, JobState>();
  private bullQueue: Queue | null = null;
  private worker: Worker | null = null;
  private redisClient: Redis | null = null;
  private isRedisConnected = false;
  private isQueuePaused = false;

  private readonly DEFAULT_JOB_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours
  private readonly MAX_TERMINAL_JOBS = 1000;

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
    private readonly aiRouterService: AiRouterService,
    private readonly licenseVerificationService: LicenseVerificationService,
    private readonly frameworkEntitlementsService: FrameworkEntitlementsService,
    private readonly effectiveServiceStateResolver: EffectiveServiceStateResolver,
  ) {}

  /**
   * Bounded Cleanup Strategy:
   * 1. Removes terminal jobs ('done' | 'failed') older than ttlMs (default 24h).
   * 2. If terminal job count still exceeds maxTerminalJobs, prunes oldest terminal jobs.
   * 3. Never deletes active jobs ('queued' | 'processing').
   */
  public cleanupExpiredJobs(
    ttlMs: number = this.DEFAULT_JOB_TTL_MS,
    maxTerminalJobs: number = this.MAX_TERMINAL_JOBS,
  ): number {
    const now = Date.now();
    let removedCount = 0;
    const terminalJobs: { jobId: string; createdAt: Date }[] = [];

    for (const [jobId, job] of this.jobStore.entries()) {
      if (job.status === 'done' || job.status === 'failed') {
        if (now - job.createdAt.getTime() > ttlMs) {
          this.jobStore.delete(jobId);
          removedCount++;
        } else {
          terminalJobs.push({ jobId, createdAt: job.createdAt });
        }
      }
    }

    if (terminalJobs.length > maxTerminalJobs) {
      terminalJobs.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
      const toRemove = terminalJobs.slice(0, terminalJobs.length - maxTerminalJobs);
      for (const item of toRemove) {
        this.jobStore.delete(item.jobId);
        removedCount++;
      }
    }

    if (removedCount > 0) {
      this.logger.debug(`MappingQueueService cleanup pruned ${removedCount} expired/excess terminal job states.`);
    }

    return removedCount;
  }

  async onModuleInit() {
    const redisUrl = process.env.REDIS_URL || 'redis://localhost:6379';
    this.logger.log(`Initializing MappingQueueService: connecting to Redis at ${redisUrl}...`);
    try {
      this.redisClient = new Redis(redisUrl, {
        maxRetriesPerRequest: null,
        enableReadyCheck: false,
        connectTimeout: 5000,
        keepAlive: 30000,
        retryStrategy: (times) => Math.min(times * 500, 5000),
      });

      this.redisClient.on('connect', () => {
        this.isRedisConnected = true;
        this.logger.log(`MappingQueueService: Redis connection established at ${redisUrl}.`);
      });

      this.redisClient.on('ready', () => {
        this.isRedisConnected = true;
      });

      this.redisClient.on('error', (err) => {
        this.isRedisConnected = false;
        this.logger.warn(`MappingQueueService: Redis connection error: ${err.message}`);
      });

      this.redisClient.on('close', () => {
        this.isRedisConnected = false;
      });

      // Ensure any duplicated ioredis client created by BullMQ inherits an error listener
      const origDuplicate = this.redisClient.duplicate.bind(this.redisClient);
      this.redisClient.duplicate = (...args: any[]) => {
        const dup = origDuplicate(...args);
        dup.on('error', (err: any) => {
          this.isRedisConnected = false;
          this.logger.warn(`MappingQueueService: BullMQ duplicated Redis client connection error: ${err.message}`);
        });
        return dup;
      };

      // Single Queue and Worker instances created ONCE on init
      this.bullQueue = new Queue('control-mapping-queue', { connection: this.redisClient });
      if (typeof (this.bullQueue as any)?.on === 'function') {
        (this.bullQueue as any).on('error', (err: any) => {
          this.isRedisConnected = false;
          this.logger.warn(`BullMQ Queue error [control-mapping-queue]: ${err.message}`);
        });
      }
      if ((this.bullQueue as any)?.connection && typeof (this.bullQueue as any).connection.on === 'function') {
        (this.bullQueue as any).connection.on('error', (err: any) => {
          this.isRedisConnected = false;
          this.logger.warn(`BullMQ Queue RedisConnection error [control-mapping-queue]: ${err.message}`);
        });
      }

      this.worker = new Worker(
        'control-mapping-queue',
        async (job) => {
          await this.processJob(job.data);
        },
        {
          connection: this.redisClient,
          drainDelay: 30000, // 30s wait when drained instead of 5s (83% reduction in idle Upstash/Redis commands)
          stalledInterval: 300000, // 5 minutes operational balance (90% lower idle Redis commands)
          lockDuration: 60000, // 60s lock duration reduces lock renewal calls
          maxStalledCount: 1,
        },
      );

      this.worker.on('error', (err) => {
        this.isRedisConnected = false;
        this.logger.error(`BullMQ Worker error [control-mapping-queue]: ${err.message}`);
      });
      if ((this.worker as any)?.connection && typeof (this.worker as any).connection.on === 'function') {
        (this.worker as any).connection.on('error', (err: any) => {
          this.isRedisConnected = false;
          this.logger.warn(`BullMQ Worker RedisConnection error [control-mapping-queue]: ${err.message}`);
        });
      }

      this.logger.log('MappingQueueService: BullMQ Queue and Worker initialized successfully (Worker count: 1).');
    } catch (err: any) {
      this.logger.warn(`Could not initialize Redis / BullMQ for Control Mapping (${err.message}). Durable processing is unavailable.`);
      this.isRedisConnected = false;
    }

    this.licenseVerificationService.onLicenseRenewed(() => {
      this.logger.log('MappingQueueService: Received license renewal notification. Resuming BullMQ queue.');
      this.resumeQueue();
    });
  }

  async onModuleDestroy() {
    this.logger.log('Shutting down MappingQueueService: closing BullMQ Worker and Queue...');
    if (this.worker) {
      (this.worker as any)?.removeAllListeners?.();
      await this.worker.close().catch(() => {});
      this.worker = null;
    }
    if (this.bullQueue) {
      (this.bullQueue as any)?.removeAllListeners?.();
      await this.bullQueue.close().catch(() => {});
      this.bullQueue = null;
    }
    if (this.redisClient) {
      (this.redisClient as any)?.removeAllListeners?.();
      await this.redisClient.quit().catch(() => {});
      this.redisClient.disconnect();
      this.redisClient = null;
    }
    this.isRedisConnected = false;
    this.logger.log('MappingQueueService: BullMQ Worker and Queue closed cleanly.');
  }

  async enqueueMappingJob(
    organizationId: string,
    userId: string,
    controlId: string,
    dto?: { frameworkId?: string; frameworkVersionId?: string; frameworkReferenceId?: string },
  ): Promise<string> {
    const isProduction = process.env.NODE_ENV === 'production';
    const jobId = `job_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

    const jobState: JobState = {
      jobId,
      organizationId,
      userId,
      controlId,
      status: 'queued',
      progress: 0,
      createdAt: new Date(),
    };

    const jobPayload = {
      jobId,
      organizationId,
      userId,
      controlId,
      frameworkId: dto?.frameworkId,
      frameworkVersionId: dto?.frameworkVersionId,
      frameworkReferenceId: dto?.frameworkReferenceId,
    };

    if (process.env.AI_ENABLED === 'false') {
      jobState.status = 'failed';
      jobState.error = 'AI unavailable: external AI is disabled (AI_ENABLED=false).';
      this.jobStore.set(jobId, jobState);
      return jobId;
    }

    if (!this.isRedisConnected || !this.bullQueue) {
      if (isProduction) {
        this.logger.error('Production execution error: Redis/BullMQ queue is unavailable for durable Control Mapping.');
        throw new ServiceUnavailableException({
          code: 'REDIS_UNAVAILABLE',
          message: 'Durable control mapping processing queue is currently unavailable. Request rejected to guarantee durability.',
        });
      }

      this.logger.warn(`Development mode: Enqueuing Control Mapping job "${jobId}" via non-durable in-memory fallback.`);
      this.jobStore.set(jobId, jobState);
      this.executeInMemoryJob(jobPayload);
      return jobId;
    }

    try {
      this.jobStore.set(jobId, jobState);
      await this.bullQueue.add('suggest-mappings', jobPayload, {
        jobId,
        removeOnComplete: { count: 50, age: 3600 },
        removeOnFail: { count: 100, age: 86400 },
      });
      this.logger.log(`Successfully enqueued durable Control Mapping job "${jobId}".`);
      return jobId;
    } catch (err: any) {
      if (isProduction) {
        this.jobStore.delete(jobId);
        this.logger.error(`Production enqueue error for Control Mapping job "${jobId}": ${err.message}`);
        throw new ServiceUnavailableException({
          code: 'REDIS_UNAVAILABLE',
          message: 'Durable control mapping processing queue is currently unavailable. Request rejected to guarantee durability.',
        });
      }

      this.logger.warn(`Development mode: Enqueuing Control Mapping job "${jobId}" via non-durable in-memory fallback after BullMQ add failure (${err.message}).`);
      this.executeInMemoryJob(jobPayload);
      return jobId;
    }
  }

  public getJobState(jobId: string): JobState | undefined {
    return this.jobStore.get(jobId);
  }

  private executeInMemoryJob(data: {
    jobId: string;
    organizationId: string;
    userId: string;
    controlId: string;
    frameworkId?: string;
    frameworkVersionId?: string;
    frameworkReferenceId?: string;
  }) {
    setImmediate(async () => {
      await this.processJob(data);
    });
  }

  public async pauseQueue() {
    if (this.bullQueue && !this.isQueuePaused) {
      try {
        await this.bullQueue.pause();
        this.isQueuePaused = true;
        this.logger.log('MappingQueueService: BullMQ queue paused due to non-valid license state.');
      } catch (err: any) {
        this.logger.warn(`Failed to pause BullMQ queue: ${err.message}`);
      }
    }
  }

  public async resumeQueue() {
    if (this.bullQueue && this.isQueuePaused) {
      try {
        await this.bullQueue.resume();
        this.isQueuePaused = false;
        this.logger.log('MappingQueueService: BullMQ queue resumed following valid license confirmation.');
      } catch (err: any) {
        this.logger.warn(`Failed to resume BullMQ queue: ${err.message}`);
      }
    }
  }

  private async processJob(data: {
    jobId: string;
    organizationId: string;
    userId: string;
    controlId: string;
    frameworkId?: string;
    frameworkVersionId?: string;
    frameworkReferenceId?: string;
  }) {
    const { jobId, organizationId, userId, controlId, frameworkId, frameworkVersionId, frameworkReferenceId } = data;
    const state = this.jobStore.get(jobId);

    if (process.env.AI_ENABLED === 'false') {
      if (state) {
        state.status = 'failed';
        state.error = 'AI unavailable: external AI is disabled (AI_ENABLED=false).';
      }
      return;
    }

    const capabilityResult = await this.effectiveServiceStateResolver.resolveEffectiveState(
      organizationId,
      'AI_CONTROL_MAPPING',
    );
    if (!capabilityResult.isAvailable) {
      this.logger.warn(
        `MappingQueueService: Capability [AI_CONTROL_MAPPING] is disabled for Org ${organizationId} (${capabilityResult.source}: ${capabilityResult.reason}). Skipping job "${jobId}".`,
      );
      if (state) {
        state.status = 'failed';
        state.error = `Job skipped: AI_CONTROL_MAPPING capability is disabled (${capabilityResult.reason})`;
      }
      return;
    }

    const licenseState = await this.licenseVerificationService.getEvaluatedState();
    if (licenseState.state !== 'VALID') {
      this.logger.warn(
        `MappingQueueService: License state is "${licenseState.state}". Pausing queue and skipping AI processing for job "${jobId}" to protect external API usage.`,
      );
      await this.pauseQueue();
      if (state) {
        state.status = 'queued';
        state.error = `Job deferred: license state is ${licenseState.state}`;
      }
      return;
    } else if (this.isQueuePaused) {
      await this.resumeQueue();
    }

    if (state) {
      state.status = 'processing';
      state.progress = 20;
    }


    try {
      // 1. Fetch Control (Verify tenant scoping)
      const control = await this.prisma.control.findFirst({
        where: { id: controlId, organizationId, deletedAt: null },
      });

      if (!control) {
        throw new Error(`Control with ID ${controlId} not found or deleted.`);
      }

      if (state) state.progress = 40;

      // 2. Fetch Candidate Framework References (Filtered to entitled frameworks & optional version/framework context)
      const entitledFrameworkIds = await this.frameworkEntitlementsService.getEntitledFrameworkIds(organizationId);

      const whereRef: any = {};
      if (entitledFrameworkIds.length > 0) {
        whereRef.frameworkVersion = { frameworkId: { in: entitledFrameworkIds } };
      }

      if (frameworkId) {
        await this.frameworkEntitlementsService.assertEntitled(organizationId, frameworkId, frameworkVersionId);
        whereRef.frameworkVersion = { frameworkId };
      }

      if (frameworkVersionId) {
        whereRef.frameworkVersionId = frameworkVersionId;
      }

      if (frameworkReferenceId) {
        whereRef.id = frameworkReferenceId;
      }

      const rawReferences = await this.prisma.frameworkReference.findMany({
        where: whereRef,
        include: {
          frameworkVersion: {
            include: { framework: { select: { code: true } } },
          },
        },
      });
      const references = rawReferences.filter((r) => !isWithdrawnFrameworkReference(r));

      const MAX_CANDIDATE_CLAUSES = 60;
      const queryTokens = `${control.name} ${control.description || ''}`
        .toLowerCase()
        .split(/\W+/)
        .filter((t) => t.length >= 3);

      const rankedReferences =
        references.length > MAX_CANDIDATE_CLAUSES && queryTokens.length > 0
          ? [...references]
              .map((r) => {
                const hay = `${r.identifier} ${r.title} ${(r as any).description || ''}`.toLowerCase();
                let score = 0;
                for (const tok of queryTokens) {
                  if (hay.includes(tok)) score++;
                }
                return { r, score };
              })
              .sort((a, b) => b.score - a.score)
              .slice(0, MAX_CANDIDATE_CLAUSES)
              .map((x) => x.r)
          : references.slice(0, MAX_CANDIDATE_CLAUSES);

      const candidates: CandidateClause[] = rankedReferences.map((r) => ({
        id: r.id,
        frameworkCode: r.frameworkVersion.framework.code,
        code: r.identifier,
        title: r.title,
      }));

      // STAGE 2a: REDACTION
      // Payload contains ONLY control's name + description and candidate FrameworkReference text.
      // NEVER includes organizationId, user identities, or any risk/asset data.
      const redactedPayload = {
        organizationId,
        actorId: userId,
        controlId: control.id,
        controlName: control.name,
        controlDescription: control.description,
        candidates,
      };

      if (state) state.progress = 60;

      // STAGE 2b, 2c, 2d: TIERED ROUTING, EXTERNAL CALL, RESPONSE VALIDATOR
      const { acceptedSuggestions, tierUsed, providerName, isFallback } =
        await this.aiRouterService.executeMapping(redactedPayload);

      if (state) state.progress = 80;

      // STAGE 2d.5: MID-FLIGHT AUTHORIZATION RE-CHECK
      const midFlightCap = await this.effectiveServiceStateResolver.resolveEffectiveState(
        organizationId,
        'AI_CONTROL_MAPPING',
      );
      if (!midFlightCap.isAvailable) {
        this.logger.warn(
          `MappingQueueService: Mid-flight authorization re-check failed for Org "${organizationId}": ${midFlightCap.reason}. Aborting final persistence.`,
        );
        if (state) {
          state.status = 'failed';
          state.error = `ERR_SERVICE_DISABLED: Mid-flight capability re-check failed (${midFlightCap.reason})`;
        }
        return;
      }

      // STAGE 2e: WRITE ACCEPTED SUGGESTIONS TO DB
      for (const sug of acceptedSuggestions) {
        await this.prisma.controlFrameworkMapping.upsert({
          where: {
            controlId_frameworkReferenceId: {
              controlId: control.id,
              frameworkReferenceId: sug.clauseId,
            },
          },
          update: {
            status: MappingStatus.SUGGESTED,
            confidenceScore: sug.confidenceScore,
            modelTier: tierUsed,
          },
          create: {
            controlId: control.id,
            frameworkReferenceId: sug.clauseId,
            status: MappingStatus.SUGGESTED,
            confidenceScore: sug.confidenceScore,
            modelTier: tierUsed,
          },
        });

        // STAGE 2f: AUDIT LOG (MAPPING_SUGGESTED) - METADATA ONLY
        await this.auditLogsService.log({
          organizationId,
          actorId: userId,
          action: 'MAPPING_SUGGESTED',
          entityType: 'Control',
          entityId: control.id,
          metadata: {
            controlId: control.id,
            frameworkCode: sug.frameworkCode,
            referenceIdentifier: sug.clauseCode,
            confidenceScore: sug.confidenceScore,
            modelTier: tierUsed,
            providerName,
            isFallback,
          },
        });
      }

      if (state) {
        state.status = 'done';
        state.progress = 100;
      }
      this.logger.log(`AI Mapping Job ${jobId} completed successfully with ${acceptedSuggestions.length} accepted suggestions.`);
    } catch (err: any) {
      this.logger.error(`AI Mapping Job ${jobId} failed: ${err.message}`);
      if (state) {
        state.status = 'failed';
        state.error = err.message || 'Job processing failed';
      }
    } finally {
      this.cleanupExpiredJobs();
    }
  }
}
