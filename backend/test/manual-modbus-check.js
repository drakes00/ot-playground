'use strict';

/**
 * Manual smoke test for server.js — NOT part of `npm test` (that only
 * runs softPlc.test.js, which needs no external deps/network). This one
 * needs the real server running separately, since it exercises the
 * actual Modbus TCP server end-to-end (ARCHITECTURE.md §6.1).
 *
 * How to run:
 *   1. In one terminal: cd backend && npm install && npm start
 *   2. In another terminal: cd backend && node test/manual-modbus-check.js
 *
 * What it checks:
 *   - Writing the RUN coil (addr 0) works and the plant reaches IDLE
 *     (MOTOR=1, NOZZLE=0) since no bottle is present yet.
 *   - Forcing the MOTOR coil (addr 1) off directly lands immediately...
 *   - ...but reverts back to the state machine's own value within one
 *     scan tick (~100ms) — the key ARCHITECTURE.md §6.1 behavior.
 *   - RUN itself, once written, is NOT reverted by the scan loop.
 *   - Maintenance mode (ARCHITECTURE.md §6.4): forcing NOZZLE_MAINTENANCE=1
 *     (coil 4) then NOZZLE=1 (coil 2) makes the forced NOZZLE value stick
 *     across scans instead of reverting, unlike the MOTOR check above.
 *
 * Note (Week 3): CONTACT/LEVEL are now driven by the World Simulation
 * (worldSim.js) instead of always reading false — but this script still
 * finishes well inside `SPAWN_INTERVAL_TICKS` (the first bottle doesn't
 * spawn until ~1.5s in), so the checks below still assume no bottle is
 * present yet. If you make this script run longer, CONTACT/LEVEL will
 * eventually flip once a bottle arrives — see manual-websocket-check.js
 * for a check that specifically exercises bottle spawning/movement.
 */

const ModbusRTU = require('modbus-serial');

const HOST = '127.0.0.1';
const PORT = 502;
const SCAN_INTERVAL_MS = 100;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

let passed = 0;
let failed = 0;

function check(label, actual, expected) {
  const ok = actual === expected;
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label} (expected ${expected}, got ${actual})`);
  if (ok) passed += 1;
  else failed += 1;
}

async function main() {
  const client = new ModbusRTU();
  await client.connectTCP(HOST, { port: PORT });
  client.setID(1);

  console.log('Connected. Writing RUN=1 (coil 0)...');
  await client.writeCoil(0, true);
  await sleep(SCAN_INTERVAL_MS * 2); // let a couple of scans happen

  let coils = await client.readCoils(0, 3); // RUN, MOTOR, NOZZLE
  check('RUN reads back true after writing it', coils.data[0], true);
  check('MOTOR is true (IDLE: no bottle present)', coils.data[1], true);
  check('NOZZLE is false (IDLE)', coils.data[2], false);

  console.log('\nForcing MOTOR=0 directly (coil 1)...');
  await client.writeCoil(1, false);
  coils = await client.readCoils(0, 3);
  check('forced MOTOR=false lands immediately', coils.data[1], false);

  console.log(`Waiting ${SCAN_INTERVAL_MS * 2}ms for the next scan tick...`);
  await sleep(SCAN_INTERVAL_MS * 2);
  coils = await client.readCoils(0, 3);
  check('MOTOR reverted back to true after the next scan (§6.1)', coils.data[1], true);

  console.log('\nReading discrete inputs (LEVEL=0, CONTACT=1)...');
  const discreteInputs = await client.readDiscreteInputs(0, 2);
  check('LEVEL is false (never set — no bottle)', discreteInputs.data[0], false);
  check('CONTACT is false (never set — no bottle)', discreteInputs.data[1], false);

  console.log('\nForcing NOZZLE_MAINTENANCE=1 (coil 4), then NOZZLE=1 (coil 2)...');
  await client.writeCoil(4, true);
  await client.writeCoil(2, true);
  await sleep(SCAN_INTERVAL_MS * 2); // let a couple of scans happen
  coils = await client.readCoils(2, 1);
  check('NOZZLE stays forced on under maintenance mode, past one scan (§6.4)', coils.data[0], true);

  console.log('\nClearing NOZZLE_MAINTENANCE=0 (coil 4)...');
  await client.writeCoil(4, false);
  await sleep(SCAN_INTERVAL_MS * 2);
  coils = await client.readCoils(2, 1);
  check('NOZZLE reverts to the state machine\'s own value once maintenance mode is cleared', coils.data[0], false);

  console.log('\nResetting RUN=0 before exit...');
  await client.writeCoil(0, false);

  client.close(() => {});

  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Smoke test errored:', err);
  process.exit(1);
});
