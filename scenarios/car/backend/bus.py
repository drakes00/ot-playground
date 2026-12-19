"""Virtual-time CAN bus with arbitration. See ARCHITECTURE.md section 4.

No I/O, no wall clock, no dependencies: the caller (the slice loop in
the car process) queues frames and asks the bus to run up to a virtual
time. All times are integers counted in bit times, so the result of a
run never depends on floating-point rounding or on the host's speed.

Implemented here: arbitration on the arbitration field, frame length
with stuff bits, non-preemptive transmission, one bounded FIFO transmit
queue per node (ARCHITECTURE.md 4.1), and the error model for frames
with the same arbitration field but different content: error frames,
retransmission, TEC/REC counters, error-passive and bus-off, recovery
(ARCHITECTURE.md 4.2).
"""

from collections import deque
from dataclasses import dataclass, field

CRC15_POLY = 0x4599
MAX_STUFF_RUN = 5

# Fixed-form bits after the CRC sequence: CRC delimiter (1), ACK slot and
# ACK delimiter (2), end of frame (7). They are never stuffed.
TAIL_BITS = 1 + 2 + 7

# Error model (ISO 11898-1 values; ARCHITECTURE.md 4.2).
ERROR_FLAG_BITS = 6
ERROR_DELIMITER_BITS = 8
TX_ERROR_STEP = 8  # TEC increase for a transmit error
RX_ERROR_STEP = 1  # REC increase for a receiver that sees an error frame
PASSIVE_LIMIT = 127  # error-passive above this value of TEC or REC
BUS_OFF_LIMIT = 255  # bus-off above this value of TEC
SUSPEND_BITS = 8  # extra wait of an error-passive node after it transmitted
BUS_OFF_RECOVERY_BITS = 128 * 11

ERROR_ACTIVE = "error-active"
ERROR_PASSIVE = "error-passive"
BUS_OFF = "bus-off"


@dataclass(frozen=True)
class Frame:
    """A classical CAN data or remote frame.

    A remote frame has no data bytes; `rtr_dlc` is the DLC it carries.
    """

    can_id: int
    data: bytes = b""
    extended: bool = False
    rtr: bool = False
    rtr_dlc: int = 0

    def __post_init__(self):
        max_id = 0x1FFFFFFF if self.extended else 0x7FF
        if not 0 <= self.can_id <= max_id:
            raise ValueError(f"CAN ID out of range: {self.can_id:#x}")
        if len(self.data) > 8:
            raise ValueError("a classical CAN frame holds at most 8 data bytes")
        if self.rtr and self.data:
            raise ValueError("a remote frame has no data bytes")
        if not 0 <= self.rtr_dlc <= 8:
            raise ValueError("DLC must be between 0 and 8")

    @property
    def dlc(self):
        return self.rtr_dlc if self.rtr else len(self.data)


def _bits(value, width):
    return [(value >> i) & 1 for i in range(width - 1, -1, -1)]


def crc15(bits):
    """CRC-15/CAN over a bit sequence (SOF to end of data, no stuff bits)."""
    crc = 0
    for bit in bits:
        feedback = bit ^ ((crc >> 14) & 1)
        crc = (crc << 1) & 0x7FFF
        if feedback:
            crc ^= CRC15_POLY
    return crc


def arbitration_key(frame):
    """Bits compared during arbitration, in wire order. Lower wins.

    Standard frame: base ID, RTR, IDE (0).
    Extended frame: base ID, SRR (1), IDE (1), extended ID, RTR.
    A standard frame therefore beats an extended frame with the same base
    ID, whatever their RTR bits are, because IDE is dominant in the
    standard frame and recessive in the extended one.
    """
    rtr = 1 if frame.rtr else 0
    if frame.extended:
        base = frame.can_id >> 18
        ext = frame.can_id & 0x3FFFF
        return tuple(_bits(base, 11) + [1, 1] + _bits(ext, 18) + [rtr])
    return tuple(_bits(frame.can_id, 11) + [rtr, 0])


