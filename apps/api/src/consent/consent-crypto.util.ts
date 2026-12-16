import * as crypto from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

export interface SubjectTokenPayload {
  exp: number;
  iat: number;
  nonce: string;
  tenant: string;
  subjectRef: string;
  scope: 'CAPTURE' | 'PREFERENCES';
}

function getConsentHmacMasterSecret(): string {
  const configured = process.env.CONSENT_HMAC_KEY;
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SECURITY CRITICAL: CONSENT_HMAC_KEY is required in production.');
  }
  return process.env.JWT_SECRET || 'omnigrc-dev-consent-hmac-key-local-only';
}

function getSubjectTokenSecret(): string {
  const configured = process.env.CONSENT_SUBJECT_TOKEN_SECRET;
  if (configured && configured.length >= 16) {
    return configured;
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('SECURITY CRITICAL: CONSENT_SUBJECT_TOKEN_SECRET is required in production.');
  }
  return process.env.JWT_SECRET || 'omnigrc-dev-consent-subject-token-secret-local-only';
}

/**
 * Derives a per-tenant HMAC-SHA256 key from the environment/KMS master secret
 * and organizationId. Never persisted in the consent database.
 */
export function deriveTenantHmacKey(organizationId: string): Buffer {
  const master = getConsentHmacMasterSecret();
  return crypto
    .createHmac('sha256', master)
    .update(`consent-tenant-key:${organizationId}`, 'utf8')
    .digest();
}

/**
 * Computes a deterministic, per-tenant keyed HMAC-SHA256 digest for identifiers and proofs.
 */
export function hmacTenantValue(organizationId: string, value: string): string {
  const key = deriveTenantHmacKey(organizationId);
  return crypto.createHmac('sha256', key).update(value, 'utf8').digest('hex');
}

/**
 * Normalizes a prefix-tagged or raw identifier using per-tenant HMAC-SHA256.
 * E.g. "email:patient@example.com" -> "email:<hmac>".
 */
export function hmacTaggedIdentifier(organizationId: string, raw: string): string {
  const trimmed = raw.trim();
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0 && colonIdx < 24) {
    const tag = trimmed.slice(0, colonIdx).toLowerCase();
    const val = trimmed.slice(colonIdx + 1).trim().toLowerCase();
    // Avoid re-hashing an already 64-hex HMAC tagged value unless raw
    if (/^[0-9a-f]{64}$/i.test(val)) {
      return `${tag}:${val.toLowerCase()}`;
    }
    return `${tag}:${hmacTenantValue(organizationId, val)}`;
  }
  if (/^[0-9a-f]{64}$/i.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return hmacTenantValue(organizationId, trimmed.toLowerCase());
}

/**
 * Computes deterministic SHA-256 hash over canonical consent event ledger fields.
 */
export function computeConsentEventHash(input: {
  organizationId: string;
  subjectId: string;
  purposeId: string;
  seq: number;
  noticeVersion: number;
  action: string;
  channel: string;
  occurredAtIso: string;
  proofTextHash?: string | null;
  proofPayloadHash?: string | null;
  prevHash: string;
}): string {
  const canonical = JSON.stringify({
    organizationId: input.organizationId,
    subjectId: input.subjectId,
    purposeId: input.purposeId,
    seq: input.seq,
    noticeVersion: input.noticeVersion,
    action: input.action,
    channel: input.channel,
    occurredAtIso: input.occurredAtIso,
    proofTextHash: input.proofTextHash || null,
    proofPayloadHash: input.proofPayloadHash || null,
    prevHash: input.prevHash,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function hashApiKey(plaintextKey: string): string {
  return crypto.createHash('sha256').update(plaintextKey, 'utf8').digest('hex');
}

export function generateApiKeyPair(type: 'PUBLISHABLE' | 'SECRET'): {
  plaintextKey: string;
  prefix: string;
  keyHash: string;
} {
  const tag = type === 'PUBLISHABLE' ? 'cmp_pk_live' : 'cmp_sk_live';
  const rand = crypto.randomBytes(24).toString('base64url');
  const plaintextKey = `${tag}_${rand}`;
  const prefix = plaintextKey.slice(0, 18);
  const keyHash = hashApiKey(plaintextKey);
  return { plaintextKey, prefix, keyHash };
}

export function signSubjectToken(params: {
  organizationId: string;
  subjectRef: string;
  ttlSeconds?: number;
  scope?: 'CAPTURE' | 'PREFERENCES';
}): { token: string; expiresAt: string; nonce: string; scope: 'CAPTURE' | 'PREFERENCES' } {
  const iat = Math.floor(Date.now() / 1000);
  const ttl = Math.min(3600, Math.max(30, params.ttlSeconds ?? 900));
  const exp = iat + ttl;
  const nonce = crypto.randomBytes(16).toString('hex');
  const scope = params.scope || 'CAPTURE';

  const payload: SubjectTokenPayload = {
    exp,
    iat,
    nonce,
    tenant: params.organizationId,
    subjectRef: params.subjectRef,
    scope,
  };

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', getSubjectTokenSecret())
    .update(encoded, 'utf8')
    .digest('base64url');

  return {
    token: `${encoded}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    nonce,
    scope,
  };
}

export function verifySubjectToken(
  token: string,
  expectedOrganizationId?: string,
): SubjectTokenPayload {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    throw new UnauthorizedException('Malformed subjectToken.');
  }
  const [encoded, sig] = token.split('.', 2);
  if (!encoded || !sig) {
    throw new UnauthorizedException('Malformed subjectToken.');
  }

  const expectedSig = crypto
    .createHmac('sha256', getSubjectTokenSecret())
    .update(encoded, 'utf8')
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    throw new UnauthorizedException('Invalid subjectToken signature.');
  }

  let payload: SubjectTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
  } catch {
    throw new UnauthorizedException('Corrupt subjectToken payload.');
  }

  if (!payload.exp || !payload.nonce || !payload.tenant || !payload.subjectRef) {
    throw new UnauthorizedException('Incomplete subjectToken claims.');
  }

  const nowSec = Math.floor(Date.now() / 1000);
  if (nowSec >= payload.exp) {
    throw new UnauthorizedException('Subject token expired.');
  }

  if (expectedOrganizationId && payload.tenant !== expectedOrganizationId) {
    throw new ForbiddenException('Subject token belongs to a different tenant.');
  }

  return payload;
}
