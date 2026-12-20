# OT Playground

[![Plant tests](https://github.com/drakes00/ot-playground/actions/workflows/docker-build.yml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/docker-build.yml)
[![Car tests](https://github.com/drakes00/ot-playground/actions/workflows/car-docker-build.yml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/car-docker-build.yml)
[![Release](https://github.com/drakes00/ot-playground/actions/workflows/release.yaml/badge.svg)](https://github.com/drakes00/ot-playground/actions/workflows/release.yaml)
[![License](https://img.shields.io/badge/license-PolyForm%20Noncommercial%201.0.0-blue)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/drakes00/ot-playground)](https://github.com/drakes00/ot-playground/releases/latest)

Two self-contained, Dockerized simulators for teaching the security of industrial and automotive
networks: a bottle-filling plant controlled over Modbus TCP, and a car whose ECUs talk over a
simulated CAN bus. Each one runs as a single container with a web GUI, and is meant to be
attacked from the outside with standard tools.

> **These simulators are vulnerable on purpose.** The plant's Modbus TCP server has no
> authentication and no encryption, and nothing on the car's CAN bus is authenticated, exactly
> like the real protocols. They exist so that students can practise attacking and defending a
> target that is safe to break. Do not "fix" them, and do not take them for a model of a secure
> design.

This project has been inspired by [VirtuaPlant](https://github.com/drakes00/virtuaplant).

---

## Scenarios

Each scenario is self-contained: its own backend, frontend, Dockerfile and documentation. They
share no code and can be built and run independently.

| Scenario | Protocol | Folder | Start here |
|---|---|---|---|
| Bottle-filling plant | Modbus TCP (port 502), WebSocket GUI (port 3000) | `scenarios/plant/` | [`scenarios/plant/README.md`](scenarios/plant/README.md) |
| Car with ECUs on a CAN bus | SocketCAN (`vcan0`, `vcanbus`), WebSocket GUI (port 3000) | `scenarios/car/` | [`scenarios/car/README.md`](scenarios/car/README.md) |

### Bottle-filling plant

![The plant: a conveyor with bottles, and the register table next to it](docs/images/plant.png)

A conveyor brings bottles under a nozzle. A soft PLC runs a state machine on a 100 ms scan cycle
and drives the conveyor motor and the nozzle from two sensors. What you can do with it:

- Read and write Coils and Discrete Inputs with any Modbus client, and see why a sensor cannot be
  written but an actuator can.
- Watch the scan cycle undo a forced `MOTOR` or `NOZZLE` write within one tick.
- Engage the maintenance Coils, which suspend that undoing the way a PLC's force-I/O feature does,
  and overflow a bottle.
- Compare the unprotected port 502 with the opt-in MODBUS/TCP Security endpoint (mutual TLS with
  Operator and Viewer roles) on port 802.
- Run the 3-container topology under `scenarios/plant/mitm/` to practise a man-in-the-middle
  attack between a Modbus client and the plant.

### Car on a CAN bus

![The car: a top view, speed and engine gauges, the CAN message table and the node states](docs/images/car.png)

Pedals, steering, brake, engine, body control module, dashboard and power steering are separate
nodes exchanging the frames of a real DBC file on a bus with bit-level arbitration. Standard
tools attach to two virtual interfaces: `vcan0` to inject frames and `vcanbus` to read what won
arbitration. What you can do with it:

- Sniff the traffic with `candump`, `cansniffer` or Wireshark, and decode it with the DBC file using `cantools`.
- Forge an accelerator, brake or steering frame and see the car react, since the power steering
  ECU applies the steering message to the vehicle.
- Flood the bus with a low identifier and watch the other nodes lose arbitration.
- Send frames that collide with a real node's and watch its transmit and receive error counters
  climb through error-active, error-passive and bus-off.

---

## Getting started

Pull the released images from the GitHub Container Registry:

```sh
docker run -d --name plant -p 502:502 -p 3000:3000 \
  ghcr.io/drakes00/ot-playground/plant:latest

docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 \
  ghcr.io/drakes00/ot-playground/car:latest
```

Then open `http://localhost:3000`. Both GUIs use port 3000, so run one scenario at a time.

The car needs a Linux host with the `vcan` kernel module (`sudo modprobe vcan`, once). On macOS
or Windows, run it in a Linux virtual machine. See [`scenarios/car/ARCHITECTURE.md`](scenarios/car/ARCHITECTURE.md) §5.

To build the images from source instead:

```sh
docker build -t ot-playground-plant scenarios/plant
docker build -t ot-playground-car scenarios/car
```

---

## Documentation

| | |
|---|---|
| [`scenarios/plant/README.md`](scenarios/plant/README.md) | running the plant, its layout and its tests |
| [`scenarios/plant/ARCHITECTURE.md`](scenarios/plant/ARCHITECTURE.md) | the plant's design: soft PLC, world simulation, Modbus servers |
| [`scenarios/plant/REGISTER_MAP.md`](scenarios/plant/REGISTER_MAP.md) | the Modbus register map and control logic, for writing your own client |
| [`scenarios/plant/client/README.md`](scenarios/plant/client/README.md) | the GTK and headless operator clients |
| [`scenarios/plant/mitm/README.md`](scenarios/plant/mitm/README.md) | the 3-container man-in-the-middle topology |
| [`scenarios/car/README.md`](scenarios/car/README.md) | running the car, its layout and its tests |
| [`scenarios/car/ARCHITECTURE.md`](scenarios/car/ARCHITECTURE.md) | the car's design: bus model, ECUs, physics, SocketCAN |
| [`scenarios/car/CAN_MATRIX.md`](scenarios/car/CAN_MATRIX.md) | every CAN message: identifier, signals, sender, receivers, cycle time |

---

## Quality and testing

```sh
# plant
(cd scenarios/plant/backend  && npm ci && npm test)
(cd scenarios/plant/frontend && npm ci && npm test)

# car
(cd scenarios/car/backend  && uv sync --locked && uv run pytest && ./test-in-netns.sh)
(cd scenarios/car/frontend && npm ci && npm test)
```

`test-in-netns.sh` runs the car's full suite, including the tests that need real `vcan`
interfaces, inside a user and network namespace, so it needs no root. Each scenario's Docker
image is also built and exercised on every push by GitHub Actions.

---

## License

This project is released under the [PolyForm Noncommercial License 1.0.0](LICENSE). Any
noncommercial purpose is permitted, which the license spells out as including personal study,
hobby projects and use by charities, schools, public research organisations and government
bodies. It grants no license for commercial use, such as selling or hosting it as a product or
service. The `LICENSE` file is the terms; this paragraph is not.

It is provided *as is*, without warranty.

---

## Acknowledgments

Built by [Mai Igarashi](https://github.com/m41-o) during an internship at LIMOS (UMR CNRS 6158),
Université Clermont Auvergne, supervised and now maintained by
[Maxime Puys](https://github.com/drakes00). Inspired by
[VirtuaPlant](https://github.com/drakes00/virtuaplant).
