'use strict';

const EventEmitter = require('events');
const { SCAN_INTERVAL_MS, COILS, DISCRETE_INPUTS } = require('./registers');

/**
 * Soft-PLC: owns the register store and the control-logic state machine.
 * See ../../ARCHITECTURE.md §6 (state machine) and §6.1 (scan cycle /
 * write semantics) — this module is a direct implementation of both.
 *
 * NOTE: LEVEL and CONTACT (the sensor Discrete Inputs) are normally owned
 * by the World Simulation module (ARCHITECTURE.md §3.2), which does not
 * exist yet (Week 3). Until then, setDiscreteInput() is the stand-in hook
 * a future World Simulation — or a test harness — uses to drive sensor
 * state. This lets the Modbus TCP server (§3.3) and the state machine be
 * built and verified now, ahead of the physics simulation.
 */

// Pure function: given the three inputs, compute the state-machine's
// outputs. Matches the original world.py if/else logic (ARCHITECTURE.md
// §6) exactly, and is the combinatorial equivalent of the 3-state table —
// no need to track "current state" separately since outputs depend only
// on the current inputs, not on history.
function computeOutputs({ RUN, CONTACT, LEVEL }) {
  if (!RUN) {
    return { MOTOR: false, NOZZLE: false, state: 'STOPPED' };
  }
  if (CONTACT && !LEVEL) {
    return { MOTOR: false, NOZZLE: true, state: 'FILLING' };
  }
  // RUN=1 and (CONTACT=0 or LEVEL=1)
  return { MOTOR: true, NOZZLE: false, state: 'IDLE' };
}

class SoftPlc extends EventEmitter {
  constructor({ scanIntervalMs = SCAN_INTERVAL_MS } = {}) {
    super();
    this.scanIntervalMs = scanIntervalMs;
    // Startup state: STOPPED-state values (ARCHITECTURE.md §6.1).
    this.registers = {
      RUN: false,
      MOTOR: false,
      NOZZLE: false,
      LEVEL: false,
      CONTACT: false,
    };
    this._timer = null;
  }

  getState() {
    return { ...this.registers };
  }

  // Coils: RUN is a genuine operator/attacker input and simply sticks
  // until the next write. MOTOR/NOZZLE can also be written here (e.g. by
  // an external Modbus client forcing them directly) — that write is
  // allowed to land, but the very next tick() unconditionally overwrites
  // them again with the state machine's computed value (§6.1), so a
  // forced value only survives until the next scan (<= scanIntervalMs).
  setCoil(name, value) {
    // Validated against COILS specifically, not just `this.registers`
    // (which has DI names too) — this is the one place that's supposed
    // to enforce the Coil/DI distinction (CLAUDE.md constraint #2), so
    // it must reject e.g. setCoil('LEVEL', ...) instead of silently
    // writing a sensor register through the wrong method.
    if (!(name in COILS)) {
      throw new Error(`Unknown coil: ${name}`);
    }
    this.registers[name] = Boolean(value);
  }

  // Discrete inputs: stand-in for the World Simulation's sensors (see
  // module docstring above).
  setDiscreteInput(name, value) {
    if (!(name in DISCRETE_INPUTS)) {
      throw new Error(`Unknown discrete input: ${name}`);
    }
    this.registers[name] = Boolean(value);
  }

  // One scan cycle: steps (1)-(3) of ARCHITECTURE.md §6.1. (Step 4,
  // advancing the World Simulation and pushing a WebSocket state_update,
  // is the caller's job — see the 'tick' event emitted below, which
  // server.js listens to.)
  tick() {
    const { RUN, CONTACT, LEVEL } = this.registers;
    const { MOTOR, NOZZLE, state } = computeOutputs({ RUN, CONTACT, LEVEL });
    this.registers.MOTOR = MOTOR;
    this.registers.NOZZLE = NOZZLE;
    this.emit('tick', { ...this.registers, plcState: state });
    return state;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => this.tick(), this.scanIntervalMs);
    if (this._timer.unref) this._timer.unref();
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }
}

module.exports = { SoftPlc, computeOutputs };
