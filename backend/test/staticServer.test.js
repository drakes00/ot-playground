'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createStaticHandler } = require('../src/staticServer');

// Fixture "built frontend" directory, exercised over a real http.Server
// (not just calling the handler function directly) so this covers the
// actual request/response plumbing, matching how server.js uses it.
function withServer(fn) {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-server-test-'));
  fs.writeFileSync(path.join(publicDir, 'index.html'), '<!doctype html><title>t</title>');
  fs.mkdirSync(path.join(publicDir, 'assets'));
  fs.writeFileSync(path.join(publicDir, 'assets', 'app.css'), '.x{color:red}');

  const server = http.createServer(createStaticHandler(publicDir));
  return new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', async () => {
      const { port } = server.address();
      try {
        await fn(`http://127.0.0.1:${port}`);
        resolve();
      } catch (err) {
        reject(err);
      } finally {
        server.close();
        fs.rmSync(publicDir, { recursive: true, force: true });
      }
    });
  });
}

function get(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method: options.method || 'GET' }, (res) => {
      let body = '';
      res.on('data', (chunk) => (body += chunk));
      res.on('end', () => resolve({ statusCode: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

test('serves index.html at /', async () => {
  await withServer(async (base) => {
    const res = await get(base + '/');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/html/);
    assert.equal(res.body, '<!doctype html><title>t</title>');
  });
});

test('serves a nested asset with the right content type', async () => {
  await withServer(async (base) => {
    const res = await get(base + '/assets/app.css');
    assert.equal(res.statusCode, 200);
    assert.match(res.headers['content-type'], /text\/css/);
    assert.equal(res.body, '.x{color:red}');
  });
});

test('falls back to index.html for an unmatched path (SPA routing)', async () => {
  await withServer(async (base) => {
    const res = await get(base + '/some/deep-linked/page');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '<!doctype html><title>t</title>');
  });
});

test('rejects non-GET/HEAD methods', async () => {
  await withServer(async (base) => {
    const res = await get(base + '/', { method: 'POST' });
    assert.equal(res.statusCode, 405);
  });
});