def unstuffed_bits(frame):
    """Bits from SOF to the end of the CRC sequence, before stuffing."""
    rtr = 1 if frame.rtr else 0
    bits = [0]  # SOF
    if frame.extended:
        bits += _bits(frame.can_id >> 18, 11) + [1, 1]  # base ID, SRR, IDE
        bits += _bits(frame.can_id & 0x3FFFF, 18) + [rtr, 0, 0]  # ext ID, RTR, r1, r0
    else:
        bits += _bits(frame.can_id, 11) + [rtr, 0, 0]  # ID, RTR, IDE, r0
    bits += _bits(frame.dlc, 4)
    for byte in frame.data:
        bits += _bits(byte, 8)
    bits += _bits(crc15(bits), 15)
    return bits


def stuff(bits):
    """Insert a bit of opposite polarity after five identical bits.

    An inserted bit counts as the first bit of the following run.
    """
    out = []
    last = None
    run = 0
    for bit in bits:
        out.append(bit)
        if bit == last:
            run += 1
        else:
            last = bit
            run = 1
        if run == MAX_STUFF_RUN:
            stuffed = 1 - bit
            out.append(stuffed)
            last = stuffed
            run = 1
    return out


def frame_length_bits(frame, interframe_bits=3):
    """Bit times the frame occupies the bus, including the interframe space."""
    return len(stuff(unstuffed_bits(frame))) + TAIL_BITS + interframe_bits


@dataclass
class _Queued:
    frame: Frame
    queued_at: int


@dataclass
class Node:
    name: str
    tx_queue_len: int
    queue: deque = field(default_factory=deque)
    dropped: int = 0  # frames refused or discarded (queue full, or node bus-off)
    tec: int = 0
    rec: int = 0
    bus_off: bool = False
    recovery_at: int = 0  # bit time at which a bus-off node recovers
    suspend_until: int = 0  # error-passive nodes wait before their next transmission

    @property
    def state(self):
        if self.bus_off:
            return BUS_OFF
        if self.tec > PASSIVE_LIMIT or self.rec > PASSIVE_LIMIT:
            return ERROR_PASSIVE
        return ERROR_ACTIVE


@dataclass(frozen=True)
class Transmission:
    """What the bus carried: a frame, or an error frame (`error` is True).

    For an error frame `frame` is None and `senders` are the nodes whose
    transmission was destroyed; they keep their frame queued.
    """

    frame: object
    senders: tuple
    start: int  # bit time at which the bus started carrying it
    end: int  # bit time at which the bus is free again (interframe included)
    error: bool = False


