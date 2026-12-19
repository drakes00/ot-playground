# car frontend

React + Vite (plain JavaScript). The GUI of the car scenario: one view,
`src/components/CarView.jsx` (with `TopView.jsx`, the follow-camera top view of the car), driven by the `state_update` snapshots that
`../backend/server.py` pushes over a WebSocket (message format and commands:
`../ARCHITECTURE.md` section 7). It renders only; the simulation and the CAN
bus are in the backend.

`src/hooks/useSimulationSocket.js` owns the WebSocket connection
(auto-reconnecting). It is a copy of the plant frontend's hook: the two
scenarios are kept independent on purpose.

## Getting started

```
npm install
npm run dev      # Vite dev server; the backend WebSocket is expected on port 3000 of the same host
npm test
npm run lint
npm run build    # output in dist/, served by the backend (../Dockerfile copies it to public/)
```

Set `VITE_WS_URL` (for example `ws://localhost:3000`) to point the dev server
at a backend on another address.
