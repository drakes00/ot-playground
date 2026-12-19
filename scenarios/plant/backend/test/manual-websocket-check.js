'use strict';

/**
 * Manual smoke test for server.js's WebSocket side + the World Simulation
 * (worldSim.js, ARCHITECTURE.md §3.2/§3.2.1) — NOT part of `npm test`
 * (needs the real server running, same as manual-modbus-check.js does for
 * the Modbus side).
 *
 * How to run:
 *   1. In one terminal: cd backend && npm start
 *   2. In another terminal: cd backend && node test/manual-websocket-check.js
 *
 * What it checks:
 *   - Connecting and receiving state_update messages over WebSocket works.
 *   - Sending a {type:'command', tag:'RUN', value:true} command starts
 *     the plant.
 *   - A bottle actually spawns (after SPAWN_INTERVAL_TICKS) and its
 *     position in `bottles` advances across successive state_update
 *     messages — this is the part that confirms the World Simulation is
 *     really running and being broadcast, not just returning the old
 *     `bottles: []` placeholder from before Week 3.
 */

const WebSocket = require('ws');
const { WORLD, SCAN_INTERVAL_MS } = require('../src/registers');

const URL = 'ws://127.0.0.1:3000';
// Long enough to see a bottle spawn (SPAWN_INTERVAL_TICKS) and then move
// at least partway to the station, with some margin.
const LISTEN_MS =
  (WORLD.SPAWN_INTERVAL_TICKS + WORLD.STATION_POSITION / WORLD.CONVEYOR_SPEED + 3) * SCAN_INTERVAL_MS;

let passed = 0;
let failed = 0;
function check(label, ok) {
  console.log(`${ok ? 'PASS' : 'FAIL'} — ${label}`);
  if (ok) passed += 1;
  else failed += 1;
}

async function main() {
  const ws = new WebSocket(URL);
  let messageCount = 0;
  let sawSnapshot = false;
  let sawNonEmptyBottles = false;
  let firstBottlePosition = null;
  let sawMovement = false;

  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  console.log('Connected. Sending RUN=1...');
  ws.send(JSON.stringify({ type: 'command', tag: 'RUN', value: true }));

  ws.on('message', (raw) => {
    messageCount += 1;
    const msg = JSON.parse(raw);
    if (msg.type !== 'state_update') return;
    sawSnapshot = true;
    const bottles = msg.payload.bottles;
    if (Array.isArray(bottles) && bottles.length > 0) {
      sawNonEmptyBottles = true;
      if (firstBottlePosition === null) {
        firstBottlePosition = bottles[0].position;
      } else if (bottles[0].position > firstBottlePosition) {
        sawMovement = true;
      }
    }
  });

  console.log(`Listening for ${LISTEN_MS}ms (spawn interval + travel time)...`);
  await new Promise((resolve) => setTimeout(resolve, LISTEN_MS));

  check('received at least one message over the WebSocket', messageCount > 0);
  check('received state_update snapshots', sawSnapshot);
  check('a bottle spawned (bottles array became non-empty)', sawNonEmptyBottles);
  check('the bottle moved (position increased across messages)', sawMovement);

  ws.send(JSON.stringify({ type: 'command', tag: 'RUN', value: false }));
  ws.close();

  console.log(`\n${passed} passed, ${failed} failed.`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((err) => {
  console.error('Smoke test errored:', err);
  process.exit(1);
});
