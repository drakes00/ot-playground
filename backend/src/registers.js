'use strict';

/**
 * Register / tag map.
 * See ../../ARCHITECTURE.md §4 for the full rationale (single Modbus
 * register space, DI/CO distinction honored, unit ID fixed at 1).
 *
 * Coils (RW, bool): operator/attacker input (RUN) and computed outputs
 * (MOTOR, NOZZLE) that the Soft-PLC re-asserts every scan tick (§6.1).
 * Discrete Inputs (RO, bool): sensor readings (LEVEL, CONTACT), owned by
 * the World Simulation (worldSim.js) and fed into the Soft-PLC every scan.
 */

const UNIT_ID = 1;

const COILS = Object.freeze({
  RUN: 0,
  MOTOR: 1,
  NOZZLE: 2,
});

const DISCRETE_INPUTS = Object.freeze({
  LEVEL: 0,
  CONTACT: 1,
});

const MODBUS_PORT = 502;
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
 * STATION_POSITION is kept a whole multiple of CONVEYOR_SPEED on purpose:
 * bottles only ever sit at multiples of CONVEYOR_SPEED (they spawn at 0
 * and move in fixed CONVEYOR_SPEED steps), so this guarantees every
 * bottle's position lands exactly on the station at some tick — it can't
 * jump over the sensor window in one step. Keep that relationship if you
 * tune these numbers.
 */
const WORLD = Object.freeze({
  CONVEYOR_LENGTH: 100, // a bottle is discharged once its position exceeds this
  STATION_POSITION: 50, // where CONTACT/LEVEL sensors and the nozzle are, along the conveyor
  CONVEYOR_SPEED: 10, // position units moved per tick while MOTOR is true
  FILL_RATE: 20, // fill-level units added per tick while NOZZLE is true
  BOTTLE_CAPACITY: 100, // fill-level at which the LEVEL sensor trips
  SPAWN_INTERVAL_TICKS: 8, // ticks between new empty bottles spawning at position 0
});

module.exports = {
  UNIT_ID,
  COILS,
  DISCRETE_INPUTS,
  MODBUS_PORT,
  WEBSOCKET_PORT,
  SCAN_INTERVAL_MS,
  WORLD,
  TAMPER_DETECTION,
};
