'use strict';

const fs = require('fs');
const path = require('path');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * Minimal static file server for the built frontend (frontend/dist,
 * copied into the Docker image as backend/public/ — see Dockerfile and
 * ARCHITECTURE.md §7). No express/serve-static dependency: this is a
 * handful of routes on a small-SBC deployment target, not worth the
 * extra weight (CLAUDE.md constraint #4).
 *
 * Falls back to index.html for any unmatched GET path, since the
 * frontend is a single-page app with no server-side routes of its own.
 * Only handles plain HTTP requests — WebSocket upgrade requests are
 * intercepted by `ws` before they ever reach this handler, even though
 * both share the same underlying http.Server/port (server.js).
 */
function createStaticHandler(publicDir) {
  return function handleRequest(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }

    let requestedPath;
    try {
      // decodeURIComponent throws URIError on a malformed sequence (e.g.
      // a bare "%"). This runs synchronously inside the request handler,
      // so an uncaught throw here takes down the whole process — Modbus
      // TCP server included, since they share one Node process. A single
      // malformed GET must not be able to do that.
      requestedPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    } catch {
      res.writeHead(400).end();
      return;
    }
    const resolved = path.join(publicDir, requestedPath);

    // Guard against path traversal (`..`) escaping publicDir. Checked via
    // path.relative rather than resolved.startsWith(publicDir): a plain
    // prefix check would wrongly allow a sibling directory whose name
    // happens to start with publicDir's own name (e.g. publicDir
    // "/app/public" would pass for "/app/public-secret").
    const relative = path.relative(publicDir, resolved);
    if (relative.startsWith('..') || path.isAbsolute(relative)) {
      res.writeHead(400).end();
      return;
    }

    fs.stat(resolved, (err, stats) => {
      const filePath = !err && stats.isFile() ? resolved : path.join(publicDir, 'index.html');
      fs.readFile(filePath, (readErr, content) => {
        if (readErr) {
          res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
          return;
        }
        const contentType = MIME_TYPES[path.extname(filePath)] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(req.method === 'HEAD' ? undefined : content);
      });
    });
  };
}

module.exports = { createStaticHandler };
