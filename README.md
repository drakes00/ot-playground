# VirtuaPlant Web

A browser-based reimplementation of [VirtuaPlant](https://github.com/drakes00/virtuaplant),
an ICS/SCADA teaching simulator (bottle-filling plant), built for an
internship at LIMOS (UMR CNRS 6158), Université Clermont Auvergne.

Read `ARCHITECTURE.md` for the full system design and `CLAUDE.md` for
implementation conventions/constraints before making changes.

## Status (2026-09-10)

Design phase mostly complete (Week 1–2 of the internship schedule).
Backend scaffolding started and verified:

- `backend/src/softPlc.js` — the control-logic state machine and register
  store (`ARCHITECTURE.md` §6/§6.1). Unit-tested, all 6 cases passing
  (`npm test` inside `backend/`), no external dependencies needed for
  this part.
- `backend/src/server.js` — wires the Soft-PLC to a Modbus TCP server
  (`modbus-serial`) and a WebSocket server (`ws`). Verified end-to-end
  with `backend/test/manual-modbus-check.js` (all 7 checks passed,
  2026-09-10) — including the §6.1 write-semantics behavior (a forced
  write to `MOTOR`/`NOZZLE` reverts within one scan tick, `RUN` sticks).
- `frontend/` — not started (Week 4).
- Not yet done: GitHub repo creation / `git init` (Week 2), World
  Simulation (Week 3).

## Getting started (backend)

```
cd backend
npm install
npm test    # softPlc.js state-machine unit tests
npm start   # Modbus TCP on :502, WebSocket on :3000
```

## Layout

See `CLAUDE.md`'s "Repository layout" section.
