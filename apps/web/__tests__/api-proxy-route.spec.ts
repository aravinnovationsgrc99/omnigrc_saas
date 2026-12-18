/**
 * Security unit tests for apps/web/src/pages/api/[...path].ts and apps/web/src/lib/api-proxy.ts
 * @jest-environment node
 */
import { EventEmitter } from 'events';
import handler, { config as routeConfig } from '../src/pages/api/[...path]';
import {
  proxyNodeRequest,
  resolveForwardedClientIp,
  validateAndBuildProxyTarget,
} from '../src/lib/api-proxy';

function makeNodeReq(
  url: string,
  opts: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
    remoteAddress?: string;
    pathSegments?: string[];
  } = {},
): any {
  const emitter = new EventEmitter() as any;
  const u = new URL(url, 'https://web.example.com');
  const rawHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(opts.headers || {})) {
    rawHeaders[k.toLowerCase()] = v;
  }
  const cleanPath = u.pathname.replace(/^\/api\/?/, '');
  emitter.method = opts.method || 'GET';
  emitter.url = `${u.pathname}${u.search}`;
  emitter.headers = rawHeaders;
  emitter.query = {
    path: opts.pathSegments ?? (cleanPath ? cleanPath.split('/') : []),
  };
  emitter.socket = { remoteAddress: opts.remoteAddress ?? '::ffff:127.0.0.1' };
  emitter.destroy = jest.fn();

  if (emitter.method !== 'GET' && emitter.method !== 'OPTIONS') {
    process.nextTick(() => {
      if (opts.body !== undefined) {
        emitter.emit('data', Buffer.isBuffer(opts.body) ? opts.body : Buffer.from(opts.body, 'utf8'));
      }
      emitter.emit('end');
    });
  }
  return emitter;
}

function makeNodeRes(): {
  res: any;
  statusCode: number;
  headers: Record<string, string>;
  body: any;
} {
  const state: {
    res: any;
    statusCode: number;
    headers: Record<string, string>;
    body: any;
  } = {
    res: null,
    statusCode: 200,
    headers: {},
    body: undefined,
  };
  const res: any = {
    setHeader: (k: string, v: string) => {
      state.headers[k.toLowerCase()] = String(v);
    },
    status: (code: number) => {
      state.statusCode = code;
      return res;
    },
    json: (payload: any) => {
      state.headers['content-type'] = 'application/json';
      state.body = payload;
      return res;
    },
    send: (payload: any) => {
      state.body = payload;
      return res;
    },
  };
  state.res = res;
  return state;
}

