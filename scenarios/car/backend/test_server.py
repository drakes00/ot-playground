import asyncio
import json
import urllib.error
import urllib.request

import pytest
from websockets.asyncio.client import connect

from config import load_model
from runtime import Runtime
from server import CarServer, Stats, apply_command, build_snapshot
from test_socketcan import FakeCan


@pytest.fixture
def runtime():
    return Runtime(load_model("config.toml"), FakeCan(), FakeCan())


# --- commands --------------------------------------------------------------


@pytest.mark.parametrize(
    "tag,value,key,expected",
    [
        ("ACCEL", 55, "sensor.pedals.accel_pct", 55),
        ("ACCEL", 250, "sensor.pedals.accel_pct", 100),  # clamped
        ("BRAKE", -5, "sensor.pedals.brake_pct", 0),
        ("STEERING", -90.5, "sensor.steering.angle_deg", -90.5),
        ("STEERING", 9999, "sensor.steering.angle_deg", 540),
        ("IGNITION", 2, "sensor.bcm.ignition_request", 2),
        ("IGNITION", 2.9, "sensor.bcm.ignition_request", 2),
    ],
)
def test_valid_commands_are_written_to_the_sensor_keys(runtime, tag, value, key, expected):
    assert apply_command(runtime, {"type": "command", "tag": tag, "value": value})
    assert runtime.net.store.get(key) == expected


@pytest.mark.parametrize(
    "message",
    [
        None,
        "ACCEL",
        {"type": "command", "tag": "RUN", "value": 1},  # a plant tag
        {"type": "command", "tag": "ACCEL", "value": "50"},
        {"type": "command", "tag": "ACCEL", "value": True},
        {"type": "command", "tag": "ACCEL", "value": float("nan")},
        {"type": "command", "tag": "ACCEL"},
        {"type": "other", "tag": "ACCEL", "value": 1},
        {"type": "command", "tag": "act.engine.torque_nm", "value": 250},  # a tag-store key, not a GUI tag
    ],
)
def test_invalid_commands_are_ignored(runtime, message):
    assert not apply_command(runtime, message)
    assert runtime.net.store.get("act.engine.torque_nm") is None


# --- snapshot --------------------------------------------------------------


def test_snapshot_has_the_scenario_and_everything_the_gui_shows(runtime):
    stats = Stats()
    runtime.net.store.set("sensor.bcm.ignition_request", 2, 0, "gui")
    runtime.clock = lambda: runtime.start + 0.3
    runtime.poll()
    snap = build_snapshot(runtime, stats)
    assert snap["scenario"] == "car"
    assert snap["driver"]["ignition"] == 2
    assert set(snap["truth"]) >= {"speed_kph", "rpm", "heading_deg", "running", "torque_nm"}
    assert set(snap["dashboard"]) >= {"vehicle_speed_kph", "rpm", "ignition_state"}
    assert snap["dashboard"]["ignition_state"] == 2
    assert [r["name"] for r in snap["bus"]["frames"]] == ["PEDALS", "STEERING", "WHEEL_SPEED", "ENGINE_STATUS", "IGNITION"]
    assert set(snap["bus"]["nodes"]) >= {"ENGINE", "DASH", "EXTERNAL"}
    json.dumps(snap)  # must be serialisable


def test_a_stale_dashboard_value_is_null(runtime):
    runtime.clock = lambda: runtime.start  # nothing has been received yet
    runtime.poll()
    assert build_snapshot(runtime, Stats())["dashboard"]["rpm"] is None


def test_stats_give_load_and_rates_over_the_window():
    stats = Stats()
    stats.update(10.0, 0, {0x100: 0})
    stats.update(11.0, 25_000, {0x100: 100, 0x7FF: 7})
    load, rates = stats.rates(125_000)
    assert load == pytest.approx(0.2)
    assert rates == {0x100: 100, 0x7FF: 7}


def test_unknown_ids_with_traffic_get_a_row(runtime):
    stats = Stats()
    stats.update(0.0, 0, {})
    stats.update(1.0, 1000, {0x7E5: 40})
    ids = [r["id"] for r in build_snapshot(runtime, stats)["bus"]["frames"]]
    assert "0x7E5" in ids


# --- over a real WebSocket -------------------------------------------------


def run_with_server(runtime, public_dir, scenario):
    async def main():
        server = CarServer(runtime, public_dir, broadcast_s=0.02)
        ready = asyncio.Event()
        ports = []
        task = asyncio.create_task(
            server.run("127.0.0.1", 0, ready=lambda s: (ports.append(s.sockets[0].getsockname()[1]), ready.set()))
        )
        await ready.wait()
        try:
            return await asyncio.wait_for(scenario(ports[0]), timeout=10)
        finally:
            task.cancel()

    return asyncio.run(main())


def test_snapshot_on_connect_then_updates_and_commands(runtime):
    async def scenario(port):
        async with connect(f"ws://127.0.0.1:{port}") as ws:
            first = json.loads(await ws.recv())
            assert first["type"] == "state_update" and first["payload"]["scenario"] == "car"
            await ws.send(json.dumps({"type": "command", "tag": "ACCEL", "value": 55}))
            await ws.send("not json")  # must not close the connection
            await ws.send(json.dumps({"type": "command", "tag": "RUN", "value": 1}))
            for _ in range(100):
                payload = json.loads(await ws.recv())["payload"]
                if payload["driver"]["accel"] == 55:
                    return payload
        raise AssertionError("the command never showed up in a snapshot")

    payload = run_with_server(runtime, None, scenario)
    assert payload["bus"]["frames"][0]["id"] == "0x100"


def fetch(url):
    try:
        with urllib.request.urlopen(url, timeout=5) as response:
            return response.status, response.headers.get("Content-Type"), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, None, b""


def test_static_files_are_served_and_paths_cannot_escape(runtime, tmp_path):
    public = tmp_path / "public"
    public.mkdir()
    (public / "index.html").write_text("<h1>car</h1>")
    (public / "app.js").write_text("1")
    (tmp_path / "secret.txt").write_text("secret")

    async def scenario(port):
        get = lambda path: asyncio.to_thread(fetch, f"http://127.0.0.1:{port}{path}")
        return [await get(p) for p in ("/", "/app.js", "/missing", "/../secret.txt", "/%2e%2e/secret.txt")]

    root, js, missing, up, encoded = run_with_server(runtime, public, scenario)
    assert root[0] == 200 and b"car" in root[2] and root[1].startswith("text/html")
    assert js[0] == 200 and "javascript" in js[1]
    assert missing[0] == 404
    assert up[0] in (400, 404) and encoded[0] in (400, 404)
