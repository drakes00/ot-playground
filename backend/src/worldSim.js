'use strict';

const { WORLD } = require('./registers');

/**
 * World Simulation: owns the physical process state (bottles on the
 * conveyor) and derives the two sensor Discrete Inputs (CONTACT, LEVEL)
 * from it. See ARCHITECTURE.md §3.2.
 *
 * Deliberately hand-rolled 1D motion instead of a rigid-body physics
 * engine (`matter.js` was the earlier candidate — see ARCHITECTURE.md
 * §3.2 for the decision record): the actual physical process here is
 * bottles moving in a straight line with no rotation, no gravity, and no
 * multi-body collision resolution, so a general-purpose physics engine
 * would buy nothing and only add dependency weight (CLAUDE.md
 * constraint #4: keep the implementation compact, target is a small SBC).
 *
 * This class is NOT an EventEmitter and has no timer of its own, on
 * purpose: it's driven synchronously, once per scan, from the Soft-PLC's
 * own 'tick' event in server.js. That keeps the read-sensors → compute →
 * advance-physics → write-sensors-for-next-scan order (ARCHITECTURE.md
 * §6.1) deterministic, instead of racing two independent timers against
 * each other.
 */
class WorldSim {
  constructor() {
    this.bottles = []; // { position, fillLevel }, in simulation units (see registers.js)
    this._tickCount = 0;
  }

  _bottleAtStation() {
    const half = WORLD.CONVEYOR_SPEED / 2;
    return this.bottles.find(
      (b) =>
        b.position >= WORLD.STATION_POSITION - half &&
        b.position <= WORLD.STATION_POSITION + half,
    );
  }

  // Sensor readings derived from the CURRENT bottle state — call this
  // before advance() each scan, so the Soft-PLC computes its outputs from
  // the process state as it stood at the start of the scan (real PLC scan
  // order), not from state that already reflects this scan's own motion.
  getSensors() {
    const bottle = this._bottleAtStation();
    return {
      CONTACT: Boolean(bottle),
      LEVEL: Boolean(bottle) && bottle.fillLevel >= WORLD.BOTTLE_CAPACITY,
    };
  }

  getState() {
    return { bottles: this.bottles.map((b) => ({ ...b })) };
  }

  // Advance one scan's worth of physics, given the outputs the Soft-PLC
  // just computed this tick (server.js passes plc's fresh MOTOR/NOZZLE
  // straight from its 'tick' event — see class doc above).
  //
  // Assumes MOTOR and NOZZLE are never both true in the same call —
  // true by construction of softPlc.js's computeOutputs() (every state
  // sets at most one of them), not enforced here. If that ever changes,
  // this needs re-checking: the move step runs before the fill step, so
  // a bottle could leave the station's sensor window in the same call
  // where NOZZLE also fires, and whichever bottle _bottleAtStation()
  // finds afterward — not necessarily the one that was there when the
  // scan started — is the one that gets filled.
  advance({ MOTOR, NOZZLE }) {
    if (MOTOR) {
      for (const b of this.bottles) {
        b.position += WORLD.CONVEYOR_SPEED;
      }
    }
    if (NOZZLE) {
      const bottle = this._bottleAtStation();
      if (bottle) {
        bottle.fillLevel = Math.min(WORLD.BOTTLE_CAPACITY, bottle.fillLevel + WORLD.FILL_RATE);
      }
    }

    // Discharge: drop bottles once they've exited the end of the conveyor
    // (ARCHITECTURE.md §3.2 — only in-flight bottles are ever tracked).
    this.bottles = this.bottles.filter((b) => b.position <= WORLD.CONVEYOR_LENGTH);

    // Spawn a new empty bottle periodically, only while the conveyor is
    // actually running (MOTOR) and only if the spawn point is clear
    // (avoids stacking two bottles on top of each other). Gating on MOTOR
    // means a stopped line stops feeding new bottles too, matching a real
    // conveyor (nothing is moving to place a new bottle) — previously
    // spawning ran on the tick clock regardless of MOTOR, so a long Stop
    // could queue up an extra bottle that wouldn't otherwise be there.
    if (MOTOR) {
      this._tickCount += 1;
      const spawnPointClear = !this.bottles.some((b) => b.position < WORLD.CONVEYOR_SPEED);
      if (this._tickCount % WORLD.SPAWN_INTERVAL_TICKS === 0 && spawnPointClear) {
        this.bottles.push({ position: 0, fillLevel: 0 });
      }
    }
  }
}

module.exports = { WorldSim };
