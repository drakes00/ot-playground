"""Vehicle physics. See ARCHITECTURE.md section 2.

The ECUs' outputs (`act.*`) go in — engine torque, brake pressure and,
via the EPS ECU (`ecus.py`), the steering wheel angle, so steering is
CAN-mediated and spoofable/failsafe-capable like the other actuators
instead of read straight from the GUI. The wheel speed sensor, the engine
speed sensor and the true state of the car (`phys.*`) come out.
Longitudinal: one gear, drive force from engine torque, rolling and air
resistance, brake force from brake pressure. Lateral: kinematic bicycle
model.

The model runs at `physics_rate_hz` on bus time. `speed_factor` scales
how much simulated time each tick represents (2.0 = the car lives twice
as fast as the bus); the bus clock itself is never scaled.
"""

import math

MASS_KG = 1200.0
WHEEL_RADIUS_M = 0.3
GEAR_RATIO = 4.0  # engine revolutions per wheel revolution (single gear)
ROLLING_RESISTANCE_N = 176.0  # 0.015 * mass * g
AIR_RESISTANCE_N_PER_MS2 = 0.42  # 0.5 * air density * Cd * area, times v squared
BRAKE_FORCE_N_PER_BAR = 100.0
WHEELBASE_M = 2.7
STEERING_RATIO = 15.0  # steering wheel degrees per road wheel degree
IDLE_RPM = 800.0
REV_LIMIT_RPM = 6500.0  # fuel cut: no drive torque at or above this speed
MAX_RPM = 8000.0  # range of the rpm signal in the DBC


class Physics:
    def __init__(self, model, store):
        self.store = store
        self.tick_bits = model.bitrate // model.physics_rate_hz
        self.dt = model.speed_factor / model.physics_rate_hz  # simulated seconds per tick
        self.next_tick = 0
        self.speed = 0.0  # m/s
        self.heading = 0.0  # radians, clockwise from north
        self.x = 0.0  # metres east
        self.y = 0.0  # metres north

    def update(self, now):
        """Advance every tick due up to bit time `now`."""
        while self.next_tick <= now:
            self._tick(self.next_tick)
            self.next_tick += self.tick_bits

    def geared_rpm(self):
        wheel_rps = self.speed / (2 * math.pi * WHEEL_RADIUS_M)
        return wheel_rps * 60.0 * GEAR_RATIO

    def _tick(self, t):
        store = self.store
        torque = store.get("act.engine.torque_nm") or 0.0
        running = bool(store.get("act.engine.running"))
        pressure = store.get("act.brake.pressure_bar") or 0.0
        steering_deg = store.get("act.steering.angle_deg") or 0.0

        if self.geared_rpm() >= REV_LIMIT_RPM:
            torque = 0.0
        drive = torque * GEAR_RATIO / WHEEL_RADIUS_M
        brake = pressure * BRAKE_FORCE_N_PER_BAR
        if self.speed > 0:
            resistance = ROLLING_RESISTANCE_N + AIR_RESISTANCE_N_PER_MS2 * self.speed**2
            net = drive - resistance - brake
        else:
            net = max(0.0, drive - ROLLING_RESISTANCE_N - brake)  # at rest, brakes and friction hold
        self.speed = max(0.0, self.speed + net / MASS_KG * self.dt)

        road_wheel = math.radians(steering_deg / STEERING_RATIO)
        self.heading += self.speed / WHEELBASE_M * math.tan(road_wheel) * self.dt
        self.x += self.speed * math.sin(self.heading) * self.dt
        self.y += self.speed * math.cos(self.heading) * self.dt

        rpm = min(max(IDLE_RPM, self.geared_rpm()), MAX_RPM) if running else 0.0
        outputs = {
            "sensor.brake.wheel_speed_kph": self.speed * 3.6,
            "sensor.engine.rpm": rpm,
            "phys.speed_kph": self.speed * 3.6,
            "phys.heading_deg": math.degrees(self.heading) % 360.0,
            "phys.x_m": self.x,
            "phys.y_m": self.y,
        }
        for key, value in outputs.items():
            store.set(key, value, t, "physics")
