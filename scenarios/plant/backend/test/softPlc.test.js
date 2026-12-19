'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { SoftPlc, computeOutputs } = require('../src/softPlc');

// Table-driven check against the 3-state table in ARCHITECTURE.md §6.
test('computeOutputs matches the ARCHITECTURE.md §6 state table', () => {
  const cases = [
    // [RUN, CONTACT, LEVEL] -> [MOTOR, NOZZLE, state]
    [{ RUN: false, CONTACT: false, LEVEL: false }, { MOTOR: false, NOZZLE: false, state: 'STOPPED' }],
    [{ RUN: false, CONTACT: true, LEVEL: false }, { MOTOR: false, NOZZLE: false, state: 'STOPPED' }],
    [{ RUN: true, CONTACT: false, LEVEL: false }, { MOTOR: true, NOZZLE: false, state: 'IDLE' }],
    [{ RUN: true, CONTACT: true, LEVEL: true }, { MOTOR: true, NOZZLE: false, state: 'IDLE' }],
    [{ RUN: true, CONTACT: true, LEVEL: false }, { MOTOR: false, NOZZLE: true, state: 'FILLING' }],
  ];
  for (const [inputs, expected] of cases) {
    assert.deepEqual(computeOutputs(inputs), expected, JSON.stringify(inputs));
  }
});

test('SoftPlc starts in the STOPPED startup state (§6.1), maintenance modes off (§6.4)', () => {
  const plc = new SoftPlc();
  assert.deepEqual(plc.getState(), {
    RUN: false,
    MOTOR: false,
    NOZZLE: false,
    MOTOR_MAINTENANCE: false,
    NOZZLE_MAINTENANCE: false,
    LEVEL: false,
    CONTACT: false,
  });
});

test('IDLE -> FILLING -> IDLE follows a bottle arriving and filling up', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.tick();
  assert.equal(plc.getState().MOTOR, true, 'IDLE: motor on, waiting for a bottle');
  assert.equal(plc.getState().NOZZLE, false);

  plc.setDiscreteInput('CONTACT', true); // bottle arrives, not yet full
  plc.tick();
  assert.equal(plc.getState().MOTOR, false, 'FILLING: motor off');
  assert.equal(plc.getState().NOZZLE, true, 'FILLING: nozzle on');

  plc.setDiscreteInput('LEVEL', true); // bottle becomes full
  plc.tick();
  assert.equal(plc.getState().MOTOR, true, 'back to IDLE: motor on (discharging)');
  assert.equal(plc.getState().NOZZLE, false, 'back to IDLE: nozzle off');
});

test('RUN=0 overrides everything back to STOPPED regardless of sensors', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.setDiscreteInput('CONTACT', true);
  plc.tick();
  assert.equal(plc.getState().NOZZLE, true);

  plc.setCoil('RUN', false);
  plc.tick();
  assert.deepEqual(
    { MOTOR: plc.getState().MOTOR, NOZZLE: plc.getState().NOZZLE },
    { MOTOR: false, NOZZLE: false },
  );
});

// This is the key ARCHITECTURE.md §6.1 write-semantics behavior: a forced
// write to a *computed* coil (MOTOR/NOZZLE) — exactly what an external
// Modbus client forcing an output would do — only survives until the next
// scan tick, because tick() unconditionally re-asserts the state
// machine's own computed value. RUN, by contrast, is a genuine input and
// is never overwritten by tick() itself.
test('a forced write to a computed coil (MOTOR/NOZZLE) reverts on the next tick (§6.1)', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.tick(); // -> IDLE: MOTOR=true, NOZZLE=false
  assert.equal(plc.getState().MOTOR, true);

  // Simulate an attacker/external Modbus client forcing MOTOR off directly.
  plc.setCoil('MOTOR', false);
  assert.equal(plc.getState().MOTOR, false, 'the forced write does land immediately');

  // Next scan tick re-asserts the state machine's own computed value.
  plc.tick();
  assert.equal(plc.getState().MOTOR, true, 'forced value reverted on the next scan');
});

test('a write to RUN (a genuine input, not computed) persists across ticks', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.tick();
  plc.tick();
  plc.tick();
  assert.equal(plc.getState().RUN, true, 'RUN is never overwritten by tick()');
});

