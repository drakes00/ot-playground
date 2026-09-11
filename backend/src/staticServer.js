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
 *
 * Uses fs.promises + async/await rather than fs's callback API on
 * purpose: an uncaught throw anywhere in here takes down the whole Node
 * process — Modbus TCP server included, since they share one process —
 * and a plain callback's body runs on a later tick, outside the dynamic
 * scope of whatever try/catch called fs.stat/fs.readFile to register it
 * (an earlier version of this file got exactly that wrong: the try/catch
 * around the callback *registration* looked like it covered the
 * callback's *body*, but didn't). `await` doesn't have that gap — a
 * throw or rejection from an awaited call surfaces in the same
 * synchronous try/catch that contains the `await`.
 */
function createStaticHandler(publicDir) {
  const indexPath = path.join(publicDir, 'index.html');

  return async function handleRequest(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }

    let resolved;
    try {
      const requestedPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      resolved = path.join(publicDir, requestedPath);

      // Guard against path traversal (`..`) escaping publicDir. Checked
      // via path.relative rather than resolved.startsWith(publicDir): a
      // plain prefix check would wrongly allow a sibling directory whose
      // name happens to start with publicDir's own name (e.g. publicDir
      // "/app/public" would pass for "/app/public-secret"). Compared
      // against '..' and '..' + sep, not a bare startsWith('..') — a file
      // legitimately named e.g. "..foo.js" must not be rejected.
      const relative = path.relative(publicDir, resolved);
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) {
        res.writeHead(400).end();
        return;
      }
    } catch {
      // Malformed input (e.g. decodeURIComponent throwing on a bare "%")
      // — the client's fault, 400.
      res.writeHead(400).end();
      return;
    }

    // Route to the requested file if it exists, else the SPA fallback —
    // a routing decision, not error handling, so it's not inside the
    // try/catch below (that one's for genuine I/O/response failures).
    const stats = await fs.promises.stat(resolved).catch(() => null);
    const filePath = stats && stats.isFile() ? resolved : indexPath; // covers "doesn't exist" and any other stat failure alike

    try {
      const content = await fs.promises.readFile(filePath);
      const contentType = MIME_TYPES[path.extname(filePath)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': contentType });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch {
      if (!res.headersSent) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not found');
      }
    }
  };
}

module.exports = { createStaticHandler };