class Bus:
    def __init__(self, interframe_bits=3, tx_queue_len=8):
        self.interframe_bits = interframe_bits
        self.tx_queue_len = tx_queue_len
        self.time = 0
        self.busy_bits = 0
        self.error_frames = 0
        self.nodes = {}

    def add_node(self, name):
        if name in self.nodes:
            raise ValueError(f"node already exists: {name}")
        self.nodes[name] = Node(name, self.tx_queue_len)
        return self.nodes[name]

    def send(self, node_name, frame, at):
        """Queue a frame. Returns False and counts it if it cannot be queued.

        A frame is refused when the queue is full or the node is bus-off.
        """
        node = self.nodes[node_name]
        self._recover(node, at)
        if node.bus_off or len(node.queue) >= node.tx_queue_len:
            node.dropped += 1
            return False
        node.queue.append(_Queued(frame, at))
        return True

    def run_until(self, end):
        """Run the bus while it is idle before bit time `end`.

        A frame or error frame that starts before `end` is carried
        completely, so the bus time can finish up to one frame (at most
        135 bit times) past `end`. Returns the transmissions, in order.
        """
        done = []
        while self.time < end:
            for node in self.nodes.values():
                self._recover(node, self.time)
            contenders = [
                n
                for n in self.nodes.values()
                if n.queue
                and not n.bus_off
                and n.queue[0].queued_at <= self.time
                and n.suspend_until <= self.time
            ]
            if not contenders:
                ready = [
                    max(n.queue[0].queued_at, n.suspend_until)
                    for n in self.nodes.values()
                    if n.queue and not n.bus_off
                ]
                if not ready or min(ready) >= end:
                    self.time = end
                    break
                self.time = min(ready)
                continue
            done.append(self._transmit(contenders))
        return done

    # --- internals ---------------------------------------------------------

    @staticmethod
    def _recover(node, at):
        if node.bus_off and at >= node.recovery_at:
            node.bus_off = False
            node.tec = 0
            node.rec = 0

    def _transmit(self, contenders):
        best = min(arbitration_key(n.queue[0].frame) for n in contenders)
        group = [n for n in contenders if arbitration_key(n.queue[0].frame) == best]
        active = list(group)
        dropped_out = []  # error-passive nodes that lost a bit conflict
        while True:
            mismatch = self._first_mismatch(active)
            if mismatch is None:
                break
            index, sent = mismatch
            detectors = [n for n in active if sent[n.name] == 1]
            if any(n.state == ERROR_ACTIVE for n in detectors):
                return self._error_frame(active, dropped_out, index)
            # Only error-passive nodes saw a bit error. Their passive error
            # flag is recessive, so the bus carries the dominant frame on.
            dropped_out += detectors
            active = [n for n in active if sent[n.name] == 0]
        return self._success(active, dropped_out)

    @staticmethod
    def _first_mismatch(nodes):
        """First bit where the nodes' stuffed frames differ, or None.

        Returns (index, {node name: bit sent at that index}).
        """
        streams = {n.name: stuff(unstuffed_bits(n.queue[0].frame)) for n in nodes}
        for index in range(min(len(s) for s in streams.values())):
            sent = {name: bits[index] for name, bits in streams.items()}
            if len(set(sent.values())) > 1:
                return index, sent
        return None

    def _success(self, senders, dropped_out):
        frame = senders[0].queue[0].frame
        length = frame_length_bits(frame, self.interframe_bits)
        start = self.time
        self.time += length
        self.busy_bits += length
        for node in senders:
            node.queue.popleft()
            node.tec = max(0, node.tec - 1)
            self._suspend_if_passive(node)
        for node in dropped_out:
            self._tx_error(node)
        involved = {n.name for n in senders} | {n.name for n in dropped_out}
        for node in self.nodes.values():
            if node.name not in involved and not node.bus_off:
                node.rec = max(0, node.rec - 1)
        return Transmission(frame, tuple(n.name for n in senders), start, self.time)

    def _error_frame(self, colliding, dropped_out, index):
        # Bits up to and including the first differing one, then the active
        # error flag, the error delimiter and the interframe space.
        length = (
            index + 1 + ERROR_FLAG_BITS + ERROR_DELIMITER_BITS + self.interframe_bits
        )
        start = self.time
        self.time += length
        self.busy_bits += length
        self.error_frames += 1
        # The node that sent the dominant bit also counts a transmit error:
        # the error flag it hears is dominant, and stuffing forces it to send
        # a recessive bit within the next 6 bits.
        for node in colliding:
            self._tx_error(node)
        involved = {n.name for n in colliding} | {n.name for n in dropped_out}
        for node in self.nodes.values():
            if node.name not in involved and not node.bus_off:
                node.rec += RX_ERROR_STEP
        return Transmission(None, tuple(n.name for n in colliding), start, self.time, error=True)

    def _tx_error(self, node):
        node.tec += TX_ERROR_STEP
        if node.tec > BUS_OFF_LIMIT:
            node.bus_off = True
            node.recovery_at = self.time + BUS_OFF_RECOVERY_BITS
            node.dropped += len(node.queue)
            node.queue.clear()
        else:
            self._suspend_if_passive(node)

    def _suspend_if_passive(self, node):
        if node.state == ERROR_PASSIVE:
            node.suspend_until = self.time + SUSPEND_BITS