// setCoil/setDiscreteInput are the one place that's supposed to enforce
// the Coil/Discrete-Input distinction (CLAUDE.md constraint #2) — they
// used to validate `name` against the flat `this.registers` object
// (which has both kinds of names), so e.g. setCoil('LEVEL', ...) landed
// silently instead of throwing. Validated against COILS/DISCRETE_INPUTS
// specifically now.
test('setCoil rejects a Discrete Input name instead of silently writing it', () => {
  const plc = new SoftPlc();
  assert.throws(() => plc.setCoil('LEVEL', true), /Unknown coil: LEVEL/);
  assert.throws(() => plc.setCoil('CONTACT', true), /Unknown coil: CONTACT/);
});

test('setDiscreteInput rejects a Coil name instead of silently writing it', () => {
  const plc = new SoftPlc();
  assert.throws(() => plc.setDiscreteInput('RUN', true), /Unknown discrete input: RUN/);
  assert.throws(() => plc.setDiscreteInput('MOTOR', true), /Unknown discrete input: MOTOR/);
  assert.throws(() => plc.setDiscreteInput('NOZZLE', true), /Unknown discrete input: NOZZLE/);
});

// ARCHITECTURE.md §6.2: a burst of RUN writes within one scan-history
// window should trip tamperWarning (deny_stop.py's flood, tens of writes
// between ticks); a single legitimate operator click per tick should not.
test('tamperWarning trips on a burst of RUN writes within one tick, not on normal single writes', () => {
  const plc = new SoftPlc();
  assert.equal(plc.tamperWarning, false, 'starts clear');

  plc.setCoil('RUN', true);
  plc.tick();
  assert.equal(plc.tamperWarning, false, 'a single write per tick looks like a human operator');

  for (let i = 0; i < 20; i += 1) {
    plc.setCoil('RUN', i % 2 === 0);
  }
  plc.tick();
  assert.equal(plc.tamperWarning, true, '20 writes in one tick looks automated');
});

test('tamperWarning clears again once the RUN-write burst falls out of the window', () => {
  const plc = new SoftPlc();
  for (let i = 0; i < 20; i += 1) {
    plc.setCoil('RUN', i % 2 === 0);
  }
  plc.tick();
  assert.equal(plc.tamperWarning, true);

  for (let i = 0; i < 10; i += 1) {
    plc.tick(); // no further RUN writes — the burst tick ages out of the window
  }
  assert.equal(plc.tamperWarning, false, 'warning decays once the flood stops');
});

test("tamperWarning is not part of getState()'s register snapshot", () => {
  const plc = new SoftPlc();
  assert.deepEqual(Object.keys(plc.getState()).sort(), [
    'CONTACT',
    'LEVEL',
    'MOTOR',
    'MOTOR_MAINTENANCE',
    'NOZZLE',
    'NOZZLE_MAINTENANCE',
    'RUN',
  ]);
});

// ARCHITECTURE.md §6.4: this is the maintenance-mode counterpart to the
// "reverts on the next tick" test above — same forced write, but with the
// variable's maintenance Coil set first, so this time it's expected to
// stick instead of reverting.
test('a forced write to MOTOR/NOZZLE sticks across ticks while its maintenance Coil is set (§6.4)', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.tick(); // -> IDLE: MOTOR=true, NOZZLE=false

  plc.setCoil('NOZZLE_MAINTENANCE', true);
  plc.setCoil('NOZZLE', true); // force NOZZLE on while the state machine wants it off (IDLE)
  plc.tick();
  plc.tick();
  plc.tick();
  assert.equal(plc.getState().NOZZLE, true, 'forced NOZZLE value survives repeated ticks under maintenance mode');
  assert.equal(plc.getState().MOTOR, true, 'MOTOR is unaffected — only NOZZLE is in maintenance mode');
});

test('turning maintenance mode back off resumes the normal re-assert on the very next tick (§6.4)', () => {
  const plc = new SoftPlc();
  plc.setCoil('RUN', true);
  plc.tick(); // -> IDLE: MOTOR=true, NOZZLE=false

  plc.setCoil('NOZZLE_MAINTENANCE', true);
  plc.setCoil('NOZZLE', true);
  plc.tick();
  assert.equal(plc.getState().NOZZLE, true, 'forced value holds while maintenance mode is on');

  plc.setCoil('NOZZLE_MAINTENANCE', false);
  plc.tick();
  assert.equal(plc.getState().NOZZLE, false, 'state machine\'s own IDLE value (NOZZLE=false) reasserted immediately');
});
