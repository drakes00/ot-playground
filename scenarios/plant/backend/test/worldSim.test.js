'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WorldSim } = require('../src/worldSim');
const { SoftPlc } = require('../src/softPlc');
const { WORLD } = require('../src/registers');

test('starts empty, with no bottle at the station', () => {
  const world = new WorldSim();
  assert.deepEqual(world.getSensors(), { CONTACT: false, LEVEL: false });
  assert.deepEqual(world.getState().bottles, []);
});

test('spawns a bottle at position 0 on the configured interval, while running', () => {
  const world = new WorldSim();
  for (let i = 0; i < WORLD.SPAWN_INTERVAL_TICKS - 1; i++) {
    world.advance({ MOTOR: true, NOZZLE: false });
  }
  assert.equal(world.getState().bottles.length, 0, 'no bottle yet, one tick early');

  world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(world.getState().bottles.length, 1, 'bottle spawns on the Nth tick');
  assert.deepEqual(world.getState().bottles[0], { position: 0, fillLevel: 0 });
});

test('does not spawn new bottles while MOTOR is off (a stopped line stops feeding bottles too)', () => {
  const world = new WorldSim();
  for (let i = 0; i < WORLD.SPAWN_INTERVAL_TICKS * 3; i++) {
    world.advance({ MOTOR: false, NOZZLE: false });
  }
  assert.equal(world.getState().bottles.length, 0, 'no bottle spawns no matter how many ticks pass while stopped');
});

test('a bottle travels to the station and trips CONTACT, but not LEVEL (empty)', () => {
  const world = new WorldSim();
  world.advance({ MOTOR: false, NOZZLE: false }); // nothing yet (spawn interval not reached)
  world.bottles.push({ position: 0, fillLevel: 0 }); // seed a bottle directly for a focused test

  const ticksToStation = WORLD.STATION_POSITION / WORLD.CONVEYOR_SPEED;
  for (let i = 0; i < ticksToStation; i++) {
    assert.equal(world.getSensors().CONTACT, false, `not at station yet (tick ${i})`);
    world.advance({ MOTOR: true, NOZZLE: false });
  }
  assert.equal(world.getSensors().CONTACT, true, 'bottle has arrived at the station');
  assert.equal(world.getSensors().LEVEL, false, 'bottle is still empty');
});

test('filling: NOZZLE raises fillLevel until LEVEL trips at BOTTLE_CAPACITY', () => {
  const world = new WorldSim();
  world.bottles.push({ position: WORLD.STATION_POSITION, fillLevel: 0 });
  assert.equal(world.getSensors().CONTACT, true);
  assert.equal(world.getSensors().LEVEL, false);

  let ticks = 0;
  while (!world.getSensors().LEVEL) {
    world.advance({ MOTOR: false, NOZZLE: true });
    ticks += 1;
  }
  assert.equal(world.getSensors().LEVEL, true, 'bottle is now full');
  assert.equal(
    world.bottles[0].fillLevel,
    ticks * WORLD.FILL_RATE,
    'fillLevel advances by FILL_RATE per tick while NOZZLE holds',
  );
});

// ARCHITECTURE.md §6.4: fillLevel is deliberately no longer capped at
// BOTTLE_CAPACITY. Under ordinary control-loop operation this is inert
// (the state machine already turns NOZZLE off the instant LEVEL trips), but
// it's what lets a NOZZLE_MAINTENANCE-forced NOZZLE genuinely overflow a
// bottle instead of silently topping out — see softPlc.test.js's
// maintenance-mode tests for the forcing side of this.
test('overflow: fillLevel keeps climbing past BOTTLE_CAPACITY if NOZZLE keeps firing once full (§6.4)', () => {
  const world = new WorldSim();
  world.bottles.push({ position: WORLD.STATION_POSITION, fillLevel: WORLD.BOTTLE_CAPACITY });
  assert.equal(world.getSensors().LEVEL, true, 'already full');

  world.advance({ MOTOR: false, NOZZLE: true });
  assert.equal(
    world.bottles[0].fillLevel,
    WORLD.BOTTLE_CAPACITY + WORLD.FILL_RATE,
    'fillLevel is not clamped — this is the actual overflow the maintenance-mode attack produces',
  );
});

