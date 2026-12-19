from pathlib import Path

import pytest

from bus import Frame
from config import ConfigError, load_model, ms_to_bits
from network import CarNetwork
from store import Store, WriterError

CONFIG = "config.toml"
SLICE = ms_to_bits(5, 125_000)  # one 5 ms slice, in bit times


@pytest.fixture
def model():
    return load_model(CONFIG)


@pytest.fixture
def net(model):
    return CarNetwork(model)


def run(net, ms, each=None):
    """Run the network for `ms` milliseconds in 5 ms slices."""
    for _ in range(ms // 5):
        now = net.bus.time
        if each:
            each(now)
        net.step(now + SLICE)


def drive(net, accel=0.0, brake=0.0, ignition=2, speed=0.0, steering=0.0, rpm=0.0):
    t = net.bus.time
    s = net.store
    s.set("sensor.pedals.accel_pct", accel, t, "gui")
    s.set("sensor.pedals.brake_pct", brake, t, "gui")
    s.set("sensor.bcm.ignition_request", ignition, t, "gui")
    s.set("sensor.steering.angle_deg", steering, t, "gui")
    s.set("sensor.brake.wheel_speed_kph", speed, t, "physics")
    s.set("sensor.engine.rpm", rpm, t, "physics")


# --- config ----------------------------------------------------------------


def test_real_config_and_dbc_are_consistent(model):
    assert model.bitrate == 125_000
    assert set(model.messages) == {"PEDALS", "STEERING", "WHEEL_SPEED", "ENGINE_STATUS", "IGNITION"}
    assert model.messages["PEDALS"].cycle_bits == 1250
    assert model.messages["PEDALS"].timeout_bits == 50 * 125
    assert model.messages["PEDALS"].sender == "PEDALS"
    assert model.receivers_of("PEDALS") == ["ENGINE", "BRAKE"]
    assert set(model.receivers_of("STEERING")) == {"DASH", "EPS"}


def load_edited(tmp_path, old, new):
    text = Path(CONFIG).read_text()
    assert old in text
    dbc = Path("can/car.dbc").resolve()
    text = text.replace(old, new).replace('path = "can/car.dbc"', f'path = "{dbc}"')
    path = tmp_path / "config.toml"
    path.write_text(text)
    return load_model(path)


@pytest.mark.parametrize(
    "old,new,fragment",
    [
        ("bitrate = 125000", "bitrate = 250000", "bitrate"),
        ('name = "PEDALS"\n[message.tx]', 'name = "NOPE"\n[message.tx]', "not in the DBC"),
        ('accel_pct = "sensor.pedals.accel_pct"\n', "", "not bound"),
        ('"sensor.pedals.accel_pct"       = "gui"\n', "", "no writer"),
        ('"sensor.pedals.accel_pct"       = "gui"', '"sensor.pedals.accel_pct" = "nobody"', "unknown writer"),
        ('"act.engine.torque_nm"          = "ENGINE"', '"act.engine.torque_nm" = "gui"', "must be written by an ECU"),
        ('BRAKE  = ["PEDALS"]', 'BRAKE  = ["IGNITION"]', "lists no signal"),
        ('BRAKE  = ["PEDALS"]', 'NOBODY = ["PEDALS"]', "unknown node"),
        ('[[message]]\nname = "IGNITION"\n[message.tx]\nignition_state = "sensor.bcm.ignition_request"\n', "", "no binding"),
    ],
)
def test_inconsistent_config_is_refused(tmp_path, old, new, fragment):
    with pytest.raises(ConfigError, match=fragment):
        load_edited(tmp_path, old, new)


# --- store -----------------------------------------------------------------


def test_store_enforces_one_writer_per_key(model):
    store = Store(model.writers)
    store.set("sensor.pedals.accel_pct", 10, 0, "gui")
    with pytest.raises(WriterError):
        store.set("sensor.pedals.accel_pct", 10, 0, "physics")
    with pytest.raises(WriterError):
        store.set("undeclared.key", 1, 0, "gui")
    with pytest.raises(WriterError):
        store.set("ecu.DASH.rx.rpm", 1, 0, "DASH")
    store.set("ecu.DASH.rx.rpm", 1, 5, "bus")
    assert store.age("ecu.DASH.rx.rpm", 15) == 10
    assert store.age("sensor.pedals.brake_pct", 15) is None


# --- traffic ---------------------------------------------------------------


def test_periodic_frames_follow_the_matrix(net):
    drive(net)
    done = []
    for _ in range(200):  # one second in 5 ms slices
        done += net.step(net.bus.time + SLICE)
    counts = {}
    for tx in done:
        counts[tx.frame.can_id] = counts.get(tx.frame.can_id, 0) + 1
    expected = {0x100: 100, 0x110: 100, 0x120: 50, 0x200: 50, 0x300: 10}
    for can_id, n in expected.items():
        assert n <= counts[can_id] <= n + 1
    assert 0.15 < net.bus.busy_bits / 125_000 < 0.21  # CAN_MATRIX.md: 16.8 % to 20.1 %


def test_dashboard_shows_values_sent_by_the_other_ecus(net):
    net.physics.update = lambda now: None  # the sensor values are set by hand here
    drive(net, speed=42.5, steering=-12.3, rpm=2500)
    run(net, 100)
    r = net.ecus["DASH"].readings(net.bus.time)
    assert r["vehicle_speed_kph"] == pytest.approx(42.5)
    assert r["steering_angle_deg"] == pytest.approx(-12.3)
    assert r["rpm"] == pytest.approx(2500)
    assert r["ignition_state"] == 2


def test_accelerator_reaches_engine_torque_through_the_bus(net):
    drive(net, accel=50, ignition=2)
    run(net, 100)
    assert net.store.get("act.engine.running") == 1
    assert net.store.get("act.engine.torque_nm") == pytest.approx(125)
    drive(net, accel=0, ignition=2)
    run(net, 100)
    assert net.store.get("act.engine.torque_nm") == 0


def test_engine_does_not_run_with_ignition_off(net):
    drive(net, accel=80, ignition=0)
    run(net, 100)
    assert net.store.get("act.engine.running") == 0
    assert net.store.get("act.engine.torque_nm") == 0


def test_engine_does_not_run_before_any_ignition_frame(net):
    net.step(100)  # less than one ignition period has been delivered
    assert net.store.get("act.engine.running") == 0


def test_brake_pressure_reaches_the_dashboard_in_two_hops(net):
    drive(net, brake=100)
    run(net, 150)
    assert net.store.get("act.brake.pressure_bar") == pytest.approx(80)
    assert net.ecus["DASH"].readings(net.bus.time)["brake_pressure_bar"] == pytest.approx(80)


def test_steering_reaches_eps_through_the_bus(net):
    drive(net, steering=30)
    run(net, 20)  # one 10 ms STEERING period plus margin
    assert net.store.get("act.steering.angle_deg") == pytest.approx(30)


def test_steering_centers_when_the_steering_message_goes_stale(net):
    drive(net, steering=45)
    run(net, 50)
    assert net.store.get("act.steering.angle_deg") == pytest.approx(45)
    run(net, 150, each=flood(net, 0x000))  # past STEERING's 100 ms timeout
    assert net.store.get("act.steering.angle_deg") == 0.0


# --- external frames, starvation, timeouts ---------------------------------


def test_external_frame_is_decoded_by_the_receivers(net):
    drive(net, accel=0)
    run(net, 50)
    # Queued 300 bit times after a slice start, between two PEDALS frames.
    net.send_external(Frame(0x100, bytes([200, 0])), net.bus.time + 300)  # accel 100 %
    run(net, 5)
    assert net.ecus["ENGINE"].rx("accel_pct", net.bus.time) == 100.0
    # The legitimate frame follows within 10 ms and overwrites it.
    run(net, 10)
    assert net.ecus["ENGINE"].rx("accel_pct", net.bus.time) == 0.0


def test_spoofed_steering_frame_turns_the_car(net):
    drive(net, steering=0)
    run(net, 50)
    raw = net.model.messages["STEERING"].dbc.encode({"steering_angle_deg": 300})
    # Queued 300 bit times after a slice start, between two STEERING frames —
    # same spacing as test_external_frame_is_decoded_by_the_receivers, to
    # avoid colliding with the real STEERING frame due at the slice boundary.
    net.send_external(Frame(0x110, raw), net.bus.time + 300)
    run(net, 5)
    assert net.store.get("act.steering.angle_deg") == pytest.approx(300.0)
    # The legitimate frame (steering=0) follows within 10 ms and overwrites it.
    run(net, 10)
    assert net.store.get("act.steering.angle_deg") == pytest.approx(0.0)


def test_spoofed_frame_queued_with_the_legitimate_one_collides(net):
    drive(net, accel=0)
    run(net, 50)  # 50 ms: a PEDALS frame is due at the start of the next slice
    net.send_external(Frame(0x100, bytes([200, 0])), net.bus.time)
    run(net, 5)
    assert net.bus.error_frames >= 1
    assert net.bus.nodes["PEDALS"].tec > 0
    assert net.bus.nodes[net.model.external_node].tec > 0


def test_short_frame_for_a_known_id_is_ignored(net):
    drive(net, accel=0)
    run(net, 50)
    before = net.undecodable
    net.send_external(Frame(0x100, b"\xc8"), net.bus.time + 300)  # 1 byte, needs 2
    run(net, 5)
    assert net.undecodable == before + 1
    assert net.ecus["ENGINE"].rx("accel_pct", net.bus.time) == 0.0


def flood(net, can_id, per_slice=6):
    def each(now):
        for _ in range(per_slice):
            net.send_external(Frame(can_id, bytes(8)), now)

    return each


def test_flood_at_id_zero_makes_every_dashboard_value_stale(net):
    drive(net, speed=30, rpm=1000)
    run(net, 100)
    assert net.ecus["DASH"].readings(net.bus.time)["vehicle_speed_kph"] is not None
    run(net, 700, each=flood(net, 0x000))  # longer than the 500 ms ignition timeout
    readings = net.ecus["DASH"].readings(net.bus.time)
    assert all(v is None for v in readings.values())
    run(net, 700)  # flood over: the bus drains and the ECUs are heard again
    readings = net.ecus["DASH"].readings(net.bus.time)
    assert all(v is not None for v in readings.values())


def test_flood_between_ids_only_silences_the_higher_ids(net):
    drive(net, speed=30, rpm=1000)
    run(net, 100)
    run(net, 700, each=flood(net, 0x150))
    r = net.ecus["DASH"].readings(net.bus.time)
    assert r["steering_angle_deg"] is not None  # 0x110
    assert r["vehicle_speed_kph"] is not None  # 0x120
    assert r["rpm"] is None  # 0x200
    assert r["ignition_state"] is None  # 0x300


def test_engine_cuts_torque_then_stops_while_the_bus_is_flooded(net):
    drive(net, accel=50, ignition=2)
    run(net, 100)
    assert net.store.get("act.engine.torque_nm") > 0
    run(net, 150, each=flood(net, 0x000))  # past the 50 ms pedal timeout
    assert net.store.get("act.engine.torque_nm") == 0
    assert net.store.get("act.engine.running") == 1  # ignition timeout is 500 ms
    run(net, 550, each=flood(net, 0x000))
    assert net.store.get("act.engine.running") == 0


def test_external_queue_bound_applies_when_the_frame_was_sent(net):
    gap = 140  # bit times between frames, longer than one frame on the bus
    spaced = [(Frame(0x000, bytes(8)), 10 + i * gap) for i in range(20)]
    net.step(20 * gap + 400, spaced)
    assert net.bus.nodes[net.model.external_node].dropped == 0
    simultaneous = [(Frame(0x000, bytes(8)), net.bus.time + 10)] * 20
    net.step(net.bus.time + 3000, simultaneous)
    assert net.bus.nodes[net.model.external_node].dropped == 12  # 20 sent at once, 8 fit
