import { NextRequest, NextResponse } from 'next/server';
import type { NextApiRequest, NextApiResponse } from 'next';
import * as net from 'net';

export const ALLOWED_PROXY_METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);

export const ALLOWED_PROXY_REQUEST_HEADERS = new Set([
  'accept',
  'accept-language',
  'authorization',
  'content-type',
  'if-modified-since',
  'if-none-match',
  'origin',
  'referer',
  'user-agent',
  'x-api-key',
  'x-request-id',
]);

export const ALLOWED_PROXY_RESPONSE_HEADERS = new Set([
  'access-control-allow-headers',
  'access-control-allow-methods',
  'access-control-allow-origin',
  'cache-control',
  'content-disposition',
  'content-length',
  'content-type',
  'etag',
  'last-modified',
  'retry-after',
  'vary',
]);

export const DEFAULT_MAX_PROXY_BODY_BYTES = 25 * 1024 * 1024; // 25 MiB

export function getMaxProxyBodyBytes(): number {
  const raw = process.env.WEB_PROXY_MAX_BODY_BYTES;
  if (!raw) return DEFAULT_MAX_PROXY_BODY_BYTES;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_MAX_PROXY_BODY_BYTES;
}

export function normalizeIpAddress(raw: string | undefined | null): string | null {
  if (!raw) return null;
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('::ffff:')) {
    cleaned = cleaned.slice(7);
  }
  return net.isIP(cleaned) !== 0 ? cleaned : null;
}

export function resolveForwardedClientIp(opts: {
  remoteAddress?: string | null;
  incomingForwardedFor?: string | string[] | undefined;
  incomingRealIp?: string | string[] | undefined;
  trustProxy?: boolean;
}): string | null {
  const trustProxy = opts.trustProxy ?? process.env.TRUST_PROXY === 'true';
  if (trustProxy) {
    // Behind a trusted reverse proxy (e.g. nginx), use the rightmost valid entry in X-Forwarded-For
    // (appended by the trusted proxy from $remote_addr), ignoring any leftmost spoofed client entries,
    // or fall back to X-Real-IP.
    const xffRaw = Array.isArray(opts.incomingForwardedFor)
      ? opts.incomingForwardedFor.join(',')
      : opts.incomingForwardedFor;
    if (xffRaw) {
      const parts = xffRaw
        .split(',')
        .map((s) => normalizeIpAddress(s))
        .filter((s): s is string => Boolean(s));
      if (parts.length > 0) {
        return parts[parts.length - 1];
      }
    }
    const realIpRaw = Array.isArray(opts.incomingRealIp) ? opts.incomingRealIp[0] : opts.incomingRealIp;
    const normalizedReal = normalizeIpAddress(realIpRaw);
    if (normalizedReal) {
      return normalizedReal;
    }
  }
  // Never trust client-supplied forwarding headers unless TRUST_PROXY=true.
  return normalizeIpAddress(opts.remoteAddress);
}

export function getBackendBaseUrl(): string {
  const internal = process.env.INTERNAL_API_URL;
  if (internal && internal.trim().length > 0) {
    return internal.trim().replace(/\/+$/, '');
  }
  const pub = process.env.NEXT_PUBLIC_API_URL;
  if (pub && /^https?:\/\//i.test(pub.trim())) {
    return pub.trim().replace(/\/+$/, '');
  }
  return 'http://localhost:3001';
}

function decodeBounded(segment: string): string | null {
  let cur = segment;
  for (let i = 0; i < 2; i++) {
    try {
      const next = decodeURIComponent(cur);
      if (next === cur) break;
      cur = next;
    } catch {
      return null;
    }
  }
  return cur;
}

