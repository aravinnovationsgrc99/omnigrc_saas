import {
  BadRequestException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import * as crypto from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogsService } from '../audit-logs/audit-logs.service';
import { TenantContext } from '../tenant/tenant.context';

const ALGORITHM = 'aes-256-gcm';
const DEV_ENCRYPTION_KEY = 'omnigrc-mfa-dev-encryption-key-2026-32bytes!';
const mfaAttemptBuckets = new Map<string, number[]>();

export function clearMfaRateLimitBucketsForTesting(): void {
  mfaAttemptBuckets.clear();
}

/**
 * TOTP MFA service reusing the exact RFC 6238 TOTP, Base32, and AES-256-GCM
 * implementation from apps/control-plane-api/src/auth/operator-security.service.ts,
 * extended with single-use hashed recovery codes, per-tenant key derivation, and
 * per-user verification rate limiting.
 */
@Injectable()
export class MfaService {
  private readonly logger = new Logger(MfaService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogsService: AuditLogsService,
  ) {}

  private getTenantEncryptionKey(organizationId: string): Buffer {
    const isDevOrTest =
      process.env.NODE_ENV === 'development' ||
      process.env.NODE_ENV === 'test' ||
      !process.env.NODE_ENV;
    const configuredKey = process.env.MFA_ENCRYPTION_KEY || process.env.JWT_SECRET;
    if (!configuredKey && !isDevOrTest) {
      this.logger.error('MFA_ENCRYPTION_KEY is not configured.');
      throw new InternalServerErrorException('MFA encryption key is not configured.');
    }
    const master = configuredKey || DEV_ENCRYPTION_KEY;
    return crypto
      .createHmac('sha256', master)
      .update(`omnigrc:mfa:${organizationId}`)
      .digest();
  }

  public encryptSecret(organizationId: string, plaintext: string): string {
    if (!plaintext) return plaintext;
    const key = this.getTenantEncryptionKey(organizationId);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
    let encrypted = cipher.update(plaintext, 'utf8', 'hex');
    encrypted += cipher.final('hex');
    const authTag = cipher.getAuthTag().toString('hex');
    return `${iv.toString('hex')}:${authTag}:${encrypted}`;
  }

  public decryptSecret(organizationId: string, ciphertext: string): string {
    if (!ciphertext || !ciphertext.includes(':')) return ciphertext;
    const parts = ciphertext.split(':');
    if (parts.length !== 3) return '';
    try {
      const [ivHex, authTagHex, encryptedHex] = parts;
      const key = this.getTenantEncryptionKey(organizationId);
      const decipher = crypto.createDecipheriv(ALGORITHM, key, Buffer.from(ivHex, 'hex'));
      decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
      let decrypted = decipher.update(encryptedHex, 'hex', 'utf8');
      decrypted += decipher.final('utf8');
      return decrypted;
    } catch {
      return '';
    }
  }

  private hashRecoveryCode(code: string): string {
    return crypto
      .createHash('sha256')
      .update(code.trim().toUpperCase().replace(/[^A-Z0-9]/g, ''))
      .digest('hex');
  }

  public generateRecoveryCodes(count = 8): string[] {
    const codes: string[] = [];
    for (let i = 0; i < count; i++) {
      const raw = crypto.randomBytes(5).toString('hex').toUpperCase();
      codes.push(`${raw.slice(0, 5)}-${raw.slice(5, 10)}`);
    }
    return codes;
  }

