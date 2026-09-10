'use strict';

/**
 * Backend entry point: wires up the Soft-PLC (softPlc.js) to a Modbus TCP
 * server (the attack surface, ARCHITECTURE.md §3.3/§5.1) and a WebSocket
 * server (the browser-facing entry point, §3.4/§5.2).
 *
 * ✅ VERIFIED (2026-09-10, on Mai's machine): `npm install` + `npm start`,
 * then `node test/manual-modbus-check.js` — all 7 checks passed, including
 * the key §6.1 behavior (a forced write to MOTOR reverts within one scan
 * tick; a write to RUN persists). The Soft-PLC state machine itself
 * (softPlc.js) is separately unit-tested with zero external dependencies
 * — see test/softPlc.test.js, all 6 cases pass. (Written in a cloud
 * sandbox that couldn't reach the npm registry to install/run this
 * itself — verification happened afterward, on Mai's own machine.)
 */

const ModbusRTU = require('modbus-serial');
const WebSocket = require('ws');
const { SoftPlc } = require('./softPlc');
const { COILS, DISCRETE_INPUTS, MODBUS_PORT, WEBSOCKET_PORT } = require('./registers');

const plc = new SoftPlc();

// --- Modbus TCP server (ARCHITECTURE.md §3.3, §5.1) ---------------------
// Vector API per modbus-serial's ServerTCP docs: getCoil/setCoil for
// read-write Coils, getDiscreteInput for read-only Discrete Inputs (no
// setter defined for DI — a Modbus client physically cannot write one,
// matching the RO semantics in ARCHITECTURE.md §4).
const vector = {
  getCoil: (addr) => {
    switch (addr) {
      case COILS.RUN:
        return plc.getState().RUN;
      case COILS.MOTOR:
        return plc.getState().MOTOR;
      case COILS.NOZZLE:
        return plc.getState().NOZZLE;
      default:
        throw new Error(`Illegal coil address: ${addr}`);
    }
  },
  setCoil: (addr, value) => {
    switch (addr) {
      case COILS.RUN:
        plc.setCoil('RUN', value);
        break;
      case COILS.MOTOR:
        plc.setCoil('MOTOR', value); // forced write; reverts next tick, §6.1
        break;
      case COILS.NOZZLE:
        plc.setCoil('NOZZLE', value); // forced write; reverts next tick, §6.1
        break;
      default:
        throw new Error(`Illegal coil address: ${addr}`);
    }
  },
  getDiscreteInput: (addr) => {
    switch (addr) {
      case DISCRETE_INPUTS.LEVEL:
        return plc.getState().LEVEL;
      case DISCRETE_INPUTS.CONTACT:
        return plc.getState().CONTACT;
      default:
        throw new Error(`Illegal discrete input address: ${addr}`);
    }
  },
};

const modbusServer = new ModbusRTU.ServerTCP(vector, {
  host: '0.0.0.0', // published outside the Docker container — ARCHITECTURE.md §3.3
  port: MODBUS_PORT,
  unitID: 1,
});

modbusServer.on('socketError', (err) => {
  // A malformed/hostile client disconnecting or sending garbage is
  // expected here (this is an intentionally attackable target) — log,
  // don't crash.
  console.error('[modbus] socket error:', err.message);
});

// --- WebSocket server (ARCHITECTURE.md §3.4, §5.2) -----------------------
const wss = new WebSocket.Server({ port: WEBSOCKET_PORT });

function stateUpdateMessage(state) {
  return JSON.stringify({
    type: 'state_update',
    payload: {
      RUN: state.RUN,
      MOTOR: state.MOTOR,
      NOZZLE: state.NOZZLE,
      LEVEL: state.LEVEL,
      CONTACT: state.CONTACT,
      // World Simulation (ARCHITECTURE.md §3.2) doesn't exist yet (Week 3)
      // — placeholder until it can supply real render-ready bottle objects.
      bottles: [],
    },
  });
}

wss.on('connection', (ws) => {
  // On connect (and equally on reconnect), send a full snapshot immediately.
  ws.send(stateUpdateMessage(plc.getState()));

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      console.error('[ws] bad message:', err.message);
      return;
    }
    if (msg && msg.type === 'command' && msg.tag === 'RUN') {
      plc.setCoil('RUN', Boolean(msg.value));
    }
    // MOTOR/NOZZLE are computed outputs, not something the HMI should
    // ever send a 'command' for — only RUN is a legitimate operator
    // command from the browser (manual override is out of scope, §3.6).
  });
});

plc.on('tick', (state) => {
  const msg = stateUpdateMessage(state);
  for (const client of wss.clients) {
    if (client.readyState === WebSocket.OPEN) {
      client.send(msg);
    }
  }
});

plc.start();

console.log(`[modbus] Modbus TCP server listening on 0.0.0.0:${MODBUS_PORT}`);
console.log(`[ws] WebSocket server listening on :${WEBSOCKET_PORT}`);
