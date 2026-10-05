'use strict';

const EventEmitter = require('events');
const {
  SCAN_INTERVAL_MS,
  COILS,
  MAINTAINABLE_COILS,
  DISCRETE_INPUTS,
  TAMPER_DETECTION,
} = require('./registers');

/**
 * Soft-PLC: owns the register store and the control-logic state machine.
 * See ../../ARCHITECTURE.md §6 (state machine) and §6.1 (scan cycle /
 * write semantics) — this module is a direct implementation of both.
 *
 * NOTE: LEVEL and CONTACT (the sensor Discrete Inputs) are owned by the
 * World Simulation module (worldSim.js, ARCHITECTURE.md §3.2), which
 * feeds them in via setDiscreteInput() every scan (see server.js's
 * 'tick' handler). setDiscreteInput() is also used directly by
 * softPlc.test.js to drive sensor state without a WorldSim instance.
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
    // Startup state: STOPPED-state values (ARCHITECTURE.md §6.1), plus
    // both maintenance-mode overrides off (§6.4).
    this.registers = {
      RUN: false,
      MOTOR: false,
      NOZZLE: false,
      MOTOR_MAINTENANCE: false,
      NOZZLE_MAINTENANCE: false,
      LEVEL: false,
      CONTACT: false,
    };
    this._timer = null;

    // Tamper detection (ARCHITECTURE.md §6.2): a per-tick count of RUN
    // writes, kept as a rolling window of the last RUN_WRITE_WINDOW_TICKS
    // ticks so the warning both trips and decays on the same scan clock
    // as everything else, with no wall-clock timestamps to fake out in
    // tests. Not part of `registers`/getState() — those model the actual
    // Modbus register values, not derived monitoring state.
    this._runWriteCountThisTick = 0;
    this._runWriteHistory = [];
    this.tamperWarning = false;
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
    if (name === 'RUN') {
      this._runWriteCountThisTick += 1;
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
    // Re-assert each computed output unless its maintenance-mode Coil is
    // set (ARCHITECTURE.md §6.4) — in that case leave whatever was last
    // written to it (via setCoil, e.g. by an attack script) alone this
    // scan, instead of overwriting it with the state machine's value.
    if (!this.registers[MAINTAINABLE_COILS.MOTOR]) this.registers.MOTOR = MOTOR;
    if (!this.registers[MAINTAINABLE_COILS.NOZZLE]) this.registers.NOZZLE = NOZZLE;

    // Roll this tick's RUN-write count into the window, then re-derive the
    // warning from the window's sum — so it both trips *and* clears within
    // RUN_WRITE_WINDOW_TICKS of the flood actually stopping, the same way
    // the rest of the scan-based state has no memory beyond its inputs.
    this._runWriteHistory.push(this._runWriteCountThisTick);
    this._runWriteCountThisTick = 0;
    while (this._runWriteHistory.length > TAMPER_DETECTION.RUN_WRITE_WINDOW_TICKS) {
      this._runWriteHistory.shift();
    }
    const runWritesInWindow = this._runWriteHistory.reduce((a, b) => a + b, 0);
    this.tamperWarning = runWritesInWindow > TAMPER_DETECTION.RUN_WRITE_THRESHOLD;

    this.emit('tick', { ...this.registers, plcState: state, tamperWarning: this.tamperWarning });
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