// Code-review finding, 2026-10-05: MOTOR_MAINTENANCE and NOZZLE_MAINTENANCE
// (§6.4) are independent Coils, so an external force can set MOTOR and
// NOZZLE both true in the same advance() call even though computeOutputs()
// alone never does. advance() used to (re-)query _bottleAtStation() AFTER
// the move step for the fill step too, so a bottle leaving the station in
// the same tick that a different bottle moved into it would misdirect the
// fill onto the wrong bottle.
test('advance() with MOTOR and NOZZLE both forced fills the bottle at the station BEFORE this tick\'s move, not whichever one ends up there after', () => {
  const world = new WorldSim();
  const half = WORLD.CONVEYOR_SPEED / 2;
  const leaving = { position: WORLD.STATION_POSITION, fillLevel: 10 };
  const arriving = { position: WORLD.STATION_POSITION - WORLD.CONVEYOR_SPEED, fillLevel: 0 };
  world.bottles.push(leaving, arriving);
  assert.ok(
    arriving.position < WORLD.STATION_POSITION - half,
    'sanity check: arriving bottle must not already be in the station window before the move',
  );

  world.advance({ MOTOR: true, NOZZLE: true });

  assert.equal(leaving.fillLevel, 10 + WORLD.FILL_RATE, 'the bottle actually at the station when the scan started gets filled');
  assert.equal(arriving.fillLevel, 0, 'the bottle that only arrives at the station after this tick\'s move gets nothing this scan');
  assert.equal(leaving.position, WORLD.STATION_POSITION + WORLD.CONVEYOR_SPEED, 'and it still physically moved, same as any other tick with MOTOR on');
});

// §6.4 addendum (2026-10-01, Mai's feedback: a puddle that visually
// travels with a departing overflowing bottle looked odd never losing
// any volume as it moved — "レーンが動いた時にボトルによって水もある程度
// 動くはずなのに水の量が減っていない"). An overflowing bottle sloshes
// off some of its excess as it's actually moved, down to (never below)
// its own real capacity.
test('overflow drain: an overflowing bottle loses excess fillLevel as MOTOR actually moves it, floored at BOTTLE_CAPACITY', () => {
  const world = new WorldSim();
  world.bottles.push({ position: 10, fillLevel: WORLD.BOTTLE_CAPACITY + 37 });

  world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(
    world.bottles[0].fillLevel,
    WORLD.BOTTLE_CAPACITY + 37 - WORLD.OVERFLOW_DRAIN_RATE,
    'excess drains by OVERFLOW_DRAIN_RATE for one tick of actual movement',
  );

  for (let i = 0; i < 20; i++) world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(
    world.bottles[0].fillLevel,
    WORLD.BOTTLE_CAPACITY,
    'drains down to, never below, the bottle\'s own real capacity',
  );
});

test('overflow drain: does not drain at all while MOTOR is off, even though the bottle is overflowing', () => {
  const world = new WorldSim();
  const fillLevel = WORLD.BOTTLE_CAPACITY + 50;
  world.bottles.push({ position: 10, fillLevel });

  for (let i = 0; i < 10; i++) world.advance({ MOTOR: false, NOZZLE: false });
  assert.equal(
    world.bottles[0].fillLevel,
    fillLevel,
    'a motionless bottle never loses any of its overflow — draining only happens as it is actually moved',
  );
});

test('overflow drain: never touches a bottle that is at or under capacity', () => {
  const world = new WorldSim();
  world.bottles.push({ position: 10, fillLevel: WORLD.BOTTLE_CAPACITY });

  world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(
    world.bottles[0].fillLevel,
    WORLD.BOTTLE_CAPACITY,
    'nothing to drain below capacity — this is the bottle\'s legitimately-held contents, not spilled excess',
  );
});

// ARCHITECTURE.md §6.4 addendum: a NOZZLE_MAINTENANCE-forced NOZZLE with
// no bottle at the station doesn't just silently do nothing — it sprays
// onto the floor instead, tracked as a floor puddle (not per-bottle,
// since there's no bottle to attach it to).
test('floor spill: NOZZLE forced on with no bottle at the station accumulates a floor puddle instead of doing nothing', () => {
  const world = new WorldSim();
  assert.deepEqual(world.getState().floorPuddles, [], 'starts dry');
  assert.equal(world.getSensors().CONTACT, false, 'no bottle at the station');

  world.advance({ MOTOR: false, NOZZLE: true });
  world.advance({ MOTOR: false, NOZZLE: true });
  const puddles = world.getState().floorPuddles;
  assert.equal(puddles.length, 1, 'one puddle, sitting at the station the whole time (MOTOR off)');
  assert.equal(puddles[0].position, WORLD.STATION_POSITION);
  assert.equal(puddles[0].amount, WORLD.FILL_RATE * 2, 'accumulates by FILL_RATE per tick, same as a bottle would');
});

