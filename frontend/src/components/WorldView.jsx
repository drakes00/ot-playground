import { useRef } from 'react';
import './WorldView.css';

// Rendering-scale constants, kept in sync with backend/src/registers.js's
// WORLD block by hand. ARCHITECTURE.md §5.2 treats these as arbitrary
// simulation units the frontend is free to scale however it likes, so
// this file — not a shared import — is the intended source of truth for
// "how many pixels per unit", not for the simulation itself (the backend
// remains authoritative for all process state, CLAUDE.md constraint #5).
const CONVEYOR_LENGTH = 80;
const STATION_POSITION = 50;
const BOTTLE_CAPACITY = 100;
const FILL_RATE = 15;
const CONVEYOR_SPEED = 3; // matches worldSim.js's _bottleAtStation() window (§ below)
const SCAN_INTERVAL_MS = 100; // registers.js's SCAN_INTERVAL_MS — the real
// pace water actually arrives at (softPlc.js's tick(), 10Hz). The falling
// drip's animation duration is pinned to this (WorldView.css's
// --drip-fall-duration) rather than an arbitrary decorative value, so it
// reads as connected to the real fill rate instead of a made-up speed
// (Mai's feedback, 2026-09-30: the drip's pace wasn't proportional to how
// fast a bottle actually fills).

const VIEW_WIDTH = 520;
const VIEW_HEIGHT = 220;
const CONVEYOR_X = 20;
const CONVEYOR_WIDTH = 480;
const CONVEYOR_Y = 160;
const PX_PER_UNIT = CONVEYOR_WIDTH / CONVEYOR_LENGTH;
const BOTTLE_WIDTH = 22;
const BOTTLE_HEIGHT = 46;

function toX(position) {
  return CONVEYOR_X + position * PX_PER_UNIT;
}

// Small water-drop circles spreading further out along the lane the more
// has spilled — more drops, each one placed further from center, rather
// than any single circle growing larger (Mai's explicit direction,
// 2026-09-30: represent the water as circles, never as one large circle —
// earlier attempts that scaled a shape's size directly either drew
// something absurdly large once an attack ran for a while, or read as a
// stain rather than water). Every circle stays LANE_DROP_R regardless of
// amount, so there is no upper bound on how far this can spread and no
// need for one — unlike a growing shape, more small drops further out
// can never itself become visually oversized.
//
// `minX`/`maxX` bound how far the spread is allowed to reach — the
// puddle should pool up against a neighboring bottle rather than spread
// straight through it (Mai's direction, 2026-09-30). A drop whose ideal
// position would cross that boundary is clamped to sit right at it
// instead of being skipped, so drops that can't spread further pile up
// there — a small stack (built upward via negative `dy`) rather than
// perfectly overlapping circles, reading as water actually accumulating
// against the obstacle.
const LANE_DROP_R = 2.2;
// Bottles typically sit ~90px apart on the lane (SPAWN_INTERVAL_TICKS *
// CONVEYOR_SPEED converted to px), so with the old 7px/drop spacing and
// 1 new drop per 25 units overflowed, reaching even the midpoint between
// two bottles took ~300 units — in practice water almost always hit a
// neighboring bottle and started pooling before it ever got the chance
// to visibly spread across open lane. Result: water only ever appeared
// to accumulate right around bottles (Mai's feedback, 2026-09-30,
// screenshot-verified). Both the per-drop distance and the growth rate
// are increased so a moderate amount of overflow visibly reaches well
// into open lane, not just the few px next to its source.
const LANE_DROP_SPACING = 18;
// How far a puddle may spread sideways from its own source before
// switching to stacking further rows (see laneDrops() below) when
// there's no actual neighboring bottle pinning it in sooner — without
// this, `laneBounds()` defaulting an unconstrained side to the
// conveyor's own far edge let a single large-enough puddle spread
// evenly across the ENTIRE conveyor, including right next to totally
// unrelated bottles several spawn-intervals away (found live,
// 2026-10-05, screenshot-verified by Mai with the belt stopped and
// only one bottle actually overflowing). Set to the same ~90px bottles
// normally sit apart (LANE_DROP_SPACING's own comment above) — far
// enough to still visibly "reach into open lane" per that original
// goal, not so far it reads as unrelated to its own source.
const LOCAL_SPREAD_HALF_WIDTH = 90;
// A rendering-cost safety net only — never meant to be reached in an
// ordinary demo, and raised well past that (previously 40, which WAS
// being hit and plateauing: Mai's feedback, 2026-09-30, "it stops
// growing"). At LANE_DROP_SPACING px/step this still comfortably fits
// many multiples of the conveyor's own width before it would matter.
const MAX_LANE_DROPS = 400;
// Sits right on the conveyor's own top surface (the belt rect spans
// [CONVEYOR_Y, CONVEYOR_Y + 10], and a bottle's bottom edge rests exactly
// at CONVEYOR_Y) rather than at the belt's vertical middle — spilled
// water needs to visibly rest ON the lane, not appear embedded inside it
// (Mai's feedback, 2026-09-30: the previous CONVEYOR_Y + 5 read as "some
// unclear place, the same as the lane" rather than on top of it).
const PUDDLE_BASE_Y = CONVEYOR_Y + 2;

