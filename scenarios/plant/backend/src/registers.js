'use strict';

/**
 * Register / tag map.
 * See ../../ARCHITECTURE.md §4 for the full rationale (single Modbus
 * register space, DI/CO distinction honored, unit ID fixed at 1).
 *
 * Coils (RW, bool): operator/attacker input (RUN), computed outputs
 * (MOTOR, NOZZLE) that the Soft-PLC re-asserts every scan tick (§6.1),
 * and per-variable maintenance-mode overrides (MOTOR_MAINTENANCE,
 * NOZZLE_MAINTENANCE) that suspend that re-assert (§6.4).
 * Discrete Inputs (RO, bool): sensor readings (LEVEL, CONTACT), owned by
 * the World Simulation (worldSim.js) and fed into the Soft-PLC every scan.
 */

const UNIT_ID = 1;

const COILS = Object.freeze({
  RUN: 0,
  MOTOR: 1,
  NOZZLE: 2,
  MOTOR_MAINTENANCE: 3,
  NOZZLE_MAINTENANCE: 4,
});

// Coils whose scan-cycle re-assert (§6.1) can be suspended per-variable by
// the corresponding *_MAINTENANCE Coil (ARCHITECTURE.md §6.4).
const MAINTAINABLE_COILS = Object.freeze({
  MOTOR: 'MOTOR_MAINTENANCE',
  NOZZLE: 'NOZZLE_MAINTENANCE',
});

const DISCRETE_INPUTS = Object.freeze({
  LEVEL: 0,
  CONTACT: 1,
});

const MODBUS_PORT = 502;
// Fallback for `npm start` run directly on a Linux host as a non-root
// user: ports <=1024 need root to bind (EACCES otherwise). Docker runs
// this image as root by default (no USER in the Dockerfile), so :502
// binds fine there — this only ever matters outside Docker. Unprivileged
// on every OS, so it never needs sudo/setcap. See server.js's
// startModbusServer().
const MODBUS_FALLBACK_PORT = 5020;
const MODBUS_SECURITY_PORT = 802; // mbaps (MODBUS/TCP Security) IANA-assigned port, secureModbusServer.js
const WEBSOCKET_PORT = 3000;
const SCAN_INTERVAL_MS = 100; // 10 Hz, per ARCHITECTURE.md §6.1

/**
 * Tamper detection (ARCHITECTURE.md §6.2). RUN is the one Coil a legitimate
 * operator writes by hand (one click = one write), so a burst of writes to
 * it within a short window is a signal of automated flooding (e.g.
 * attacks/deny_stop.py), not normal HMI use — regardless of who sent
 * it, since Modbus itself carries no identity to check.
 */
const TAMPER_DETECTION = Object.freeze({
  RUN_WRITE_WINDOW_TICKS: 10, // ~1s of scan history at SCAN_INTERVAL_MS
  RUN_WRITE_THRESHOLD: 5, // more RUN writes than this within the window trips the warning
});

/**
 * World Simulation constants (ARCHITECTURE.md §3.2). All distances are
 * arbitrary simulation units, not pixels or real-world measurements — the
 * frontend (Week 4) decides how to scale these for rendering.
 *
 * CONVEYOR_SPEED need not evenly divide STATION_POSITION: worldSim.js's
 * _bottleAtStation() checks a +/-(CONVEYOR_SPEED/2) window around
 * STATION_POSITION, exactly one step wide, so one of a bottle's positions
 * (0, CONVEYOR_SPEED, 2*CONVEYOR_SPEED, ...) is always guaranteed to land
 * inside it — it can't jump over the sensor window in one step, even off
 * an exact multiple. Tune CONVEYOR_SPEED freely; STATION_POSITION only
 * needs to stay comfortably inside [0, CONVEYOR_LENGTH].
 */
const WORLD = Object.freeze({
  CONVEYOR_LENGTH: 80, // a bottle is discharged once its position exceeds this
  STATION_POSITION: 50, // where CONTACT/LEVEL sensors and the nozzle are, along the conveyor
  CONVEYOR_SPEED: 3, // position units moved per tick while MOTOR is true
  FILL_RATE: 15, // fill-level units added per tick while NOZZLE is true
  BOTTLE_CAPACITY: 100, // fill-level at which the LEVEL sensor trips
  OVERFLOW_DRAIN_RATE: 10, // excess-above-capacity units lost per tick while MOTOR moves an overflowing bottle (§6.4 addendum)
  SPAWN_INTERVAL_TICKS: 5, // ticks between new empty bottles spawning at position 0
});

module.exports = {
  UNIT_ID,
  COILS,
  MAINTAINABLE_COILS,
  DISCRETE_INPUTS,
  MODBUS_PORT,
  MODBUS_FALLBACK_PORT,
  MODBUS_SECURITY_PORT,
  WEBSOCKET_PORT,
  SCAN_INTERVAL_MS,
  WORLD,
  TAMPER_DETECTION,
};