export function validateAndBuildProxyTarget(
  segments: string[] | undefined,
  rawSearch: string,
  rawPathname?: string,
): { ok: true; targetUrl: string } | { ok: false; reason: string } {
  if (rawPathname) {
    const afterApi = rawPathname.replace(/^\/api(?=\/|$)/, '');
    const rawParts = afterApi.split('/').filter((s) => s.length > 0);
    for (const rawSeg of rawParts) {
      const lower = rawSeg.toLowerCase();
      if (
        lower === '.' ||
        lower === '..' ||
        lower.includes('%2e') ||
        lower.includes('%2f') ||
        lower.includes('%5c') ||
        lower.includes('\\') ||
        lower.includes('@')
      ) {
        return { ok: false, reason: 'Path traversal or encoded separator rejected.' };
      }
    }
    if (afterApi.startsWith('//')) {
      return { ok: false, reason: 'Protocol-relative path rejected.' };
    }
  }

  const parts = Array.isArray(segments) ? segments : [];
  const safeSegments: string[] = [];
  for (const seg of parts) {
    if (!seg || seg.length === 0) continue;
    const decoded = decodeBounded(seg);
    if (decoded === null) {
      return { ok: false, reason: 'Malformed percent-encoding in path segment.' };
    }
    if (
      decoded === '.' ||
      decoded === '..' ||
      decoded.includes('/') ||
      decoded.includes('\\') ||
      decoded.includes('@') ||
      /[\x00-\x1f\x7f]/.test(decoded) ||
      /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(decoded)
    ) {
      return { ok: false, reason: 'Disallowed path segment, scheme, or authority character.' };
    }
    safeSegments.push(encodeURIComponent(decoded));
  }

  const base = getBackendBaseUrl();
  const baseUrl = new URL(base);
  const search = rawSearch && rawSearch.startsWith('?') ? rawSearch : rawSearch ? `?${rawSearch}` : '';
  const target = new URL(`${baseUrl.pathname.replace(/\/+$/, '')}/${safeSegments.join('/')}${search}`, baseUrl.origin);

  if (target.origin !== baseUrl.origin) {
    return { ok: false, reason: 'Cross-origin target mismatch rejected.' };
  }

  return { ok: true, targetUrl: target.toString() };
}

async function readBoundedBody(req: NextRequest, maxBytes: number): Promise<Uint8Array | 'TOO_LARGE'> {
  const clHeader = req.headers.get('content-length');
  if (clHeader) {
    const cl = Number.parseInt(clHeader, 10);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return 'TOO_LARGE';
    }
  }

  if (typeof req.body?.getReader === 'function') {
    const reader = req.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          return 'TOO_LARGE';
        }
        chunks.push(value);
      }
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }

  const buf = new Uint8Array(await req.arrayBuffer());
  if (buf.byteLength > maxBytes) {
    return 'TOO_LARGE';
  }
  return buf;
}

async function readBoundedNodeBody(req: NextApiRequest, maxBytes: number): Promise<Buffer | 'TOO_LARGE'> {
  const clHeader = req.headers['content-length'];
  const clRaw = Array.isArray(clHeader) ? clHeader[0] : clHeader;
  if (clRaw) {
    const cl = Number.parseInt(clRaw, 10);
    if (Number.isFinite(cl) && cl > maxBytes) {
      return 'TOO_LARGE';
    }
  }

  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;

    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      total += buf.length;
      if (total > maxBytes) {
        settled = true;
        req.destroy();
        resolve('TOO_LARGE');
        return;
      }
      chunks.push(buf);
    });

    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });

    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

