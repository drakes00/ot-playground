# VirtuaPlant Web

A browser-based reimplementation of [VirtuaPlant](https://github.com/drakes00/virtuaplant),
an ICS/SCADA teaching simulator, built for an internship at LIMOS
(UMR CNRS 6158), Université Clermont Auvergne. It provides simulated
industrial targets for security teaching. This repository contains the
simulators only, not attack tooling beyond the example scripts of the plant.

## Scenarios

Each scenario is self-contained: its own backend, frontend, Dockerfile and
documentation. They share no code and can be built and run independently.

| Scenario | Protocol | Folder | Start here |
|---|---|---|---|
| Bottle-filling plant | Modbus TCP (port 502), WebSocket GUI (port 3000) | `scenarios/plant/` | `scenarios/plant/README.md` |
| Car with ECUs on a CAN bus | SocketCAN (`vcan0`, `vcanbus`), WebSocket GUI (port 3000) | `scenarios/car/` | `scenarios/car/README.md` |

Both GUIs use port 3000, so run one scenario at a time on a machine.

## Quick start

```
docker build -t virtuaplant-web scenarios/plant
docker run -d --name plant -p 502:502 -p 3000:3000 virtuaplant-web

docker build -t virtuaplant-car scenarios/car
docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 virtuaplant-car
```

Then open `http://localhost:3000`.

## Repository layout

```
scenarios/
  plant/    backend/ frontend/ attacks/ client/ Dockerfile ARCHITECTURE.md REGISTER_MAP.md
  car/      backend/ frontend/ Dockerfile ARCHITECTURE.md CAN_MATRIX.md
.github/workflows/    one workflow per component
CLAUDE.md             conventions and constraints for contributors
TESTING.md            validation checklist for both scenarios
```

## Author

Mai Igarashi — [GitHub](https://github.com/m41-o)
