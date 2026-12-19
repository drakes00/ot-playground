"use strict";

/**
 * Backend entry point: wires up the Soft-PLC (softPlc.js) to a Modbus TCP
 * server (the attack surface, ARCHITECTURE.md §3.3/§5.1) and a WebSocket
 * server (the browser-facing entry point, §3.4/§5.2).
 *
 * VERIFIED (2026-09-10, on Mai's machine): `npm install` + `npm start`,
 * then `node test/manual-modbus-check.js` — all 7 checks passed, including
 * the key §6.1 behavior (a forced write to MOTOR reverts within one scan
 * tick; a write to RUN persists). The Soft-PLC state machine itself
 * (softPlc.js) is separately unit-tested with zero external dependencies
 * — see test/softPlc.test.js, all 6 cases pass. (Written in a cloud
 * sandbox that couldn't reach the npm registry to install/run this
 * itself — verification happened afterward, on Mai's own machine.)
 *
 * VERIFIED (2026-09-10, Week 3, on Mai's machine): the World Simulation
 * (worldSim.js) wiring below — `npm start`, then
 * `node test/manual-websocket-check.js` — a bottle spawns and its
 * position advances across `state_update` messages, all 4 checks passed.
 * `node test/manual-modbus-check.js` also passes cleanly on a freshly
 * restarted server (see the note in that file: since the World
 * Simulation's state is a long-running part of the same server process,
 * a bottle left over from an earlier manual check can still be sitting
 * at the station when this one starts — that's correct persistent-state
 * behavior, not a bug, but it does mean this script's "no bottle yet"
 * assumptions only hold right after a restart).
 */

const fs = require("fs");
const http = require("http");
const path = require("path");
const ModbusRTU = require("modbus-serial");
const WebSocket = require("ws");
const { SoftPlc } = require("./softPlc");
const { WorldSim } = require("./worldSim");
const { createStaticHandler } = require("./staticServer");
const { createSecureModbusServer } = require("./secureModbusServer");
const {
  COILS,
  DISCRETE_INPUTS,
  MODBUS_PORT,
  MODBUS_FALLBACK_PORT,
  MODBUS_SECURITY_PORT,
  WEBSOCKET_PORT,
} = require("./registers");

// Built frontend assets, copied here by the Docker build (ARCHITECTURE.md
// §7) — absent in local dev, where the frontend runs its own Vite dev
// server instead and talks to this WebSocket port directly.
const PUBLIC_DIR = path.join(__dirname, "..", "public");

