"""Runs the car network against real SocketCAN interfaces (ARCHITECTURE.md sections 3 and 5).

poll() is one slice. It reads what students sent on the input interface,
steps the network up to the current wall-clock time, and writes what the
simulated bus carried: every transmitted frame to the mirror interface,
and the ECUs' frames also to the input interface so that tools listening
there see them. It also counts frames that someone else wrote on the
mirror interface, which skip arbitration.
"""

import time
from collections import Counter

from network import CarNetwork


class Runtime:
    def __init__(self, model, input_can, mirror_can, clock=time.time):
        self.model = model
        self.net = CarNetwork(model)
        self.input = input_can
        self.mirror = mirror_can
        self.clock = clock
        self.start = clock()
        self.frame_counts = Counter()  # CAN ID -> frames carried by the simulated bus
        self.foreign_frames = Counter()  # CAN ID -> frames written on the mirror by someone else

    def bit_time(self, wall):
        return max(0, round((wall - self.start) * self.model.bitrate))

    def poll(self):
        wall = self.clock()
        end = self.bit_time(wall)
        external = self.model.external_node
        sent = [
            (frame, min(self.bit_time(stamp if stamp is not None else wall), end))
            for frame, stamp in self.input.read_all(until=wall)
        ]
        done = self.net.step(end, sent)
        for tx in done:
            if tx.error:
                continue
            self.frame_counts[tx.frame.can_id] += 1
            self.mirror.write(tx.frame)
            if external not in tx.senders:  # an external frame is already on the input interface
                self.input.write(tx.frame)
        for frame, _ in self.mirror.read_all(until=wall):
            self.foreign_frames[frame.can_id] += 1
        return done