// Minimum center-to-center spacing enforced between evenly-filled drops —
// without this, a large enough amount in a small enough gap packs
// hundreds of overlapping circles into it, and despite each one being
// individually small, that many overlapping same-color circles reads as
// one solid filled shape — exactly the "one large shape" look rejected
// from the start (found live, 2026-09-30, screenshot-verified: what
// looked like a stale/cached old design was actually this version,
// just saturated with overlap). LANE_DROP_R * 3 leaves roughly one
// diameter of visible gap between neighboring drops' edges.
const MIN_DROP_SPACING = LANE_DROP_R * 3;
// Once a gap between two bottles (or just the available conveyor width,
// if nothing bounds it) is packed as densely as MIN_DROP_SPACING allows,
// further overflow spills into additional ROWS stacked outward beyond
// the belt's own surface (front/back, i.e. further from PUDDLE_BASE_Y) —
// the same way a real puddle overflowing a bounded trough spills over
// its sides, rather than the drops already there somehow growing larger
// to compensate. An earlier version signaled "still accumulating" once
// boxed in by growing each drop's radius, asymptotically approaching a
// fixed cap — which is exactly what Mai reported, 2026-10-01: "ある程度
// の量になると増えなくなる." An asymptotic approach to ANY fixed cap is,
// by construction, eventually imperceptible no matter how the curve is
// tuned — the fix isn't a better curve, it's not having a cap at all.
// Literally adding another row per overflow of `maxFittingDrops` is a
// hard linear addition with no ceiling (short of MAX_LANE_DROPS, a pure
// rendering-cost safety net), so there's no amount large enough to make
// growth stop being visible.
const OVERFLOW_ROW_OFFSET = 8; // dy of the first row spilling outside the belt's own surface — clears the conveyor rect's edges from PUDDLE_BASE_Y
const OVERFLOW_ROW_GAP = 6; // additional dy per further-outward row beyond the first

