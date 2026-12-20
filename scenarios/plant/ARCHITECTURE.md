# OT Playground: Plant — Architecture

## 1. Overview

This scenario (part of the OT Playground project) is a browser-based reimplementation of
[VirtuaPlant](https://github.com/drakes00/virtuaplant), an open-source Python
simulator of an industrial bottle-filling plant used for ICS/SCADA security
teaching and research. The original is a desktop application (pygame +
pymunk world view, a pymodbus-based soft-PLC, and a GTK3 HMI). This project
ports it to a web stack so it can run and be shared as a web app, and
exposes a real Modbus TCP interface so that Modbus-based attack scripts can
be written and run against it — the simulator is meant to be a genuine,
attackable ICS target for teaching purposes, not just a visual demo.

This is not a line-by-line port of the original Python code. The control
logic, data model, and process structure have been redesigned from scratch;
only the physical process being simulated (a bottle-filling line with a
conveyor, a fill nozzle, and two sensors) and the Modbus-based interface
are carried over conceptually.

A second scenario, a car with ECUs on a simulated CAN bus, is designed in
`../car/ARCHITECTURE.md`. It is a separate Python process
and does not change anything described in this document.

## 2. System Architecture

The system has two layers: a single Node.js backend process (the
authoritative source of truth, running in a Docker container) and a React
frontend served to the browser.

```
                         ┌───────────────────────────────────────────────┐
                         │  Backend (Node.js, single process, Docker)    │
                         │                                               │
  Browser  ──WebSocket──▶│  WebSocket Server ─┐                         │
  (React)                │                    ▼                         │
                         │             Soft-PLC Module                   │
                         │      (registers + control logic /            │
                         │       state machine)                          │
                         │                    │                          │
                         │                    ▼                          │
                         │            World Simulation                   │
                         │        (physics: bottles, liquid,             │
                         │         conveyor, sensors)                    │
                         │                    ▲                          │
  Attack scripts /        │                    │                         │
  Modbus clients ──TCP───▶│  Modbus TCP Server ┘                         │
                         └───────────────────────────────────────────────┘
```

- The **backend** owns all state (register values and the physical
  simulation). It is the single source of truth; the frontend only renders
  what the backend tells it.
- Two independent entry points into the backend's register state:
  - a **Modbus TCP server**, exposed outside the Docker container, for
    genuine ICS-protocol access (attack scripts, external Modbus clients);
  - a **WebSocket server**, for the browser (browsers cannot open raw TCP
    sockets, so WebSocket is the only practical transport for the UI).
- The **frontend** (React) has two views: a World View (2D rendering of the
  physical process) and an HMI (monitoring/control panel). Neither holds
  simulation or control logic — they just render backend-pushed state and
  forward operator actions.

## 3. Components

### 3.1 Soft-PLC Module (backend)

Owns the register space (Discrete Inputs and Coils — see §5) and the
control logic: it reads sensor values, decides on actuator commands, and
writes them back. This logic is implemented as an explicit state machine
(§6), not as ad-hoc conditionals.

In the original codebase, the "soft-PLC" process was just a register
store with no logic, and the actual decision logic lived in the physics
process instead — an inversion of normal ICS structure. This design
corrects that: the Soft-PLC module is the only place where inputs are read
and outputs are decided.

### 3.2 World Simulation (backend)

Runs the physics simulation (bottles, liquid drops, conveyor motion, sensor
collision) that used to live in the original `world.py` (pygame + pymunk).
It runs authoritatively on the backend and pushes state to the frontend
over WebSocket, rather than running client-side. This keeps multiple
viewers in sync, matches how a real PLC/HMI relationship works (the PLC
owns the process state, the HMI only observes it), and keeps state
consistent when attack scripts manipulate the plant externally.

**Hand-rolled 1D motion, no physics engine dependency.** A general-purpose
2D physics engine such as `matter.js` was considered, but the actual
physical process here doesn't need one: bottles move in a straight line
along the conveyor with no rotation, no gravity, and no multi-body
collision resolution — it reduces to `position += speed` per scan tick
plus a threshold check. This also keeps the implementation compact and
dependency-light, which matters given the target deployment is a small
single-board computer (§8). Implemented in `backend/src/worldSim.js`,
driven synchronously off the Soft-PLC's own scan tick (see §3.2.1)
rather than an independent timer.

The original implementation had no lifecycle management for generated
objects (bottles/liquid drops accumulated indefinitely once spawned, with
no cap and very slow off-screen cleanup). This implementation keeps only
currently in-flight bottles in the simulation's state — a bottle is added
when it spawns at the start of the conveyor and removed as soon as it
exits the visible/simulated area (after discharge), rather than
accumulating every bottle ever spawned. Since the conveyor can only
physically hold a handful of bottles at once, this keeps live object count
naturally small (roughly the same order as the number of bottles that fit
on the conveyor at a time) without needing a separate artificial cap or
scheduled cleanup pass. Liquid-drop objects (if modeled as discrete
particles rather than a fill-level number) follow the same rule — removed
once absorbed/off-screen, not accumulated.

### 3.2.1 World Simulation Model

- **Model:** each bottle is `{ position, fillLevel }` along a single
  linear conveyor axis, `0` (spawn) to `CONVEYOR_LENGTH` (discharge). All
  bottles on the belt move together, one motor for the whole conveyor —
  matching the physical setup (and the original `world.py`).
- **Sensors, derived from bottle state:** `CONTACT` is true iff a bottle
  currently sits at `STATION_POSITION` (where the nozzle and both sensors
  are physically located); `LEVEL` is true iff the bottle at the station
  has `fillLevel >= BOTTLE_CAPACITY`. Both are recomputed fresh from
  current bottle state every scan — there's no separate flag to keep in
  sync.
- **Motion/fill, driven by the Soft-PLC's computed outputs:** while
  `MOTOR` is true, every bottle's `position` advances by
  `CONVEYOR_SPEED`; while `NOZZLE` is true, the bottle at the station gets
  `+= FILL_RATE` to its `fillLevel`, uncapped (§6.4 — this can exceed
  `BOTTLE_CAPACITY` under a `NOZZLE_MAINTENANCE` force, though never
  under ordinary control-loop operation).
- **Spawn/discharge:** a new empty bottle spawns at position `0` every
  `SPAWN_INTERVAL_TICKS`, provided the spawn point is clear and `MOTOR`
  is on; a bottle is removed once its position exceeds `CONVEYOR_LENGTH`
  (§3.2's "only in-flight bottles" rule). All constants live in
  `backend/src/registers.js`.
- **Coupling order with the Soft-PLC, once per scan (`server.js`):**
  1. `world.getSensors()` — read the physical state as it stood at the
     *start* of this scan.
  2. Feed those into the Soft-PLC (`plc.setDiscreteInput`).
  3. `plc.tick()` — the state machine computes `MOTOR`/`NOZZLE` from the
     sensors just set (§6.1 steps 1–3).
  4. `world.advance({ MOTOR, NOZZLE })` — the physical process reacts to
     *this* scan's freshly computed outputs, ready to be read as sensors
     on the *next* scan.

  This mirrors a real PLC scan cycle (inputs → logic → outputs, then the
  physical process responds before the next scan reads it again) and
  intentionally uses a single clock (the Soft-PLC's own `tick` event)
  rather than two independent `setInterval`s, so the two can't drift out
  of step with each other.

### 3.3 Modbus TCP Server (backend)

The genuine ICS protocol entry point. Implemented with the
[`modbus-serial`](https://github.com/yaacov/node-modbus-serial) npm
package, using its `ServerTCP` class. Listens on the standard Modbus TCP
port (**502**) and is published outside the Docker container so external
Modbus clients (attack scripts, in particular) can reach it directly —
this is a deliberate requirement, not an oversight: the whole point of the
simulator is to be a legitimately attackable Modbus TCP target.

### 3.4 WebSocket Server (backend)

The browser-facing entry point. Translates frontend actions (button
presses, etc.) into register writes, and pushes register/simulation state
changes to connected clients. Listens on port **3000**, alongside the
backend's HTTP server.

### 3.5 Frontend: World View (React)

Renders the physical process (2D view of the bottle-filling line) purely
from backend-pushed state. Holds no simulation or control logic.

### 3.6 Frontend: HMI (React)

Monitoring/control panel: sends Run/Stop (and similar) commands to the
backend, and displays current register/process state. Manual override of
individual actuators (e.g. forcing the nozzle or conveyor) is out of scope
for the initial implementation — the automatic, sensor-driven control flow
is the priority.

## 4. Data Model / Register Map

For a standalone, attacker-facing version of this section (no design
history, just the target), see `REGISTER_MAP.md` next to this file.

The original implementation ran five separate Modbus TCP servers (one per
simulated device: PLC, MOTOR, NOZZLE, LEVEL, CONTACT sensor), each backed
by a single shared 1024-word block used indiscriminately as Discrete
Input, Coil, Holding Register, and Input Register — i.e. the DI/CO/HR/IR
distinction was not actually honored, and everything was read/written as
Holding Registers regardless of its real semantics.

This implementation uses a **single Modbus register space** (one unit ID)
with the DI/CO distinction properly honored, since every value in this
system is boolean:

| Tag | Meaning | Type | Modbus object | Address |
|---|---|---|---|---|
| `RUN` | Start/stop command from the HMI | Coil (RW, bool) | Coil | 0 |
| `MOTOR` | Conveyor motor on/off | Coil (RW, bool) | Coil | 1 |
| `NOZZLE` | Fill nozzle open/closed | Coil (RW, bool) | Coil | 2 |
| `MOTOR_MAINTENANCE` | Maintenance-mode override for MOTOR (bypasses scan re-assert, §6.4) | Coil (RW, bool) | Coil | 3 |
| `NOZZLE_MAINTENANCE` | Maintenance-mode override for NOZZLE (bypasses scan re-assert, §6.4) | Coil (RW, bool) | Coil | 4 |
| `LEVEL` | Level sensor (bottle full) | Discrete Input (RO, bool) | Discrete Input | 0 |
| `CONTACT` | Contact sensor (bottle in position) | Discrete Input (RO, bool) | Discrete Input | 1 |

- Unit ID: fixed at `1` (the protocol requires a unit ID; the value itself
  is arbitrary for this project).
- `MOTOR`/`NOZZLE` are written directly by the Soft-PLC module as Coils.
  (In the original implementation these were mirrored from a separate
  physics process into a read-only register block — that indirection is
  unnecessary here since the Soft-PLC module owns the control logic
  directly.)
- Addresses above are a working assignment, not protocol-mandated; they
  may be adjusted during implementation if convenient.
- See §6.1 for what happens when an external Modbus client writes directly
  to `MOTOR`/`NOZZLE` (they are computed outputs, but still ordinary
  writable Coils — this is intentional, not an oversight).

## 5. Communication Protocols

### 5.1 Modbus TCP (external clients)

Standard Modbus TCP (MBAP header + PDU). Primary function codes in use:
Read/Write Coils (FC 1/5/15), Read Discrete Inputs (FC 2).

### 5.2 WebSocket (browser)

Message format:

```jsonc
// server -> client (state update)
{
  "type": "state_update",
  "payload": {
    "RUN": true, "MOTOR": true, "NOZZLE": false,
    "LEVEL": false, "CONTACT": true,
    "tamperWarning": false,
    "bottles": [ /* render-ready objects from the World Simulation */ ]
  }
}

// client -> server (operator command)
{ "type": "command", "tag": "RUN", "value": true }
```

On connect, the server sends a full state snapshot immediately, then
pushes incremental updates at the simulation's tick rate (§6.1) — the same
one full-snapshot-then-incremental pattern applies to a reconnect after a
dropped connection, so the client never needs special reconnect logic
beyond opening a new socket.

## 6. Control Logic — State Machine

The original control logic (from the physics process, `world.py`) was:

```python
# Conveyor motor
if (tag_run == 1) and ((tag_contact == 0) or (tag_level == 1)):
    tag_motor = 1
else:
    tag_motor = 0

# Fill nozzle
if (tag_run == 1) and ((tag_contact == 1) and (tag_level == 0)):
    tag_nozzle = 1
else:
    tag_nozzle = 0
```

with sensor semantics (from the physics collision handlers): `CONTACT`
becomes 1 when a bottle arrives in position and resets to 0 once it has
fully departed; `LEVEL` becomes 1 when the bottle is full and resets to 0
once the (now full) bottle has departed.

This is implemented here as an explicit 3-state machine (kept intentionally
small, since the target deployment is a resource-constrained device — see
§8):

| State | Condition | `MOTOR` | `NOZZLE` | Meaning |
|---|---|---|---|---|
| `STOPPED` | `RUN = 0` | OFF | OFF | Stopped; overrides all other conditions |
| `IDLE` | `RUN = 1` and (`CONTACT = 0` or `LEVEL = 1`) | ON | OFF | Waiting for a bottle, or discharging a full one |
| `FILLING` | `RUN = 1`, `CONTACT = 1`, `LEVEL = 0` | OFF | ON | Bottle in position, not yet full — filling |

Transitions: `STOPPED → IDLE` (RUN=1); `IDLE → STOPPED` (RUN=0);
`IDLE → FILLING` (CONTACT=1 and LEVEL=0, a bottle arrives while not full);
`FILLING → STOPPED` (RUN=0); `FILLING → IDLE` (CONTACT=0 or LEVEL=1, the
bottle departs or becomes full).

An earlier draft used four states, splitting `IDLE` into "waiting for a
bottle" and "discharging a full bottle" (identical outputs, different
semantic meaning). These were merged into a single `IDLE` state to keep
the implementation compact for the target deployment environment.

### 6.1 Scan Cycle & Write Semantics

The Soft-PLC re-evaluates the state machine on a fixed scan cycle, the
same way a real PLC continuously re-reads inputs and re-asserts outputs,
rather than only reacting to individual register-write events:

- **Scan rate:** 10 Hz (a 100 ms tick) — close enough to the original's
  per-frame update loop for the simulated physics to look continuous, and
  light enough for the target single-board-computer deployment (§8).
- **Each tick, in order:** (1) read the current `RUN`, `CONTACT`, `LEVEL`
  values, whatever they hold at that instant (set by the HMI, by the World
  Simulation's sensors, or by a direct Modbus write since the last tick);
  (2) evaluate the state machine above against those values; (3) write the
  resulting `MOTOR`/`NOZZLE` values back to the register store
  unconditionally, even if unchanged from last tick; (4) advance the World
  Simulation by one tick using the (possibly just-updated) `MOTOR`/`NOZZLE`
  values, and push a `state_update` message (§5.2) to connected clients.
- **Why `MOTOR`/`NOZZLE` stay ordinary writable Coils, even though they're
  computed outputs:** a real PLC's output coils are directly forceable
  over the wire too, and that forceability is itself part of the attack
  surface this project exists to provide. So a Modbus client is allowed
  to write `MOTOR`/`NOZZLE` directly at any
  time — but because step 3 above re-asserts the state machine's own
  computed value every tick regardless of any external write, a forced
  value only holds until the next scan (≤100 ms) unless the underlying
  `RUN`/`CONTACT`/`LEVEL` state would independently produce that same
  value anyway. This mirrors how a forced output on a real PLC normally
  reverts on the next scan, and keeps the attack visibly demonstrable
  (a script can flip the output and see it happen) without permanently
  corrupting the simulation's internal state.
- **`RUN` behaves differently:** it is a genuine operator/attacker input,
  not a computed output, so nothing re-asserts it on each tick — a Modbus
  write to `RUN` sticks until the next write (from either the HMI or an
  external client). This makes `RUN` the more "natural" and lasting attack
  point (e.g. a stop/DoS attack, or forcing a false start), while
  `MOTOR`/`NOZZLE` writes are more of a momentary glitch/spoof
  demonstration, bounded to one scan.
- **Startup state:** on backend boot, all registers initialize to their
  `STOPPED`-state values (`RUN=0`, `MOTOR=0`, `NOZZLE=0`, `CONTACT=0`,
  `LEVEL=0`) before the first scan tick runs.

### 6.2 Tamper Detection (RUN write-rate anomaly)

Real Modbus has no authentication, so the Soft-PLC can never tell *who*
wrote a value or whether it was legitimate — but it can watch *how often*
a Coil gets written, which is enough to make one attack visible without
needing any identity at all.

- **What's detected:** a burst of writes to `RUN` within a short window.
  A human operator clicking Run/Stop on the HMI writes it at most once
  every few seconds; a client flooding `RUN=1` in a tight loop to
  override any Stop command within one scan writes it dozens of times
  per second. That gap is wide enough to use a simple threshold rather
  than anything statistical.
- **Mechanism (`backend/src/softPlc.js`):** `setCoil()` counts `RUN`
  writes seen since the last tick. Each `tick()` rolls that count into a
  fixed-length window (`TAMPER_DETECTION.RUN_WRITE_WINDOW_TICKS`, 10
  ticks = ~1s at the 100ms scan rate, `registers.js`) and sums it; if the
  sum exceeds `TAMPER_DETECTION.RUN_WRITE_THRESHOLD` (5), `tamperWarning`
  is set. Both trip and decay happen on the same scan clock as everything
  else — no wall-clock timestamps, so the behavior is deterministic and
  testable by calling `tick()` directly (`backend/test/softPlc.test.js`),
  the same way the rest of this module already is.
- **Deliberately not part of the register model:** `tamperWarning` is
  exposed alongside the Soft-PLC's `tick` event and forwarded into the
  WebSocket `state_update` payload (§5.2), but it is *not* one of
  `getState()`'s five registers and has no Modbus address — it is derived
  monitoring state about the channel, not a value in the simulated
  process itself, so it doesn't belong in the same model as `RUN`/`MOTOR`/
  `NOZZLE`/`LEVEL`/`CONTACT`.
- **Frontend:** the HMI (§3.6, `Hmi.jsx`) renders a warning banner
  ("Unusually frequent RUN writes detected...") whenever `tamperWarning`
  is true, and hides it again once the flood stops and the window ages
  out.
- **Scope:** this is intentionally narrow — a write-rate anomaly signal
  for one specific attack (the `RUN=1` flood described in §9.1), not a
  general intrusion-detection system.

### 6.3 mbaps — MODBUS/TCP Security (opt-in)

An **additional, opt-in** Modbus endpoint implementing the real
[MODBUS/TCP Security spec](https://www.modbus.org/file/secure/modbussecurityprotocol.pdf)
(MB-TCP-Security-v36): standard Modbus ADU (MBAP + PDU) carried inside a
mutually-authenticated TLS session, with a client role read from its
certificate driving per-request authorization.

- **Why this exists without contradicting the plain server's design
  goal** (the `:502` server, §3.3, is deliberately left exactly as
  unauthenticated and unencrypted as real Modbus TCP, since that's the
  attack surface this project needs to provide): this protected variant
  is framed as a comparison exercise — it exists alongside the original
  unprotected target so the same attack scripts can be run against both
  to see what actually changes. The plain `:502` server itself is
  untouched and stays exactly as attackable as real, unprotected Modbus
  TCP; this is a second, separate port (`:802`, `secureModbusServer.js`),
  off by default (`MODBUS_SECURITY_ENABLED=true` to turn it on), reading
  and writing the *same* Soft-PLC register state as `:502` rather than a
  second copy.
- **What it implements, faithfully:** TLS 1.2+, the server presenting its
  own cert, and — the actual point — **mutual** authentication: the
  client must also present an X.509v3 certificate signed by the demo CA
  (`certs/generate-certs.sh`), or the connection never yields a Modbus
  response. Two roles are provisioned, `Operator` (read + write) and
  `Viewer` (read only); a write attempt from a `Viewer` gets Modbus
  exception code 01 (Illegal Function), per the spec's
  "NOT_AUTHORIZED" path.
- **One deliberate simplification:** the spec carries the client's Role
  in a custom x.509v3 certificate extension (OID
  `1.3.6.1.4.1.50316.802.1`). Node's `tls`/`crypto` modules have no
  generic "read this arbitrary OID extension" call without a
  third-party ASN.1 parser, so this demo reads the role from the
  certificate's standard Organizational Unit (`OU`) field instead
  (kept dependency-free, in line with the compactness goal from §8).
  Everything else — real client certs, real mutual TLS, a real
  role-driven allow/deny decision — is the genuine mechanism.
- **Two Node.js TLS API gotchas this implementation works around:**
  (1) `tls.TLSSocket`'s `getPeerCertificate().subject` is an object
  (`{ O, OU, CN }`), not the newline-joined string
  `crypto.X509Certificate#subject` returns — code assuming the wrong
  shape crashes on the first connection attempt (guarded by a test in
  `secureModbusServer.test.js`). (2) `rejectUnauthorized: true` alone
  does **not** stop a client that presents no certificate at all from
  completing the TLS handshake (it only rejects a cert that fails to
  verify) — `socket.authorized` has to be checked explicitly in the
  connection handler, with the socket destroyed if it's false.
- **The honest limit of this protection:** an uncredentialed client and a
  `Viewer` both fail to write at all. An authenticated `Operator` flooding
  `RUN` still gets through every single write, because mutual TLS answers
  *who* is writing, not *how often*. That gap is exactly what §6.2's
  `tamperWarning` (a write-rate signal, not an identity check) is for —
  the two protections are complementary, not redundant, and neither one
  alone stops both problems. A client with a valid `Operator` certificate
  flooding `RUN=1` against `:802` is accepted at the Modbus level every
  time (mbaps has nothing to say about a legitimately-authenticated
  client's write rate),
  and the `tamperWarning` banner fires anyway, because it counts RUN
  writes on the shared register state regardless of which port or
  identity they arrived through — concrete proof that the two
  protections are complementary, not that either one is incomplete on
  its own.

### 6.4 Maintenance Mode (force I/O-style actuator override)

An opt-in, per-variable bypass of §6.1's scan-cycle re-assert, modeling a
real PLC's maintenance/force-I/O feature: two Coils, `MOTOR_MAINTENANCE`
and `NOZZLE_MAINTENANCE` (§4). While a variable's maintenance flag is
true, `tick()` skips overwriting that Coil with `computeOutputs()`'s
value for the scan — whatever was last written via `setCoil()` simply
stays. Turning the flag back off resumes the normal re-assert on the
very next tick; the state machine keeps no memory beyond its current
inputs.

- **Why per-variable, not global:** `RUN` is never re-asserted by the
  scan cycle (§6.1) and needs no maintenance concept of its own — only
  `MOTOR`/`NOZZLE`, the computed outputs, are ever subject to being
  overwritten. A single global flag would either do nothing for `RUN` or
  force both actuators into the same state at once, unlike a real
  per-point force-I/O feature.
- **Exposure:** maintenance mode is exposed on the plain, unauthenticated
  `:502` server like every other Coil (constraint #1) — it is part of the
  simulated plant's normal register set, not a protected feature.
- **Physical consequence (`worldSim.js`):** `advance()`'s fill step has
  no `fillLevel` clamp at `BOTTLE_CAPACITY`, so a bottle can hold more
  than its nominal capacity if `NOZZLE` stays on past that point. Under
  ordinary operation this never happens — the state machine turns
  `NOZZLE` off as soon as `LEVEL` trips (§6 state table) — so it is only
  observable while `NOZZLE_MAINTENANCE` holds `NOZZLE` on regardless.
- **Overflow drain:** while `MOTOR` is moving a bottle, `advance()`
  drains the portion of its `fillLevel` above `BOTTLE_CAPACITY` by
  `WORLD.OVERFLOW_DRAIN_RATE` per tick, floored at `BOTTLE_CAPACITY` (the
  bottle's legitimately-held contents are never touched). A motionless
  bottle (e.g. `RUN=0`) loses nothing.
- **A false-positive guard:** `fillLevel` can briefly exceed
  `BOTTLE_CAPACITY` by up to one `FILL_RATE` increment under perfectly
  normal operation, since `LEVEL` for a given scan reflects the
  *previous* scan's `fillLevel` (`getSensors()` runs before that scan's
  `advance()`, §3.2.1). That overshoot self-corrects on the next scan and
  is not an overflow, so the frontend's overflow rendering triggers on
  `fillLevel > BOTTLE_CAPACITY + FILL_RATE`, a threshold only a sustained
  force can cross.
- **Floor spill:** `NOZZLE_MAINTENANCE` holding `NOZZLE` open does not
  require a bottle at the station — with none present, `worldSim.js`
  sprays onto the floor instead, tracked as `floorPuddles`, an array of
  `{ position, amount }`. This only happens under a maintenance-mode
  force: ordinary operation never has `NOZZLE` true without `CONTACT`
  also true.
- **Scope:** only `MOTOR`/`NOZZLE` (Coils). The Discrete Inputs
  (`LEVEL`/`CONTACT`) have no maintenance override — a faulty/lying
  sensor is a different mechanism from a forceable output and isn't
  modeled here.

**Overflow and floor-puddle rendering (`WorldView.jsx`).** `WorldView.jsx`
clamps the fill-bar itself to `[0, 1]` of capacity; overflow is shown
instead as a drip falling from the bottle's mouth (or the nozzle tip, for
a floor puddle) while `NOZZLE` is on, plus small water-drop circles
(`laneDrops()`) sitting on the conveyor's own surface. Every drop is a
fixed small radius; only the drop count grows with the overflow amount,
capped at `MAX_LANE_DROPS` purely for rendering cost.

- Both a bottle's puddle and a floor puddle travel with the belt: a
  bottle's `fillLevel` (and the puddle it already spilled) moves with the
  bottle itself, and a floor puddle's `position` advances under `MOTOR`
  exactly like a bottle does, so a later spray with nothing at the
  station starts a new puddle instead of reaching into one that has
  already moved on. The falling drip itself always stays pinned to its
  fixed source (the bottle's mouth or the nozzle tip): existing puddles
  travel, but water landing right now always lands at the source.
- `laneDrops()` returns each drop as an offset relative to its puddle's
  own position, cached (`stableLaneDrops()`) and only recomputed when the
  overflow amount changes enough to need a different drop count — not on
  every render, so an unrelated nearby bottle moving does not reshuffle
  an already-placed puddle.
- `laneBounds()` computes how far a puddle may spread before reaching a
  neighboring bottle, clamped to a fixed local half-width when there is
  no real neighbor, so an isolated puddle never sprawls across the whole
  conveyor. When there is room, drops spread outward from the source;
  when boxed in between two bottles, the same drop count is distributed
  evenly across the available gap instead. Once a gap's first row of
  drops is full, further overflow stacks additional rows below the belt
  (never above it, so it reads as spilling off the conveyor's edge) —
  growth has no cap short of a pure rendering-cost ceiling
  (`MAX_LANE_DROPS`), so it never visually plateaus.

**Two related attack-surface facts for a Modbus client:** forcing
`MOTOR_MAINTENANCE` and continuously forcing `MOTOR` overrides the state
machine's normal behavior of holding a bottle still long enough to fill
it, so bottles leave the station without `LEVEL` ever tripping; and `RUN`
keeps reading exactly as last written by anything that touches it
regardless of either maintenance Coil, so `tamperWarning` (§6.2), which
only watches `RUN` write-rate, has no visibility into either maintenance
Coil's effect.

## 7. Deployment (Docker)

A single multi-stage `Dockerfile` in `scenarios/plant/` (build context =
that directory, since it needs both `frontend/` and `backend/`):

1. `frontend-build` stage: `npm ci && npm run build` in `frontend/`,
   producing static assets (`frontend/dist`).
2. Runtime stage: the backend (`backend/src`), with those static assets
   copied in as `backend/public` (`COPY --from=frontend-build`).

The backend (Soft-PLC + World Simulation + Modbus TCP server +
WebSocket server) runs as a single process in a single Docker
container, and that same process also serves the built frontend as
static files — `backend/src/staticServer.js` is a small handler (no
`express`/`serve-static` dependency, per §8's compactness goal) sharing
the same `http.Server`/port that `ws` upgrades WebSocket connections
on, so no extra port or process is needed for the frontend.

- Published ports: Modbus TCP on **502**, backend HTTP (serves the
  frontend) + WebSocket on **3000**, and mbaps on **802** (§6.3,
  opt-in — only actually listens with `MODBUS_SECURITY_ENABLED=true`
  *and* `backend/certs/generate-certs.sh` run **before** `docker build`,
  since the Dockerfile copies whatever's in `backend/certs/` at build
  time; see root `README.md`'s Docker section for the full command).
- The browser (HMI, `frontend/src/Hmi.jsx`) never speaks Modbus at all,
  secure or plain — it only ever talks WebSocket to this same container
  (§3.4/§5.2). `:502`/`:802` exist purely for external Modbus clients
  (`client/`'s GTK and headless clients, or any client a student writes),
  not for the web UI.
- Single-container deployment is the current plan; splitting into multiple
  containers (e.g. one per simulated device, mirroring the original's
  five-server topology) is a possible future option but not required.
- The image should be kept lightweight, since the intended eventual
  deployment target is a small single-board computer (see §8).

## 8. Technology Stack

| Layer | Technology | Notes |
|---|---|---|
| Frontend framework | React | |
| Backend runtime | Node.js | |
| Container | Docker | |
| Browser ↔ backend | WebSocket (port 3000) | |
| External ↔ backend (attack surface) | Modbus TCP (port 502) | Exposed outside the container |
| Modbus TCP server library | [`modbus-serial`](https://www.npmjs.com/package/modbus-serial) | `ServerTCP` class; actively maintained |
| Physics (backend) | Hand-rolled 1D motion, no library | See §3.2; `matter.js` was the earlier candidate but not needed |

**Target deployment environment:** a small single-board computer (e.g.
Raspberry Pi). This motivates keeping the implementation compact and
avoiding heavyweight dependencies where reasonably possible, throughout
the stack — not just in the control logic.

## 9. Design decisions and known limitations

### 9.1 Coils and Discrete Inputs are kept genuinely separate

`LEVEL`/`CONTACT` are real, read-only Discrete Inputs. The Modbus spec
has no write function code that targets a Discrete Input at all (05/15
write Coils, 06/16 write Holding Registers only) — a standards-compliant
device cannot have a writable DI. Backing every register type with one
shared memory block (so that a Holding Register write would leak into
what a Discrete Input read returns) would make this an easier target,
but a non-compliant one, which defeats the point of a genuine Modbus TCP
target (§3.3). The DI/Coil separation in §4 is kept exactly for this
reason.

A plain write to `MOTOR` or `NOZZLE` has no lasting effect on the
simulation: `worldSim.advance()` only ever runs off the value
`softPlc.tick()` just freshly computed (§6.1), never off whatever a
Modbus write landed mid-scan, so the scan cycle overwrites a forced
value within 100 ms. The maintenance-mode Coils (§6.4) are the only way
a forced value on `MOTOR`/`NOZZLE` survives a scan.

### 9.2 Error Handling & Crash Recovery

`server.js`'s WebSocket message handler and the Soft-PLC's `tick`
handler (the 100ms scan loop) use targeted `try/catch` around each risky
handler (skip this one WS message / this one scan tick, log it, let the
next one try again) rather than a blanket
`process.on('uncaughtException'/'unhandledRejection')` handler that logs
and keeps the process alive.

This is a deliberate choice: after an unexpected throw, in-memory state
(the register store, the World Simulation's bottle list) might be
partially mutated, and blanket-catching would keep serving from that
possibly-torn state indefinitely instead of starting clean — Node's own
guidance against surviving an `uncaughtException` in place applies here
too. The targeted catches in `server.js`'s WS handler and `tick` handler
are safe specifically because the mutations they guard are synchronous
with no `await`/I/O in the middle — there's no window for a genuinely
torn state the way there could be with async work, so "skip this one
message/scan, log it, keep going" is a reasonable failure mode. For
whatever isn't covered by those (a truly unanticipated crash), the fix
is a clean process restart rather than limping along — `docker run
--restart=unless-stopped` (see root `README.md`), not an in-process
safety net — since a few seconds of downtime while Docker restarts the
container is a better outcome than either staying down until someone
notices, or continuing to run against state nobody can vouch for.

### 9.3 Attack-Surface Documentation

`REGISTER_MAP.md` is a standalone reference (register map and control
logic, no design history) for anyone writing a Modbus client against
this simulator.

Each simulator instance is single-tenant: there is no built-in way for
several clients to get independent, isolated plant state from one
running container.

## 10. References

- Original simulator: [drakes00/virtuaplant](https://github.com/drakes00/virtuaplant)
  (`plants/bottle-filling/`: `world.py`, `modbus.py`, `hmi.py`, `attacks/`)
- `modbus-serial`: [yaacov/node-modbus-serial](https://github.com/yaacov/node-modbus-serial)