  public checkVerifyRateLimit(userId: string): void {
    const limit = Number.parseInt(process.env.MFA_RATE_LIMIT_PER_MIN || '5', 10);
    const windowMs = 60_000;
    const now = Date.now();
    const hits = (mfaAttemptBuckets.get(userId) || []).filter((t) => t > now - windowMs);
    if (hits.length >= limit) {
      mfaAttemptBuckets.set(userId, hits);
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          error: 'Too Many Requests',
          message: `MFA verification rate limit (${limit}/min) exceeded. Try again shortly.`,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    hits.push(now);
    mfaAttemptBuckets.set(userId, hits);
  }

  public generateTotpSecret(email: string): { secret: string; otpauthUrl: string } {
    const buffer = crypto.randomBytes(20);
    const secret = this.base32Encode(buffer);
    const issuer = encodeURIComponent('OMNiGRC');
    const label = encodeURIComponent(email);
    const otpauthUrl = `otpauth://totp/${issuer}:${label}?secret=${secret}&issuer=${issuer}&algorithm=SHA1&digits=6&period=30`;
    return { secret, otpauthUrl };
  }

  public verifyTotpPlain(base32Secret: string, code: string): boolean {
    if (!base32Secret || !code || !/^\d{6}$/.test(code.trim())) return false;
    const currentWindow = Math.floor(Math.floor(Date.now() / 1000) / 30);
    for (let delta = -1; delta <= 1; delta++) {
      if (this.generateTotpCodeForWindow(base32Secret, currentWindow + delta) === code.trim()) {
        return true;
      }
    }
    return false;
  }

  async enrolStart(organizationId: string, userId: string) {
    return TenantContext.run({ organizationId }, async () => {
      const user = await this.prisma.user.findFirst({
        where: { id: userId, organizationId },
        select: { id: true, email: true, mfaEnabled: true },
      });
      if (!user) throw new ForbiddenException('User not found.');
      const { secret, otpauthUrl } = this.generateTotpSecret(user.email);
      const encrypted = this.encryptSecret(organizationId, secret);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { mfaSecretEncrypted: encrypted },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId: userId,
        action: 'MFA_ENROL_STARTED',
        entityType: 'User',
        entityId: userId,
        metadata: { mfaCurrentlyEnabled: user.mfaEnabled },
      });
      return { secret, otpauthUrl };
    });
  }

  async enrolConfirm(organizationId: string, userId: string, code: string) {
    this.checkVerifyRateLimit(userId);
    return TenantContext.run({ organizationId }, async () => {
      const user = await this.prisma.user.findFirst({
        where: { id: userId, organizationId },
        select: { id: true, mfaSecretEncrypted: true },
      });
      if (!user?.mfaSecretEncrypted) {
        throw new BadRequestException('Start MFA enrolment first.');
      }
      const plainSecret = this.decryptSecret(organizationId, user.mfaSecretEncrypted);
      if (!this.verifyTotpPlain(plainSecret, code)) {
        await this.auditLogsService.log({
          organizationId,
          actorId: userId,
          action: 'MFA_VERIFY_FAILED',
          entityType: 'User',
          entityId: userId,
          metadata: { context: 'ENROL_CONFIRM' },
        });
        throw new BadRequestException('Invalid 6-digit TOTP code.');
      }
      const recoveryCodes = this.generateRecoveryCodes(8);
      const recoveryHashes = recoveryCodes.map((c) => this.hashRecoveryCode(c));
      await this.prisma.user.update({
        where: { id: user.id },
        data: {
          mfaEnabled: true,
          mfaRecoveryHashes: recoveryHashes,
          mfaEnrolledAt: new Date(),
        },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId: userId,
        action: 'MFA_ENROLLED',
        entityType: 'User',
        entityId: userId,
        metadata: { recoveryCodeCount: recoveryCodes.length },
      });
      return { enabled: true, recoveryCodes };
    });
  }

  async verifyForLogin(organizationId: string, userId: string, code: string): Promise<boolean> {
    this.checkVerifyRateLimit(userId);
    return TenantContext.run({ organizationId }, async () => {
      const user = await this.prisma.user.findFirst({
        where: { id: userId, organizationId },
        select: { id: true, mfaEnabled: true, mfaSecretEncrypted: true, mfaRecoveryHashes: true },
      });
      if (!user?.mfaEnabled || !user.mfaSecretEncrypted) return false;
      const plainSecret = this.decryptSecret(organizationId, user.mfaSecretEncrypted);
      const okTotp = this.verifyTotpPlain(plainSecret, code);
      if (okTotp) {
        await this.auditLogsService.log({
          organizationId,
          actorId: userId,
          action: 'MFA_VERIFIED',
          entityType: 'User',
          entityId: userId,
          metadata: { method: 'TOTP' },
        });
        return true;
      }

      // Single-use recovery code fallback
      const candidateHash = this.hashRecoveryCode(code);
      const hashes = user.mfaRecoveryHashes || [];
      const idx = hashes.indexOf(candidateHash);
      if (idx >= 0) {
        const nextHashes = hashes.filter((_, i) => i !== idx);
        await this.prisma.user.update({
          where: { id: user.id },
          data: { mfaRecoveryHashes: nextHashes },
        });
        await this.auditLogsService.log({
          organizationId,
          actorId: userId,
          action: 'MFA_VERIFIED',
          entityType: 'User',
          entityId: userId,
          metadata: { method: 'RECOVERY_CODE', remainingRecoveryCodes: nextHashes.length },
        });
        return true;
      }

      await this.auditLogsService.log({
        organizationId,
        actorId: userId,
        action: 'MFA_VERIFY_FAILED',
        entityType: 'User',
        entityId: userId,
        metadata: { context: 'LOGIN' },
      });
      return false;
    });
  }

  async disableMfa(organizationId: string, userId: string, code: string) {
    this.checkVerifyRateLimit(userId);
    const verified = await this.verifyForLogin(organizationId, userId, code);
    if (!verified) {
      throw new ForbiddenException('Valid TOTP or recovery code required to disable MFA.');
    }
    return TenantContext.run({ organizationId }, async () => {
      await this.prisma.user.update({
        where: { id: userId },
        data: {
          mfaEnabled: false,
          mfaSecretEncrypted: null,
          mfaRecoveryHashes: [],
          mfaEnrolledAt: null,
        },
      });
      await this.auditLogsService.log({
        organizationId,
        actorId: userId,
        action: 'MFA_DISABLED',
        entityType: 'User',
        entityId: userId,
        metadata: {},
      });
      return { enabled: false };
    });
  }

  public generateTotpCodeForWindow(secret: string, timeWindow: number): string {
    const key = this.base32Decode(secret);
    const buffer = Buffer.alloc(8);
    buffer.writeBigInt64BE(BigInt(timeWindow), 0);
    const hmac = crypto.createHmac('sha1', key).update(buffer).digest();
    const offset = hmac[hmac.length - 1] & 0x0f;
    const codeNumber =
      ((hmac[offset] & 0x7f) << 24) |
      ((hmac[offset + 1] & 0xff) << 16) |
      ((hmac[offset + 2] & 0xff) << 8) |
      (hmac[offset + 3] & 0xff);
    return (codeNumber % 1000000).toString().padStart(6, '0');
  }

  private base32Encode(buffer: Buffer): string {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    let bits = 0;
    let value = 0;
    let output = '';
    for (let i = 0; i < buffer.length; i++) {
      value = (value << 8) | buffer[i];
      bits += 8;
      while (bits >= 5) {
        output += alphabet[(value >>> (bits - 5)) & 31];
        bits -= 5;
      }
    }
    if (bits > 0) {
      output += alphabet[(value << (5 - bits)) & 31];
    }
    return output;
  }

  private base32Decode(input: string): Buffer {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
    const cleanInput = input.toUpperCase().replace(/=+$/, '');
    let bits = 0;
    let value = 0;
    const bytes: number[] = [];
    for (let i = 0; i < cleanInput.length; i++) {
      const idx = alphabet.indexOf(cleanInput[i]);
      if (idx === -1) continue;
      value = (value << 5) | idx;
      bits += 5;
      if (bits >= 8) {
        bytes.push((value >>> (bits - 8)) & 255);
        bits -= 8;
      }
    }
    return Buffer.from(bytes);
  }
}
