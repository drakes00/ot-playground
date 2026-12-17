# VirtuaPlant Web

A browser-based reimplementation of [VirtuaPlant](https://github.com/drakes00/virtuaplant),
an ICS/SCADA teaching simulator (bottle-filling plant), built for an
internship at LIMOS (UMR CNRS 6158), Université Clermont Auvergne.

Read `ARCHITECTURE.md` for the full system design and `CLAUDE.md` for
implementation conventions/constraints before making changes.

A second scenario, a car whose ECUs talk over CAN, is being designed in
`car/` (draft, no code yet). See `car/ARCHITECTURE.md`.

## Status (2026-09-11)

Backend (Soft-PLC, World Simulation, Modbus TCP + WebSocket server) and
frontend (World View + HMI) are both implemented and verified end-to-end,
including as a single Docker image. Automated tests exist on both sides
(`backend/test`, `frontend/src/**/*.test.*`), and `attacks/` has working
Python attack scripts against the Modbus TCP server. See `CLAUDE.md`'s
status section for details.

## Getting started

**Backend + frontend dev servers (two terminals):**

```
cd backend && npm install && npm test && npm start   # Modbus TCP on :502, WebSocket+HTTP on :3000
cd frontend && npm install && npm run dev             # Vite dev server, proxies to the backend WebSocket
```

Open the frontend dev server's URL (typically `http://localhost:5173`).

On Linux, binding `:502` directly (not via Docker) needs root — ports
`<=1024` aren't bindable by a regular user. `npm start` falls back to
`:5020` automatically in that case; watch the `[modbus]` log line for
which port it actually bound.

**Single Docker image (backend + built frontend):**

```
docker build -t virtuaplant-web .
docker run -d --restart=unless-stopped -p 502:502 -p 3000:3000 virtuaplant-web
```

Then open `http://localhost:3000` — the backend serves the built
frontend directly, no separate dev server needed.

`--restart=unless-stopped`: this is meant to keep running unattended
while students attack it, so an unexpected crash (a bug, not one of the
protocol-level attacks the Modbus server is supposed to survive) should
self-heal in a couple seconds rather than sit down until someone notices
and restarts it by hand. See ARCHITECTURE.md §9 for why this is
deliberately a process restart, not an in-process
`uncaughtException`/`unhandledRejection` safety net — the reasoning
there is on the tick handler in `backend/src/server.js`.

Just trying it out rather than deploying it? `--rm` auto-removes the
container on exit, which is convenient for a quick local test — but it
can't be combined with `--restart` (Docker rejects the combination
outright), so use one or the other, not both:

```
docker run --rm -p 502:502 -p 3000:3000 virtuaplant-web
```

**mbaps (MODBUS/TCP Security, `:802`) — opt-in, not on by default:**
`secureModbusServer.js` (ARCHITECTURE.md §6.3) only starts if certs
exist *and* it's turned on. Both certs and the on/off switch are the
*image build*'s concern, not `docker run`'s — generate the certs
**before** building, so `docker build` bakes them into the image:

```
backend/certs/generate-certs.sh   # once; *.key/*.crt are gitignored, not in a fresh clone
docker build -t virtuaplant-web .
docker run -d --restart=unless-stopped \
  -p 502:502 -p 3000:3000 -p 802:802 \
  -e MODBUS_SECURITY_ENABLED=true \
  virtuaplant-web
```

Skip the cert step and `-e`/`-p 802` and the container runs exactly as
above, just without mbaps — `:802` never opens, logged as a one-line
`[mbaps]` warning rather than a crash. See `attacks/README.md`'s mbaps
scripts for how to then test it.

**Attack scripts** (against either of the above): see `attacks/README.md`.
Writing your own instead of using those? See `REGISTER_MAP.md` — the
register map and control logic on their own, no design history.

## Layout

See `CLAUDE.md`'s "Repository layout" section.

## Author

Mai Igarashi — [GitHub](https://github.com/m41-o)
