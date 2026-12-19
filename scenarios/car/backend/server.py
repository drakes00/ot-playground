"""WebSocket and static file server for the car GUI (ARCHITECTURE.md sections 2 and 7).

Same protocol shape as the bottle plant (../../plant/backend/src/server.js): the server
pushes `{"type": "state_update", "payload": {...}}` snapshots, and accepts
`{"type": "command", "tag": ..., "value": ...}`. The payload of this
scenario has `"scenario": "car"`; the plant's payload has no such field, so
the frontend tells them apart without any change to the plant backend.

A command is a sensor value for an ECU (pedals, steering, ignition switch).
It is never put on the bus as a frame.
"""

import asyncio
import json
import math
import mimetypes
import time
from collections import deque
from http import HTTPStatus
from pathlib import Path

from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.http11 import Response

# GUI tag -> (tag-store key, minimum, maximum)
COMMANDS = {
    "ACCEL": ("sensor.pedals.accel_pct", 0, 100),
    "BRAKE": ("sensor.pedals.brake_pct", 0, 100),
    "STEERING": ("sensor.steering.angle_deg", -540, 540),
    "IGNITION": ("sensor.bcm.ignition_request", 0, 3),
}
WINDOW_S = 1.0  # bus load and frame rates are averaged over about this long


class Stats:
    """Bus load and frames per second, from cumulative counters kept over the last second."""

    def __init__(self):
        self.history = deque()  # (wall time, busy bits, {id: count})

    def update(self, wall, busy_bits, counts):
        self.history.append((wall, busy_bits, dict(counts)))
        while len(self.history) > 2 and wall - self.history[1][0] >= WINDOW_S:
            self.history.popleft()

    def rates(self, bitrate):
        """(bus load 0-1, {id: frames per second}) over the stored window."""
        (t0, busy0, counts0), (t1, busy1, counts1) = self.history[0], self.history[-1]
        span = t1 - t0
        if span <= 0:
            return 0.0, {}
        load = min(1.0, (busy1 - busy0) / (span * bitrate))
        return load, {i: (n - counts0.get(i, 0)) / span for i, n in counts1.items()}


def build_snapshot(runtime, stats):
    net, model, store = runtime.net, runtime.model, runtime.net.store
    load, per_second = stats.rates(model.bitrate) if len(stats.history) > 1 else (0.0, {})
    rows = [
        {"id": f"0x{spec.frame_id:03X}", "name": spec.name, "per_second": round(per_second.get(spec.frame_id, 0))}
        for spec in sorted(model.messages.values(), key=lambda s: s.frame_id)
    ]
    rows += [
        {"id": f"0x{i:03X}", "name": None, "per_second": round(rate)}
        for i, rate in sorted(per_second.items())
        if i not in model.by_id and round(rate) > 0
    ]
    return {
        "scenario": "car",
        "time_s": net.bus.time / model.bitrate,
        "driver": {
            "accel": store.get("sensor.pedals.accel_pct") or 0,
            "brake": store.get("sensor.pedals.brake_pct") or 0,
            "steering": store.get("sensor.steering.angle_deg") or 0,
            "ignition": store.get("sensor.bcm.ignition_request") or 0,
        },
        "truth": {
            "speed_kph": store.get("phys.speed_kph") or 0,
            "rpm": store.get("sensor.engine.rpm") or 0,
            "heading_deg": store.get("phys.heading_deg") or 0,
            "x_m": store.get("phys.x_m") or 0,
            "y_m": store.get("phys.y_m") or 0,
            "torque_nm": store.get("act.engine.torque_nm") or 0,
            "running": bool(store.get("act.engine.running")),
            "brake_pressure_bar": store.get("act.brake.pressure_bar") or 0,
        },
        "dashboard": net.ecus["DASH"].readings(net.bus.time),  # a stale value is null
        "bus": {
            "load": load,
            "frames": rows,
            "error_frames": net.bus.error_frames,
            "undecodable": net.undecodable,
            "foreign_frames": sum(runtime.foreign_frames.values()),
            "foreign_ids": [f"0x{i:03X}" for i in sorted(runtime.foreign_frames)],
            "nodes": {
                name: {"state": n.state, "tec": n.tec, "rec": n.rec, "dropped": n.dropped}
                for name, n in net.bus.nodes.items()
            },
        },
    }


def apply_command(runtime, message):
    """Write a GUI command into the tag store. Returns False if it is not valid."""
    if not isinstance(message, dict) or message.get("type") != "command":
        return False
    entry = COMMANDS.get(message.get("tag"))
    value = message.get("value")
    if entry is None or isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return False
    key, low, high = entry
    value = min(max(value, low), high)
    if message["tag"] == "IGNITION":
        value = int(value)
    runtime.net.store.set(key, value, runtime.net.bus.time, "gui")
    return True


def static_response(public_dir, path):
    """A Response for GET `path` from public_dir, or None if there is no such file."""
    root = Path(public_dir).resolve()
    target = (root / path.split("?")[0].lstrip("/")).resolve()
    if target.is_dir():
        target = target / "index.html"
    if root not in target.parents and target != root:
        return None
    if not target.is_file():
        return None
    mime = mimetypes.guess_type(target.name)[0] or "application/octet-stream"
    return Response(HTTPStatus.OK.value, "OK", Headers([("Content-Type", mime)]), target.read_bytes())


class CarServer:
    def __init__(self, runtime, public_dir=None, broadcast_s=0.1):
        self.runtime = runtime
        self.public_dir = public_dir
        self.broadcast_s = broadcast_s
        self.stats = Stats()
        self.clients = set()

    def snapshot_message(self):
        return json.dumps({"type": "state_update", "payload": build_snapshot(self.runtime, self.stats)})

    def record_stats(self):
        self.stats.update(time.monotonic(), self.runtime.net.bus.busy_bits, self.runtime.frame_counts)

    def _http(self, connection, request):
        if request.headers.get("Upgrade", "").lower() == "websocket":
            return None  # continue with the WebSocket handshake
        if self.public_dir is not None:
            response = static_response(self.public_dir, request.path)
            if response is not None:
                return response
        return connection.respond(HTTPStatus.NOT_FOUND, "Not found\n")

    async def _handler(self, websocket):
        self.clients.add(websocket)
        try:
            await websocket.send(self.snapshot_message())
            async for raw in websocket:
                try:
                    apply_command(self.runtime, json.loads(raw))
                except (ValueError, KeyError) as exc:
                    print(f"[ws] ignored message: {exc}", flush=True)
        finally:
            self.clients.discard(websocket)

    async def _simulate(self, period):
        next_slice = time.monotonic()
        while True:
            self.runtime.poll()
            self.record_stats()
            next_slice += period
            await asyncio.sleep(max(0.0, next_slice - time.monotonic()))

    async def _broadcast(self):
        while True:
            await asyncio.sleep(self.broadcast_s)
            message = self.snapshot_message()
            for client in list(self.clients):
                try:
                    await client.send(message)
                except Exception:  # noqa: BLE001 - a closed or slow client must not stop the others
                    self.clients.discard(client)

    async def run(self, host, port, ready=None):
        period = self.runtime.model.slice_ms / 1000
        async with serve(self._handler, host, port, process_request=self._http) as server:
            if ready is not None:
                ready(server)
            await asyncio.gather(self._simulate(period), self._broadcast())
