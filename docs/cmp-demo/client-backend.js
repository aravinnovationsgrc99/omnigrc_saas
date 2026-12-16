const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.CMP_DEMO_PORT || 4100);
const CMP_API_URL = (process.env.CMP_API_URL || 'http://localhost:3001').replace(/\/+$/, '');
const CMP_WEB_URL = (process.env.CMP_WEB_URL || 'http://localhost:3000').replace(/\/+$/, '');
const CMP_SECRET_KEY = process.env.CMP_SECRET_KEY || '';
const CMP_PUBLISHABLE_KEY = process.env.CMP_PUBLISHABLE_KEY || '';

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        const raw = Buffer.concat(chunks).toString('utf8');
        resolve(raw ? JSON.parse(raw) : {});
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(data));
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://127.0.0.1:${PORT}`);

    if (req.method === 'GET' && url.pathname === '/') {
      const html = fs.readFileSync(path.join(__dirname, 'portal.html'), 'utf8');
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      return res.end(html);
    }

    if (req.method === 'GET' && url.pathname === '/sdk/consent.js') {
      const jsPath = path.resolve(__dirname, '../../apps/web/public/sdk/consent.js');
      const js = fs.readFileSync(jsPath, 'utf8');
      res.writeHead(200, { 'Content-Type': 'application/javascript; charset=utf-8' });
      return res.end(js);
    }

    if (req.method === 'GET' && url.pathname === '/api/demo/config') {
      return sendJson(res, 200, {
        apiBaseUrl: CMP_API_URL,
        preferenceCentreUrl: `${CMP_WEB_URL}/consent/preferences`,
        publishableKey: CMP_PUBLISHABLE_KEY,
        secretKeyConfigured: Boolean(CMP_SECRET_KEY),
      });
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/subject-token') {
      if (!CMP_SECRET_KEY) {
        return sendJson(res, 500, { error: 'CMP_SECRET_KEY env var not set' });
      }
      const body = await readBody(req);
      const r = await fetch(`${CMP_API_URL}/v1/consent/subject-token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': CMP_SECRET_KEY,
        },
        body: JSON.stringify({
          subjectRef: body.subjectRef,
          scope: body.scope || 'CAPTURE',
          ttlSeconds: body.ttlSeconds || 900,
        }),
      });
      const json = await r.json();
      return sendJson(res, r.status, json);
    }

    if (req.method === 'POST' && url.pathname === '/api/demo/check') {
      if (!CMP_SECRET_KEY) {
        return sendJson(res, 500, { error: 'CMP_SECRET_KEY env var not set' });
      }
      const body = await readBody(req);
      const r = await fetch(`${CMP_API_URL}/v1/consent/check`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-API-Key': CMP_SECRET_KEY,
        },
        body: JSON.stringify(body),
      });
      const json = await r.json();
      return sendJson(res, r.status, json);
    }

    res.writeHead(404);
    res.end('Not found');
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mock Patient Portal backend running at http://127.0.0.1:${PORT}`);
});