describe('Next.js /api/[...path] Proxy Security & Client IP Forwarding', () => {
  const origEnv = { ...process.env };
  const origFetch = global.fetch;

  beforeEach(() => {
    process.env.INTERNAL_API_URL = 'http://api-internal:4000';
    process.env.WEB_PROXY_MAX_BODY_BYTES = '1024';
    delete process.env.TRUST_PROXY;
  });

  afterEach(() => {
    process.env = { ...origEnv };
    global.fetch = origFetch;
    jest.restoreAllMocks();
  });

  it('disables default bodyParser and responseLimit on the Next.js Pages API route', () => {
    expect(routeConfig.api.bodyParser).toBe(false);
    expect(routeConfig.api.responseLimit).toBe(false);
  });

  it('fixes upstream target strictly from env regardless of Host/X-Forwarded-Host headers', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json', 'x-internal-debug': 'secret-leak' },
      }),
    );
    global.fetch = fetchMock as any;

    const req = makeNodeReq('https://evil-attacker.test/api/consent/license-status?foo=bar', {
      method: 'GET',
      remoteAddress: '::ffff:203.0.113.42',
      headers: {
        host: 'attacker.invalid',
        'x-forwarded-host': 'attacker.invalid',
        'x-control-plane-secret': 'should-never-forward',
        'x-api-key': 'cmp_sk_live_test',
        authorization: 'Bearer jwt-token',
      },
    });
    const out = makeNodeRes();

    await handler(req, out.res);
    expect(out.statusCode).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const [targetUrl, fetchInit] = fetchMock.mock.calls[0];
    expect(targetUrl).toBe('http://api-internal:4000/consent/license-status?foo=bar');
    expect(fetchInit.redirect).toBe('manual');

    const sentHeaders = fetchInit.headers as Headers;
    expect(sentHeaders.get('authorization')).toBe('Bearer jwt-token');
    expect(sentHeaders.get('x-api-key')).toBe('cmp_sk_live_test');
    expect(sentHeaders.get('x-forwarded-for')).toBe('203.0.113.42');
    expect(sentHeaders.get('x-forwarded-host')).toBeNull();
    expect(sentHeaders.get('x-control-plane-secret')).toBeNull();
    expect(out.headers['x-internal-debug']).toBeUndefined();
  });

  it('ignores spoofed X-Forwarded-For / X-Real-IP when TRUST_PROXY is unset and uses connecting socket address', async () => {
    const fetchMock = jest.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );
    global.fetch = fetchMock as any;

    const req = makeNodeReq('https://web.example.com/api/auth/login', {
      method: 'POST',
      remoteAddress: '::ffff:198.51.100.7',
      headers: {
        'content-type': 'application/json',
        'x-forwarded-for': '9.9.9.9, 8.8.8.8',
        'x-real-ip': '1.1.1.1',
      },
      body: JSON.stringify({ email: 'a@b.com', password: 'pw' }),
    });
    const out = makeNodeRes();

    await proxyNodeRequest(req, out.res);
    expect(out.statusCode).toBe(200);

    const sentHeaders = fetchMock.mock.calls[0][1].headers as Headers;
    expect(sentHeaders.get('x-forwarded-for')).toBe('198.51.100.7');
    expect(sentHeaders.get('x-real-ip')).toBeNull();
  });

  it('when TRUST_PROXY=true, uses rightmost trusted upstream hop from X-Forwarded-For and drops leftmost spoofed values', () => {
    process.env.TRUST_PROXY = 'true';
    expect(
      resolveForwardedClientIp({
        remoteAddress: '172.18.0.5',
        incomingForwardedFor: '9.9.9.9, 203.0.113.88',
        incomingRealIp: '203.0.113.88',
      }),
    ).toBe('203.0.113.88');

    expect(
      resolveForwardedClientIp({
        remoteAddress: '172.18.0.5',
        incomingForwardedFor: 'not-an-ip, ::ffff:203.0.113.90',
      }),
    ).toBe('203.0.113.90');

    expect(
      resolveForwardedClientIp({
        remoteAddress: '::ffff:127.0.0.1',
        incomingForwardedFor: '9.9.9.9',
        trustProxy: false,
      }),
    ).toBe('127.0.0.1');
  });

  it('blocks path traversal, encoded dots/slashes, protocol schemes, and @ host escapes with 400', async () => {
    const badCases: Array<{ segs: string[]; rawPath: string }> = [
      { segs: ['..', 'admin'], rawPath: '/api/../admin' },
      { segs: ['consent', '..%2f..%2fadmin'], rawPath: '/api/consent/..%2f..%2fadmin' },
      { segs: ['%2e%2e', 'etc'], rawPath: '/api/%2e%2e/etc' },
      { segs: ['%252e%252e', 'etc'], rawPath: '/api/%252e%252e/etc' },
      { segs: ['https:', 'evil.com'], rawPath: '/api/https://evil.com' },
      { segs: ['user@evil.com'], rawPath: '/api/user@evil.com' },
      { segs: ['a\\b'], rawPath: '/api/a\\b' },
      { segs: ['evil.com'], rawPath: '/api//evil.com' },
    ];

    for (const c of badCases) {
      const check = validateAndBuildProxyTarget(c.segs, '', c.rawPath);
      expect(check.ok).toBe(false);

      const req = makeNodeReq(`https://web.example.com${c.rawPath}`, {
        method: 'GET',
        pathSegments: c.segs,
      });
      const out = makeNodeRes();
      await handler(req, out.res);
      expect(out.statusCode).toBe(400);
    }
  });

  it('rejects disallowed HTTP methods with 405 Method Not Allowed', async () => {
    const req = makeNodeReq('https://web.example.com/api/health', { method: 'TRACE' });
    const out = makeNodeRes();
    await proxyNodeRequest(req, out.res);
    expect(out.statusCode).toBe(405);
  });

  it('enforces body size limit with 413 Payload Too Large', async () => {
    const fetchMock = jest.fn();
    global.fetch = fetchMock as any;

    const hugeBody = 'A'.repeat(2048);
    const req = makeNodeReq('https://web.example.com/api/consent/purposes', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': '2048' },
      body: hugeBody,
    });
    const out = makeNodeRes();
    await handler(req, out.res);
    expect(out.statusCode).toBe(413);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blocks upstream 3xx open redirects with 502 and strips Location', async () => {
    global.fetch = jest.fn().mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { location: 'https://evil-phishing.example/' },
      }),
    ) as any;

    const req = makeNodeReq('https://web.example.com/api/health', { method: 'GET' });
    const out = makeNodeRes();
    await handler(req, out.res);
    expect(out.statusCode).toBe(502);
    expect(out.headers['location']).toBeUndefined();
  });
});
