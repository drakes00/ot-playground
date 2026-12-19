"""Runs the car simulator: the SocketCAN bus plus the web GUI.

Create the CAN interfaces first (the Docker entrypoint does it, see
ARCHITECTURE.md section 5), then, for example:

    python main.py --ignition 2 --accel 30

The initial driver inputs can be set from the command line; the GUI on the
HTTP port can change them afterwards.
"""

import argparse
import asyncio
from pathlib import Path

from config import load_model
from runtime import Runtime
from server import CarServer
from socketcan import CanSocket


def parse_args(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--config", default="config.toml")
    parser.add_argument("--host", default="0.0.0.0")
    parser.add_argument("--port", type=int, default=3000)
    parser.add_argument("--public", default="public", help="directory with the built frontend, served over HTTP")
    parser.add_argument("--ignition", type=int, default=0, help="0 off, 1 accessory, 2 on, 3 start")
    parser.add_argument("--accel", type=float, default=0.0, help="accelerator, 0-100 %%")
    parser.add_argument("--brake", type=float, default=0.0, help="brake, 0-100 %%")
    parser.add_argument("--steering", type=float, default=0.0, help="steering wheel, degrees, positive = right")
    return parser.parse_args(argv)


def main(argv=None):
    args = parse_args(argv)
    model = load_model(args.config)
    runtime = Runtime(model, CanSocket(model.interface_input), CanSocket(model.interface_mirror))
    store = runtime.net.store
    for key, value in (
        ("sensor.pedals.accel_pct", args.accel),
        ("sensor.pedals.brake_pct", args.brake),
        ("sensor.steering.angle_deg", args.steering),
        ("sensor.bcm.ignition_request", args.ignition),
    ):
        store.set(key, value, 0, "gui")
    public = Path(args.public)
    server = CarServer(runtime, public if public.is_dir() else None)
    print(
        f"car simulator: CAN input {model.interface_input}, mirror {model.interface_mirror}, "
        f"{model.bitrate} bit/s; http/ws on {args.host}:{args.port}",
        flush=True,
    )
    try:
        asyncio.run(server.run(args.host, args.port))
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
