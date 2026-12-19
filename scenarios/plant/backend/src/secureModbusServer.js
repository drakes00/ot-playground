'use strict';

const tls = require('tls');
const { COILS, DISCRETE_INPUTS } = require('./registers');

/**
 * mbaps (MODBUS/TCP Security, Modbus.org spec MB-TCP-Security-v36) —
 * standard Modbus ADU (MBAP header + PDU) carried inside a TLS session,
 * with mutual authentication (server AND client present X.509v3
 * certificates) and role-based client authorization (§8.4) read from the
 * client's certificate.
 *
 * This is an ADDITIONAL, opt-in endpoint (MODBUS_SECURITY_ENABLED=true,
 * see server.js) — it does not replace or restrict the plain,
 * deliberately unprotected Modbus TCP server on :502 (CLAUDE.md
 * constraint #1, ARCHITECTURE.md §9's "attackable exactly like real
 * Modbus" goal). Both servers read/write the exact same Soft-PLC
 * register state via the same `vector` object — there is only ever one
 * copy of the process state.
 *
 * Deliberate simplifications vs. the spec, made to keep this a compact,
 * dependency-free demo built only on Node's own tls/crypto module
 * (CLAUDE.md constraint #4):
 * - §8.4 carries the client's authorization Role in a custom x.509v3
 *   certificate extension (OID 1.3.6.1.4.1.50316.802.1, an ASN.1 UTF8
 *   string). Node's tls/crypto API has no generic "read this arbitrary
 *   OID extension" call without a third-party ASN.1 parser, so this demo
 *   reads the Role from the certificate's standard Organizational Unit
 *   (OU) field instead (see certs/generate-certs.sh) — a real client
 *   cert, real mutual TLS, and a real role-driven authorization decision,
 *   just carried in a field Node can already parse for us.
 * - Only the 3 function codes this project's register map actually uses
 *   are implemented: Read Coils (01), Read Discrete Inputs (02), Write
 *   Single Coil (05). Not a general-purpose Modbus/TLS stack.
 * - The Roles-to-Rights table (ROLE_RIGHTS below) is this project's own;
 *   the spec explicitly leaves that mapping vendor-specific (§8.4).
 */

// TransactionID(2) + ProtocolID(2) + Length(2) + UnitID(1)
const MBAP_HEADER_LEN = 7;
const ILLEGAL_FUNCTION = 0x01;
const ILLEGAL_DATA_ADDRESS = 0x02;

const ROLE_RIGHTS = Object.freeze({
  Operator: { read: true, write: true },
  Viewer: { read: true, write: false },
});

// tls.TLSSocket#getPeerCertificate() hands back `.subject` as an object
// keyed by RDN attribute name ({ O, OU, CN, ... }) — verified empirically
// against this Node version, since it's *not* the same shape as
// crypto.X509Certificate#subject (a newline-joined "KEY=value" string).
// A missing/malformed cert must never throw here: this runs inside the
// TLS server's connection handler for every client, and one bad cert
// taking down the whole process would be strictly worse than the
// intentionally-unprotected plain Modbus server this sits next to.
function roleFromCertificate(cert) {
  if (!cert || typeof cert.subject !== 'object' || cert.subject === null) return null;
  return typeof cert.subject.OU === 'string' ? cert.subject.OU : null;
}

function coilNameForAddress(addr) {
  return Object.keys(COILS).find((name) => COILS[name] === addr);
}

function discreteInputNameForAddress(addr) {
  return Object.keys(DISCRETE_INPUTS).find((name) => DISCRETE_INPUTS[name] === addr);
}

