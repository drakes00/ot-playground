# Operator clients

Two standalone clients that talk to this project's Modbus TCP server
(`:502`, unit ID 1) directly — no browser, no WebSocket, independent of
`frontend/`. Both use the project's real register map (see
`../REGISTER_MAP.md`): Coils/Discrete Inputs over actual Modbus function
codes.

- `hmi_client.py`: a GTK3 desktop client.
- `operator_cli.py`: a headless terminal client with the same
  functionality, for environments with no display (e.g. the MITM
  topology under `../mitm/`).

## Setup

Uses [uv](https://docs.astral.sh/uv/):

```
uv sync
```

`pygobject` needs GTK3's native libraries to build against — on Linux,
install your distro's GTK3 + GObject-introspection dev packages first
(e.g. Debian/Ubuntu: `sudo apt install libgirepository1.0-dev
gobject-introspection libcairo2-dev pkg-config python3-dev gir1.2-gtk-3.0`).
On macOS (for development only — this is meant to run on Linux):
`brew install gtk+3 pygobject3 gobject-introspection pkg-config`.

Run the GTK client with:

```
uv run python3 hmi_client.py [--host 127.0.0.1] [--port 502]
```

Or the headless client, for a terminal with no display:

```
uv run python3 operator_cli.py [--host 127.0.0.1] [--port 502]
```

If the backend logged a fallback to `:5020` (Linux, `npm start` run
directly rather than via Docker), pass `--port 5020`.

**Over mbaps instead of plain Modbus (GTK client only):** pass `--secure`
to connect to `secureModbusServer.js`/`:802` (ARCHITECTURE.md §6.3) with
mutual TLS, authenticated as Operator, instead of the plain `:502` server
(default port becomes 802 automatically unless `--port` is also given):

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

`common.py` (the connection helper and register map both clients import)
has a unit test suite that doesn't touch GTK at all, so it runs without
`pygobject`/GTK3 installed:

```
uv sync --no-install-package pygobject --no-install-package pycairo
uv run --no-sync pytest
```

Covers `connect()` against a mocked Modbus client, plus a check that
`common.py`'s register addresses still match
`../backend/src/registers.js` (hand-kept in sync; this is what catches
drift). This test suite is not wired into CI: installing `pygobject`
needs GTK3's native dev libraries, which a CI runner would need extra
setup to provide; run it locally instead.

## What each client does

Both poll the register table (1s) and show:

- Status display: bottle in position (`CONTACT`), nozzle (`NOZZLE`),
  motor (`MOTOR`), level sensor (`LEVEL`), process state (`RUN`),
  connection status.
- Run/Stop, writing `RUN`.
- Motor Maintenance / Nozzle Maintenance status rows, showing whether
  `MOTOR_MAINTENANCE`/`NOZZLE_MAINTENANCE` (ARCHITECTURE.md §6.4) is
  currently active. Unlike `MOTOR`/`NOZZLE`, the scan loop never
  re-asserts these, so a write here genuinely sticks.
- Clear Motor Maintenance / Clear Nozzle Maintenance, writing `False` to
  those Coils, behind a confirmation (this is an operationally
  significant override, not a toggle to click by accident).
- A timestamped audit log (`operator_actions.log`, also printed to
  stdout) of every write the client makes — which Coil, what value,
  when, and whether it succeeded.
- Write failures (e.g. the server drops the connection mid-write) are
  surfaced in the Connection Status row and logged, instead of being
  silently swallowed.

`MOTOR`/`NOZZLE` are not directly writable from either client: they are
recomputed unconditionally every ~100ms scan from `RUN`/`CONTACT`/`LEVEL`
(CLAUDE.md constraint #6), so a direct write would revert before either
client's own 1s poll could ever show it — see ARCHITECTURE.md §9.1.

## What neither client does

- No attack logic — these are operator tools.
- No reimplementation of the original's five-separate-Modbus-server
  topology or its holding-register-for-everything design — see
  `../CLAUDE.md`'s "What not to do" for why both are intentionally not
  reproduced here either.
