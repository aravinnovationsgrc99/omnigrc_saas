import { Test, TestingModule } from '@nestjs/testing';
import { AuthService } from './auth.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { ResendMailerService } from '../notifications/mailer/resend-mailer.service';
import { JwtService } from '@nestjs/jwt';
import { LicenseVerificationService } from '../license-verification/license-verification.service';
import { EffectiveServiceStateResolver } from '../service-control/effective-service-state-resolver.service';
import {
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  BadRequestException,
  NotFoundException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import * as crypto from 'crypto';
import { Role, InvitationStatus, OrgType, ProductAccessStatus } from '@omnigrc/shared';

describe('AuthService', () => {
  let service: AuthService;
  let prisma: jest.Mocked<any>;
  let auditLogsService: jest.Mocked<any>;
  let resendMailerService: jest.Mocked<any>;
  let effectiveResolver: jest.Mocked<any>;

  beforeEach(async () => {
    effectiveResolver = {
      resolveAllEffectiveStates: jest.fn().mockResolvedValue({
        GRC_CORE_ASSETS: { capabilityCode: 'GRC_CORE_ASSETS', effectiveState: 'AVAILABLE', isAvailable: true },
      }),
      resolveEffectiveState: jest.fn().mockResolvedValue({
        capabilityCode: 'GRC_CORE_ASSETS', effectiveState: 'AVAILABLE', isAvailable: true
      }),
    };
    prisma = {
      $transaction: jest.fn((callback) => callback(prisma)),
      user: {
        findUnique: jest.fn(),
        findFirst: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
      },
      organization: {
        create: jest.fn(),
        update: jest.fn(),
        findUnique: jest.fn(),
      },
      invitation: {
        findUnique: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      asset: {
        createMany: jest.fn(),
      },
      organizationControlStateProjection: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
      organizationMembership: {
        findUnique: jest.fn().mockResolvedValue(null),
        upsert: jest.fn().mockResolvedValue({}),
      },
    };

    auditLogsService = {
      log: jest.fn().mockResolvedValue({}),
    };

    resendMailerService = {
      sendEmail: jest.fn().mockResolvedValue(true),
    };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        AuthService,
        { provide: PrismaService, useValue: prisma },
        { provide: AuditLogsService, useValue: auditLogsService },
        { provide: ResendMailerService, useValue: resendMailerService },
        {
          provide: LicenseVerificationService,
          useValue: {
            getEvaluatedStateForOrganization: jest.fn().mockResolvedValue({ state: 'VALID' }),
          },
        },
        {
          provide: JwtService,
          useValue: {
            sign: jest.fn().mockReturnValue('mocked-jwt-token'),
            verify: jest.fn().mockReturnValue({ sub: 'user-1' }),
          },
        },
        {
          provide: EffectiveServiceStateResolver,
          useValue: effectiveResolver,
        },
      ],
    }).compile();

    service = module.get<AuthService>(AuthService);
  });

  it('should be defined', () => {
    expect(service).toBeDefined();
  });

  describe('Registration & Onboarding', () => {
    it('should reject arbitrary customer organization registration with ForbiddenException ORGANIZATION_CREATION_RESTRICTED', async () => {
      await expect(
        service.register({
          organizationName: 'Acme Corp',
          name: 'Admin User',
          email: 'admin@acme.com',
          password: 'password123',
        }),
      ).rejects.toThrow(ForbiddenException);
    });
  });

  describe('Secure Invitation System - Creation & Token Hashing', () => {
    const adminUser = {
      id: 'admin-1',
      name: 'Org A Admin',
      email: 'admin@orga.com',
      organizationId: 'org-A',
      organization: { id: 'org-A', name: 'Organization A' },
    };

    it('should create invitation, hash token with SHA-256, and return raw token inviteUrl only to creating admin', async () => {
      prisma.user.findUnique.mockResolvedValue(adminUser);
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.invitation.updateMany.mockResolvedValue({ count: 0 });

      const createdInv = {
        id: 'inv-123',
        organizationId: 'org-A',
        email: 'invitee@orga.com',
        role: Role.ANALYST,
        invitedById: 'admin-1',
        tokenHash: 'hashed-token-value',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        status: InvitationStatus.PENDING,
        createdAt: new Date(),
      };
      prisma.invitation.create.mockResolvedValue(createdInv);

      const result = await service.createInvitation('admin-1', {
        email: 'INVITEE@ORGA.COM ',
        role: Role.ANALYST,
      });

      expect(result.id).toBe('inv-123');
      expect(result.email).toBe('invitee@orga.com');
      expect(result.status).toBe(InvitationStatus.PENDING);
      expect(result.inviteUrl).toContain('/invite/accept?token=');

      // Verify raw token is NEVER saved in DB payload (only SHA-256 tokenHash)
      const createCallData = prisma.invitation.create.mock.calls[0][0].data;
      expect(createCallData.tokenHash).toBeDefined();
      expect(createCallData.tokenHash.length).toBe(64);
      expect(createCallData.rawToken).toBeUndefined();

      // Verify email dispatch
      expect(resendMailerService.sendEmail).toHaveBeenCalledWith(
        expect.objectContaining({
          to: 'invitee@orga.com',
          subject: expect.stringContaining('Organization A'),
        }),
        expect.anything(),
      );
    });

    it('should handle Resend email dispatch failure gracefully without producing an inconsistent state', async () => {
      prisma.user.findUnique.mockResolvedValue(adminUser);
      prisma.user.findFirst.mockResolvedValue(null);
      prisma.invitation.updateMany.mockResolvedValue({ count: 0 });

      resendMailerService.sendEmail.mockRejectedValue(new Error('SMTP Connection Failed'));

      prisma.invitation.create.mockResolvedValue({
        id: 'inv-recoverable',
        organizationId: 'org-A',
        email: 'invitee@orga.com',
        role: Role.ANALYST,
        invitedById: 'admin-1',
        tokenHash: 'hash-fail',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        status: InvitationStatus.PENDING,
        createdAt: new Date(),
      });

      const res = await service.createInvitation('admin-1', {
        email: 'invitee@orga.com',
        role: Role.ANALYST,
      });

      expect(res.id).toBe('inv-recoverable');
      expect(res.status).toBe(InvitationStatus.PENDING);
      expect(res.inviteUrl).toBeDefined();
    });

    it('should NOT include raw token or inviteUrl in listInvitations response', async () => {
      prisma.user.findUnique.mockResolvedValue(adminUser);
      prisma.invitation.updateMany.mockResolvedValue({ count: 0 });
      prisma.invitation.findMany.mockResolvedValue([
        {
          id: 'inv-1',
          organizationId: 'org-A',
          email: 'user1@orga.com',
          role: Role.ANALYST,
          invitedById: 'admin-1',
          tokenHash: 'some-hash',
          expiresAt: new Date(),
          status: InvitationStatus.PENDING,
          createdAt: new Date(),
        },
      ]);

      const list = await service.listInvitations('admin-1');
      expect(list[0].inviteUrl).toBeUndefined();
    });
  });

  describe('Secure Invitation System - Validation & Transactional Acceptance', () => {
    const rawToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    const expectedTokenHash = crypto.createHash('sha256').update(rawToken).digest('hex');

    const validInvitation = {
      id: 'inv-789',
      organizationId: 'org-A',
      email: 'invitee@orga.com',
      role: Role.ANALYST,
      tokenHash: expectedTokenHash,
      status: InvitationStatus.PENDING,
      expiresAt: new Date(Date.now() + 86400000),
      organization: { id: 'org-A', name: 'Organization A', primaryRegion: 'India', onboardingCompleted: true, createdAt: new Date() },
    };

    it('should validate invitation token without mutating state', async () => {
      prisma.invitation.findUnique.mockResolvedValue(validInvitation);

      const res = await service.validateInvitation(rawToken);

      expect(res.valid).toBe(true);
      expect(res.organizationName).toBe('Organization A');
      expect(res.email).toBe('invitee@orga.com');
      expect(res.role).toBe(Role.ANALYST);
    });

    it('should accept invitation for a new user inside a Prisma transaction', async () => {
      prisma.invitation.updateMany.mockResolvedValue({ count: 1 });
      prisma.invitation.findUnique.mockResolvedValue(validInvitation);
      prisma.user.findUnique.mockResolvedValue(null);
      prisma.user.create.mockResolvedValue({
        id: 'new-user-1',
        organizationId: 'org-A',
        name: 'New Invitee User',
        email: 'invitee@orga.com',
        passwordHash: 'hashed-pass',
        role: Role.ANALYST,
        emailNotifications: true,
        passwordSetupRequired: false,
        createdAt: new Date(),
        organization: validInvitation.organization,
      });

      const res = await service.acceptInvitation({
        token: rawToken,
        password: 'securePassword123!',
        name: 'New Invitee User',
      });

      expect(prisma.$transaction).toHaveBeenCalled();
      expect(res.user.email).toBe('invitee@orga.com');
      expect(res.user.organizationId).toBe('org-A');
      expect(res.user.role).toBe(Role.ANALYST);
    });

    it('should rollback transaction and leave invitation pending if user creation fails inside transaction', async () => {
      prisma.$transaction.mockImplementation(async (cb) => {
        return cb({
          invitation: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest.fn().mockResolvedValue(validInvitation),
          },
          user: {
            findUnique: jest.fn().mockResolvedValue(null),
            create: jest.fn().mockRejectedValue(new Error('DB Constraint Violation')),
          },
        });
      });

      await expect(
        service.acceptInvitation({
          token: rawToken,
          password: 'password123',
        }),
      ).rejects.toThrow('DB Constraint Violation');
    });

    it('should update password and clear passwordSetupRequired when existing user requires password setup', async () => {
      const existingUserWithSetupRequired = {
        id: 'user-existing-1',
        email: 'invitee@orga.com',
        name: 'Initial Name',
        organizationId: 'org-A',
        role: Role.ADMIN,
        passwordHash: 'old-random-hash',
        passwordSetupRequired: true,
        createdAt: new Date(),
        organization: { id: 'org-A', name: 'Organization A', primaryRegion: 'India', onboardingCompleted: true, createdAt: new Date() },
      };

      prisma.$transaction.mockImplementation(async (cb) => {
        return cb({
          invitation: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest.fn().mockResolvedValue(validInvitation),
          },
          user: {
            findUnique: jest.fn().mockResolvedValue(existingUserWithSetupRequired),
            update: jest.fn().mockImplementation(({ data }) => Promise.resolve({
              ...existingUserWithSetupRequired,
              passwordHash: data.passwordHash,
              passwordSetupRequired: false,
              name: data.name || existingUserWithSetupRequired.name,
            })),
          },
        });
      });

      const res = await service.acceptInvitation({
        token: rawToken,
        password: 'newPermanentPassword123!',
        name: 'Aryan Sayal',
      });

      expect(res.user.email).toBe('invitee@orga.com');
      expect(res.user.passwordSetupRequired).toBe(false);
    });

    it('should reject acceptance when existing user requires password setup but password is invalid or missing', async () => {
      const existingUserWithSetupRequired = {
        id: 'user-existing-1',
        email: 'invitee@orga.com',
        name: 'Initial Name',
        organizationId: 'org-A',
        role: Role.ADMIN,
        passwordHash: 'old-random-hash',
        passwordSetupRequired: true,
        createdAt: new Date(),
        organization: { id: 'org-A', name: 'Organization A', primaryRegion: 'India', onboardingCompleted: true, createdAt: new Date() },
      };

      prisma.$transaction.mockImplementation(async (cb) => {
        return cb({
          invitation: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest.fn().mockResolvedValue(validInvitation),
          },
          user: {
            findUnique: jest.fn().mockResolvedValue(existingUserWithSetupRequired),
            update: jest.fn(),
          },
        });
      });

      await expect(
        service.acceptInvitation({
          token: rawToken,
          password: '123',
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it('should preserve existing password and NOT overwrite it when existing user does not require password setup', async () => {
      const activeExistingUser = {
        id: 'user-existing-active',
        email: 'invitee@orga.com',
        name: 'Existing Active User',
        organizationId: 'org-A',
        role: Role.ADMIN,
        passwordHash: 'existing-secure-password-hash',
        passwordSetupRequired: false,
        createdAt: new Date(),
        organization: { id: 'org-A', name: 'Organization A', primaryRegion: 'India', onboardingCompleted: true, createdAt: new Date() },
      };

      const userUpdateMock = jest.fn();

      prisma.$transaction.mockImplementation(async (cb) => {
        return cb({
          invitation: {
            updateMany: jest.fn().mockResolvedValue({ count: 1 }),
            findUnique: jest.fn().mockResolvedValue(validInvitation),
          },
          user: {
            findUnique: jest.fn().mockResolvedValue(activeExistingUser),
            update: userUpdateMock,
          },
        });
      });

      const res = await service.acceptInvitation({
        token: rawToken,
        password: 'attemptedNewPassword123!',
      });

      expect(res.user.email).toBe('invitee@orga.com');
      expect(userUpdateMock).not.toHaveBeenCalled();
    });

    it('should safely handle concurrent/double acceptance without race condition', async () => {
      prisma.invitation.updateMany.mockResolvedValue({ count: 0 });
      prisma.invitation.findUnique.mockResolvedValue({
        ...validInvitation,
        status: InvitationStatus.ACCEPTED,
      });

      await expect(
        service.acceptInvitation({
          token: rawToken,
          password: 'password123',
        }),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('Tenant Isolation & Token Rotation (Resend & Copy Link)', () => {
    it('should prevent Admin from Organization B from revoking an invitation belonging to Organization A', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-orgB',
        organizationId: 'org-B',
      });

      prisma.invitation.findUnique.mockResolvedValue({
        id: 'inv-orgA-1',
        organizationId: 'org-A',
        status: InvitationStatus.PENDING,
      });

      await expect(service.revokeInvitation('admin-orgB', 'inv-orgA-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should prevent Admin from Organization B from obtaining a copy link for Organization A invitation', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-orgB',
        organizationId: 'org-B',
      });

      prisma.invitation.findUnique.mockResolvedValue({
        id: 'inv-orgA-1',
        organizationId: 'org-A',
        status: InvitationStatus.PENDING,
      });

      await expect(service.copyInviteLink('admin-orgB', 'inv-orgA-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('should rotate token when copyInviteLink is called, invalidating old token and returning fresh inviteUrl', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: 'admin-orgA',
        organizationId: 'org-A',
        name: 'Admin A',
        organization: { name: 'Org A' },
      });

      prisma.invitation.findUnique.mockResolvedValue({
        id: 'inv-old-link',
        organizationId: 'org-A',
        email: 'user@orga.com',
        role: Role.ANALYST,
        status: InvitationStatus.PENDING,
      });

      prisma.invitation.update.mockResolvedValue({
        id: 'inv-old-link',
        status: InvitationStatus.REVOKED,
      });

      prisma.invitation.create.mockResolvedValue({
        id: 'inv-fresh-copied',
        organizationId: 'org-A',
        email: 'user@orga.com',
        role: Role.ANALYST,
        invitedById: 'admin-orgA',
        tokenHash: 'fresh-hash-copy',
        expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        status: InvitationStatus.PENDING,
        createdAt: new Date(),
      });

      const res = await service.copyInviteLink('admin-orgA', 'inv-old-link');

      expect(res.id).toBe('inv-fresh-copied');
      expect(res.inviteUrl).toBeDefined();

      expect(prisma.invitation.update).toHaveBeenCalledWith({
        where: { id: 'inv-old-link' },
        data: { status: InvitationStatus.REVOKED, revokedAt: expect.any(Date) },
      });

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'INVITATION_LINK_COPIED',
          organizationId: 'org-A',
        }),
      );
    });
  });

  // ---------------------------------------------------------------------------
  // Phase 10 Security: MSSP Context Switching Security Tests
  // ---------------------------------------------------------------------------
  describe('MSSP Context Switching Security (Phase 10)', () => {
    const msspUserId = 'mssp-user-1';
    const msspHomeOrgId = 'mssp-org-1';
    const clientOrgId = 'client-org-1';

    it('should reject switchContext for a non-MSSP user role', async () => {
      // Regular ADMIN trying to switch context
      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          metadata: expect.objectContaining({ reason: expect.stringContaining('MSSP role') }),
        }),
      );
    });

    it('should reject switchContext when home organization is not MSSP_PROVIDER type', async () => {
      prisma.organization.findUnique.mockResolvedValue({
        id: msspHomeOrgId,
        type: OrgType.STANDALONE, // Not an MSSP provider
      });

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          metadata: expect.objectContaining({ reason: expect.stringContaining('not an MSSP Provider') }),
        }),
      );
    });

    it('should reject switchContext when target organization belongs to a different MSSP', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({
          id: msspHomeOrgId,
          type: OrgType.MSSP_PROVIDER,
        })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.CLIENT_TENANT,
          parentOrganizationId: 'different-mssp-org', // Belongs to a DIFFERENT MSSP
        });

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          metadata: expect.objectContaining({
            reason: expect.stringContaining('not managed by this MSSP'),
          }),
        }),
      );
    });

    it('should reject switchContext when target organization is itself an MSSP_PROVIDER (privilege escalation)', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({
          id: msspHomeOrgId,
          type: OrgType.MSSP_PROVIDER,
        })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.MSSP_PROVIDER, // Another MSSP — must be rejected
          parentOrganizationId: msspHomeOrgId,
        });

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          metadata: expect.objectContaining({ reason: expect.stringContaining('cannot be an MSSP Provider') }),
        }),
      );
    });

    it('should reject switchContext for a non-existent target organization', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({
          id: msspHomeOrgId,
          type: OrgType.MSSP_PROVIDER,
        })
        .mockResolvedValueOnce(null); // Target org does not exist

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: 'nonexistent-org-id',
        }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should succeed and issue a short-lived context token for valid MSSP context switch', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({
          id: msspHomeOrgId,
          type: OrgType.MSSP_PROVIDER,
        })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.CLIENT_TENANT,
          parentOrganizationId: msspHomeOrgId,
          name: 'Client Org',
          primaryRegion: 'India',
          primaryFramework: null,
          onboardingCompleted: true,
          createdAt: new Date(),
        });

      prisma.user.findUnique.mockResolvedValue({
        id: msspUserId,
        organizationId: msspHomeOrgId,
        email: 'mssp@arav.co',
        role: Role.MSSP_ADMIN,
        name: 'MSSP Admin',
      });

      const jwtSignSpy = jest.spyOn(
        (service as any).jwtService,
        'sign',
      );

      const result = await service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
        targetOrganizationId: clientOrgId,
      });

      expect(result.accessToken).toBe('mocked-jwt-token');
      expect(result.expiresIn).toBe('15m');
      expect(result.actingViaMsspId).toBe(msspHomeOrgId);
      expect(result.targetOrganization.id).toBe(clientOrgId);

      // Verify the JWT payload includes actingViaMsspId claim
      const signPayload = jwtSignSpy.mock.calls[0][0] as any;
      expect(signPayload.actingViaMsspId).toBe(msspHomeOrgId);
      expect(signPayload.organizationId).toBe(clientOrgId);
      expect(signPayload.sub).toBe(msspUserId);

      // Verify audit log records the switch
      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCHED',
          organizationId: msspHomeOrgId,
          entityId: clientOrgId,
        }),
      );
    });

    it('should reject switchContext with 403 PRODUCT_ACCESS_REVOKED when user membership in target organization is SUSPENDED', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({ id: msspHomeOrgId, type: OrgType.MSSP_PROVIDER })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.CLIENT_TENANT,
          parentOrganizationId: msspHomeOrgId,
          name: 'Client Org',
          primaryRegion: 'India',
        });

      prisma.user.findUnique.mockResolvedValue({
        id: msspUserId,
        organizationId: msspHomeOrgId,
        role: Role.MSSP_ADMIN,
      });

      prisma.organizationMembership.findUnique.mockResolvedValueOnce({
        id: 'mem-1',
        organizationId: clientOrgId,
        userId: msspUserId,
        status: ProductAccessStatus.SUSPENDED,
      });

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);

      expect(auditLogsService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          action: 'MSSP_CONTEXT_SWITCH_FAILED',
          entityId: clientOrgId,
          metadata: expect.objectContaining({
            reason: 'User membership in target organization is suspended',
          }),
        }),
      );
    });

    it('should reject switchContext with 403 PRODUCT_ACCESS_REVOKED when user membership in target organization is REVOKED', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({ id: msspHomeOrgId, type: OrgType.MSSP_PROVIDER })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.CLIENT_TENANT,
          parentOrganizationId: msspHomeOrgId,
          name: 'Client Org',
          primaryRegion: 'India',
        });

      prisma.user.findUnique.mockResolvedValue({
        id: msspUserId,
        organizationId: msspHomeOrgId,
        role: Role.MSSP_ADMIN,
      });

      prisma.organizationMembership.findUnique.mockResolvedValueOnce({
        id: 'mem-2',
        organizationId: clientOrgId,
        userId: msspUserId,
        status: ProductAccessStatus.REVOKED,
      });

      await expect(
        service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
          targetOrganizationId: clientOrgId,
        }),
      ).rejects.toThrow(ForbiddenException);
    });

    it('should succeed when user has ACTIVE membership and must never mutate or upsert membership', async () => {
      prisma.organization.findUnique
        .mockResolvedValueOnce({ id: msspHomeOrgId, type: OrgType.MSSP_PROVIDER })
        .mockResolvedValueOnce({
          id: clientOrgId,
          type: OrgType.CLIENT_TENANT,
          parentOrganizationId: msspHomeOrgId,
          name: 'Client Org',
          primaryRegion: 'India',
          createdAt: new Date(),
        });

      prisma.user.findUnique.mockResolvedValue({
        id: msspUserId,
        organizationId: msspHomeOrgId,
        role: Role.MSSP_ADMIN,
      });

      prisma.organizationMembership.findUnique.mockResolvedValueOnce({
        id: 'mem-3',
        organizationId: clientOrgId,
        userId: msspUserId,
        status: ProductAccessStatus.ACTIVE,
      });

      const result = await service.switchContext(msspUserId, msspHomeOrgId, Role.MSSP_ADMIN, {
        targetOrganizationId: clientOrgId,
      });

      expect(result.accessToken).toBeDefined();
      expect(prisma.organizationMembership.upsert).not.toHaveBeenCalled();
    });

    it('refreshToken should return normal token WITHOUT actingViaMsspId (context token cannot be refreshed)', async () => {
      // Simulate the jwtService.verify returning a context token payload
      const jwtVerifyMock = jest.fn().mockReturnValue({
        sub: msspUserId,
        email: 'mssp@arav.co',
        organizationId: clientOrgId,
        actingViaMsspId: msspHomeOrgId, // This is a context token
        role: Role.MSSP_ADMIN,
      });

      const jwtSignMock = jest.fn().mockReturnValue('refreshed-normal-token');

      // Rebuild service with controlled jwt mock
      const module: TestingModule = await Test.createTestingModule({
        providers: [
          AuthService,
          { provide: PrismaService, useValue: prisma },
          { provide: AuditLogsService, useValue: auditLogsService },
          { provide: ResendMailerService, useValue: resendMailerService },
          {
            provide: LicenseVerificationService,
            useValue: {
              getEvaluatedStateForOrganization: jest.fn().mockResolvedValue({ state: 'VALID' }),
            },
          },
          {
            provide: JwtService,
            useValue: { sign: jwtSignMock, verify: jwtVerifyMock },
          },
          {
            provide: EffectiveServiceStateResolver,
            useValue: effectiveResolver,
          },
        ],
      }).compile();

      const testService = module.get<AuthService>(AuthService);

      prisma.user.findUnique.mockResolvedValue({
        id: msspUserId,
        organizationId: msspHomeOrgId, // Home org from DB
        email: 'mssp@arav.co',
        role: Role.MSSP_ADMIN,
        name: 'MSSP Admin',
      });

      // The refresh endpoint takes a refreshToken string and returns new tokens
      const result = await testService.refreshToken('any-refresh-token-string');

      // The issued tokens should use the home organizationId from DB, NOT actingViaMsspId
      const signPayload = jwtSignMock.mock.calls[0][0] as any;
      expect(signPayload.organizationId).toBe(msspHomeOrgId); // Home org, not target org
      expect(signPayload.actingViaMsspId).toBeUndefined();   // Context claim is NOT carried forward
      expect(result.accessToken).toBeDefined();
    });
  });

  describe('Pre-Tenant Auth Org Resolution under RLS', () => {
    it('resolves organizationId before querying users and executes login inside withTenantTransaction', async () => {
      const passwordHash = await bcrypt.hash('Pass@1234', 4);
      const txActiveOrgIds: Array<string | undefined> = [];
      prisma.$queryRawUnsafe = jest.fn().mockResolvedValue([{ organizationId: 'org-meridian' }]);
      prisma.withTenantTransaction = jest.fn(async (cb: any) => {
        const { TenantContext } = require('../tenant/tenant.context');
        txActiveOrgIds.push(TenantContext.getOrganizationId());
        return cb();
      });
      prisma.user.findUnique.mockResolvedValue({
        id: 'usr-1',
        organizationId: 'org-meridian',
        name: 'Meridian Admin',
        email: 'admin@meridian.com',
        passwordHash,
        role: Role.ADMIN,
        emailNotifications: true,
        passwordSetupRequired: false,
        createdAt: new Date(),
        organization: {
          id: 'org-meridian',
          name: 'Meridian Health Pvt. Ltd.',
          type: OrgType.STANDALONE,
          parentOrganizationId: null,
          primaryRegion: 'IN',
          primaryFramework: 'ISO27001',
          onboardingCompleted: true,
          createdAt: new Date(),
        },
      });

      const res = await service.login({ email: 'Admin@Meridian.com', password: 'Pass@1234' });

      expect(prisma.$queryRawUnsafe).toHaveBeenCalledWith(
        'SELECT public.lookup_user_org_for_login($1) AS "organizationId"',
        'admin@meridian.com',
      );
      expect(prisma.withTenantTransaction).toHaveBeenCalledTimes(1);
      expect(txActiveOrgIds).toEqual(['org-meridian']);
      expect(res.user.organizationId).toBe('org-meridian');
    });
  });
});
