# Operator client (prototype)

A standalone GTK3 desktop client that talks to this project's Modbus
TCP server (`:502`, unit ID 1) directly — no browser, no WebSocket,
independent of `frontend/`. This is the Linux-native counterpart to the
original VirtuaPlant's `hmi.py`
(`../../virtuaplant/plants/bottle-filling/hmi.py`), rebuilt against this
project's real register map (see `../REGISTER_MAP.md`): Coils/Discrete
Inputs over actual Modbus function codes, not the original's single
holding-register block.

**Status: prototype**, built 2026-10-08 to explore what a native
operator terminal looks like alongside the web HMI, not a finished
deliverable.

## Setup

Uses [uv](https://docs.astral.sh/uv/), same as `attacks/`:

```
uv sync
```

`pygobject` needs GTK3's native libraries to build against — on Linux,
install your distro's GTK3 + GObject-introspection dev packages first
(e.g. Debian/Ubuntu: `sudo apt install libgirepository1.0-dev
gobject-introspection libcairo2-dev pkg-config python3-dev gir1.2-gtk-3.0`).
On macOS (for development only — this is meant to run on Linux):
`brew install gtk+3 pygobject3 gobject-introspection pkg-config`.

Run with:

```
uv run python3 hmi_client.py [--host 127.0.0.1] [--port 502]
```

If the backend logged a fallback to `:5020` (Linux, `npm start` run
directly rather than via Docker), pass `--port 5020`.

**Over mbaps instead of plain Modbus:** pass `--secure` to connect to
`secureModbusServer.js`/`:802` (ARCHITECTURE.md §6.3) with mutual TLS,
authenticated as Operator, instead of the plain `:502` server (default
port becomes 802 automatically unless `--port` is also given):

```
uv run python3 hmi_client.py --secure [--certs-dir ../backend/certs]
```

Needs `../backend/certs/generate-certs.sh` run first and the backend
started with `MODBUS_SECURITY_ENABLED=true` — see the root
`README.md`'s mbaps section. `--secure` doesn't change which Coils this
client can write (mbaps authenticates identity, not specific
registers); it only changes how the connection itself is
authenticated.

## Tests

`common.py` (the connection helper and register map `hmi_client.py`
imports) has a unit test suite that doesn't touch GTK at all, so it
runs without `pygobject`/GTK3 installed:

```
uv sync --no-install-package pygobject
uv run --no-sync pytest
```

Covers `connect()` against a mocked Modbus client, plus a check that
`common.py`'s register addresses still match
`../backend/src/registers.js` (hand-kept in sync; this is what catches
drift). Not currently wired into CI — unlike `attacks/`, installing
this directory's real dependency (`pygobject`) needs GTK3's native dev
libraries, which a CI runner would need extra setup to provide; run the
suite locally instead.

## What it does

Mirrors the original `hmi.py`'s status layout and polling loop (1s),
against this project's actual Coils/Discrete Inputs:

- Status display: bottle in position (`CONTACT`), nozzle (`NOZZLE`),
  motor (`MOTOR`), level sensor (`LEVEL`), process state (`RUN`),
  connection status — same six rows as the original.
- Run/Stop buttons, writing `RUN`.

**Deliberately missing vs. the original: Open/Close Nozzle and
Start/Stop Conveyor buttons.** The original had these, but
`MOTOR`/`NOZZLE` are recomputed unconditionally every ~100ms scan from
`RUN`/`CONTACT`/`LEVEL` (CLAUDE.md constraint #6) — a direct write
reverts before this client's own 1s poll could ever show it, the same
transient-write effect `attacks/force_coil_lie.py` demonstrates
(verified: ARCHITECTURE.md §9). `frontend/src/Hmi.jsx` made the same
call already, for its own reasons; this client's first draft (2026-10-08)
ported the original's 4 buttons anyway without checking that against
this project's actual control model, then removed them once that was
caught.

New, not in the original or in `frontend/src/Hmi.jsx`:

- **Motor Maintenance / Nozzle Maintenance status rows**, showing
  whether `MOTOR_MAINTENANCE`/`NOZZLE_MAINTENANCE` (ARCHITECTURE.md
  §6.4) is currently active. Unlike `MOTOR`/`NOZZLE`, the scan loop
  never re-asserts these, so a write here genuinely sticks.
- **Clear Motor Maintenance / Clear Nozzle Maintenance buttons**,
  writing `False` to those Coils, behind a confirmation dialog (this is
  an operationally significant override, not a toggle to click by
  accident). Until now the only way to clear them was
  `attacks/reset_maintenance.py` — a raw, unauthenticated write with no
  operator-facing UI and no record of who did it or when, "no different
  from what an attacker could do" (its own docstring).
- **A timestamped audit log** (`operator_actions.log`, also printed to
  stdout) of every write this client makes — which Coil, what value,
  when, and whether it succeeded. Closes the "no record" half of the
  gap above; the "still unauthenticated" half is now closed too via
  `--secure` (mbaps, mutual TLS as Operator — see above), though mbaps
  authenticates the connection as a whole, not the maintenance Coils
  specifically.
- Write failures (e.g. the server drops the connection mid-click) are
  now surfaced in the Connection Status row and logged, instead of
  being silently swallowed.

## What it deliberately does not do

- No attack logic — this is an operator tool, not a replacement for
  `attacks/`.
- No reimplementation of the original's five-separate-Modbus-server
  topology or its holding-register-for-everything design — see
  `../CLAUDE.md`'s "What not to do" for why both are intentionally not
  reproduced here either.
