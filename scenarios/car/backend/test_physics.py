import math

import pytest

from config import load_model
from network import CarNetwork
from physics import REV_LIMIT_RPM, Physics
from store import Store
from test_car import SLICE, drive, run

TICK = 125_000 // 50  # bit times per physics tick at 125 kbit/s, 50 Hz


@pytest.fixture
def model():
    return load_model("config.toml")


def make(model, speed_factor=None):
    if speed_factor is not None:
        model = type(model)(**{**model.__dict__, "speed_factor": speed_factor})
    store = Store(model.writers)
    return Physics(model, store), store


def put(store, torque=0.0, running=1, pressure=0.0, steering=0.0):
    store.set("act.engine.torque_nm", torque, 0, "ENGINE")
    store.set("act.engine.running", running, 0, "ENGINE")
    store.set("act.brake.pressure_bar", pressure, 0, "BRAKE")
    # Physics reads act.steering.angle_deg (EPS's output), not the GUI's
    # sensor.steering.angle_deg directly — see ecus.py's EpsEcu.
    store.set("act.steering.angle_deg", steering, 0, "EPS")


def seconds(n):
    return n * 125_000


def test_car_at_rest_stays_at_rest(model):
    phys, store = make(model)
    put(store)
    phys.update(seconds(5))
    assert store.get("phys.speed_kph") == 0
    assert store.get("phys.x_m") == 0 and store.get("phys.y_m") == 0


def test_ticks_run_at_the_configured_rate(model):
    phys, store = make(model)
    put(store)
    phys.update(seconds(1))
    # Ticks at 0, 20 ms, ..., 1000 ms: 51 of them.
    assert phys.next_tick == 51 * TICK


def test_full_torque_accelerates_up_to_a_plausible_time(model):
    phys, store = make(model)
    put(store, torque=250)
    phys.update(seconds(10))
    speed = store.get("phys.speed_kph")
    assert 80 < speed < 140  # about 0-100 km/h in under 10 s
    assert store.get("sensor.brake.wheel_speed_kph") == pytest.approx(speed)


def test_rev_limiter_caps_the_speed(model):
    phys, store = make(model)
    put(store, torque=250)
    phys.update(seconds(60))
    assert phys.geared_rpm() < REV_LIMIT_RPM * 1.02
    assert store.get("sensor.engine.rpm") == pytest.approx(phys.geared_rpm(), rel=0.01)


def test_braking_stops_the_car_and_never_goes_negative(model):
    phys, store = make(model)
    put(store, torque=250)
    phys.update(seconds(5))
    assert phys.speed > 5
    put(store, torque=0, pressure=80)
    phys.update(seconds(20))
    assert phys.speed == 0
    assert store.get("phys.speed_kph") == 0


def test_without_torque_the_car_slows_down_by_itself(model):
    phys, store = make(model)
    put(store, torque=250)
    phys.update(seconds(5))
    fast = phys.speed
    put(store, torque=0)
    phys.update(seconds(10))
    assert 0 < phys.speed < fast


def test_idle_and_stopped_engine_speed(model):
    phys, store = make(model)
    put(store, running=1)
    phys.update(seconds(1))
    assert store.get("sensor.engine.rpm") == 800
    put(store, running=0)
    phys.update(seconds(2))
    assert store.get("sensor.engine.rpm") == 0


def test_straight_steering_goes_straight_north(model):
    phys, store = make(model)
    put(store, torque=250)
    phys.update(seconds(5))
    assert store.get("phys.heading_deg") == pytest.approx(0)
    assert store.get("phys.x_m") == pytest.approx(0)
    assert store.get("phys.y_m") > 10


def test_positive_steering_turns_right(model):
    phys, store = make(model)
    put(store, torque=250, steering=90)
    phys.update(seconds(5))
    assert 0 < store.get("phys.heading_deg") < 180
    assert store.get("phys.x_m") > 0


def test_steady_turn_matches_the_bicycle_model(model):
    # Constant speed, steering wheel 108 degrees = 7.2 degrees at the road
    # wheel: radius 2.7 / tan(7.2 deg) = 21.4 m, heading rate speed / radius.
    phys, store = make(model)
    put(store, steering=108)
    phys.speed = 10.0
    start = phys.heading
    for tick in range(50):  # 1 s of simulated time, no drive force: remove drag
        phys.speed = 10.0
        phys._tick(tick * TICK)
    rate = math.degrees(phys.heading - start)  # degrees per second
    expected = math.degrees(10.0 / (2.7 / math.tan(math.radians(7.2))))
    assert rate == pytest.approx(expected, rel=0.01)


def test_speed_factor_scales_simulated_time_not_bus_time(model):
    slow, s1 = make(model, speed_factor=1.0)
    fast, s2 = make(model, speed_factor=2.0)
    put(s1, torque=100)
    put(s2, torque=100)
    slow.update(seconds(4))
    fast.update(seconds(2))
    assert fast.speed == pytest.approx(slow.speed, rel=0.02)


# --- through the whole car -------------------------------------------------


def test_driver_inputs_move_the_car_and_the_dashboard_follows(model):
    net = CarNetwork(model)
    drive(net, accel=100, ignition=2)
    for _ in range(600):  # 3 s of 5 ms slices; the GUI keeps the inputs set
        net.step(net.bus.time + SLICE)
    true_speed = net.store.get("phys.speed_kph")
    shown = net.ecus["DASH"].readings(net.bus.time)["vehicle_speed_kph"]
    assert true_speed > 20
    assert shown == pytest.approx(true_speed, abs=3)
    assert net.ecus["DASH"].readings(net.bus.time)["rpm"] > 800


def test_brake_pedal_stops_the_car_through_the_bus(model):
    net = CarNetwork(model)
    drive(net, accel=100, ignition=2)
    run(net, 3000)
    assert net.store.get("phys.speed_kph") > 20
    drive(net, accel=0, brake=100, ignition=2)
    run(net, 8000)
    assert net.store.get("phys.speed_kph") == 0


def test_steering_from_the_gui_reaches_physics_through_the_bus(model):
    net = CarNetwork(model)
    drive(net, accel=60, ignition=2, steering=0)
    run(net, 2000)
    straight = net.store.get("phys.heading_deg")
    drive(net, accel=60, ignition=2, steering=300)
    run(net, 2000)
    assert net.store.get("phys.heading_deg") != pytest.approx(straight, abs=1)
