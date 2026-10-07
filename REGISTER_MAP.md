# Register Map & Target Reference

This is for anyone writing a Modbus TCP attack script against this
simulator — you don't need to read `ARCHITECTURE.md` (the design
rationale for people building the system) first. Everything you need to
attack the target is on this page.

## Connecting

- **Port 502**, standard Modbus TCP, wherever this is deployed.
- **Unit ID: 1** (fixed).
- No authentication, no encryption — real, unprotected Modbus TCP, same
  as most deployed ICS equipment. This is intentional, not a limitation.
- The language you write your script in doesn't matter, only that it
  speaks Modbus TCP — any client library works (`pymodbus` in Python,
  `modbus-serial` in Node.js, etc.).

## Register map

| Tag | Modbus object | Address | Access | Meaning |
|---|---|---|---|---|
| `RUN` | Coil | 0 | Read/write | Operator start/stop command |
| `MOTOR` | Coil | 1 | Read/write | Conveyor motor on/off (computed, see below) |
| `NOZZLE` | Coil | 2 | Read/write | Fill nozzle open/closed (computed, see below) |
| `MOTOR_MAINTENANCE` | Coil | 3 | Read/write | Force-I/O override: while set, `MOTOR` is no longer recomputed (see below) |
| `NOZZLE_MAINTENANCE` | Coil | 4 | Read/write | Force-I/O override: while set, `NOZZLE` is no longer recomputed (see below) |
| `LEVEL` | Discrete Input | 0 | Read-only | Sensor: bottle full |
| `CONTACT` | Discrete Input | 1 | Read-only | Sensor: bottle in position |

Relevant function codes: FC1 (Read Coils), FC2 (Read Discrete Inputs),
FC5/FC15 (Write Coil(s)). There's no function code that writes a
Discrete Input on *any* compliant Modbus device — `LEVEL`/`CONTACT`
being read-only isn't a limitation of this target to route around, it's
how real Modbus works.

## The control logic you're attacking

A 100ms scan cycle (like a real PLC), computing a 3-state machine from
`RUN`/`CONTACT`/`LEVEL`:

| State | Condition | `MOTOR` | `NOZZLE` |
|---|---|---|---|
| STOPPED | `RUN=0` | 0 | 0 |
| IDLE | `RUN=1`, (`CONTACT=0` or `LEVEL=1`) | 1 | 0 |
| FILLING | `RUN=1`, `CONTACT=1`, `LEVEL=0` | 0 | 1 |

Every scan (every 100ms), the PLC re-reads `RUN`/`CONTACT`/`LEVEL` and
recomputes `MOTOR`/`NOZZLE` from that table — from scratch, unconditionally.

## What's known to work, and what isn't

- **`RUN` is a genuine, persistent operator input.** It's never
  recomputed by the scan — write it and it sticks until you (or the
  HMI) write it again. This is the actual point of leverage: flooding
  `RUN=0` halts the plant; flooding `RUN=1` overrides any legitimate
  Stop command within one scan (~100ms).
- **Writing `MOTOR`/`NOZZLE` directly reverts within one scan (≤100ms)**,
  because the table above gets recomputed unconditionally every cycle —
  same as forcing an output on a real scan-cycle PLC. Verified: this has
  *zero* effect on the physical simulation itself (a bottle still fills
  and discharges on schedule no matter how fast you flood these), only
  a transient false reading for anything polling that Coil directly.
- **...unless you set its `_MAINTENANCE` Coil first.** `MOTOR_MAINTENANCE`
  / `NOZZLE_MAINTENANCE` model a real PLC's maintenance/force-I/O
  feature (the kind Stuxnet abused): while one is set, the scan stops
  recomputing that specific output entirely, so whatever you write to
  `MOTOR`/`NOZZLE` next genuinely sticks instead of self-healing. This
  is the real point of leverage for a lasting physical effect — e.g.
  holding `NOZZLE` on past a full bottle for a genuine overflow, holding
  `MOTOR` on through the `FILLING` state so bottles never sit still long
  enough to actually fill, or holding `MOTOR` off so a full bottle is
  never moved away at all. Two-step write, every time:
  `_MAINTENANCE` Coil first, then the Coil you actually want to hold.
- **Writing `LEVEL`/`CONTACT` is not a thing** — there's no Modbus
  operation for it. If you've seen a *sensor-spoofing* attack against
  the original VirtuaPlant (writing what looks like a sensor register),
  that exploited a bug in that implementation's server (every register
  type backed by the same shared memory block), not a real Modbus
  protocol weakness — it has no equivalent here.

## Reference implementations

`attacks/` in this repo has several working Python scripts built on the
table above — `stop_all.py`, `deny_stop.py`, `force_coil_lie.py`,
`disrupt_spawn.py`, `force_maintenance_overflow.py`,
`force_maintenance_underfill.py`, `force_maintenance_freeze.py`, and the
read-only `recon.py` — see `attacks/README.md`. Not required reading:
everything on this page is enough to write your own, in any language,
from scratch.
