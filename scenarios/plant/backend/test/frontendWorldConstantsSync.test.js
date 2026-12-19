'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { WORLD, SCAN_INTERVAL_MS } = require('../src/registers');

// WorldView.jsx keeps its own copy of a few WORLD constants for rendering
// scale (registers.js's module doc explains why: simulation units vs. px
// are separate concerns, and the frontend shouldn't import backend code).
// That split is deliberate, but it means nothing catches a drift if one
// side changes and the other doesn't (it happened once already when
// CONVEYOR_LENGTH moved 100->80, ARCHITECTURE.md/CLAUDE.md 2026-09-14 log
// — caught by hand that time). This test is the automated version of that
// manual check.
const WORLD_VIEW_PATH = path.join(
  __dirname,
  '..',
  '..',
  'frontend',
  'src',
  'components',
  'WorldView.jsx',
);

function extractConst(source, name) {
  const match = source.match(new RegExp(`const ${name} = (\\d+);`));
  assert.ok(match, `WorldView.jsx no longer declares "const ${name} = <number>;" — update this test's regex if it was intentionally refactored`);
  return Number(match[1]);
}

test('WorldView.jsx\'s hand-copied WORLD constants stay in sync with registers.js', () => {
  const source = fs.readFileSync(WORLD_VIEW_PATH, 'utf8');
  assert.equal(extractConst(source, 'CONVEYOR_LENGTH'), WORLD.CONVEYOR_LENGTH);
  assert.equal(extractConst(source, 'STATION_POSITION'), WORLD.STATION_POSITION);
  assert.equal(extractConst(source, 'BOTTLE_CAPACITY'), WORLD.BOTTLE_CAPACITY);
  assert.equal(extractConst(source, 'FILL_RATE'), WORLD.FILL_RATE);
  assert.equal(extractConst(source, 'CONVEYOR_SPEED'), WORLD.CONVEYOR_SPEED);
  assert.equal(extractConst(source, 'SCAN_INTERVAL_MS'), SCAN_INTERVAL_MS);
});
