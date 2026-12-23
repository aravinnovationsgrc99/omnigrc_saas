import * as crypto from 'crypto';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';

export interface SubjectTokenPayload {
  exp: number;
  iat: number;
  nonce: string;
  tenant: string;
  subjectRef: string;
  guardianRef?: string;
  scope: 'CAPTURE' | 'PREFERENCES';
  ver?: number;
  singleUse?: boolean;
}

const CONSENT_HEX_64_KEY_REGEX = /^[0-9a-fA-F]{64}$/;

export function getRequiredConsentSecretEncKey(): string {
  const configured = process.env.CONSENT_SECRET_ENC_KEY?.trim();
  if (!configured || !CONSENT_HEX_64_KEY_REGEX.test(configured)) {
    throw new Error(
      'FATAL SECURITY ERROR: CONSENT_SECRET_ENC_KEY environment variable (64 hex characters / 32 random bytes) is required with no default.',
    );
  }
  const hmacKey = process.env.CONSENT_HMAC_KEY?.trim();
  if (hmacKey && configured.toLowerCase() === hmacKey.toLowerCase()) {
    throw new Error(
      'FATAL SECURITY ERROR: CONSENT_SECRET_ENC_KEY must be separate from CONSENT_HMAC_KEY.',
    );
  }
  return configured;
}

export function getRequiredConsentHmacKey(): string {
  const configured = process.env.CONSENT_HMAC_KEY?.trim();
  if (!configured || !CONSENT_HEX_64_KEY_REGEX.test(configured)) {
    throw new Error(
      'FATAL SECURITY ERROR: CONSENT_HMAC_KEY environment variable (64 hex characters / 32 random bytes) is required with no default.',
    );
  }
  const encKey = process.env.CONSENT_SECRET_ENC_KEY?.trim();
  if (encKey && configured.toLowerCase() === encKey.toLowerCase()) {
    throw new Error(
      'FATAL SECURITY ERROR: CONSENT_HMAC_KEY must be separate from CONSENT_SECRET_ENC_KEY.',
    );
  }
  return configured;
}

export function deriveWebhookEncKey(organizationId: string): Buffer {
  const master = getRequiredConsentSecretEncKey();
  return crypto
    .createHmac('sha256', master)
    .update(`consent-webhook-enc-key:${organizationId}`, 'utf8')
    .digest();
}

function getConsentHmacMasterSecret(): string {
  return getRequiredConsentHmacKey();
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
  actorType?: string;
  actorUserId?: string | null;
  source?: string | null;
  batchId?: string | null;
  proofEvidenceId?: string | null;
  proofEvidenceHash?: string | null;
  guardianSubjectId?: string | null;
  guardianVerificationMethod?: string | null;
  guardianAssertedAtIso?: string | null;
  occurredAtIso: string;
  recordedAtIso?: string | null;
  proofTextHash?: string | null;
  proofPayloadHash?: string | null;
  prevHash: string;
}): string {
  const baseObj: Record<string, any> = {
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
  };
  if (input.actorType && input.actorType !== 'SUBJECT') {
    baseObj.actorType = input.actorType;
    baseObj.guardianSubjectId = input.guardianSubjectId || null;
    baseObj.guardianVerificationMethod = input.guardianVerificationMethod || null;
    baseObj.guardianAssertedAtIso = input.guardianAssertedAtIso || null;
  }
  // Phase B fields included only when present/non-default so pre-Phase-B chain hashes stay valid
  if (
    (input.source && input.source !== 'API') ||
    input.actorType === 'STAFF' ||
    input.batchId ||
    input.proofEvidenceId
  ) {
    baseObj.source = input.source || 'API';
    baseObj.actorUserId = input.actorUserId || null;
    baseObj.batchId = input.batchId || null;
    baseObj.proofEvidenceId = input.proofEvidenceId || null;
    baseObj.proofEvidenceHash = input.proofEvidenceHash || null;
    if (input.source === 'IMPORTED' && input.recordedAtIso) {
      baseObj.recordedAtIso = input.recordedAtIso;
    }
  }
  const canonical = JSON.stringify(baseObj);
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex');
}

/**
 * Detects whether a subject externalRef looks like direct personal data
 * (email, phone number, or common national ID pattern).
 */