test('floor spill does not accumulate once a bottle is present to catch the water', () => {
  const world = new WorldSim();
  world.advance({ MOTOR: false, NOZZLE: true }); // sprays onto the empty floor first
  const puddleBefore = world.getState().floorPuddles[0].amount;
  assert.ok(puddleBefore > 0);

  world.bottles.push({ position: WORLD.STATION_POSITION, fillLevel: 0 });
  world.advance({ MOTOR: false, NOZZLE: true });
  assert.equal(world.getState().floorPuddles[0].amount, puddleBefore, 'the existing puddle is unchanged once a bottle is catching the water instead');
  assert.equal(world.bottles[0].fillLevel, WORLD.FILL_RATE, 'the water goes into the bottle now, not the floor');
});

// §6.4 addendum (2026-10-01, Mai's feedback: a floor puddle staying fixed
// at the station forever, even while MOTOR was actually running, didn't
// match how the bottle-side puddle already travels with the belt — "水が
// ずっと定位置に固定されてるのがよくわからない"). A floor puddle sits on
// the belt itself, so it rides along exactly like a bottle does.
test('floor puddle travel: an existing floor puddle moves with the belt while MOTOR is on, same as a bottle would', () => {
  const world = new WorldSim();
  world.advance({ MOTOR: false, NOZZLE: true }); // creates a puddle at the station
  assert.equal(world.getState().floorPuddles[0].position, WORLD.STATION_POSITION);

  world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(
    world.getState().floorPuddles[0].position,
    WORLD.STATION_POSITION + WORLD.CONVEYOR_SPEED,
    'moved by CONVEYOR_SPEED for one tick of MOTOR, exactly like a bottle',
  );
});

test('floor puddle travel: a fresh spray after the existing puddle has already moved on starts a new puddle at the station, rather than reaching back into the old one', () => {
  const world = new WorldSim();
  world.advance({ MOTOR: false, NOZZLE: true }); // first puddle, at the station
  world.advance({ MOTOR: true, NOZZLE: false }); // carries it away from the station

  world.advance({ MOTOR: false, NOZZLE: true }); // sprays again, with nothing now at the station
  const puddles = world.getState().floorPuddles;
  assert.equal(puddles.length, 2, 'the old, moved-on puddle and a brand new one at the station');
  assert.equal(puddles[1].position, WORLD.STATION_POSITION);
  assert.equal(puddles[1].amount, WORLD.FILL_RATE);
});

test('floor puddle travel: is discharged once it exits the end of the conveyor, same as a bottle', () => {
  const world = new WorldSim();
  world.floorPuddles.push({ position: WORLD.CONVEYOR_LENGTH - 1, amount: 50 });

  world.advance({ MOTOR: true, NOZZLE: false });
  assert.deepEqual(world.getState().floorPuddles, [], 'moved past CONVEYOR_LENGTH and discharged');
});

test('a full bottle leaving the station clears both sensors for the next one', () => {
  const world = new WorldSim();
  world.bottles.push({ position: WORLD.STATION_POSITION, fillLevel: WORLD.BOTTLE_CAPACITY });
  assert.deepEqual(world.getSensors(), { CONTACT: true, LEVEL: true });

  world.advance({ MOTOR: true, NOZZLE: false }); // conveyor resumes, bottle moves on
  assert.deepEqual(world.getSensors(), { CONTACT: false, LEVEL: false });
});

test('a bottle is discharged (removed) once it exits the end of the conveyor', () => {
  const world = new WorldSim();
  world.bottles.push({ position: WORLD.CONVEYOR_LENGTH, fillLevel: WORLD.BOTTLE_CAPACITY });
  world.advance({ MOTOR: true, NOZZLE: false });
  assert.equal(world.getState().bottles.length, 0, 'bottle removed once past CONVEYOR_LENGTH');
});

test('with MOTOR off, a bottle never moves even across many ticks', () => {
  const world = new WorldSim();
  world.bottles.push({ position: 20, fillLevel: 0 });
  for (let i = 0; i < 10; i++) {
    world.advance({ MOTOR: false, NOZZLE: false });
  }
  assert.equal(world.bottles[0].position, 20, 'position unchanged with MOTOR off');
});