// Deterministic pseudo-random in [0, 1) — not Math.random(), so the same
// state always renders the same drops (no jitter between re-renders of
// identical props, and it stays testable).
function jitter(seed) {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

// Returns `{ dx, dy, r }` — dx is an offset FROM `centerX`, not an absolute
// pixel coordinate. This is what lets stableLaneDrops() below cache a
// layout and keep re-centering it on a moving `centerX` every render
// (Mai's direction, 2026-10-01: a bottle's own puddle should travel WITH
// it once it leaves the station — "水もレーンと一緒に移動するべきでしょ").
// An absolute cx baked into the cache at computation time would stay
// frozen in place even as the bottle moved on; a relative dx translates
// along with it for free.
function laneDrops(amount, centerX, minX, maxX) {
  const count = Math.min(MAX_LANE_DROPS, 1 + Math.floor(amount / 15));
  // Whichever bound is tighter wins: a real neighboring bottle closer
  // than LOCAL_SPREAD_HALF_WIDTH still squeezes the puddle correctly
  // (unchanged from before), but a side with no real neighbor — where
  // `minX`/`maxX` from laneBounds() default clear to the conveyor's own
  // far edge — no longer lets this ONE puddle's "boxed in" row-stacking
  // below sprawl across the whole belt (see LOCAL_SPREAD_HALF_WIDTH's
  // own comment above).
  const effMinX = Math.max(minX, centerX - LOCAL_SPREAD_HALF_WIDTH);
  const effMaxX = Math.min(maxX, centerX + LOCAL_SPREAD_HALF_WIDTH);
  const availableWidth = Math.max(0, effMaxX - effMinX);
  const naturalWidth = 2 * Math.ceil(count / 2) * LANE_DROP_SPACING;

  if (availableWidth > 0 && naturalWidth > availableWidth) {
    // Boxed in on both sides (e.g. two nearby bottles) — the natural
    // spread wants more room than actually exists. Filling the *whole*
    // available gap evenly, instead of spreading outward and clamping,
    // is what actually reads as "a puddle occupying the space between
    // bottles": clamping-in-place piled every drop that couldn't fit at
    // just the two edges, which (even kept shallow, see PUDDLE history
    // above) still read as water stuck to each bottle's side rather than
    // filling the gap between them (Mai's feedback, 2026-09-30,
    // screenshot-verified — "properly accumulate", not just at the
    // edges).
    // A 1.3x safety margin on top of MIN_DROP_SPACING leaves slack for
    // JITTER_FACTOR below to never fully close — worst case, two
    // neighboring drops jitter toward each other by JITTER_FACTOR *
    // cellWidth combined, so cellWidth * (1 - JITTER_FACTOR) still has to
    // clear MIN_DROP_SPACING.
    const JITTER_FACTOR = 0.2;
    const maxFittingDrops = Math.max(1, Math.floor(availableWidth / (MIN_DROP_SPACING * 1.3)) + 1);
    const totalRows = Math.max(1, Math.ceil(count / maxFittingDrops));
    // While everything still fits in one row (no overflow into further
    // rows yet), that single row spreads across the FULL available width
    // using its own actual count as the column count — exactly the
    // original single-row behavior, so a small amount still visibly
    // spans the whole gap instead of only the fixed grid's leftmost
    // columns. Once there's real overflow (totalRows > 1), every row —
    // including a trailing partial one — uses the same fixed
    // `maxFittingDrops` columns instead, so rows stack directly on top
    // of each other rather than each independently re-spreading across
    // the width at its own, different column count.
    const columnsThisRow = totalRows === 1 ? count : maxFittingDrops;
    // Jitter scaled to a fraction of the actual gap BETWEEN evenly-spaced
    // points (not the whole width), so it can never push two drops close
    // enough to violate MIN_DROP_SPACING — just enough to break up the
    // perfectly regular grid an unjittered even spread produces, which
    // read as artificial/mechanical rather than like real spilled water
    // (Mai's feedback, 2026-09-30, screenshot-verified — an evenly-spaced
    // row of drops spanning an entire empty conveyor looked unnatural).
    // Clamped to [effMinX, effMaxX] afterward — jitter must never push an
    // edge drop past the actual boundary (a neighboring bottle, or the
    // local spread budget when there isn't one).
    const cellWidth = columnsThisRow > 1 ? availableWidth / (columnsThisRow - 1) : 0;
    const drops = [];
    for (let i = 0; i < count; i++) {
      const rowIndex = Math.floor(i / maxFittingDrops);
      const posInRow = i % maxFittingDrops;
      const t = columnsThisRow === 1 ? 0.5 : posInRow / (columnsThisRow - 1);
      const cxJitter = (jitter(i + 1) - 0.5) * cellWidth * JITTER_FACTOR;
      const cx = Math.min(effMaxX, Math.max(effMinX, effMinX + t * availableWidth + cxJitter));
      const inRowWave = ((posInRow % 5) - 2) * 1.2;
      // Row 0 sits right on the belt's own surface — the small zigzag is
      // just an uneven-puddle-surface texture, not an overflow signal.
      // Every row beyond that spills further OUTWARD, in one direction
      // only (below the belt — `dy` only ever grows positive, never
      // negative/upward): going the other way (upward, toward where
      // bottles are drawn) risks reading as water climbing the bottle's
      // own side again, the exact look rejected earlier (see the test
      // "keeps drops shallow and ground-level" below) — this reads
      // unambiguously as water overflowing off the edge of the conveyor
      // instead. A hard linear addition per row, with no cap beyond
      // MAX_LANE_DROPS, is the actual fix for "ある程度の量になると増え
      // なくなる" (2026-10-01) — unlike the earlier asymptotic
      // radius-growth signal it replaces, there is no amount large
      // enough to make this growth stop being visible.
      const dy = rowIndex === 0
        ? inRowWave
        : OVERFLOW_ROW_OFFSET + (rowIndex - 1) * OVERFLOW_ROW_GAP + inRowWave * 0.5;
      drops.push({ dx: cx - centerX, dy, r: LANE_DROP_R });
    }
    return drops;
  }

  // Open enough on at least one side to spread naturally outward from
  // the source; still clamped so it can't cross into a bottle it does
  // reach (a mild, occasional case — the common "boxed in" case is
  // handled by the branch above instead of clamp-and-pile-up here).
  const drops = [];
  for (let i = 0; i < count; i++) {
    const side = i % 2 === 0 ? 1 : -1;
    const step = Math.ceil((i + 1) / 2);
    const cxJitter = (jitter(i + 1) - 0.5) * LANE_DROP_SPACING * 0.5;
    const idealCx = centerX + side * step * LANE_DROP_SPACING + cxJitter;
    const cx = Math.min(maxX, Math.max(minX, idealCx));
    drops.push({ dx: cx - centerX, dy: ((i % 3) - 1) * 2, r: LANE_DROP_R });
  }
  return drops;
}

// How far a puddle centered at `centerX` (pixels) may spread before it
// would reach a neighboring bottle — clamped to that bottle's near edge,
// not past it, so spreading water pools against it instead of passing
// through. `others` is every OTHER bottle it might run into (the caller
// excludes the overflowing bottle itself, if any).
function laneBounds(others, centerX) {
  let minX = CONVEYOR_X;
  let maxX = CONVEYOR_X + CONVEYOR_WIDTH;
  for (const b of others) {
    if (!Number.isFinite(b?.position)) continue;
    const bx = toX(b.position);
    if (bx < centerX) minX = Math.max(minX, bx + BOTTLE_WIDTH / 2 + LANE_DROP_R);
    else if (bx > centerX) maxX = Math.min(maxX, bx - BOTTLE_WIDTH / 2 - LANE_DROP_R);
  }
  return { minX, maxX };
}

// How much a given amount's drop count needs to grow OR shrink to
// justify a full recompute — throttles how often laneDrops() actually
// reruns, see stableLaneDrops() below for why. Symmetric: a bottle's own
// overflowAmount can now shrink too (worldSim.js's OVERFLOW_DRAIN_RATE,
// §6.4 addendum — an overflowing bottle sloshes off some excess as it's
// actually moved), so a one-directional (growth-only) threshold would
// leave a visibly-draining puddle stuck showing its old, larger layout
// forever once it started shrinking.
const RECOMPUTE_THRESHOLD = 5;

// `laneDrops()` is a pure function of (amount, centerX, bounds) — called
// fresh every render, it recomputes every drop's position from scratch.
// `bounds` comes from *every other bottle's current position*, which
// keeps changing as bottles pass near the station even while the amount
// itself (floorSpill, or a bottle's own fillLevel) sits perfectly still
// — e.g. after an attack has been stopped and nothing is accumulating
// anymore. This caches the last-computed RELATIVE layout (each drop's
// `dx` from `centerX`, not an absolute `cx` — see laneDrops()'s own
// comment above) in `cache` and only recomputes the shape when the
// amount has changed enough — grown OR shrunk (`RECOMPUTE_THRESHOLD`,
// now symmetric since an overflowing bottle's amount can drain back
// down, §6.4 addendum) — to need a meaningfully different drop count.
// Deliberately NEVER recomputes because `bounds` changed, full stop.
// `centerX` itself is re-applied on every single call,
// cached or not, by translating each cached `dx` back to an absolute
// `cx = centerX + dx` just before returning — this is what lets an
// overflowing bottle's puddle ride along smoothly as `centerX` (the
// bottle's own position) moves, without the shape itself reshuffling.
//
// An earlier version of this also recomputed whenever the cached layout
// would spill outside the *current* bounds, reasoning that only a
// genuinely-closer bottle would trigger it. That missed how this plays
// out during ordinary operation: bottles cycle past the station
// continuously (MOTOR toggles on its own whenever a bottle's LEVEL trips,
// regardless of NOZZLE_MAINTENANCE), so bounds narrow and widen on a
// short, repeating cycle on their own, attack running or not. Every time
// a bottle cycled back close enough to violate the cached layout, it
// recomputed into a cramped one; once that bottle moved off, the new
// (narrow) layout technically still "fit" the wider bounds, so nothing
// reverted it — but the NEXT near-pass, at a very slightly different
// bottle position, would often narrow things just enough to violate even
// that layout, recomputing again. Still-growing `floorSpill` (`amount`)
// compounded it: a recompute landing during a momentary wide window
// baked in a wide layout, which the very next near-pass would immediately
// violate. Net effect: positions kept reshuffling in sync with ordinary
// bottle traffic — "moves and comes back," literally, and it didn't even
// need the attack to still be running, just MOTOR cycling on its own
// (found live, 2026-10-01, after the bounds-reactive version above still
// didn't fix it). Bounds are now used only as the starting layout at the
// moment of an amount-driven recompute, never as a reason to trigger one
// — a passing bottle may very occasionally overlap a now-stale layout,
// which is a far smaller problem than a puddle that never holds still.
//
// Fetches (creating on first use) the per-key cache entry a Map-based
// cache needs — pulled out since both the per-bottle puddle cache and
// stableLaneDrops() itself share this same "lazily initialize, mutate in
// place" shape.
function getOrCreateCache(cacheMap, key) {
  let entry = cacheMap.get(key);
  if (!entry) {
    entry = { neededCount: 0, relDrops: [] };
    cacheMap.set(key, entry);
  }
  return entry;
}

// `cache` is a plain mutable `{ neededCount, relDrops }` object — the
// caller owns where it lives. Both callers in WorldView() below use a
// Map keyed by array index, one entry per overflowing bottle / per floor
// puddle respectively: since neither is gated to a single narrow
// station window anymore, more than one of either can exist at once
// (one still carrying/traveling an old puddle, another freshly starting
// one at the station), and a single shared cache would thrash between
// them every render.
function stableLaneDrops(cache, amount, centerX, bounds) {
  if (amount <= 0) {
    if (cache.relDrops.length > 0) {
      cache.neededCount = 0;
      cache.relDrops = [];
    }
    return [];
  }
  const neededCount = Math.min(MAX_LANE_DROPS, 1 + Math.floor(amount / 15));
  const stillFresh = cache.relDrops.length > 0 && Math.abs(neededCount - cache.neededCount) < RECOMPUTE_THRESHOLD;
  if (!stillFresh) {
    cache.neededCount = neededCount;
    cache.relDrops = laneDrops(amount, centerX, bounds.minX, bounds.maxX);
  }
  return cache.relDrops.map((d) => ({ cx: centerX + d.dx, dy: d.dy, r: d.r }));
}

// One lane of water-drop circles, or nothing if there's nothing to show —
// shared by both the per-bottle overflow puddle and the floor puddle
// rendering below, which otherwise differ only in how `drops` is computed.
function LaneDrops({ drops }) {
  if (drops.length === 0) return null;
  return (
    <g className="lane-puddle">
      {drops.map((drop, di) => (
        <circle
          key={di}
          cx={drop.cx}
          cy={PUDDLE_BASE_Y + drop.dy}
          r={drop.r}
          className="water-drop"
          style={{ animationDelay: `${(di % 6) * 0.35}s` }}
        />
      ))}
    </g>
  );
}

export function WorldView({ state, connected = true }) {
  const stationX = toX(STATION_POSITION);
  // One cache PER floor puddle, keyed by its index in `floorPuddles` —
  // same reasoning as bottlePuddleCachesRef below: since a floor puddle
  // now travels with the belt (worldSim.js's floorPuddles, 2026-10-01 —
  // Mai's feedback: it previously stayed fixed at the station forever
  // even while MOTOR was running, unlike the bottle-side puddle — "水が
  // ずっと定位置に固定されてるのがよくわからない"), more than one can
  // exist at once (an old one that's moved on, a fresh one accumulating
  // at the station right now), so each needs its own independent cache.
  const floorPuddleCachesRef = useRef(new Map());
  // One cache PER overflowing bottle, keyed by its index in `bottles` —
  // not a single shared cache. Since a bottle's own puddle no longer
  // disappears once it leaves the station (Mai's direction, 2026-10-01:
  // the puddle should travel WITH the departing bottle), more than one
  // bottle can be `overflowing` at the same time: one still carrying an
  // old puddle down the belt, another freshly overflowing at the
  // station. A single shared cache would see a different `amount` from
  // each bottle on every pass through the same render's .map() call and
  // thrash between their two layouts — the exact "moves and comes back"
  // bug this whole caching scheme exists to prevent, just reintroduced
  // via a second bottle instead of a moving neighbor.
  //
  // Bottles have no stable id (worldSim.js's bottle is just `{ position,
  // fillLevel }`), so array index stands in for one. That's safe for a
  // bottle's whole lifetime EXCEPT the one tick it's discharged off the
  // end of the conveyor — bottles never overtake each other, so the
  // oldest (always index 0) is always the one discharged, shifting every
  // other bottle's index down by one on that tick. Any bottle still
  // overflowing right at that moment picks up a stale cache meant for a
  // different bottle and recomputes once — a rare, one-tick cosmetic
  // glitch, far smaller than the thrashing a shared cache would cause on
  // every single render.
  const bottlePuddleCachesRef = useRef(new Map());
  // Defensive, not just optional-chained: a non-array `bottles` (or a
  // missing/NaN fillLevel below) would otherwise throw during render and
  // take down the whole app — there's no error boundary anywhere in this
  // tree (App.jsx), so one malformed state_update would blank the page.
  const bottles = Array.isArray(state?.bottles) ? state.bottles : [];
  // Prune cache entries for indices that can no longer belong to any
  // current bottle, so the Map doesn't grow without bound as bottles
  // cycle through the line.
  for (const key of bottlePuddleCachesRef.current.keys()) {
    if (key >= bottles.length) bottlePuddleCachesRef.current.delete(key);
  }
  // ARCHITECTURE.md §6.4 addendum: NOZZLE forced on with no bottle at the
  // station sprays onto the floor instead (worldSim.js's floorPuddles) —
  // no one-tick false-positive risk here the way BOTTLE_CAPACITY has
  // below: NOZZLE can only be true with no bottle present under a
  // maintenance force, never during ordinary operation (FILLING requires
  // CONTACT), so any accumulation at all is already attack-only.
  const floorPuddles = Array.isArray(state?.floorPuddles) ? state.floorPuddles : [];
  // Prune cache entries for indices that can no longer belong to any
  // current floor puddle, same reasoning as the bottle puddle cache below.
  for (const key of floorPuddleCachesRef.current.keys()) {
    if (key >= floorPuddles.length) floorPuddleCachesRef.current.delete(key);
  }
  const bottleAtStation = bottles.some(
    (b) => Number.isFinite(b?.position) && Math.abs(b.position - STATION_POSITION) <= CONVEYOR_SPEED / 2,
  );
  // Only "stale" once there's a previous state to be stale — on first
  // load (state still null) there's nothing outdated to warn about, just
  // the ordinary "Connecting…" header.
  const stale = !connected && state != null;

  return (
    <div className={stale ? 'world-view world-view--stale' : 'world-view'}>
      {stale && (
        <p className="world-view__stale-notice">
          Disconnected — showing the last known state
        </p>
      )}
      <svg
        className="world-view__scene"
        viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
        style={{ '--drip-fall-duration': `${SCAN_INTERVAL_MS * 2}ms` }}
        role="img"
        aria-label="World view of the bottle-filling line"
      >
        <line
          x1={stationX}
          y1={CONVEYOR_Y - 60}
          x2={stationX}
          y2={CONVEYOR_Y + 10}
          className="station-marker"
        />

        <g transform={`translate(${stationX}, ${CONVEYOR_Y - 70})`}>
          <rect
            x={-6}
            y={0}
            width={12}
            height={20}
            rx={2}
            className={state?.NOZZLE ? 'nozzle nozzle--open' : 'nozzle'}
          />
          {state?.NOZZLE && (
            <line x1={0} y1={20} x2={0} y2={34} className="nozzle-stream" />
          )}
        </g>

        <rect
          x={CONVEYOR_X}
          y={CONVEYOR_Y}
          width={CONVEYOR_WIDTH}
          height={10}
          rx={3}
          className={state?.MOTOR ? 'conveyor conveyor--running' : 'conveyor'}
        />

        {bottles.map((bottle, i) => {
          const fillLevel = Number.isFinite(bottle?.fillLevel) ? bottle.fillLevel : 0;
          // Overflowing is a real, reachable state (ARCHITECTURE.md §6.4 —
          // worldSim.js no longer caps fillLevel, so a
          // NOZZLE_MAINTENANCE-held-open NOZZLE can genuinely push it past
          // BOTTLE_CAPACITY). But fillLevel can ALSO briefly overshoot
          // capacity by up to one FILL_RATE increment under perfectly
          // normal operation: LEVEL for a given scan reflects the
          // *previous* scan's fillLevel (worldSim's getSensors() runs
          // before this scan's advance(), §3.2.1), so the scan that
          // finally pushes a bottle from just-under to just-over capacity
          // still had NOZZLE on. That one-tick overshoot self-corrects
          // immediately (LEVEL trips true, NOZZLE turns off next scan) —
          // it isn't an attack, so `> BOTTLE_CAPACITY` alone would flag it
          // as one. Requiring more than a full extra FILL_RATE past
          // capacity is what a *sustained* force (NOZZLE held open scan
          // after scan) reaches and normal operation never does.
          const position = Number.isFinite(bottle?.position) ? bottle.position : 0;
          // Deliberately NOT gated on being at the station — fillLevel
          // travels WITH the bottle once it leaves (worldSim.js never
          // resets it), and per Mai's direction (2026-10-01, in response
          // to a screen recording showing the puddle staying behind: "普通
          // に現実的に考えて水もレーンと一緒に移動するべきでしょ" — the
          // water is physically sitting on the belt, so of course it
          // should travel with it) the puddle itself should too, for as
          // long as the bottle that spilled it remains in frame. An
          // earlier version of this gated puddle existence on `atStation`
          // specifically to stop a stale puddle appearing under whichever
          // *different* bottle later happened to be passing through that
          // fixed window (found live, 2026-09-30) — that bug was really
          // about the puddle being pinned to a FIXED location instead of
          // the bottle's own (then-uncached, absolute-cx) position; now
          // that stableLaneDrops() tracks the bottle via a relative dx
          // re-centered on its current `bottleCenterX` every render (see
          // laneDrops()'s and stableLaneDrops()'s comments above), the
          // puddle rides along with the correct bottle automatically and
          // the old gate is no longer needed for that purpose.
          const atStation = Math.abs(position - STATION_POSITION) <= CONVEYOR_SPEED / 2;
          const overflowing = fillLevel > BOTTLE_CAPACITY + FILL_RATE;
          const overflowAmount = Math.max(0, fillLevel - BOTTLE_CAPACITY);
          const fillRatio = Math.min(1, Math.max(0, fillLevel / BOTTLE_CAPACITY));
          const fillHeight = BOTTLE_HEIGHT * fillRatio;
          const x = toX(position) - BOTTLE_WIDTH / 2;
          const y = CONVEYOR_Y - BOTTLE_HEIGHT;
          const bottleCenterX = x + BOTTLE_WIDTH / 2;
          const bounds = overflowing
            ? laneBounds(bottles.filter((b) => b !== bottle), bottleCenterX)
            : null;
          const bottleDrops = overflowing
            ? stableLaneDrops(
                getOrCreateCache(bottlePuddleCachesRef.current, i),
                overflowAmount,
                bottleCenterX,
                bounds,
              )
            : [];
          return (
            <g key={i}>
              {overflowing && <LaneDrops drops={bottleDrops} />}
              <rect
                x={x}
                y={y}
                width={BOTTLE_WIDTH}
                height={BOTTLE_HEIGHT}
                rx={4}
                className="bottle"
              />
              <rect
                x={x + 2}
                y={y + BOTTLE_HEIGHT - fillHeight - 2}
                width={BOTTLE_WIDTH - 4}
                height={fillHeight}
                className="bottle-fill"
              />
              {overflowing && state?.NOZZLE && atStation && (
                // Falls from the bottle's own mouth (its top edge), not
                // from the puddle already on the lane — the point is to
                // show water actively overflowing the opening right now.
                // Gated on NOZZLE itself, not just `overflowing`: fillLevel
                // never resets once a bottle has overflowed, so gating on
                // the accumulated amount alone kept the drip falling
                // forever even after NOZZLE_MAINTENANCE was cleared and
                // NOZZLE genuinely closed again (found live, 2026-09-30).
                // Also gated on `atStation`, unlike the puddle itself
                // (see the long comment above `overflowing`): the nozzle
                // is a fixed fixture, not something that travels with the
                // bottle, so it can only actually be dripping onto a
                // bottle that's currently under it — per Mai's direction
                // (2026-10-01, "ノズルから今現在溢れてる水はその場に
                // あり続ける"), the active drip stays pinned to the
                // nozzle's own fixed position, while the puddle it has
                // already left behind on a departed bottle travels on
                // with that bottle instead.
                <circle cx={bottleCenterX} cy={y} r={2} className="falling-drip" />
              )}
            </g>
          );
        })}

        {floorPuddles.map((puddle, i) => {
          const amount = Number.isFinite(puddle?.amount) ? puddle.amount : 0;
          const position = Number.isFinite(puddle?.position) ? puddle.position : STATION_POSITION;
          const centerX = toX(position);
          const bounds = laneBounds(bottles, centerX);
          const drops = stableLaneDrops(
            getOrCreateCache(floorPuddleCachesRef.current, i),
            amount,
            centerX,
            bounds,
          );
          return <LaneDrops key={i} drops={drops} />;
        })}
        {state?.NOZZLE && !bottleAtStation && (
          // No bottle mouth to fall from here — falls from the nozzle
          // tip itself instead (the nozzle group above is translated to
          // CONVEYOR_Y - 70, and its stream line ends at local y=34).
          // Gated on no bottle currently being at the station — once one
          // arrives, the nozzle is filling it, not spraying the floor.
          // Unlike the floor puddles above, this always falls at the
          // nozzle's own fixed position regardless of where any
          // already-existing puddle has since traveled to — it's
          // depicting water landing right now, under the nozzle, same as
          // the bottle-side drip stays pinned to the nozzle rather than
          // the puddle already spilled (see the comment on that circle,
          // above).
          <circle cx={stationX} cy={CONVEYOR_Y - 36} r={2} className="falling-drip falling-drip--short" />
        )}

        <g transform={`translate(${stationX + 20}, ${CONVEYOR_Y - 90})`}>
          <circle r={5} className={state?.CONTACT ? 'lamp lamp--on' : 'lamp'} />
          <text x={10} y={4} className="lamp-label">CONTACT</text>
        </g>
        <g transform={`translate(${stationX + 20}, ${CONVEYOR_Y - 74})`}>
          <circle r={5} className={state?.LEVEL ? 'lamp lamp--on' : 'lamp'} />
          <text x={10} y={4} className="lamp-label">LEVEL</text>
        </g>
      </svg>
    </div>
  );
}