export async function proxyNodeRequest(req: NextApiRequest, res: NextApiResponse): Promise<void> {
  const method = (req.method || 'GET').toUpperCase();
  if (!ALLOWED_PROXY_METHODS.has(method)) {
    res.status(405).json({
      statusCode: 405,
      error: 'Method Not Allowed',
      message: `Method ${method} is not permitted.`,
    });
    return;
  }

  const rawUrl = req.url || '/api';
  const qIdx = rawUrl.indexOf('?');
  const rawPathname = qIdx >= 0 ? rawUrl.slice(0, qIdx) : rawUrl;
  const rawSearch = qIdx >= 0 ? rawUrl.slice(qIdx) : '';
  const pathParam = req.query.path;
  const pathSegments = Array.isArray(pathParam) ? pathParam : pathParam ? [pathParam] : [];

  const built = validateAndBuildProxyTarget(pathSegments, rawSearch, rawPathname);
  if (!built.ok) {
    res.status(400).json({
      statusCode: 400,
      error: 'Bad Request',
      message: built.reason,
    });
    return;
  }

  const forwardHeaders = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    const lower = key.toLowerCase();
    if (!ALLOWED_PROXY_REQUEST_HEADERS.has(lower) || value === undefined) continue;
    if (Array.isArray(value)) {
      for (const item of value) {
        forwardHeaders.append(lower, item);
      }
    } else {
      forwardHeaders.set(lower, value);
    }
  }

  const clientIp = resolveForwardedClientIp({
    remoteAddress: req.socket?.remoteAddress,
    incomingForwardedFor: req.headers['x-forwarded-for'],
    incomingRealIp: req.headers['x-real-ip'],
  });
  if (clientIp) {
    forwardHeaders.set('x-forwarded-for', clientIp);
  } else {
    forwardHeaders.delete('x-forwarded-for');
  }

  const hasBody = method !== 'GET' && method !== 'OPTIONS';
  let bodyBuffer: Buffer | undefined = undefined;
  if (hasBody) {
    const maxBytes = getMaxProxyBodyBytes();
    const readRes = await readBoundedNodeBody(req, maxBytes);
    if (readRes === 'TOO_LARGE') {
      res.status(413).json({
        statusCode: 413,
        error: 'Payload Too Large',
        message: `Request body exceeds ${maxBytes} byte limit.`,
      });
      return;
    }
    if (readRes.length > 0) {
      bodyBuffer = readRes;
    }
  }

  try {
    const upstream = await fetch(built.targetUrl, {
      method,
      headers: forwardHeaders,
      body: bodyBuffer ? new Uint8Array(bodyBuffer) : undefined,
      redirect: 'manual',
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      res.status(502).json({
        statusCode: 502,
        error: 'Bad Gateway',
        message: 'Upstream redirect blocked by API proxy.',
      });
      return;
    }

    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (ALLOWED_PROXY_RESPONSE_HEADERS.has(lower)) {
        res.setHeader(lower, value);
      }
    });

    const respBody = Buffer.from(await upstream.arrayBuffer());
    res.status(upstream.status).send(respBody);
  } catch (err: any) {
    res.status(502).json({
      statusCode: 502,
      error: 'Bad Gateway',
      message: `Backend proxy unavailable: ${err?.message || 'connection failed'}`,
    });
  }
}

export async function proxyRequest(
  req: NextRequest,
  context: { params: Promise<{ path: string[] }> },
): Promise<Response> {
  const method = req.method.toUpperCase();
  if (!ALLOWED_PROXY_METHODS.has(method)) {
    return NextResponse.json(
      { statusCode: 405, error: 'Method Not Allowed', message: `Method ${method} is not permitted.` },
      { status: 405 },
    );
  }

  const { path } = await context.params;
  const rawSearch = req.nextUrl?.search || '';
  const rawPathname = req.nextUrl?.pathname || '';
  const built = validateAndBuildProxyTarget(path, rawSearch, rawPathname);
  if (!built.ok) {
    return NextResponse.json(
      { statusCode: 400, error: 'Bad Request', message: built.reason },
      { status: 400 },
    );
  }

  const forwardHeaders = new Headers();
  req.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (ALLOWED_PROXY_REQUEST_HEADERS.has(lower)) {
      forwardHeaders.set(lower, value);
    }
  });

  const hasBody = method !== 'GET' && method !== 'OPTIONS';
  let bodyBuffer: Uint8Array | undefined = undefined;
  if (hasBody) {
    const maxBytes = getMaxProxyBodyBytes();
    const readRes = await readBoundedBody(req, maxBytes);
    if (readRes === 'TOO_LARGE') {
      return NextResponse.json(
        { statusCode: 413, error: 'Payload Too Large', message: `Request body exceeds ${maxBytes} byte limit.` },
        { status: 413 },
      );
    }
    if (readRes.byteLength > 0) {
      bodyBuffer = readRes;
    }
  }

  try {
    const upstream = await fetch(built.targetUrl, {
      method,
      headers: forwardHeaders,
      body: bodyBuffer ? Buffer.from(bodyBuffer) : undefined,
      redirect: 'manual',
    });

    if (upstream.status >= 300 && upstream.status < 400) {
      return NextResponse.json(
        { statusCode: 502, error: 'Bad Gateway', message: 'Upstream redirect blocked by API proxy.' },
        { status: 502 },
      );
    }

    const respHeaders = new Headers();
    upstream.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (ALLOWED_PROXY_RESPONSE_HEADERS.has(lower)) {
        respHeaders.set(lower, value);
      }
    });

    const respBody = await upstream.arrayBuffer();
    return new NextResponse(respBody, {
      status: upstream.status,
      statusText: upstream.statusText,
      headers: respHeaders,
    });
  } catch (err: any) {
    return NextResponse.json(
      {
        statusCode: 502,
        error: 'Bad Gateway',
        message: `Backend proxy unavailable: ${err?.message || 'connection failed'}`,
      },
      { status: 502 },
    );
  }
}
