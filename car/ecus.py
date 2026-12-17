"""The ECUs of the car. See ARCHITECTURE.md sections 2 and 6.

An ECU reads its own sensor keys and the signals it decoded from the bus
(`ecu.<node>.rx.<signal>`), sends its periodic messages, and writes its
outputs (`act.*`). It never touches another ECU's keys.
"""

from bus import Frame

MAX_TORQUE_NM = 250.0
BRAKE_BAR_PER_PERCENT = 0.8
IGNITION_ON = 2
IGNITION_START = 3


class Ecu:
    def __init__(self, name, model, store):
        self.name = name
        self.model = model
        self.store = store
        self.tx_specs = [m for m in model.messages.values() if m.sender == name]
        self.next_due = {m.name: 0 for m in self.tx_specs}

    def due_frames(self, until):
        """Periodic frames due up to bit time `until`, as (due time, Frame)."""
        due = []
        for spec in self.tx_specs:
            while self.next_due[spec.name] <= until:
                due.append((self.next_due[spec.name], self._encode(spec)))
                self.next_due[spec.name] += spec.cycle_bits
        return sorted(due, key=lambda item: item[0])

    def _encode(self, spec):
        values = {}
        for sig in spec.dbc.signals:
            value = self.store.get(spec.tx[sig.name]) or 0
            if sig.minimum is not None:
                value = max(value, sig.minimum)
            if sig.maximum is not None:
                value = min(value, sig.maximum)
            values[sig.name] = value
        return Frame(spec.frame_id, spec.dbc.encode(values))

    def rx(self, signal, now):
        """Decoded value of a signal, or None if its message is stale."""
        spec = self.model.signal_message[signal]
        key = f"ecu.{self.name}.rx.{signal}"
        age = self.store.age(key, now)
        if age is None or age > spec.timeout_bits:
            return None
        return self.store.get(key)

    def write(self, key, value, now):
        self.store.set(key, value, now, self.name)

    def update(self, now):
        """Compute outputs from inputs. Called after each bus slice."""


class BrakeEcu(Ecu):
    def update(self, now):
        brake = self.rx("brake_pct", now)
        pressure = 0.0 if brake is None else brake * BRAKE_BAR_PER_PERCENT
        self.write("act.brake.pressure_bar", pressure, now)


class EngineEcu(Ecu):
    def update(self, now):
        ignition = self.rx("ignition_state", now)
        running = ignition in (IGNITION_ON, IGNITION_START)
        accel = self.rx("accel_pct", now)
        torque = 0.0
        if running and accel is not None:
            torque = accel / 100.0 * MAX_TORQUE_NM
        self.write("act.engine.running", 1 if running else 0, now)
        self.write("act.engine.torque_nm", torque, now)


class DashEcu(Ecu):
    def readings(self, now):
        """Every signal the dashboard decodes; None for a stale one."""
        names = []
        for message in self.model.receive.get(self.name, ()):
            names += [s.name for s in self.model.messages[message].dbc.signals]
        return {name: self.rx(name, now) for name in names}


ECU_CLASSES = {"BRAKE": BrakeEcu, "ENGINE": EngineEcu, "DASH": DashEcu}


def build_ecus(model, store):
    return {n: ECU_CLASSES.get(n, Ecu)(n, model, store) for n in model.nodes}
