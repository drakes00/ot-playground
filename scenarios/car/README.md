# Car scenario (CAN bus)

A car whose ECUs (pedals, steering, brake, engine, body control module,
dashboard) exchange messages over a simulated CAN bus with frame arbitration.
Students attach standard tools (can-utils, python-can, cantools, SavvyCAN) to
two virtual interfaces: `vcan0` (input) and `vcanbus` (arbitrated traffic).
Read `ARCHITECTURE.md` for the design and `CAN_MATRIX.md` for the messages.

Every command below is run from this directory (`scenarios/car/`).

## Run it in Docker

```
docker build -t virtuaplant-car .
docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 virtuaplant-car
```

Open `http://localhost:3000`. The host needs the `vcan` kernel module
(`sudo modprobe vcan`, once). Students' tools run in a second container that
shares the network namespace:

```
docker run --rm -it --network container:car alpine sh -c "apk add -q can-utils && exec sh"
candump vcanbus
```

## Develop and test

```
cd backend && uv sync
uv run ruff check . && uv run pytest        # no vcan needed
./test-in-netns.sh                            # also runs the vcan tests, no root needed
cd ../frontend && npm ci && npm test && npm run lint && npm run build
```

## Layout

- `backend/`: Python. Virtual-time CAN bus, ECUs, vehicle physics, SocketCAN adapter, web server; `config.toml` and `can/car.dbc`.
- `frontend/`: React GUI (`CarView`).
- `Dockerfile`: single image with the backend and the built frontend.
