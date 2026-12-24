/**
 * Local Mock OIDC Provider for CMP Phase K testing (PKCE S256, nonce, RS256 JWKS).
 * Usage: node docs/cmp-demo/mock-oidc-idp.js
 * Env: MOCK_OIDC_PORT (default 4099)
 */
const http = require('http');
const crypto = require('crypto');

const PORT = Number(process.env.MOCK_OIDC_PORT || 4099);
const ISSUER = process.env.MOCK_OIDC_ISSUER || `http://127.0.0.1:${PORT}`;

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'mock-kid-1', use: 'sig', alg: 'RS256' };

const authCodes = new Map();
const b64u = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

function signJwt(payload) {
  const header = b64u(Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: 'mock-kid-1' })));
  const body = b64u(Buffer.from(JSON.stringify(payload)));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${header}.${body}`), privateKey);
  return `${header}.${body}.${b64u(sig)}`;
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, ISSUER);

  if (url.pathname === '/.well-known/openid-configuration') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        response_types_supported: ['code'],
        id_token_signing_alg_values_supported: ['RS256'],
      }),
    );
  }

  if (url.pathname === '/jwks') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ keys: [jwk] }));
  }

  if (url.pathname === '/authorize') {
    const redirectUri = url.searchParams.get('redirect_uri');
    const state = url.searchParams.get('state');
    const nonce = url.searchParams.get('nonce');
    const clientId = url.searchParams.get('client_id');
    const codeChallenge = url.searchParams.get('code_challenge');
    const email = url.searchParams.get('mock_email') || 'dpo@meridian.com';
    const name = url.searchParams.get('mock_name') || 'Mock Privacy Officer';
    const groups = (url.searchParams.get('mock_groups') || 'privacy-officers')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const code = b64u(crypto.randomBytes(16));
    authCodes.set(code, { clientId, nonce, codeChallenge, email, name, groups });

    const cb = new URL(redirectUri);
    cb.searchParams.set('code', code);
    cb.searchParams.set('state', state);
    if (url.searchParams.get('mode') === 'json') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ code, state, redirectUrl: cb.toString() }));
    }
    res.writeHead(302, { Location: cb.toString() });
    return res.end();
  }

  if (url.pathname === '/token' && req.method === 'POST') {
    let body = '';
    req.on('data', (chunk) => (body += chunk));
    req.on('end', () => {
      const form = new URLSearchParams(body);
      const code = form.get('code');
      const codeVerifier = form.get('code_verifier') || '';
      const entry = authCodes.get(code);
      if (!entry) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ error: 'invalid_grant' }));
      }
      if (entry.codeChallenge) {
        const computed = b64u(crypto.createHash('sha256').update(codeVerifier).digest());
        if (computed !== entry.codeChallenge) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ error: 'pkce_verification_failed' }));
        }
      }
      authCodes.delete(code);
      const now = Math.floor(Date.now() / 1000);
      const idToken = signJwt({
        iss: ISSUER,
        sub: `mock-sub-${entry.email}`,
        aud: entry.clientId,
        iat: now,
        exp: now + 300,
        nonce: entry.nonce,
        email: entry.email,
        name: entry.name,
        groups: entry.groups,
      });
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(
        JSON.stringify({
          access_token: b64u(crypto.randomBytes(16)),
          token_type: 'Bearer',
          id_token: idToken,
        }),
      );
    });
    return;
  }

  res.writeHead(404);
  res.end('Not found');
});

const BIND_HOST = process.env.MOCK_OIDC_BIND || '127.0.0.1';
server.listen(PORT, BIND_HOST, () => {
  console.log(`Mock OIDC IdP listening on ${ISSUER}`);
});
