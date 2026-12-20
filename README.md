# OT Playground

[![Plant tests](https://github.com/drakes00/ot-playground/actions/workflows/docker-build.yml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/docker-build.yml)
[![Car tests](https://github.com/drakes00/ot-playground/actions/workflows/car-docker-build.yml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/car-docker-build.yml)
[![Release](https://github.com/drakes00/ot-playground/actions/workflows/release.yaml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/release.yaml)
[![License](https://img.shields.io/github/license/drakes00/ot-playground)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/drakes00/ot-playground)](https://github.com/drakes00/ot-playground/releases/latest)

Two self-contained, Dockerized ICS/CAN simulators for security teaching: a
Modbus TCP bottle-filling plant and a car with ECUs on a simulated CAN bus
with real frame arbitration. Both run as ordinary, unprotected industrial
targets — no attack tooling here beyond the plant's example scripts — meant
to be attacked from the outside with standard tools, in a classroom.

Originally built by [Mai Igarashi](https://github.com/m41-o) during an
internship at LIMOS (UMR CNRS 6158), Université Clermont Auvergne,
supervised by [Maxime Puys](https://github.com/drakes00), who maintains it.
The plant started as a from-scratch rewrite of
[VirtuaPlant](https://github.com/drakes00/virtuaplant) (not a port — see
`scenarios/plant/ARCHITECTURE.md` §1); the car scenario has no counterpart
in the original.

## Scenarios

Each scenario is self-contained: its own backend, frontend, Dockerfile and
documentation. They share no code and can be built and run independently.

| Scenario | Protocol | Folder | Start here |
|---|---|---|---|
| Bottle-filling plant | Modbus TCP (port 502), WebSocket GUI (port 3000) | `scenarios/plant/` | `scenarios/plant/README.md` |
| Car with ECUs on a CAN bus | SocketCAN (`vcan0`, `vcanbus`), WebSocket GUI (port 3000) | `scenarios/car/` | `scenarios/car/README.md` |

Both GUIs use port 3000, so run one scenario at a time on a machine.

## Quick start

Pull the released images from GitHub Container Registry — no build needed:

```sh
docker run -d --name plant -p 502:502 -p 3000:3000 \
  ghcr.io/drakes00/ot-playground/plant:latest

docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 \
  ghcr.io/drakes00/ot-playground/car:latest
```

Then open `http://localhost:3000`. The car needs the host's `vcan` kernel
module available (`sudo modprobe vcan` once, if it isn't already); see
`scenarios/car/ARCHITECTURE.md` §5.

Building from source instead (for development, or to pin an exact commit):

```sh
docker build -t ot-playground-plant scenarios/plant
docker run -d --name plant -p 502:502 -p 3000:3000 ot-playground-plant

docker build -t ot-playground-car scenarios/car
docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 ot-playground-car
```

## Releases

A pushed tag matching `v*.*.*` builds both images, scans them (Trivy:
vulnerabilities and secrets, blocking on a fixable critical/high), attests
build provenance and an SBOM, publishes them to
`ghcr.io/drakes00/ot-playground/{plant,car}`, and creates a GitHub
Release with auto-generated notes — see
`.github/workflows/release.yaml`. A final version (`v1.2.3`) also gets
`1.2` and `latest`; a pre-release tag (`v1.2.3-rc1`) gets only its own
exact tag.

## Repository layout

```
scenarios/
  plant/    backend/ frontend/ attacks/ client/ Dockerfile ARCHITECTURE.md REGISTER_MAP.md
  car/      backend/ frontend/ Dockerfile ARCHITECTURE.md CAN_MATRIX.md
.github/workflows/    one workflow per component, plus release.yaml
CLAUDE.md             conventions and constraints for contributors
LICENSE               PolyForm Noncommercial 1.0.0
```

## Contributing

`CLAUDE.md` has the conventions and non-negotiable constraints (notably:
the plain Modbus TCP server stays genuinely unprotected — that is the
point of the target, not an oversight). Each scenario's own `README.md`
and `ARCHITECTURE.md` cover running its tests locally; CI runs the same
commands on every push and pull request.

## License

PolyForm Noncommercial 1.0.0 — see [`LICENSE`](LICENSE). Free for
noncommercial use, including by any educational, charitable, public-research
or government institution regardless of funding. Not a license to sell this
project, repackage it, or host it as a commercial product or service; get in
touch with the maintainer for that.
