'use strict';

/**
 * Register / tag map.
 * See ../../ARCHITECTURE.md §4 for the full rationale (single Modbus
 * register space, DI/CO distinction honored, unit ID fixed at 1).
 *
 * Coils (RW, bool): operator/attacker input (RUN) and computed outputs
 * (MOTOR, NOZZLE) that the Soft-PLC re-asserts every scan tick (§6.1).
 * Discrete Inputs (RO, bool): sensor readings (LEVEL, CONTACT), owned by
 * the World Simulation (not yet implemented — see stub note in softPlc.js).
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

module.exports = {
  UNIT_ID,
  COILS,
  DISCRETE_INPUTS,
  MODBUS_PORT,
  WEBSOCKET_PORT,
  SCAN_INTERVAL_MS,
};