const plc = new SoftPlc();
const world = new WorldSim();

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
      case COILS.MOTOR_MAINTENANCE:
        return plc.getState().MOTOR_MAINTENANCE;
      case COILS.NOZZLE_MAINTENANCE:
        return plc.getState().NOZZLE_MAINTENANCE;
      default:
        throw new Error(`Illegal coil address: ${addr}`);
    }
  },
  setCoil: (addr, value) => {
    switch (addr) {
      case COILS.RUN:
        plc.setCoil("RUN", value);
        break;
      case COILS.MOTOR:
        plc.setCoil("MOTOR", value); // forced write; reverts next tick, §6.1 (unless MOTOR_MAINTENANCE is set, §6.4)
        break;
      case COILS.NOZZLE:
        plc.setCoil("NOZZLE", value); // forced write; reverts next tick, §6.1 (unless NOZZLE_MAINTENANCE is set, §6.4)
        break;
      case COILS.MOTOR_MAINTENANCE:
        plc.setCoil("MOTOR_MAINTENANCE", value); // §6.4 — suspends MOTOR's scan re-assert while set
        break;
      case COILS.NOZZLE_MAINTENANCE:
        plc.setCoil("NOZZLE_MAINTENANCE", value); // §6.4 — suspends NOZZLE's scan re-assert while set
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

let modbusServer;

function startModbusServer(port, { isFallback = false } = {}) {
  modbusServer = new ModbusRTU.ServerTCP(vector, {
    host: "0.0.0.0", // published outside the Docker container — ARCHITECTURE.md §3.3
    port,
    unitID: 1,
  });

  modbusServer.on("initialized", () => {
    console.log(`[modbus] Modbus TCP server listening on 0.0.0.0:${port}`);
  });

  modbusServer.on("socketError", (err) => {
    // A malformed/hostile client disconnecting or sending garbage is
    // expected here (this is an intentionally attackable target) — log,
    // don't crash.
    console.error("[modbus] socket error:", err.message);
  });

  modbusServer.on("serverError", (err) => {
    if (!isFallback && err.code === "EACCES") {
      console.error(
        `[modbus] Permission denied binding 0.0.0.0:${port} (ports <=1024 need root on Linux) — ` +
          `falling back to 0.0.0.0:${MODBUS_FALLBACK_PORT}. Docker (which runs as root) is unaffected; ` +
          "this only happens running `npm start` directly as a non-root user.",
      );
      startModbusServer(MODBUS_FALLBACK_PORT, { isFallback: true });
      return;
    }
    console.error("[modbus] server error:", err.message);
  });
}

startModbusServer(MODBUS_PORT);

// --- mbaps: MODBUS/TCP Security (secureModbusServer.js) -----------------
// Opt-in, additional endpoint — the plain Modbus server above stays
// exactly as unprotected as real Modbus TCP is (CLAUDE.md constraint #1).
// Off by default; enable with MODBUS_SECURITY_ENABLED=true once
// certs/generate-certs.sh has been run (see certs/README.md).
if (process.env.MODBUS_SECURITY_ENABLED === "true") {
  const certsDir = path.join(__dirname, "..", "certs");
  try {
    const tlsOptions = {
      key: fs.readFileSync(path.join(certsDir, "server.key")),
      cert: fs.readFileSync(path.join(certsDir, "server.crt")),
      ca: fs.readFileSync(path.join(certsDir, "ca.crt")),
    };
    createSecureModbusServer(vector, {
      port: MODBUS_SECURITY_PORT,
      tlsOptions,
    });
    console.log(
      `[mbaps] MODBUS/TCP Security server listening on 0.0.0.0:${MODBUS_SECURITY_PORT}`,
    );
  } catch (err) {
    console.error(
      `[mbaps] MODBUS_SECURITY_ENABLED=true but certs are missing/unreadable (${err.message}). ` +
        "Run certs/generate-certs.sh first.",
    );
  }
}

// --- HTTP + WebSocket server (ARCHITECTURE.md §3.4, §5.2, §7) ------------
// One http.Server on WEBSOCKET_PORT serves both: plain GET requests get
// the built frontend (createStaticHandler), and `ws` intercepts the
// WebSocket upgrade handshake before it ever reaches that handler — no
// separate port/process needed for the frontend (CLAUDE.md constraint #4).
const httpServer = http.createServer(createStaticHandler(PUBLIC_DIR));
const wss = new WebSocket.Server({ server: httpServer });

function stateUpdateMessage(state, worldState) {
  return JSON.stringify({
    type: "state_update",
    payload: {
      RUN: state.RUN,
      MOTOR: state.MOTOR,
      NOZZLE: state.NOZZLE,
      MOTOR_MAINTENANCE: state.MOTOR_MAINTENANCE, // ARCHITECTURE.md §6.4
      NOZZLE_MAINTENANCE: state.NOZZLE_MAINTENANCE, // ARCHITECTURE.md §6.4
      LEVEL: state.LEVEL,
      CONTACT: state.CONTACT,
      tamperWarning: state.tamperWarning, // ARCHITECTURE.md §6.2 — RUN write-flood detector
      bottles: worldState.bottles, // [{ position, fillLevel }, ...] — ARCHITECTURE.md §3.2
      floorPuddles: worldState.floorPuddles, // [{ position, amount }, ...] — ARCHITECTURE.md §6.4 addendum, NOZZLE forced on with no bottle present
    },
  });
}

wss.on("connection", (ws) => {
  // On connect (and equally on reconnect), send a full snapshot immediately.
  // plc.getState() only covers the five real registers (by design — see
  // softPlc.js), so tamperWarning has to be layered on separately here,
  // same as every 'tick' payload already does via the tick event's state.
  ws.send(
    stateUpdateMessage(
      { ...plc.getState(), tamperWarning: plc.tamperWarning },
      world.getState(),
    ),
  );

  ws.on("message", (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      console.error("[ws] bad message:", err.message);
      return;
    }
    if (msg && msg.type === "command" && msg.tag === "RUN") {
      try {
        plc.setCoil("RUN", Boolean(msg.value));
      } catch (err) {
        // Same reasoning as the tick handler below: don't let one bad
        // message take the whole process down.
        console.error("[ws] failed to apply command:", err.message);
      }
    }
    // MOTOR/NOZZLE are computed outputs, not something the HMI should
    // ever send a 'command' for — only RUN is a legitimate operator
    // command from the browser (manual override is out of scope, §3.6).
  });
});

plc.on("tick", (state) => {
  // Everything below is wrapped in one try/catch, not left to crash the
  // process: this handler runs unconditionally every 100ms regardless of
  // any single request, so an uncaught throw here is more severe than in
  // the HTTP path (staticServer.js) — it'd take Modbus down too, since
  // they share one process. A targeted catch here (skip this scan, log
  // it, let the next tick 100ms later try again from a fresh register
  // read) was chosen over a blanket process-level
  // uncaughtException/unhandledRejection handler: the mutations below
  // are synchronous with no I/O or await in the middle, so there's no
  // window for genuinely torn state the way there could be with async
  // work — "skip and retry next tick" is safe here specifically because
  // of that. See ARCHITECTURE.md §9 for the fuller reasoning.
  try {
    // Drive the World Simulation off the Soft-PLC's own scan tick, using
    // the outputs it just computed this scan (ARCHITECTURE.md §6.1 step 4).
    // This keeps a single clock for both instead of two independent timers
    // racing each other — see worldSim.js's class doc for why.
    world.advance({ MOTOR: state.MOTOR, NOZZLE: state.NOZZLE });

    // Feed back the sensor readings the World Simulation now has, so the
    // *next* scan's tick() reads them at the top (real PLC scan order:
    // read inputs -> compute -> write outputs, repeated every scan).
    const sensors = world.getSensors();
    plc.setDiscreteInput("CONTACT", sensors.CONTACT);
    plc.setDiscreteInput("LEVEL", sensors.LEVEL);

    const msg = stateUpdateMessage(state, world.getState());
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(msg);
      }
    }
  } catch (err) {
    console.error("[tick] unexpected error, skipping this scan:", err.message);
  }
});

plc.start();

httpServer.listen(WEBSOCKET_PORT, "0.0.0.0", () => {
  console.log(
    `[http] Frontend + WebSocket server listening on 0.0.0.0:${WEBSOCKET_PORT}`,
  );
});
