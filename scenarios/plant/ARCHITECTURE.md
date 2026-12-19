# VirtuaPlant Web — Architecture

## 1. Overview

VirtuaPlant Web is a browser-based reimplementation of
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
`car/ARCHITECTURE.md` (draft, 2026-12-14). It is a separate Python process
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
history, just the target), see `REGISTER_MAP.md` at the repo root.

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

### 5.1 Modbus TCP (external clients / attack scripts)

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
  every few seconds; a flood attack (`attacks/deny_stop.py`, which writes
  `RUN=1` in a tight loop to override any Stop command within one scan,
  §9.1) writes it dozens of times per second. That gap is wide enough to
  use a simple threshold rather than anything statistical.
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
- **The honest limit of this protection** (`attacks/mbaps_demo.py`
  demonstrates all three cases against a live server): an uncredentialed
  attacker and a `Viewer` both fail to write at all. An authenticated
  `Operator` flooding `RUN` — i.e. `deny_stop.py`'s attack, just run with
  valid Operator credentials — still gets through every single write,
  because mutual TLS answers *who* is writing, not *how often*. That gap
  is exactly what §6.2's `tamperWarning` (a write-rate signal, not an
  identity check) is for — the two protections are complementary, not
  redundant, and neither one alone stops both problems.
- **`attacks/deny_stop_authenticated.py`** demonstrates the "honest
  limit" bullet above as a live attack rather than a single write: floods
  `RUN=1` against `:802` using a valid `Operator` certificate,
  continuously. Every write is accepted at the Modbus level (mbaps has
  nothing to say about a legitimately-authenticated client's write rate),
  and the `tamperWarning` banner fires anyway, because it counts RUN
  writes on the shared register state regardless of which port or
  identity they arrived through — concrete proof that the two
  protections are complementary, not that either one is incomplete on
  its own.

### 6.4 Maintenance Mode (force I/O-style actuator override)

An **opt-in, per-variable bypass** of §6.1's scan-cycle re-assert,
modeling a real PLC's maintenance/force-I/O feature: a function that lets
an engineer — or, on an unauthenticated network, an attacker — freeze an
output at a forced value instead of letting the scan cycle keep
recomputing it. Motivated by a supervisor-requested attack scenario
(Maxime Puys, 2026-09-25 progress meeting: `NOZZLE` held on with the rest
of the line off, overflowing a bottle at the station — a real ICS
incident pattern) that turned out not to be reproducible under the
existing design (§6.1's unconditional re-assert reverts a forced
`MOTOR`/`NOZZLE` value within one scan, and the World Simulation
hard-capped `fillLevel` regardless of how long `NOZZLE` held). Confirmed
with Puys (2026-09-30) as the direction to build, having also been
independently suggested by Tomiyama-sensei (LIMOS) the same week, citing
Stuxnet's abuse of a real PLC's force-I/O mode as the reference case.

- **Why per-variable, not global:** `RUN` already isn't re-asserted by
  the scan cycle (§6.1), so it needs no maintenance-mode concept of its
  own — only `MOTOR`/`NOZZLE`, the computed outputs, are ever subject to
  being overwritten. A single global "maintenance mode" flag would either
  do nothing useful for `RUN` or force both actuators into the same
  on/off state at once, which doesn't match a real per-point force-I/O
  feature.
- **Mechanism (`softPlc.js`):** two new Coils, `MOTOR_MAINTENANCE` /
  `NOZZLE_MAINTENANCE` (§4). When a variable's maintenance flag is true,
  `tick()` skips overwriting that Coil with `computeOutputs()`'s value
  for this scan — whatever was last written via `setCoil()` (by the HMI,
  an attack script, or anything else) simply stays. Turning the flag back
  off resumes the normal step-3 re-assert on the very next tick, with no
  special transition handling needed — the state machine has no memory
  beyond its current inputs, same as today.
- **Attack shape this enables:** a genuine two-step force-I/O attack —
  write `NOZZLE_MAINTENANCE=1`, then write `NOZZLE=1` — rather than the
  single momentary write §6.1 already allows (which self-heals within
  ≤100ms). This is the mechanism the original overflow request actually
  needed, and it's exposed on the plain, unauthenticated `:502` server
  like everything else (CLAUDE.md constraint #1) — maintenance mode is
  part of the attack surface, not a protected feature.
- **Physical consequence (`worldSim.js`):** `advance()`'s fill step drops
  its `Math.min(WORLD.BOTTLE_CAPACITY, ...)` clamp, so `fillLevel` can now
  exceed capacity for real. This is inert under normal operation — the
  state machine already turns `NOZZLE` off as soon as `LEVEL` trips (§6
  state table), so `fillLevel` never gets the chance to run past
  `BOTTLE_CAPACITY` through the ordinary control path. It only becomes
  observable once `NOZZLE_MAINTENANCE` holds `NOZZLE` on past that point,
  which is exactly the scenario being modeled.
- **Overflow drain, added 2026-10-01 (Mai's feedback: once the puddle
  visually travels with a departing overflowing bottle, §Visibility
  below, it looked wrong that the amount never decreased — "レーンが動
  いた時にボトルによって水もある程度動くはずなのに水の量が減っていな
  い"):** `advance()`'s move step now also drains a moving bottle's
  `fillLevel` by `WORLD.OVERFLOW_DRAIN_RATE` per tick, but only the
  portion above `BOTTLE_CAPACITY` (floored there, never below — this
  drains the spilled excess, not the bottle's legitimately-held
  contents) and only while `MOTOR` is actually moving it. A motionless
  overflowing bottle (e.g. sitting at the station mid-attack, `RUN=0`)
  loses nothing — explicitly confirmed with Mai as the desired real
  simulation behavior, not just a frontend decoration, since she wanted
  this gated on actual physical movement the same way the puddle's own
  travel is.
- **Visibility (frontend):** `WorldView.jsx` clamps its fill-bar
  rendering to `[0, 1]` of capacity, so the bar itself never draws taller
  than the bottle. Overflow is instead surfaced as: (1) a small circle
  falling from the bottle's own mouth (its top edge) down to the lane,
  looping while `overflowing && NOZZLE` both hold — gated on live
  `NOZZLE`, not just `overflowing`, since `fillLevel` never resets once a
  bottle has overflowed and the drip must stop once `NOZZLE` genuinely
  closes, even though the puddle it already left behind correctly stays;
  and (2) small water-drop circles (`laneDrops()`) on the lane, sitting
  right on the conveyor's own top surface (`PUDDLE_BASE_Y`) rather than
  its vertical middle. Every drop stays a fixed small radius
  (`LANE_DROP_R`) regardless of amount — only the *count* grows, capped
  at `MAX_LANE_DROPS` purely for rendering cost, never for visual size.
  `laneBounds()` computes how far the puddle may spread before reaching a
  neighboring bottle on either side. When there's room, drops spread
  outward from the source at `LANE_DROP_SPACING` intervals; when boxed in
  by bottles on both sides, `laneDrops()` instead distributes the same
  count of drops *evenly across the whole available gap* rather than
  clamping outward-spreading drops to the two edges — the latter put
  nearly everything at just the two edges, reading as water stuck to
  each bottle's *side* rather than a puddle actually filling the space
  between them. Settled drops also get a slow, staggered "breathing"
  pulse (`water-drop-idle`) so the puddle doesn't read as frozen once
  placed, and the falling drip's animation duration is pinned to `2 *
  SCAN_INTERVAL_MS` (a CSS custom property set from that real constant)
  so its pace reads as connected to how fast water actually arrives,
  rather than an arbitrary decorative speed. The puddle and the falling
  drip are gated independently, not together (reversed 2026-10-01 from
  an earlier version where both shared one `atStation` gate — see below):
  the drip is gated on `atStation` (the same `STATION_POSITION ±
  CONVEYOR_SPEED / 2` window `worldSim.js`'s `_bottleAtStation()` uses),
  since the nozzle is a fixed fixture and can only actually be dripping
  onto whatever bottle currently sits under it; the puddle itself is NOT
  — `fillLevel` travels with a bottle once it leaves the station and
  never resets, and per Mai's direction (2026-10-01: "普通に現実的に考え
  て水もレーンと一緒に移動するべきでしょ" / "ノズルから今現在溢れてる水
  はその場にあり続ける" — the puddle, physically sitting on the belt,
  should travel with the bottle, while the actively-dripping water stays
  at the nozzle's fixed spot) a puddle that has already formed should
  keep traveling with the bottle that spilled it, not disappear once
  that bottle leaves the station window. This is a direct reversal of an
  earlier same-day version, where a stale-puddle bug (found live,
  2026-09-30 — a puddle rendered under whichever *different* bottle later
  happened to pass through the station's fixed window, because the
  layout was still computed in absolute, un-cached coordinates at the
  time) had been fixed by gating puddle existence on `atStation` too.
  That bug was actually about the puddle being pinned to a fixed pixel
  position rather than to the correct bottle; now that `laneDrops()`
  returns offsets *relative* to the bottle's own `centerX` (cached as
  `dx`, re-applied to the bottle's current, moving `centerX` on every
  render — see `stableLaneDrops()`'s comment in `WorldView.jsx`), the
  puddle rides along with the right bottle automatically, so the
  `atStation` gate is no longer needed to prevent that and can be
  reserved for the drip alone. Since puddle existence is no longer
  limited to the single narrow `atStation` window, more than one bottle
  can be overflowing at once (one still carrying an old puddle down the
  belt, another freshly overflowing at the station) — each now gets its
  own position cache, keyed by its index in the `bottles` array, rather
  than the single shared cache a single-bottle-at-a-time design could
  get away with.

  This design went through many rejected/reset rounds live with Mai
  before landing here (an all-red fill, animated drip marks, a spreading
  multi-blob cluster, single growing puddle shapes, and — after this
  version's own first pass — a vertically-stacking pool that read as
  water stuck to a bottle's side) — see `CLAUDE.md`'s 2026-09-30 dated
  work log for the full iteration history and each specific rejection
  reason, worth reading before changing this again. Two more from the
  very long end of that same session: enough overflow in a bounded gap
  packed hundreds of overlapping small circles close enough together
  that the whole cluster visually read as one solid filled shape anyway
  (`MIN_DROP_SPACING` now enforces a minimum center-to-center distance
  within a row; once a row is packed that densely, further overflow
  spills into additional rows — see the 2026-10-01 entry further below
  for why this replaced an earlier radius-growth signal). And an
  evenly-spaced row of
  drops spanning a wide-open gap (nothing nearby to bound it) read as an
  artificial, mechanical grid rather than real spilled water — a small
  deterministic `jitter()` now perturbs each drop's position, scaled to a
  safe fraction of its own slot so it can never reintroduce the
  overlap problem the spacing fix above just solved.

  One more, found into 2026-10-01 after an exceptionally long
  investigation (see `CLAUDE.md`): `laneDrops()` is a pure function of
  `(amount, centerX, bounds)`, and `bounds` comes from whichever bottles
  currently happen to be near the station — recomputed fresh every
  render, with zero memory of the previous layout. Since bottles keep
  passing near the station during ordinary operation regardless of
  whether anything is actually accumulating, the *entire* floor-spill
  layout kept reshuffling every time a nearby bottle merely moved, even
  with `floorSpill` sitting perfectly still (e.g. well after an attack
  had been stopped) — read as "the water keeps moving and coming back,"
  and it did, literally, just not for any data-driven reason.
  `stableLaneDrops()` caches the last-computed layout and only
  recomputes on `amount` growth (`RECOMPUTE_THRESHOLD`) — **a first
  version also recomputed whenever the cached layout would spill outside
  the current bounds, which still wasn't the fix**: in ordinary operation
  `MOTOR` cycles bottles past the station continuously and on its own (a
  bottle's `LEVEL` sensor autonomously drives it, independent of
  `NOZZLE_MAINTENANCE`), so bounds narrow and widen on a short repeating
  cycle whether an attack is running or not. Every narrowing pass
  legitimately violated the cached layout by that rule and recomputed
  into a cramped one — the layout never actually settled. Bounds are no
  longer a recompute trigger in either direction, full stop; a passing
  bottle may very occasionally overlap a now-stale layout, which is a far
  smaller problem than a puddle that never holds still. Verified with
  regression tests covering widening, narrowing, and repeated near/far
  cycling, all asserting byte-identical drop positions throughout.
- **A false positive this design has to guard against:** `fillLevel` can
  briefly exceed `BOTTLE_CAPACITY` by up to one `FILL_RATE` increment
  under perfectly normal operation, not just under attack — `LEVEL` for a
  given scan reflects the *previous* scan's `fillLevel` (`worldSim.js`'s
  `getSensors()` runs before that scan's `advance()`, §3.2.1), so the one
  scan that finally pushes a bottle from just-under to just-over capacity
  still had `NOZZLE` on. That overshoot self-corrects on the very next
  scan (`LEVEL` trips, `NOZZLE` turns off) and isn't an attack, so the
  overflow visual triggers on `fillLevel > BOTTLE_CAPACITY + FILL_RATE`,
  not any excess at all — a threshold only a *sustained* force (held open
  scan after scan) can cross.
- **Scope, deliberately narrow for this pass:** only `MOTOR`/`NOZZLE`
  (Coils). The Discrete Inputs (`LEVEL`/`CONTACT`) are a different threat
  category — a genuinely faulty/lying sensor, not a forceable output —
  and stay out of scope here per Puys' 2026-09-28 reply (the earlier
  `DISCRETE_INPUT` request is no longer mandatory). May be revisited
  separately if a future attack scenario specifically needs sensor-side
  deception.
- **Floor spill, an addendum caught during review:** `NOZZLE_MAINTENANCE`
  holding `NOZZLE` open doesn't require a bottle to be at the station —
  with none present, `worldSim.js` sprays onto the floor instead
  (a floor puddle — see below — rather than silently doing nothing).
  Only reachable under a maintenance-mode force: ordinary operation
  never has `NOZZLE` true without `CONTACT` also true, since the state
  machine's `FILLING` state requires it, so unlike the bottle case
  there's no one-tick false-positive to guard against here — any floor
  puddle existing at all is already attack-only.
- **Floor puddles travel with the belt too (2026-10-01, Mai's feedback):**
  originally a single scalar accumulator (`floorSpill`) with no
  position, rendered permanently fixed under the nozzle — which looked
  wrong once the bottle-side puddle started traveling with a departing
  bottle (the section above): "水がずっと定位置に固定されてるのがよく
  わからない." A floor puddle physically sits on the belt's own surface
  exactly like a bottle sits on top of it, so it should travel under the
  same condition. `worldSim.js` now tracks `floorPuddles`, an array of
  `{ position, amount }` (`getState()`/`state_update`'s `floorPuddles`
  field, replacing the old scalar `floorSpill`) — `advance()`'s move step
  advances each one's `position` by `CONVEYOR_SPEED` under `MOTOR`,
  exactly like a bottle, and the discharge step drops any that exit past
  `CONVEYOR_LENGTH`, also exactly like a bottle. An array rather than a
  single value because a puddle that can now move away from the station
  means a later spray with nothing there to catch it starts a genuinely
  new puddle (`_floorPuddleAtStation()`, mirroring `_bottleAtStation()`)
  rather than reaching back into one that's already moved on. Rendered
  the same way as the bottle case above — a drip falling from the nozzle
  tip (there's no bottle mouth to fall from here) plus spreading small
  water-drop circles per puddle, each now anchored at that puddle's own
  (potentially moving) position via the same relative-`dx` caching the
  bottle puddles use, instead of a single fixed anchor at the station.
  The falling drip itself stays pinned to the nozzle's fixed position
  regardless (same split as the bottle case: existing puddles travel,
  but water landing right now always lands at the nozzle).
- **Overflow growth must never plateau, 2026-10-01:** the radius-growth
  "still accumulating" signal above (`MIN_DROP_SPACING`/old
  `SATURATED_DROP_MAX_R`) was itself Mai's next complaint — "ある程度の
  量になると増えなくなる" (once it reaches a certain amount, it stops
  increasing). The honest cause: an asymptotic approach to ANY fixed
  cap is, by construction, eventually imperceptible no matter how the
  curve is tuned — the bug wasn't the specific curve, it was having a
  cap at all. Asked how she pictured the overflow actually escaping once
  a gap between bottles fills up, she confirmed: it should spill out
  past the lane's own edges (front/back), the way a real puddle
  overflowing a bounded trough spills over its sides. `laneDrops()`'s
  boxed-in branch now stacks genuinely additional ROWS once
  `maxFittingDrops` (the row's own capacity) is exceeded, rather than
  growing each existing drop's radius — a hard linear addition
  (`rowIndex = Math.floor(i / maxFittingDrops)`) with no ceiling short
  of `MAX_LANE_DROPS` (a pure rendering-cost safety net, not a visual
  cap). Every row beyond the first grows `dy` only in ONE direction
  (below the belt, via `OVERFLOW_ROW_OFFSET`/`OVERFLOW_ROW_GAP`) rather
  than alternating above and below it: going the other way (upward,
  toward where bottles are drawn) risks exactly the earlier-rejected
  "water climbing the bottle's own side" look (§ above, the
  vertically-stacking pool from the 2026-09-30 session) — reading
  unambiguously as spilling off the conveyor's edge avoids that entirely.
  A single-row amount still spreads edge-to-edge across the whole
  available gap using its own count as the column count (reproducing the
  pre-existing single-row behavior exactly); only once there's genuine
  overflow into a second row do all rows switch to sharing the same
  fixed `maxFittingDrops` columns, so rows stack directly on top of each
  other instead of each independently re-spreading at a different
  column count. Verified: existing tests reworked to check spacing
  *within* each row rather than across all drops regardless of row (two
  drops in different rows are already far apart vertically, so their
  horizontal distance alone says nothing about overlap), plus a new test
  confirming strictly more distinct rows exist at an extreme overflow
  amount than at a moderate one — directly exercising the "never stops
  growing" property rather than just its absence of a specific old bug.
- **A lone puddle's spread stays local, 2026-10-05:** `laneBounds()`
  defaults `minX`/`maxX` to the conveyor's own far edges when there's no
  real neighboring bottle on a side, and the boxed-in row-stacking above
  used that directly — so a large enough amount with no actual neighbor
  spread evenly across the ENTIRE conveyor, including right next to
  totally unrelated bottles several spawn-intervals away (found live,
  screenshot-verified by Mai: belt stopped, one bottle actually
  overflowing). `laneDrops()` now also clamps to a fixed
  `LOCAL_SPREAD_HALF_WIDTH` (90px, the same scale bottles normally spawn
  apart) centered on the puddle's own position, taking whichever bound is
  tighter — a real close neighbor still squeezes it correctly, but an
  absent one no longer lets it sprawl across the belt. The "never stop
  growing" row-stacking above is unaffected: it still keeps adding rows
  for any amount, just within this bounded width.
- **`MOTOR_MAINTENANCE`'s own attack, 2026-10-05 — underfilling, not
  overfilling:** symmetric to the `NOZZLE_MAINTENANCE` overflow attack
  above, but for product *quality* rather than quantity, and a closer
  real-world match to Stuxnet than the overflow attack is: Stuxnet didn't
  just flip an actuator, it manipulated Natanz's centrifuge rotor speed
  to degrade the *grade* of the uranium actually produced, while
  replaying 21 seconds of recorded normal sensor values back to operators
  so nothing looked wrong ("To Kill a Centrifuge",
  cyber-peace.org/wp-content/uploads/2013/06/To-kill-a-centrifuge.pdf).
  `attacks/force_maintenance_underfill.py` reproduces that shape here:
  engages `MOTOR_MAINTENANCE` and continuously forces `MOTOR=1`,
  overriding the state machine's normal MOTOR=false-while-`FILLING`
  behavior that holds a bottle still long enough to fill. Doesn't touch
  `RUN` directly — but `MOTOR_MAINTENANCE` means `RUN` loses all effect
  on `MOTOR` for as long as this runs: `RUN` itself still reads
  correctly, but an operator's Stop button silently stops doing anything
  to the belt (Mai, testing live, 2026-10-05 — confirmed against
  `softPlc.js`'s `tick()`: `MOTOR_MAINTENANCE` skips its re-assert line
  unconditionally, so a freshly-computed `MOTOR: false` from `RUN=0` is
  never applied). Not perfectly stealthy, then — an operator who actually
  presses Stop and watches the belt would notice — but `RUN`/the HMI's
  own displayed state never lies, and the degraded product is the
  primary, harder-to-notice effect. The station's sensor window
  (`worldSim.js`'s
  `_bottleAtStation()`) is exactly one `CONVEYOR_SPEED` step wide (§3.2),
  so under this attack every bottle gets dragged out after exactly one
  scan's `FILL_RATE` — `LEVEL` never trips once, no matter how many
  bottles pass through. This is also the first attack to actually reach
  the MOTOR-and-NOZZLE-both-true case the physics engine's `advance()`
  previously only guarded against in a comment (fixed 2026-10-05, found
  by code review of the `NOZZLE_MAINTENANCE` overflow work before this
  attack existed): `computeOutputs()` alone never sets both true in the
  same tick, but independently forcing `MOTOR_MAINTENANCE` while the
  state machine's own `FILLING` state sets `NOZZLE=1` does exactly that.
  `advance()` now snapshots which bottle is at the station *before* the
  move step runs, so the fill always lands on the right one even as it's
  simultaneously being dragged away. Verified end-to-end (not just
  predicted): `backend/test/worldSim.test.js` drives `SoftPlc` and
  `WorldSim` together the same way `server.js` wires them and confirms
  `LEVEL` never trips across many simulated bottles, each picking up some
  water but never a full load.
- **A third maintenance-mode attack, 2026-10-07 — freeze, an
  availability failure rather than quantity or quality:** Mai asked what
  attacks are actually realistic in the field before picking this
  direction, and settled on TRITON/TRISIS (2017, a Saudi petrochemical
  plant) as the precedent: that attack targeted a Safety Instrumented
  System's own automatic corrective reaction (the trip that would
  otherwise shut the process down once a monitored condition went
  unsafe), not a process actuator directly.
  `attacks/force_maintenance_freeze.py` reproduces that shape
  structurally — not by disabling a safety trip specifically, since this
  plant doesn't model one, but by disabling the state machine's own
  routine corrective action instead: engages `MOTOR_MAINTENANCE` and
  continuously forces `MOTOR=0`, the mirror image of the underfill
  attack above. A bottle that finishes filling would normally be moved
  away immediately (§6's `CONTACT && LEVEL` -> `IDLE` -> `MOTOR=true`
  transition); with the re-assert suspended, it never moves, and
  `worldSim.js` only spawns a replacement bottle while `MOTOR` is on, so
  the entire line freezes solid rather than just jamming at the station.
  Same `RUN`-blindness as the other two maintenance-mode attacks —
  `RUN` is never written, so it keeps reading exactly as the operator
  left it, and this attack is therefore completely invisible to
  `tamperWarning` (§6.2), which only watches `RUN` write-rate. Honesty
  check, matching the underfill attack's own caveat: this is *not*
  stealthy the way underfill is — a motionless, full bottle is plainly
  visible in the frontend's World View. What's hidden is specifically
  which register would betray it to anything monitoring Modbus traffic
  alone: none of them do, since `RUN` never moves and
  `MOTOR_MAINTENANCE` isn't watched by anything. Verified end-to-end
  (not just predicted): `backend/test/worldSim.test.js` seeds a bottle
  already full at the station and confirms it never moves and no
  replacement ever spawns across many simulated ticks, plus a live
  check against a running server (a real bottle filled normally, then
  froze in place with `LEVEL`/`CONTACT`/`RUN` all unchanged for 2s of
  forced ticks, zero new `CONTACT` pulses).

## 7. Deployment (Docker)

A single multi-stage `Dockerfile` at the repo root (build context = repo
root, since it needs both `frontend/` and `backend/`):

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
  (the `attacks/` scripts, the `client/` GTK prototype), not for the
  web UI.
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

## 9. Attack Scripts & Known Limitations

### 9.1 Attack Scripts (`attacks/`)

The original `attacks/` scripts (Python 2) don't run as-is, but more
importantly, 3 of the 4 (`move_and_fill.py`, `never_stop.py`,
`stop_and_fill.py`) depended on writing directly to `LEVEL`/`CONTACT`
(sensor spoofing). That only worked because the original `modbus.py`
backs Coils/Discrete Inputs/Holding Registers/Input Registers with the
*same* shared `ModbusSequentialDataBlock` — so a Holding Register write
(the only write function code the scripts actually use) leaks straight
through to what a Discrete Input read returns. **This is not a
Modbus-protocol vulnerability; it's an implementation bug in the
original server.** The Modbus spec has no write function code that
targets a Discrete Input at all (05/15 write Coils, 06/16 write Holding
Registers only) — a real, standards-compliant Modbus device cannot have
a writable DI, full stop, and staying standards-compliant is the whole
point of this being a genuine, attackable Modbus TCP target (§3.3).
Deliberately reintroducing that bug to keep the old scripts working
would break both that standards-compliance goal and the DI/CO
separation described in §4.

`LEVEL`/`CONTACT` stay genuine Discrete Inputs. The 3 sensor-spoofing
scripts are replaced by attacks against the surface that's actually real
here:

- `stop_all.py` — `RUN=0` flood, a direct port of the original; a
  legitimate Coil write, works unchanged. Plant halted (DoS).
- `deny_stop.py` — `RUN=1` flood, replacing `never_stop.py`'s intent.
  Not sensor spoofing; just out-racing any legitimate Stop command from
  the HMI, since whichever write lands most recently before the next
  scan wins. Denial of operator control, not denial of service.
- `force_coil_lie.py` — `MOTOR`/`NOZZLE` force-write flood, replacing
  `move_and_fill.py`/`stop_and_fill.py`. Has **zero effect on the
  physical simulation**: `worldSim.advance()` only ever runs off the
  value `softPlc.tick()` just freshly computed (§6.1), never off
  whatever a Modbus write landed mid-scan — Node's single-threaded event
  loop makes this deterministic, not a timing race. What this attack
  *does* demonstrate: a real, standards-compliant scan-cycle PLC
  self-heals a naive Coil-force attack within one scan — a genuine,
  documented ICS mitigation pattern — while still leaking a transient
  (≤100ms) false reading to anything polling that Coil directly over
  Modbus. Good teaching material either way: it shows both a working
  exploit path (`RUN`) and a specific reason a superficially similar one
  doesn't work. (A *plain* forced write is the operative word: §6.4's
  maintenance-mode Coils are what actually close this gap — see the next
  bullet.)
- `force_maintenance_overflow.py` — no original counterpart. Engages
  `NOZZLE_MAINTENANCE` (§6.4) before forcing `NOZZLE`, so the forced value
  survives the scan cycle's re-assert instead of reverting like
  `force_coil_lie.py`'s does — this is the actual overflow scenario
  originally requested (Maxime Puys, 2026-09-25 progress meeting),
  reproduced for real once the maintenance-mode bypass exists.
- `disrupt_spawn.py` — `RUN` on/off toggle flood, no original
  counterpart. Rapidly toggling `RUN` visibly disrupts bottle spacing:
  `worldSim.js`'s bottle-spawn timer (`_tickCount`) advances every scan
  regardless of `MOTOR`, decoupled from whether the conveyor is actually
  moving. Continuous `RUN=1` gives a steady spawn interval; toggling
  `RUN` gives an irregular, *longer* one — the opposite of the naive
  hypothesis that bottles would bunch up closer together. The conveyor
  motor simply isn't running for roughly half of every toggle cycle, so
  arrivals end up slower and irregular, not closer together. Same
  broader point as the `RUN=1` flood above: unlike the MOTOR/NOZZLE
  case, abusing a legitimate Coil (`RUN`) has a real, measurable effect
  on the physical process.
- `recon.py` — read-only reconnaissance, the only one of the five that
  sends zero writes. Polls all five registers and logs every change with
  a timestamp, demonstrating that Modbus TCP's lack of authentication
  makes the entire process observable to anyone who can reach `:502`,
  with no active attack (and no trace on the plant/operator side)
  required at all. Complements the four write-based attacks above with
  the reconnaissance phase that typically precedes them in a real ICS
  intrusion.
- `deny_stop_authenticated.py` — the mbaps (§6.3) counterpart to
  `deny_stop.py`: floods `RUN=1` against `:802` using a valid `Operator`
  certificate. Demonstrates that mutual TLS answers *who* is writing,
  not *how often* — every write is accepted at the Modbus level, and
  only `tamperWarning` (§6.2) catches it, since that check runs on the
  shared register state regardless of which port or identity a write
  arrived through.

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

### 9.3 Attack-Surface Usability

Standalone attacker-facing documentation exists at `REGISTER_MAP.md`
(register map, control logic, and what's known to work/not work — no
design history, unlike this file), aimed at (future) students writing
their own attack scripts against this simulator.

Multi-instance support (letting several students each get their own
isolated simulator instance) was raised and explicitly deferred as
speculative — not needed for the current single-instance scope, revisit
only if an actual multi-student deployment need comes up.

## 10. References

- Original simulator: [drakes00/virtuaplant](https://github.com/drakes00/virtuaplant)
  (`plants/bottle-filling/`: `world.py`, `modbus.py`, `hmi.py`, `attacks/`)
- `modbus-serial`: [yaacov/node-modbus-serial](https://github.com/yaacov/node-modbus-serial)
