'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { WorldSim } = require('../src/worldSim');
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

  const ticksToFill = WORLD.BOTTLE_CAPACITY / WORLD.FILL_RATE;
  for (let i = 0; i < ticksToFill - 1; i++) {
    world.advance({ MOTOR: false, NOZZLE: true });
    assert.equal(world.getSensors().LEVEL, false, `not full yet (tick ${i})`);
  }
  world.advance({ MOTOR: false, NOZZLE: true });
  assert.equal(world.getSensors().LEVEL, true, 'bottle is now full');
  assert.equal(world.bottles[0].fillLevel, WORLD.BOTTLE_CAPACITY, 'fillLevel clamps at capacity, does not overshoot');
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
