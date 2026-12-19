'use strict';

/**
 * Manual smoke test for secureModbusServer.js's mbaps (MODBUS/TCP
 * Security) endpoint — NOT part of `npm test` (needs the real server
 * running with generated TLS certs, same convention as
 * manual-modbus-check.js). Exercises the actual TLS handshake and
 * role-based authorization end-to-end, on the wire — unlike
 * secureModbusServer.test.js, which only unit-tests the pure
 * request-handling logic with a fake vector.
 *
 * How to run:
 *   1. cd backend/certs && ./generate-certs.sh                (once)
 *   2. cd backend && MODBUS_SECURITY_ENABLED=true npm start
 *   3. In another terminal: cd backend && node test/manual-modbus-security-check.js
 */

const tls = require('tls');
const fs = require('fs');
const path = require('path');

const HOST = '127.0.0.1';
const PORT = 802;
const CERTS_DIR = path.join(__dirname, '..', 'certs');
const RUN_COIL_ADDR = 0;

let passed = 0;
let failed = 0;

function check(condition, label) {
  if (condition) {
    passed++;
    console.log(`PASS — ${label}`);
  } else {
    failed++;
    console.log(`FAIL — ${label}`);
  }
}

let nextTransactionId = 1;
function withMbap(pdu) {
  const header = Buffer.alloc(7);
  header.writeUInt16BE(nextTransactionId++, 0);
  header.writeUInt16BE(0, 2);
  header.writeUInt16BE(pdu.length + 1, 4);
  header.writeUInt8(1, 6);
  return Buffer.concat([header, pdu]);
}

function readCoilsRequest(startAddr, quantity) {
  return withMbap(Buffer.from([1, 0, startAddr, 0, quantity]));
}

function writeSingleCoilRequest(addr, value) {
  return withMbap(Buffer.from([5, 0, addr, value ? 0xff : 0x00, 0x00]));
}

function connect(certFile, keyFile) {
  return new Promise((resolve, reject) => {
    const options = {
      host: HOST,
      port: PORT,
      ca: fs.readFileSync(path.join(CERTS_DIR, 'ca.crt')), // verify the server's cert too (mutual)
    };
    if (certFile) options.cert = fs.readFileSync(path.join(CERTS_DIR, certFile));
    if (keyFile) options.key = fs.readFileSync(path.join(CERTS_DIR, keyFile));

    const socket = tls.connect(options);
    socket.once('secureConnect', () => resolve(socket));
    socket.once('error', reject);
  });
}

function sendAndReceive(socket, requestBuffer) {
  return new Promise((resolve, reject) => {
    socket.once('data', resolve);
    socket.once('error', reject);
    socket.write(requestBuffer);
  });
}

async function main() {
  console.log(`Connecting to ${HOST}:${PORT} (mbaps)...\n`);

  console.log('== As Operator (read + write rights) ==');
  const operator = await connect('operator.crt', 'operator.key');
  const writeResp = await sendAndReceive(operator, writeSingleCoilRequest(RUN_COIL_ADDR, true));
  check(writeResp.length === 12 && writeResp[7] === 5, 'Operator: Write Single Coil (RUN=ON) accepted');
  const readResp = await sendAndReceive(operator, readCoilsRequest(RUN_COIL_ADDR, 1));
  check((readResp[9] & 1) === 1, 'Operator: readback confirms RUN is now ON');
  operator.end();

  console.log('\n== As Viewer (read-only) ==');
  const viewer = await connect('viewer.crt', 'viewer.key');
  const viewerRead = await sendAndReceive(viewer, readCoilsRequest(RUN_COIL_ADDR, 1));
  check(viewerRead[7] === 1, 'Viewer: read is allowed');
  const viewerWrite = await sendAndReceive(viewer, writeSingleCoilRequest(RUN_COIL_ADDR, false));
  check(viewerWrite[7] === (5 | 0x80) && viewerWrite[8] === 0x01, 'Viewer: write is denied (Illegal Function)');
  viewer.end();

  console.log('\n== Without any client certificate ==');
  // Whether the rejection happens as a hard TLS alert during the
  // handshake (observed under TLS 1.3: "certificate_required") or as the
  // server completing the handshake and then destroying the socket once
  // it sees !socket.authorized (secureModbusServer.js) depends on the
  // negotiated TLS version — either way, "never get a Modbus response
  // back" is the one thing that must hold, so both paths count as PASS.
  try {
    const noCertSocket = await connect(null, null);
    const outcome = await new Promise((resolve) => {
      noCertSocket.once('close', () => resolve('closed'));
      noCertSocket.once('error', () => resolve('closed'));
      noCertSocket.once('data', () => resolve('response'));
      noCertSocket.write(readCoilsRequest(RUN_COIL_ADDR, 1));
    });
    check(outcome === 'closed', 'connecting with no client certificate: connection dropped, no Modbus response');
  } catch (err) {
    check(true, `connecting with no client certificate was rejected during the TLS handshake (${err.code || err.message})`);
  }

  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exitCode = failed === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('Unexpected error (is the backend running with MODBUS_SECURITY_ENABLED=true?):', err.message);
  process.exitCode = 1;
});
