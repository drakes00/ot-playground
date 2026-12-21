# frontend

React + Vite (plain JavaScript). Two views over one WebSocket connection
to the backend (see `../ARCHITECTURE.md` §3.5/§3.6 and §5.2 for the
message format):

- **World View** (`src/components/WorldView.jsx`) — 2D SVG render of the
  physical process (conveyor, bottles, nozzle, sensor lamps), driven
  entirely by `state_update` WebSocket messages. Renders only — no
  simulation or control logic of its own (`../ARCHITECTURE.md` §2/§3:
  the backend is the single source of truth).
- **HMI** (`src/components/Hmi.jsx`) — Run/Stop control and a read-only
  table of the current register values. Manual override of individual
  actuators (MOTOR/NOZZLE) is intentionally out of scope.

`src/hooks/useSimulationSocket.js` owns the single WebSocket connection
(auto-reconnecting) that both views share, set up once in `App.jsx`.

## Getting started

```
npm install
npm run dev     # Vite dev server; talks to the backend's WebSocket on :3000
npm test        # Vitest + React Testing Library
npm run lint     # oxlint
npm run build    # production build (also what the root Dockerfile builds)
```

Run the backend (`cd ../backend && npm start`) alongside `npm run dev`
for a working app locally. See the root `README.md` for the single
Docker image that builds and serves this without a separate dev server.