export function detectExternalRefPii(raw: string): string[] {
  const val = String(raw || '').trim();
  if (!val) return [];
  const findings: string[] = [];
  if (/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(val)) {
    findings.push('email');
  }
  const digitsOnly = val.replace(/[\s\-().+]/g, '');
  if (/^\+?\d{10,15}$/.test(val.replace(/[\s\-()]/g, '')) && digitsOnly.length >= 10 && digitsOnly.length <= 15) {
    // Distinguish 12-digit Aadhaar-style pattern when formatted or exact 12 digits
    if (/^\d{4}[\s-]?\d{4}[\s-]?\d{4}$/.test(val)) {
      findings.push('national_id_12digit');
    } else {
      findings.push('phone');
    }
  } else if (/^\d{4}[\s-]\d{4}[\s-]\d{4}$/.test(val)) {
    findings.push('national_id_12digit');
  }
  if (/^[A-Z]{5}\d{4}[A-Z]$/i.test(val)) {
    findings.push('pan_id');
  }
  if (/^\d{3}-\d{2}-\d{4}$/.test(val)) {
    findings.push('ssn_id');
  }
  return findings;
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
  guardianRef?: string;
  ttlSeconds?: number;
  maxTtlSeconds?: number;
  scope?: 'CAPTURE' | 'PREFERENCES';
  tokenVersion?: number;
  singleUse?: boolean;
}): { token: string; expiresAt: string; nonce: string; scope: 'CAPTURE' | 'PREFERENCES'; tokenVersion?: number } {
  const iat = Math.floor(Date.now() / 1000);
  const maxTtl = params.maxTtlSeconds ?? 3600;
  const ttl = Math.min(maxTtl, Math.max(30, params.ttlSeconds ?? 900));
  const exp = iat + ttl;
  const nonce = crypto.randomBytes(16).toString('hex');
  const scope = params.scope || 'CAPTURE';

  const payload: SubjectTokenPayload = {
    exp,
    iat,
    nonce,
    tenant: params.organizationId,
    subjectRef: params.subjectRef,
    ...(params.guardianRef ? { guardianRef: params.guardianRef } : {}),
    scope,
    ...(params.tokenVersion !== undefined ? { ver: params.tokenVersion } : {}),
    ...(params.singleUse !== undefined ? { singleUse: params.singleUse } : {}),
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
    ...(params.tokenVersion !== undefined ? { tokenVersion: params.tokenVersion } : {}),
  };
}

export function signExportDownloadToken(params: {
  organizationId: string;
  exportId: string;
  expiresAt: Date;
}): string {
  const payload = {
    org: params.organizationId,
    eid: params.exportId,
    exp: Math.floor(params.expiresAt.getTime() / 1000),
  };
  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', deriveTenantHmacKey(params.organizationId))
    .update(`consent-export:${encoded}`, 'utf8')
    .digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifyExportDownloadToken(
  token: string,
  expectedOrgId: string,
  expectedExportId: string,
): { ok: boolean; reason?: string } {
  if (!token || !token.includes('.')) {
    return { ok: false, reason: 'Malformed export download token.' };
  }
  const [encoded, sig] = token.split('.', 2);
  const expectedSig = crypto
    .createHmac('sha256', deriveTenantHmacKey(expectedOrgId))
    .update(`consent-export:${encoded}`, 'utf8')
    .digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'Invalid export download token signature.' };
  }
  try {
    const payload = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'));
    if (payload.org !== expectedOrgId || payload.eid !== expectedExportId) {
      return { ok: false, reason: 'Export download token does not match requested export.' };
    }
    if (!payload.exp || Math.floor(Date.now() / 1000) >= payload.exp) {
      return { ok: false, reason: 'Export download link has expired.' };
    }
    return { ok: true };
  } catch {
    return { ok: false, reason: 'Corrupt export download token.' };
  }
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

export function generateWebhookSigningSecret(): { plaintextSecret: string; prefix: string } {
  const rand = crypto.randomBytes(24).toString('base64url');
  const plaintextSecret = `whsec_${rand}`;
  return { plaintextSecret, prefix: plaintextSecret.slice(0, 14) };
}

export function encryptWebhookSecret(organizationId: string, plaintextSecret: string): string {
  const key = deriveWebhookEncKey(organizationId);
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plaintextSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${iv.toString('base64url')}.${tag.toString('base64url')}.${enc.toString('base64url')}`;
}

export function decryptWebhookSecret(organizationId: string, encrypted: string): string {
  const parts = encrypted.split('.');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted webhook secret.');
  }
  const [ivB64, tagB64, encB64] = parts;
  const key = deriveWebhookEncKey(organizationId);
  const decipher = crypto.createDecipheriv(
    'aes-256-gcm',
    key,
    Buffer.from(ivB64, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tagB64, 'base64url'));
  const dec = Buffer.concat([
    decipher.update(Buffer.from(encB64, 'base64url')),
    decipher.final(),
  ]);
  return dec.toString('utf8');
}

export function signWebhookPayload(secret: string, timestamp: string, rawBody: string): string {
  const mac = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');
  return `v1=${mac}`;
}

export function verifyWebhookSignature(params: {
  secret: string;
  timestamp: string | undefined;
  rawBody: string;
  signatureHeader: string | undefined;
  maxAgeSeconds?: number;
  nowSeconds?: number;
}): { ok: boolean; reason?: string } {
  if (!params.timestamp || !params.signatureHeader) {
    return { ok: false, reason: 'Missing X-Consent-Timestamp or X-Consent-Signature header.' };
  }
  const ts = Number(params.timestamp);
  if (!Number.isFinite(ts)) {
    return { ok: false, reason: 'Invalid X-Consent-Timestamp header.' };
  }
  const nowSec = params.nowSeconds ?? Math.floor(Date.now() / 1000);
  const maxAge = params.maxAgeSeconds ?? 300;
  if (Math.abs(nowSec - ts) > maxAge) {
    return { ok: false, reason: `Webhook timestamp outside ${maxAge}s replay window.` };
  }

  const expected = signWebhookPayload(params.secret, String(params.timestamp), params.rawBody);
  const sigBuf = Buffer.from(params.signatureHeader, 'utf8');
  const expBuf = Buffer.from(expected, 'utf8');
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { ok: false, reason: 'Invalid webhook HMAC signature.' };
  }
  return { ok: true };
}