// Parses one Modbus PDU (function code + data, no unit ID/CRC) and
// returns the response PDU Buffer. `rights` is ROLE_RIGHTS[role] (or
// null/undefined for an unrecognized role — denied by default, the
// spec's "NOT_AUTHORIZED" path, §8.4).
function handleRequest(pdu, vector, rights) {
  const functionCode = pdu[0];

  function exception(code) {
    return Buffer.from([functionCode | 0x80, code]);
  }

  if (!rights) return exception(ILLEGAL_FUNCTION);

  if (functionCode === 1 || functionCode === 2) {
    if (!rights.read) return exception(ILLEGAL_FUNCTION);
    const startAddr = pdu.readUInt16BE(1);
    const quantity = pdu.readUInt16BE(3);
    const byteCount = Math.ceil(quantity / 8);
    const data = Buffer.alloc(byteCount);
    for (let i = 0; i < quantity; i++) {
      const addr = startAddr + i;
      const name = functionCode === 1 ? coilNameForAddress(addr) : discreteInputNameForAddress(addr);
      if (!name) return exception(ILLEGAL_DATA_ADDRESS);
      const value = functionCode === 1 ? vector.getCoil(addr) : vector.getDiscreteInput(addr);
      if (value) data[Math.floor(i / 8)] |= 1 << i % 8; // Modbus packs bits LSB-first (modbus-study-guide.md §7)
    }
    return Buffer.concat([Buffer.from([functionCode, byteCount]), data]);
  }

  if (functionCode === 5) {
    if (!rights.write) return exception(ILLEGAL_FUNCTION);
    const addr = pdu.readUInt16BE(1);
    if (!coilNameForAddress(addr)) return exception(ILLEGAL_DATA_ADDRESS);
    vector.setCoil(addr, pdu.readUInt16BE(3) === 0xff00);
    return pdu; // Write Single Coil's response is an echo of the request
  }

  return exception(ILLEGAL_FUNCTION);
}

// `tlsOptions` must supply at least { key, cert, ca } (server's own
// key/cert, and the CA used to validate client certs) — see server.js
// for how those are loaded from certs/.
function createSecureModbusServer(vector, { port, tlsOptions }) {
  const server = tls.createServer(
    { ...tlsOptions, requestCert: true, rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    (socket) => {
      // Verified empirically: rejectUnauthorized:true does NOT by itself
      // stop a client that presents no certificate at all from
      // completing the handshake and reaching this callback (it only
      // covers a certificate that fails to verify against `ca` — an
      // *absent* one is a separate case). socket.authorized is the
      // actual signal for "did this client authenticate at all", and per
      // Node's own docs checking it here is the caller's responsibility
      // regardless of the rejectUnauthorized option — so this check is
      // load-bearing, not a redundant belt-and-suspenders one.
      if (!socket.authorized) {
        socket.destroy();
        return;
      }

      const role = roleFromCertificate(socket.getPeerCertificate());
      const rights = ROLE_RIGHTS[role] || null;

      let recvBuffer = Buffer.alloc(0);
      socket.on('data', (chunk) => {
        recvBuffer = Buffer.concat([recvBuffer, chunk]);
        while (recvBuffer.length >= MBAP_HEADER_LEN) {
          const length = recvBuffer.readUInt16BE(4); // unit ID (1 byte) + PDU
          if (recvBuffer.length < 6 + length) break; // full frame not received yet

          const transactionId = recvBuffer.readUInt16BE(0);
          const pdu = recvBuffer.subarray(7, 6 + length);
          recvBuffer = recvBuffer.subarray(6 + length);

          const responsePdu = handleRequest(pdu, vector, rights);
          const header = Buffer.alloc(7);
          header.writeUInt16BE(transactionId, 0);
          header.writeUInt16BE(0, 2); // protocol ID, always 0 for Modbus
          header.writeUInt16BE(responsePdu.length + 1, 4); // unit ID + PDU
          header.writeUInt8(1, 6); // unit ID, fixed at 1 (ARCHITECTURE.md §4)
          socket.write(Buffer.concat([header, responsePdu]));
        }
      });

      // Post-handshake transport errors only (a rejected handshake never
      // reaches here) — same posture as server.js's plain-Modbus
      // socketError handling: log implicitly via the 'error' event
      // existing, don't crash the process over one bad client.
      socket.on('error', () => {});
    },
  );

  // A client with no cert, an expired one, or one not signed by our CA
  // fails the TLS handshake itself and lands here instead of the
  // connection handler above — this is what actually enforces "you need
  // a real client certificate from our CA to talk to this port at all".
  server.on('tlsClientError', () => {});

  server.listen(port, '0.0.0.0');
  return server;
}

module.exports = { createSecureModbusServer, roleFromCertificate, coilNameForAddress, discreteInputNameForAddress, handleRequest, ROLE_RIGHTS };
