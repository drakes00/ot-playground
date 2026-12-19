import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorldView } from './WorldView';

describe('WorldView', () => {
  it('renders the scene with no bottles when state is null (pre-connection)', () => {
    const { container } = render(<WorldView state={null} />);
    expect(container.querySelector('.conveyor')).not.toHaveClass('conveyor--running');
    expect(container.querySelectorAll('.bottle')).toHaveLength(0);
  });

  it('renders one <g> per bottle, positioned by its `position` field', () => {
    const state = {
      RUN: true,
      MOTOR: true,
      NOZZLE: false,
      LEVEL: false,
      CONTACT: false,
      bottles: [
        { position: 0, fillLevel: 0 },
        { position: 50, fillLevel: 60 },
      ],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelectorAll('.bottle')).toHaveLength(2);
  });

  it('marks the conveyor as running only when MOTOR is true', () => {
    const base = { RUN: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    const { container: off } = render(<WorldView state={{ ...base, MOTOR: false }} />);
    expect(off.querySelector('.conveyor')).not.toHaveClass('conveyor--running');

    const { container: on } = render(<WorldView state={{ ...base, MOTOR: true }} />);
    expect(on.querySelector('.conveyor')).toHaveClass('conveyor--running');
  });

  it('lights the CONTACT/LEVEL lamps and opens the nozzle from state, independently', () => {
    const state = {
      RUN: true,
      MOTOR: false,
      NOZZLE: true,
      LEVEL: false,
      CONTACT: true,
      bottles: [],
    };
    const { container } = render(<WorldView state={state} />);

    const lamps = container.querySelectorAll('.lamp');
    expect(lamps[0]).toHaveClass('lamp--on'); // CONTACT
    expect(lamps[1]).not.toHaveClass('lamp--on'); // LEVEL
    expect(container.querySelector('.nozzle')).toHaveClass('nozzle--open');
    expect(container.querySelector('.nozzle-stream')).toBeInTheDocument();
  });

  it('does not crash when bottles is not an array (malformed state_update)', () => {
    const state = { RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: {} };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelectorAll('.bottle')).toHaveLength(0);
  });

  it('keeps the fill bar within the bottle outline even when fillLevel is past BOTTLE_CAPACITY', () => {
    // The bar's height still can't exceed the bottle's (invalid SVG
    // height) — overflow is instead surfaced via the water-drop visual
    // below, not by drawing a taller bar.
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 250 }],
    };
    const { container } = render(<WorldView state={state} />);
    const [bottle, fill] = container.querySelectorAll('.bottle, .bottle-fill');
    expect(Number(fill.getAttribute('height'))).toBeLessThanOrEqual(Number(bottle.getAttribute('height')));
  });

  it('shows a falling drip and lane drops once fillLevel is well past BOTTLE_CAPACITY (§6.4)', () => {
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 200 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip')).toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('keeps an overflowing bottle\'s own puddle stable across small fillLevel increments, not reshuffling every single tick', () => {
    // Found from a screen recording, 2026-10-01: the floor-spill puddle
    // got a stable-position cache earlier in the same investigation, but
    // an overflowing bottle's *own* puddle still called laneDrops()
    // directly, uncached, every render — and laneDrops() redistributes
    // every point across the current fillCount each call (the "boxed in,
    // even fill" branch's `t = i / (fillCount - 1)` shifts for every
    // point whenever fillCount changes), so the puddle visibly reshuffled
    // on every single tick while fillLevel kept climbing, which is
    // constantly, for as long as an attack runs.
    const stateFor = (fillLevel) => ({
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel }],
    });
    const { container, rerender } = render(<WorldView state={stateFor(200)} />);
    const original = Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'));
    expect(original.length).toBeGreaterThan(0);

    // A small increment (one real scan tick's worth of FILL_RATE) must
    // not reshuffle the layout.
    rerender(<WorldView state={stateFor(215)} />);
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);
  });

  it('stops the falling drip once NOZZLE actually closes, but keeps the puddle already on the lane (found live, 2026-09-30)', () => {
    // fillLevel never resets once a bottle has overflowed, so gating the
    // falling drip on `overflowing` alone kept it animating forever even
    // after NOZZLE_MAINTENANCE was cleared and NOZZLE genuinely closed —
    // the drip must track NOZZLE itself, not just the accumulated amount.
    const state = {
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 200 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('does not show the overflow visual at or below BOTTLE_CAPACITY', () => {
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 100 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBe(0);
  });

  it('keeps showing a puddle under a bottle that has since moved away from the station, since the puddle travels with it (Mai, 2026-10-01)', () => {
    // fillLevel travels WITH the bottle once it leaves the station —
    // worldSim.js never resets it — so a bottle that overflowed once and
    // has since moved on down the conveyor still reads as "overflowing"
    // wherever it currently sits. Per Mai's direction (2026-10-01,
    // "普通に現実的に考えて水もレーンと一緒に移動するべきでしょ"), the
    // puddle it spilled is physically sitting on the belt and should
    // travel along with it — this reverses an earlier version that
    // stopped showing the puddle entirely once the bottle left the
    // station window.
    const state = {
      RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position: 66, fillLevel: 285 }], // well past the station (50)
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('does not show the actively-falling drip for a bottle that has moved away from the station, even with NOZZLE on — the drip stays pinned to the nozzle\'s fixed position', () => {
    // The falling-drip is the nozzle actively dripping right now, not the
    // puddle already spilled — the nozzle is a fixed fixture, so it can
    // only be dripping onto whatever bottle currently sits under it (Mai,
    // 2026-10-01: "ノズルから今現在溢れてる水はその場にあり続ける"). With
    // no bottle at the station, NOZZLE being on legitimately sprays the
    // floor instead (§6.4 addendum) — `.falling-drip--short` is that
    // separate, nozzle-pinned floor drip and is expected here; only the
    // bottle-mouth `.falling-drip` (without the `--short` modifier) must
    // be absent.
    const state = {
      RUN: true, MOTOR: true, NOZZLE: true, LEVEL: false, CONTACT: false,
      bottles: [{ position: 66, fillLevel: 285 }], // well past the station (50)
    };
    const { container } = render(<WorldView state={state} />);
    const bottleDrip = Array.from(container.querySelectorAll('.falling-drip'))
      .find((el) => !el.classList.contains('falling-drip--short'));
    expect(bottleDrip).toBeUndefined();
  });

  it('does not treat a normal one-tick overshoot as overflowing (a bottle that just became full can briefly exceed capacity by up to one FILL_RATE before NOZZLE turns off, §3.2.1)', () => {
    // 90 -> 105 is exactly this project's real one-tick overshoot
    // (BOTTLE_CAPACITY=100, FILL_RATE=15) — this is normal control-loop
    // behavior, not an attack, and must not show the overflow visual.
    const state = {
      RUN: true, MOTOR: true, NOZZLE: false, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 105 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBe(0);
  });

  it('shows more, further-spread water drops the longer fillLevel climbs past capacity (while still unsaturated)', () => {
    const stateFor = (fillLevel) => ({
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel }],
    });
    const { container: small } = render(<WorldView state={stateFor(150)} />);
    const { container: big } = render(<WorldView state={stateFor(400)} />);
    const smallDrops = small.querySelectorAll('.water-drop');
    const bigDrops = big.querySelectorAll('.water-drop');
    expect(bigDrops.length).toBeGreaterThan(smallDrops.length);

    const maxReach = (drops, center) =>
      Math.max(...Array.from(drops).map((d) => Math.abs(Number(d.getAttribute('cx')) - center)));
    const centerX = Number(small.querySelector('.bottle').getAttribute('x')) + 11; // BOTTLE_WIDTH / 2
    expect(maxReach(bigDrops, centerX)).toBeGreaterThan(maxReach(smallDrops, centerX));

    // Mai's explicit direction, 2026-09-30: represent water as (small)
    // circles, never as one large circle. Below saturation (see the next
    // test for the saturated case), every drop stays exactly LANE_DROP_R.
    for (const drop of [...smallDrops, ...bigDrops]) {
      expect(Number(drop.getAttribute('r'))).toBe(2.2);
    }
  });

  it('never packs drops densely enough to visually merge into one solid shape, however saturated the gap gets', () => {
    // Found live, 2026-09-30 (screenshot-verified): a large enough amount
    // in a bounded gap packed hundreds of overlapping small circles into
    // it — each individually small, but overlapping enough that the
    // *whole cluster* read as one solid filled shape, the exact "one
    // large circle" look explicitly rejected from the start. What looked
    // like stale/cached old code was actually this version, just
    // saturated. A minimum center-to-center spacing is now enforced
    // within each row; once a row is packed that densely, further
    // overflow spills into additional rows (2026-10-01, replacing an
    // earlier version that grew each drop's radius instead — see the
    // next test) rather than adding more overlapping drops to the same
    // row.
    const CONVEYOR_X = 20;
    const PX_PER_UNIT = 480 / 80;
    const LANE_DROP_R = 2.2;
    const neighborPosition = 56; // close enough to force a narrow, saturating gap
    const minX = CONVEYOR_X + 44 * PX_PER_UNIT + 11 + 2.2;
    const maxX = CONVEYOR_X + neighborPosition * PX_PER_UNIT - 11 - 2.2;
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [
        { position: 50, fillLevel: 50000 }, // an extreme, long-running-attack amount
        { position: 44, fillLevel: 0 },
        { position: neighborPosition, fillLevel: 0 },
      ],
    };
    const { container } = render(<WorldView state={state} />);
    const drops = Array.from(container.querySelectorAll('.water-drop'))
      .map((d) => ({ cx: Number(d.getAttribute('cx')), cy: Number(d.getAttribute('cy')), r: Number(d.getAttribute('r')) }))
      .filter((d) => d.cx >= minX - 0.5 && d.cx <= maxX + 0.5);
    expect(drops.length).toBeGreaterThan(1);
    // Group into rows by cy (each row is a distinct, widely-separated dy
    // band — see the next test) and check spacing WITHIN each row only;
    // two drops in different rows are already far apart vertically, so
    // their horizontal distance alone says nothing about visual overlap.
    const rows = new Map();
    for (const d of drops) {
      const key = Math.round(d.cy * 10); // small float tolerance
      if (!rows.has(key)) rows.set(key, []);
      rows.get(key).push(d);
    }
    expect(rows.size).toBeGreaterThan(1); // confirms overflow actually spilled into more than one row
    for (const rowDrops of rows.values()) {
      rowDrops.sort((a, b) => a.cx - b.cx);
      for (let i = 1; i < rowDrops.length; i++) {
        expect(rowDrops[i].cx - rowDrops[i - 1].cx).toBeGreaterThanOrEqual(LANE_DROP_R * 3 - 0.5);
      }
    }
    // Every drop stays the same small, fixed radius — growth is carried
    // entirely by row count now, never by the drops themselves swelling.
    for (const d of drops) {
      expect(d.r).toBe(LANE_DROP_R);
    }
  });

  it('keeps adding more rows of water drops without ever plateauing, no matter how saturated the gap already is', () => {
    // Mai's feedback, 2026-10-01: an earlier version signaled "still
    // accumulating" once a gap was packed densely by growing each drop's
    // radius, asymptotically approaching a fixed cap — "ある程度の量に
    // なると増えなくなる" (once it reaches a certain amount, it stops
    // increasing). An asymptotic approach to any fixed cap eventually
    // becomes imperceptible no matter how it's tuned; replaced with
    // literally more rows, a hard linear addition with no such cap.
    const stateFor = (fillLevel) => ({
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [
        { position: 50, fillLevel },
        { position: 56, fillLevel: 0 }, // close enough to force a narrow, saturating gap
      ],
    });
    const rowCountFor = (fillLevel) => {
      const { container } = render(<WorldView state={stateFor(fillLevel)} />);
      const cys = new Set(
        Array.from(container.querySelectorAll('.water-drop')).map((d) => Math.round(Number(d.getAttribute('cy')) * 10)),
      );
      return cys.size;
    };
    const rowsAtModerateOverflow = rowCountFor(2000);
    const rowsAtExtremeOverflow = rowCountFor(50000);
    expect(rowsAtExtremeOverflow).toBeGreaterThan(rowsAtModerateOverflow);
  });

  it('never renders an unbounded number of drops, no matter how long an attack has run', () => {
    // An attack script left running for a while can genuinely push
    // fillLevel into the tens of thousands (found live, 2026-09-30) —
    // this caps the drop *count* for rendering cost, not any drop's size.
    // (The cap itself was raised from an earlier 40 after Mai found it
    // was actually being hit and plateauing during normal use.)
    const state = {
      RUN: false, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 16965 }],
    };
    const { container } = render(<WorldView state={state} />);
    const drops = container.querySelectorAll('.water-drop');
    expect(drops.length).toBeGreaterThan(0);
    expect(drops.length).toBeLessThanOrEqual(400);
  });

  it('keeps a single overflowing bottle\'s puddle spread near its own position even at an extreme amount, with no neighboring bottles (regression, 2026-10-05)', () => {
    // Found live (screenshot-verified by Mai, belt stopped, one bottle
    // actually overflowing): with no real neighboring bottle on either
    // side, laneBounds() defaults minX/maxX to the conveyor's own far
    // edges, so a big enough amount used to spread this ONE puddle evenly
    // across the ENTIRE conveyor — including right next to totally
    // unrelated bottles several spawn-intervals away. Every drop should
    // stay within LOCAL_SPREAD_HALF_WIDTH (90px) of the overflowing
    // bottle's own center, no matter how large the amount gets.
    const state = {
      RUN: false, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 16965 }],
    };
    const { container } = render(<WorldView state={state} />);
    const cxs = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    expect(cxs.length).toBeGreaterThan(0);
    const CONVEYOR_X = 20;
    const PX_PER_UNIT = 480 / 80;
    const bottleCenterX = CONVEYOR_X + 50 * PX_PER_UNIT;
    for (const cx of cxs) {
      expect(Math.abs(cx - bottleCenterX)).toBeLessThanOrEqual(90);
    }
  });

  it('fills the whole gap evenly when boxed in by bottles on both sides, not just the two edges', () => {
    // Clamping outward-spreading drops to the boundary, and piling extras
    // up in place, put nearly all of them at just the two edges — reading
    // as water stuck to each bottle's side rather than a puddle filling
    // the space between them (Mai's feedback, 2026-09-30,
    // screenshot-verified — "properly accumulate", not just at the
    // edges). With bottles closely boxing both sides, drops should now be
    // distributed across the whole available gap, including its middle.
    const CONVEYOR_X = 20;
    const PX_PER_UNIT = 480 / 80;
    const leftNeighbor = 44; // close on both sides of the overflowing bottle...
    const rightNeighbor = 56; // ...so the gap is narrow relative to the spread
    const minX = CONVEYOR_X + leftNeighbor * PX_PER_UNIT + 11 + 2.2;
    const maxX = CONVEYOR_X + rightNeighbor * PX_PER_UNIT - 11 - 2.2;
    const midX = (minX + maxX) / 2;
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [
        { position: 50, fillLevel: 2000 }, // enough overflow to fill the gap many times over
        { position: leftNeighbor, fillLevel: 0 },
        { position: rightNeighbor, fillLevel: 0 },
      ],
    };
    const { container } = render(<WorldView state={state} />);
    const cxs = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    // Drop count here is capped by MIN_DROP_SPACING, not by amount — more
    // than 2 (both edges) confirms it's genuinely filling the gap, not
    // just marking its two ends.
    expect(cxs.length).toBeGreaterThan(2);
    // At least some drops land near the middle of the gap, not only at
    // its two edges (minX/maxX).
    expect(cxs.some((cx) => Math.abs(cx - midX) < 5)).toBe(true);
    // Every drop still stays within the actual available space.
    for (const cx of cxs) {
      expect(cx).toBeGreaterThanOrEqual(minX - 0.01);
      expect(cx).toBeLessThanOrEqual(maxX + 0.01);
    }
  });

  it('keeps drops shallow and ground-level, never climbing anywhere near the bottle\'s own height', () => {
    // A previous version stacked blocked drops vertically, up to nearly
    // BOTTLE_HEIGHT (46) — a dense band of water floating almost as high
    // as the bottle itself, reading as water stuck to its *side* rather
    // than pooled on the lane next to it (found live, 2026-09-30,
    // screenshot-verified real bug). No drop should rise far above the
    // lane regardless of how boxed in or extreme the overflow amount is.
    const CONVEYOR_Y = 160;
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [
        { position: 50, fillLevel: 50000 }, // an extreme, long-running-attack amount
        { position: 65, fillLevel: 0 },
      ],
    };
    const { container } = render(<WorldView state={state} />);
    const drops = Array.from(container.querySelectorAll('.water-drop'));
    expect(drops.length).toBeGreaterThan(8);
    for (const d of drops) {
      const riseAboveLane = CONVEYOR_Y - Number(d.getAttribute('cy'));
      expect(riseAboveLane).toBeLessThan(15); // nowhere close to BOTTLE_HEIGHT (46)
    }
  });

  it('pools spreading water against a neighboring bottle instead of passing through it', () => {
    // Mai's direction, 2026-09-30: water reaching another bottle should
    // visibly accumulate there rather than spread straight past it.
    const CONVEYOR_X = 20;
    const PX_PER_UNIT = 480 / 80; // CONVEYOR_WIDTH / CONVEYOR_LENGTH
    const BOTTLE_HALF_WIDTH = 11;
    const LANE_DROP_R = 2.2;
    const neighborPosition = 65;
    const neighborLeftEdge = CONVEYOR_X + neighborPosition * PX_PER_UNIT - BOTTLE_HALF_WIDTH;
    const maxAllowedCx = neighborLeftEdge - LANE_DROP_R;

    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: true, CONTACT: true,
      bottles: [
        { position: 50, fillLevel: 700 }, // overflowing; spreads toward the neighbor
        { position: neighborPosition, fillLevel: 0 }, // blocks the spread on that side
      ],
    };
    const { container } = render(<WorldView state={state} />);
    const cxs = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));

    // Nothing spreads past the neighbor's near edge...
    for (const cx of cxs) {
      expect(cx).toBeLessThanOrEqual(maxAllowedCx + 0.01);
    }
    // ...but with this much overflow, the spread would have gone well past
    // it if nothing were blocking — confirm it actually got clamped there
    // (pooling), not just that it happened not to reach that far.
    expect(Math.max(...cxs)).toBeCloseTo(maxAllowedCx, 1);
  });

  it('sprays a falling drip and lane drops from the nozzle (independent of any bottle) when NOZZLE is forced on with no bottle present (§6.4 addendum)', () => {
    const state = {
      RUN: false, MOTOR: false, NOZZLE: true, LEVEL: false, CONTACT: false,
      bottles: [],
      floorPuddles: [{ position: 50, amount: 80 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip--short')).toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('stops the nozzle drip once NOZZLE closes, but keeps the puddle already sprayed on the floor', () => {
    // Same fix as the bottle case: a floor puddle's amount never resets
    // on its own, so the falling drip must track NOZZLE itself, not the
    // accumulated amount.
    const state = {
      RUN: false, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [],
      floorPuddles: [{ position: 50, amount: 80 }],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip--short')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('stops the nozzle-to-floor drip once a bottle arrives at the station to catch it, even with a historical floor puddle', () => {
    // A floor puddle's amount never resets once a bottle later arrives
    // (worldSim.js just stops adding to it — see the bottle-vs-floor
    // branch in advance()), so a historical puddle stays there forever.
    // The drip must additionally check whether a bottle is at the
    // station right now, not just NOZZLE + a puddle existing — otherwise
    // it kept rendering a stream past the bottle onto the floor while
    // that same bottle's own fill level was visibly rising from the same
    // nozzle (found live, 2026-10-01, a genuine bug).
    const state = {
      RUN: true, MOTOR: false, NOZZLE: true, LEVEL: false, CONTACT: true,
      bottles: [{ position: 50, fillLevel: 10 }], // at the station, actively being filled
      floorPuddles: [{ position: 50, amount: 80 }], // accumulated earlier, before this bottle arrived
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip--short')).not.toBeInTheDocument();
    // The historical puddle on the floor itself should still be there —
    // a bottle passing over it doesn't erase water already spilled.
    expect(container.querySelectorAll('.water-drop').length).toBeGreaterThan(0);
  });

  it('keeps a floor puddle\'s layout stable across re-renders when its amount is unchanged, even as nearby bottles move', () => {
    // laneDrops() is a pure function of (amount, bounds), and bounds come
    // from whichever bottles currently happen to be nearby — recomputing
    // it fresh every render reshuffled the *entire* layout every time a
    // passing bottle merely moved, even with a perfectly static amount
    // (e.g. after an attack has been stopped and nothing is accumulating
    // anymore). Found live, 2026-10-01 — "the water keeps moving and
    // coming back" persisted even with NOZZLE off. MOTOR is off here
    // specifically so the puddle's own position (not just its amount)
    // also stays constant — this test is about bounds-driven reshuffling
    // only, not travel.
    const stateWith = (neighborPosition) => ({
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position: neighborPosition, fillLevel: 0 }],
      floorPuddles: [{ position: 50, amount: 500 }], // unchanged across all renders below
    });
    const { container, rerender } = render(<WorldView state={stateWith(60)} />);
    const original = Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'));
    expect(original.length).toBeGreaterThan(0);

    // Widening (neighbor moves further away) must not reshuffle anything.
    rerender(<WorldView state={stateWith(65)} />);
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);

    // Narrowing (neighbor moves *closer*) was the actual bug: a first
    // version of this fix only protected the widening direction, since it
    // re-triggered a recompute whenever cached drops would no longer fit
    // the current bounds — which a closer bottle genuinely does trigger.
    // In ordinary operation (MOTOR cycling bottles past the station
    // continuously, on its own, independent of any attack) that meant
    // near/far bottle traffic kept alternately narrowing and widening the
    // bounds forever, and every narrowing pass recomputed the whole
    // layout again — so positions never actually settled. Bounds must
    // never trigger a recompute in either direction now.
    rerender(<WorldView state={stateWith(52)} />);
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);

    // And cycling back and forth between near and far repeatedly — the
    // exact pattern ordinary bottle traffic produces — must never change
    // anything either, however many times it repeats.
    for (let cycle = 0; cycle < 5; cycle++) {
      rerender(<WorldView state={stateWith(52)} />);
      rerender(<WorldView state={stateWith(65)} />);
    }
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);
  });

  it('translates a floor puddle smoothly as its own position moves (floorPuddles ride the belt under MOTOR), instead of recomputing the whole shape', () => {
    // Mirrors the bottle-puddle translation test below, but for a floor
    // puddle moved purely by its own `position` field advancing (as
    // worldSim.js's advance() now does under MOTOR — 2026-10-01, Mai's
    // feedback that the floor puddle staying fixed at the station forever
    // didn't match how the bottle-side puddle already travels: "水がずっ
    // と定位置に固定されてるのがよくわからない").
    const stateFor = (position) => ({
      RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [],
      floorPuddles: [{ position, amount: 200 }],
    });
    const { container, rerender } = render(<WorldView state={stateFor(50)} />);
    const before = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    expect(before.length).toBeGreaterThan(0);

    rerender(<WorldView state={stateFor(56)} />);
    const after = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    expect(after).toHaveLength(before.length);
    const deltas = after.map((cx, idx) => cx - before[idx]);
    const expectedDelta = deltas[0];
    expect(expectedDelta).not.toBe(0);
    for (const delta of deltas) {
      expect(delta).toBeCloseTo(expectedDelta, 5);
    }
  });

  it('keeps two simultaneous floor puddles independently stable, without thrashing between their two layouts', () => {
    // Once a floor puddle can travel away from the station, a fresh spray
    // can start a second one at the station while the first is still
    // in-flight (worldSim.js's _floorPuddleAtStation()) — each needs its
    // own cache entry, same reasoning as the two-overflowing-bottles test
    // below.
    const state = {
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [],
      floorPuddles: [
        { position: 20, amount: 180 },
        { position: 65, amount: 400 },
      ],
    };
    const { container, rerender } = render(<WorldView state={state} />);
    const original = Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'));
    expect(original.length).toBeGreaterThan(0);

    rerender(<WorldView state={{ ...state }} />);
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);
  });

  it('translates an overflowing bottle\'s puddle smoothly as the bottle itself moves, instead of recomputing the whole shape', () => {
    // laneDrops() now returns offsets relative to the bottle's own
    // centerX, cached as `dx` and re-applied to the CURRENT centerX on
    // every render (see laneDrops()/stableLaneDrops()'s comments in
    // WorldView.jsx) — this is what lets the puddle ride along with a
    // moving, overflowing bottle (Mai, 2026-10-01) without reshuffling.
    // A shift in every drop's cx by exactly the bottle's own movement
    // confirms the cached SHAPE held still and only translated; a
    // reshuffled layout would not produce a uniform delta.
    const stateFor = (position) => ({
      RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position, fillLevel: 200 }],
    });
    const { container, rerender } = render(<WorldView state={stateFor(50)} />);
    const before = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    expect(before.length).toBeGreaterThan(0);

    rerender(<WorldView state={stateFor(56)} />);
    const after = Array.from(container.querySelectorAll('.water-drop')).map((d) => Number(d.getAttribute('cx')));
    expect(after).toHaveLength(before.length);
    const deltas = after.map((cx, idx) => cx - before[idx]);
    const expectedDelta = deltas[0];
    expect(expectedDelta).not.toBe(0);
    for (const delta of deltas) {
      expect(delta).toBeCloseTo(expectedDelta, 5);
    }
  });

  it('shrinks an overflowing bottle\'s puddle once its overflowAmount drains back down significantly, instead of staying stuck at its largest size', () => {
    // worldSim.js's OVERFLOW_DRAIN_RATE (§6.4 addendum, 2026-10-01) means
    // a bottle's own overflowAmount can now decrease, not just grow —
    // stableLaneDrops()'s recompute threshold used to be one-directional
    // (`neededCount - cache.neededCount < RECOMPUTE_THRESHOLD`), which
    // only ever triggered on growth: a shrinking amount always satisfied
    // that check trivially (a negative number is always less than 5) and
    // so never recomputed, leaving the puddle visually stuck at its
    // largest-ever size even as the real fillLevel drained toward
    // capacity. Fixed to a symmetric `Math.abs(...)` check.
    const stateFor = (fillLevel) => ({
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position: 50, fillLevel }],
    });
    const { container, rerender } = render(<WorldView state={stateFor(400)} />);
    const largeCount = container.querySelectorAll('.water-drop').length;
    expect(largeCount).toBeGreaterThan(0);

    rerender(<WorldView state={stateFor(130)} />);
    const drainedCount = container.querySelectorAll('.water-drop').length;
    expect(drainedCount).toBeLessThan(largeCount);
  });

  it('keeps two simultaneously-overflowing bottles\' puddles independently stable, without thrashing between their two layouts', () => {
    // Once a puddle's existence isn't gated to the station window
    // anymore, more than one bottle can be `overflowing` at the same
    // time — a single shared cache (the pre-2026-10-01 design) would see
    // a different `amount` from each bottle within the same render's
    // .map() pass and recompute into whichever ran last, every render.
    // Each bottle now gets its own cache entry (keyed by array index).
    const state = {
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [
        { position: 20, fillLevel: 180 },
        { position: 65, fillLevel: 400 },
      ],
    };
    const { container, rerender } = render(<WorldView state={state} />);
    const original = Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'));
    expect(original.length).toBeGreaterThan(0);

    rerender(<WorldView state={{ ...state }} />);
    expect(Array.from(container.querySelectorAll('.water-drop')).map((d) => d.getAttribute('cx'))).toEqual(original);
  });

  it('shows no floor spill when floorSpill is absent or zero', () => {
    const state = {
      RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [],
    };
    const { container } = render(<WorldView state={state} />);
    expect(container.querySelector('.falling-drip--short')).not.toBeInTheDocument();
    expect(container.querySelectorAll('.water-drop').length).toBe(0);
  });

  it('treats a missing/NaN fillLevel as empty rather than rendering an invalid height', () => {
    const state = {
      RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false,
      bottles: [{ position: 50 }],
    };
    const { container } = render(<WorldView state={state} />);
    const fill = container.querySelector('.bottle-fill');
    expect(Number(fill.getAttribute('height'))).toBe(0);
  });

  it('dims the scene and shows a notice when disconnected with a previous state', () => {
    const state = { RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    const { container, getByText } = render(<WorldView state={state} connected={false} />);
    expect(container.querySelector('.world-view')).toHaveClass('world-view--stale');
    expect(getByText(/disconnected/i)).toBeInTheDocument();
  });

  it('does not show a stale notice on first load, before any state has arrived', () => {
    const { container } = render(<WorldView state={null} connected={false} />);
    expect(container.querySelector('.world-view')).not.toHaveClass('world-view--stale');
  });

  it('does not show a stale notice while connected', () => {
    const state = { RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    const { container } = render(<WorldView state={state} connected />);
    expect(container.querySelector('.world-view')).not.toHaveClass('world-view--stale');
  });
});
