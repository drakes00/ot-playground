"""Glue between the bus, the ECUs and the tag store (ARCHITECTURE.md section 3).

One call to step() is one slice: ECUs queue their due frames, the bus runs,
delivered frames are decoded into the receivers' keys, then the ECUs
compute their outputs. Frames from `external_node` (what students send on
vcan0) are decoded exactly like frames from an ECU.
"""

import cantools

from bus import Bus
from ecus import build_ecus
from physics import Physics
from store import Store


class CarNetwork:
    def __init__(self, model):
        self.model = model
        self.store = Store(model.writers)
        self.bus = Bus(interframe_bits=model.interframe_bits, tx_queue_len=model.tx_queue_len)
        self.ecus = build_ecus(model, self.store)
        for name in self.ecus:
            self.bus.add_node(name)
        self.bus.add_node(model.external_node)
        self.physics = Physics(model, self.store)
        self.undecodable = 0  # delivered frames a receiver could not decode

    def send_external(self, frame, at):
        return self.bus.send(self.model.external_node, frame, at)

    def step(self, end, external=()):
        """Run the bus up to bit time `end`.

        `external` is a list of (Frame, bit time) pairs sent by students. They
        are queued in time order, and the bus runs up to each one first, so
        the transmit queue is as full as it really was when the frame was
        sent, not as full as it is at the end of the slice.
        """
        for ecu in self.ecus.values():
            for due, frame in ecu.due_frames(end):
                self.bus.send(ecu.name, frame, due)
        done = []
        for frame, at in sorted(external, key=lambda item: item[1]):
            done += self.bus.run_until(at)
            self.send_external(frame, at)
        done += self.bus.run_until(end)
        for tx in done:
            if not tx.error:
                self._deliver(tx)
        for ecu in self.ecus.values():
            ecu.update(end)
        self.physics.update(end)
        return done

    def _deliver(self, tx):
        frame = tx.frame
        spec = None if frame.extended or frame.rtr else self.model.by_id.get(frame.can_id)
        if spec is None:
            return
        try:
            values = spec.dbc.decode(frame.data, decode_choices=False)
        except cantools.database.errors.Error:
            self.undecodable += 1  # wrong length: receivers ignore the frame
            return
        for node in self.model.receivers_of(spec.name):
            for signal, value in values.items():
                self.store.set(f"ecu.{node}.rx.{signal}", value, tx.end, "bus")