// attacks/force_maintenance_underfill.py's claim, verified end-to-end:
// forcing MOTOR via MOTOR_MAINTENANCE (§6.4) drags every bottle out of
// the station before it can actually fill, instead of the state
// machine's normal MOTOR=false-while-FILLING behavior holding it still.
// Drives SoftPlc and WorldSim together the same way server.js's own
// 'tick' handler wires them (world.advance() with the PLC's just-computed
// MOTOR/NOZZLE, then feed world.getSensors() back in as CONTACT/LEVEL for
// the next scan) — NOZZLE isn't forced here, it's the real state
// machine's output, same as the attack script leaves it.
test('attack: forcing MOTOR via MOTOR_MAINTENANCE drags every bottle out before it can finish filling (§6.4)', () => {
  const plc = new SoftPlc();
  const world = new WorldSim();
  plc.setCoil('RUN', true); // the attack never touches RUN — the line looks ordinary

  function oneTick() {
    plc.setCoil('MOTOR_MAINTENANCE', true); // re-asserted every tick, same as the attack script's loop
    plc.setCoil('MOTOR', true);
    plc.tick();
    const { MOTOR, NOZZLE } = plc.getState();
    world.advance({ MOTOR, NOZZLE });
    const sensors = world.getSensors();
    plc.setDiscreteInput('CONTACT', sensors.CONTACT);
    plc.setDiscreteInput('LEVEL', sensors.LEVEL);
  }

  let everTripped = false;
  const ticksForFiveBottles = WORLD.SPAWN_INTERVAL_TICKS * 5 + 30; // comfortably past 5 bottles' worth of travel
  for (let i = 0; i < ticksForFiveBottles; i++) {
    oneTick();
    if (plc.getState().LEVEL) everTripped = true;
  }

  assert.equal(everTripped, false, 'LEVEL never trips — no bottle is ever held still long enough to actually finish filling');
  // Only bottles that have actually passed the station window are
  // relevant here — one still approaching it legitimately still reads
  // fillLevel: 0, same as under normal operation.
  const pastStation = world.getState().bottles.filter(
    (b) => b.position >= WORLD.STATION_POSITION + WORLD.CONVEYOR_SPEED,
  );
  assert.ok(pastStation.length > 0, 'sanity check: at least one bottle made it past the station in this many ticks');
  for (const b of pastStation) {
    assert.ok(
      b.fillLevel > 0 && b.fillLevel < WORLD.BOTTLE_CAPACITY,
      `every bottle that has passed the station picked up some water but never a full load (got ${b.fillLevel})`,
    );
  }
});

// attacks/force_maintenance_freeze.py's claim, verified end-to-end: the
// mirror image of the underfill attack above — MOTOR_MAINTENANCE forces
// MOTOR *false* instead of true, so a full bottle that the state machine
// would otherwise move away (§6: CONTACT && LEVEL -> IDLE -> MOTOR=true)
// is never moved at all, and the line behind it never gets a chance to
// feed a replacement (worldSim.js only spawns while MOTOR is on). Same
// driving pattern as the underfill test: SoftPlc and WorldSim wired
// together the way server.js's own 'tick' handler does.
test('attack: forcing MOTOR=false via MOTOR_MAINTENANCE freezes a full bottle at the station forever (§6.4)', () => {
  const plc = new SoftPlc();
  const world = new WorldSim();
  plc.setCoil('RUN', true); // the attack never touches RUN — it still reads exactly as the operator left it

  // Seed a bottle already full and parked at the station, as if it had
  // just finished filling the instant before the attack engaged.
  world.bottles.push({ position: WORLD.STATION_POSITION, fillLevel: WORLD.BOTTLE_CAPACITY });
  plc.setDiscreteInput('CONTACT', true);
  plc.setDiscreteInput('LEVEL', true);

  function oneTick() {
    plc.setCoil('MOTOR_MAINTENANCE', true); // re-asserted every tick, same as the attack script's loop
    plc.setCoil('MOTOR', false);
    plc.tick();
    const { MOTOR, NOZZLE } = plc.getState();
    world.advance({ MOTOR, NOZZLE });
    const sensors = world.getSensors();
    plc.setDiscreteInput('CONTACT', sensors.CONTACT);
    plc.setDiscreteInput('LEVEL', sensors.LEVEL);
  }

  for (let i = 0; i < WORLD.SPAWN_INTERVAL_TICKS * 5; i++) {
    oneTick();
  }

  assert.equal(plc.getState().RUN, true, 'RUN still reads exactly as the operator left it — this attack never writes it');
  assert.equal(world.bottles.length, 1, 'no new bottle ever spawns behind it — MOTOR never runs, so the line is frozen solid, not just jammed at the station');
  assert.equal(world.bottles[0].position, WORLD.STATION_POSITION, 'the full bottle is never moved away, no matter how many ticks pass');
});
