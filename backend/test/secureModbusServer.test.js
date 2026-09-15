'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { roleFromCertificate, handleRequest, ROLE_RIGHTS } = require('../src/secureModbusServer');
const { COILS, DISCRETE_INPUTS } = require('../src/registers');

function makeVector({ coils = {}, discreteInputs = {} } = {}) {
  const coilState = { [COILS.RUN]: false, [COILS.MOTOR]: false, [COILS.NOZZLE]: false, ...coils };
  const diState = { [DISCRETE_INPUTS.LEVEL]: false, [DISCRETE_INPUTS.CONTACT]: false, ...discreteInputs };
  return {
    getCoil: (addr) => coilState[addr],
    setCoil: (addr, value) => {
      coilState[addr] = value;
    },
    getDiscreteInput: (addr) => diState[addr],
    _coilState: coilState,
  };
}

// Shape verified empirically against tls.TLSSocket#getPeerCertificate():
// `.subject` is an object keyed by RDN attribute name, e.g.
// { O: '...', OU: '...', CN: '...' } — NOT the newline-joined string
// crypto.X509Certificate#subject returns. Mixing these up crashed the
// whole server the first time this was written (uncaught TypeError on
// `cert.subject.split`), so this is deliberately locked down by a test.
test('roleFromCertificate reads OU from the cert subject object', () => {
  assert.equal(roleFromCertificate({ subject: { O: 'VirtuaPlant Web', OU: 'Operator', CN: 'Operator client' } }), 'Operator');
  assert.equal(roleFromCertificate({ subject: { O: 'VirtuaPlant Web', OU: 'Viewer', CN: 'Viewer client' } }), 'Viewer');
});

test('roleFromCertificate returns null (never throws) for no cert, no subject, no OU, or a malformed subject', () => {
  assert.equal(roleFromCertificate(null), null);
  assert.equal(roleFromCertificate({}), null);
  assert.equal(roleFromCertificate({ subject: { O: 'VirtuaPlant Web', CN: 'no-ou client' } }), null);
  assert.equal(roleFromCertificate({ subject: null }), null);
  assert.equal(roleFromCertificate({ subject: 'O=VirtuaPlant Web\nOU=Operator' }), null, 'a string subject (wrong shape) must not throw');
});

test('Read Coils (FC1) returns bit-packed coil values for an Operator or Viewer (both can read)', () => {
  const vector = makeVector({ coils: { [COILS.RUN]: true, [COILS.MOTOR]: true, [COILS.NOZZLE]: false } });
  // FC1, start addr 0, quantity 3
  const pdu = Buffer.from([1, 0, 0, 0, 3]);
  for (const role of ['Operator', 'Viewer']) {
    const res = handleRequest(pdu, vector, ROLE_RIGHTS[role]);
    assert.equal(res[0], 1, `${role}: function code echoed`);
    assert.equal(res[1], 1, `${role}: byte count for 3 coils`);
    assert.equal(res[2], 0b011, `${role}: RUN+MOTOR on, NOZZLE off, LSB-first`);
  }
});

test('Write Single Coil (FC5) works for Operator (write rights) and echoes the request', () => {
  const vector = makeVector();
  const pdu = Buffer.from([5, 0, COILS.RUN, 0xff, 0x00]); // write RUN=ON
  const res = handleRequest(pdu, vector, ROLE_RIGHTS.Operator);
  assert.deepEqual(res, pdu, 'Write Single Coil response echoes the request');
  assert.equal(vector._coilState[COILS.RUN], true, 'the coil was actually written');
});

test('Write Single Coil (FC5) is denied for Viewer (read-only) with Illegal Function', () => {
  const vector = makeVector();
  const pdu = Buffer.from([5, 0, COILS.RUN, 0xff, 0x00]);
  const res = handleRequest(pdu, vector, ROLE_RIGHTS.Viewer);
  assert.deepEqual(res, Buffer.from([5 | 0x80, 0x01]), 'Illegal Function exception');
  assert.equal(vector._coilState[COILS.RUN], false, 'the coil was NOT written');
});

test('an unrecognized role (no rights) is denied everything, including reads', () => {
  const vector = makeVector();
  const readPdu = Buffer.from([1, 0, 0, 0, 1]);
  assert.deepEqual(handleRequest(readPdu, vector, null), Buffer.from([1 | 0x80, 0x01]));
  assert.deepEqual(handleRequest(readPdu, vector, undefined), Buffer.from([1 | 0x80, 0x01]));
});

test('an out-of-range address gets Illegal Data Address, not a crash', () => {
  const vector = makeVector();
  const pdu = Buffer.from([1, 0, 99, 0, 1]); // no coil at address 99
  assert.deepEqual(handleRequest(pdu, vector, ROLE_RIGHTS.Operator), Buffer.from([1 | 0x80, 0x02]));
});

test('an unsupported function code gets Illegal Function', () => {
  const vector = makeVector();
  const pdu = Buffer.from([6, 0, 0, 0, 5]); // Write Single Register — not implemented
  assert.deepEqual(handleRequest(pdu, vector, ROLE_RIGHTS.Operator), Buffer.from([6 | 0x80, 0x01]));
});
