'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const net = require('node:net');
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

// http.request()/the WHATWG URL parser would themselves reject a
// malformed request-target like "/%" before ever putting it on the
// wire, which would only prove the *client* validates input — not what
// we need here. Write the raw request line directly instead, so this
// exercises exactly what a hostile client sending arbitrary bytes could
// produce.
function rawRequest(port, requestLine) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1', () => {
      socket.write(`${requestLine}\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`);
    });
    let data = '';
    socket.on('data', (chunk) => (data += chunk));
    socket.on('end', () => resolve(data));
    socket.on('error', reject);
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

test('a malformed percent-encoded path returns 400 instead of crashing the process', async () => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-server-test-'));
  fs.writeFileSync(path.join(publicDir, 'index.html'), 'ok');
  const server = http.createServer(createStaticHandler(publicDir));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    // decodeURIComponent('%') throws URIError — this used to be uncaught
    // and would take the whole process down (Modbus server included,
    // since they share one process). Confirm it's now handled and the
    // server is still alive and answering afterward.
    const response = await rawRequest(port, 'GET /% HTTP/1.1');
    assert.match(response, /^HTTP\/1\.1 400/);

    const stillAlive = await get(`http://127.0.0.1:${port}/`);
    assert.equal(stillAlive.statusCode, 200);
  } finally {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  }
});

test('a percent-encoded traversal path cannot escape publicDir', async () => {
  await withServer(async (base) => {
    const res = await get(base + '/..%2f..%2f..%2fetc%2fpasswd');
    assert.equal(res.statusCode, 400);
  });
});

test('a NUL byte in the path falls back to index.html instead of crashing fs.stat', async () => {
  // decodeURIComponent('%00') succeeds (no URIError), but the embedded
  // NUL byte used to make fs.stat() throw synchronously and uncaught — a
  // sibling crash to the malformed-percent-encoding case above, found by
  // code review after that fix. Since the switch to fs.promises +
  // async/await (a second round of review found the callback-based
  // try/catch didn't actually cover fs.readFile's callback body), that
  // stat failure is just routed through the same "file not found ->
  // serve index.html" path as any other nonexistent path — no crash, no
  // special-cased status code.
  await withServer(async (base) => {
    const res = await get(base + '/%00');
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, '<!doctype html><title>t</title>');

    const stillAlive = await get(base + '/');
    assert.equal(stillAlive.statusCode, 200);
  });
});

test('does not reject a legitimate file whose name happens to start with ".."', async () => {
  const publicDir = fs.mkdtempSync(path.join(os.tmpdir(), 'static-server-test-'));
  fs.writeFileSync(path.join(publicDir, '..hidden-looking-asset.js'), 'ok');
  const server = http.createServer(createStaticHandler(publicDir));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const { port } = server.address();
    const res = await get(`http://127.0.0.1:${port}/..hidden-looking-asset.js`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.body, 'ok');
  } finally {
    server.close();
    fs.rmSync(publicDir, { recursive: true, force: true });
  }
});
