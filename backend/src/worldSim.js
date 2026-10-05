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
    // Floor puddles (ARCHITECTURE.md §6.4 addendum): NOZZLE forced open
    // via NOZZLE_MAINTENANCE with no bottle at the station doesn't just
    // do nothing — a real stuck-open nozzle sprays onto the empty
    // conveyor. Each is `{ position, amount }`, same shape as a bottle
    // minus `fillLevel`'s capacity semantics — it physically sits on the
    // belt, so it travels with it exactly like a bottle does once MOTOR
    // moves it (added 2026-10-01, Mai's feedback: the puddle staying
    // fixed at the station forever, even while the belt itself was
    // moving, didn't match how the bottle-side puddle now behaves — "水
    // がずっと定位置に固定されてるのがよくわからない"). An array, not a
    // single scalar, because once it's capable of moving away from the
    // station, a later spray with nothing there to catch it again starts
    // a genuinely new puddle rather than extending one that's already
    // moved on.
    this.floorPuddles = [];
  }

  _bottleAtStation() {
    const half = WORLD.CONVEYOR_SPEED / 2;
    return this.bottles.find(
      (b) =>
        b.position >= WORLD.STATION_POSITION - half &&
        b.position <= WORLD.STATION_POSITION + half,
    );
  }

  // Same station-window check as _bottleAtStation(), for whichever floor
  // puddle (if any) currently sits under the nozzle — that's the one a
  // fresh spray should keep adding to, rather than starting a new one.
  _floorPuddleAtStation() {
    const half = WORLD.CONVEYOR_SPEED / 2;
    return this.floorPuddles.find(
      (p) =>
        p.position >= WORLD.STATION_POSITION - half &&
        p.position <= WORLD.STATION_POSITION + half,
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
    return {
      bottles: this.bottles.map((b) => ({ ...b })),
      floorPuddles: this.floorPuddles.map((p) => ({ ...p })),
    };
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
        // An overflowing bottle (§6.4: fillLevel pushed past
        // BOTTLE_CAPACITY by a NOZZLE_MAINTENANCE force) sloshes some of
        // that excess off as it's actually jostled along the belt —
        // gated on MOTOR specifically, the same condition that moves it
        // at all, so a bottle sitting motionless (RUN=0, or simply
        // waiting at the station) never loses any, matching Mai's own
        // framing (2026-10-01: water only travels, or drains, when the
        // belt itself is actually moving it — "レーンが動いた時にボトル
        // によって水もある程度動くはずなのに水の量が減っていない").
        // Floored at BOTTLE_CAPACITY, never below: this drains the
        // spilled-over excess, not the bottle's own legitimately-held
        // contents.
        if (b.fillLevel > WORLD.BOTTLE_CAPACITY) {
          b.fillLevel = Math.max(
            WORLD.BOTTLE_CAPACITY,
            b.fillLevel - WORLD.OVERFLOW_DRAIN_RATE,
          );
        }
      }
      // Floor puddles sit directly on the belt's own surface, same as a
      // bottle sits on top of it — they travel with it under the exact
      // same condition (added 2026-10-01, see constructor comment above).
      for (const p of this.floorPuddles) {
        p.position += WORLD.CONVEYOR_SPEED;
      }
    }
    if (NOZZLE) {
      const bottle = this._bottleAtStation();
      // Deliberately uncapped (ARCHITECTURE.md §6.4): under ordinary
      // control-loop operation the state machine turns NOZZLE off the
      // instant LEVEL trips, so fillLevel never actually reaches this
      // path past BOTTLE_CAPACITY — it's only under a NOZZLE_MAINTENANCE
      // force (softPlc.js's tick() no longer re-asserting NOZZLE=false)
      // that it keeps climbing, which is exactly the overflow this models.
      if (bottle) {
        bottle.fillLevel += WORLD.FILL_RATE;
      } else {
        // No bottle to catch it — sprays onto the floor instead. Only
        // reachable under a NOZZLE_MAINTENANCE force (§6.4): normal
        // operation never has NOZZLE on without CONTACT also true, since
        // the state machine's FILLING state requires CONTACT. Adds to
        // whichever floor puddle (if any) is currently AT the station —
        // not just the most recent one — since MOTOR may have already
        // carried an earlier puddle away from the station by now, in
        // which case this spray lands on fresh belt and starts a new one.
        let puddle = this._floorPuddleAtStation();
        if (!puddle) {
          puddle = { position: WORLD.STATION_POSITION, amount: 0 };
          this.floorPuddles.push(puddle);
        }
        puddle.amount += WORLD.FILL_RATE;
      }
    }

    // Discharge: drop bottles (and floor puddles, same reasoning) once
    // they've exited the end of the conveyor (ARCHITECTURE.md §3.2 —
    // only in-flight bottles/puddles are ever tracked).
    this.bottles = this.bottles.filter((b) => b.position <= WORLD.CONVEYOR_LENGTH);
    this.floorPuddles = this.floorPuddles.filter((p) => p.position <= WORLD.CONVEYOR_LENGTH);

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
