"""Raw SocketCAN sockets (standard library only). See ARCHITECTURE.md section 5.

A socket does not receive the frames it sends itself (the kernel option
CAN_RAW_RECV_OWN_MSGS is off by default). The car process relies on this:
what it reads on `vcan0` was sent by someone else, and what it reads on
`vcanbus` was not written by the simulator.
"""

import errno
import socket
import struct

from bus import Frame

CAN_EFF_FLAG = 0x80000000
CAN_RTR_FLAG = 0x40000000
CAN_ERR_FLAG = 0x20000000
CAN_EFF_MASK = 0x1FFFFFFF
CAN_SFF_MASK = 0x7FF

FRAME_FORMAT = "=IB3x8s"  # struct can_frame: id, dlc, 3 padding bytes, 8 data bytes
FRAME_SIZE = struct.calcsize(FRAME_FORMAT)
SO_TIMESTAMPNS = getattr(socket, "SO_TIMESTAMPNS", 35)  # Linux value, not exported by Python
TIMESPEC_FORMAT = "ll"  # struct timespec of the kernel's ancillary message

WRITE_ERRORS_TO_COUNT = (errno.ENOBUFS, errno.EAGAIN, errno.ENETDOWN)


def pack_frame(frame):
    can_id = frame.can_id
    if frame.extended:
        can_id |= CAN_EFF_FLAG
    if frame.rtr:
        can_id |= CAN_RTR_FLAG
    return struct.pack(FRAME_FORMAT, can_id, frame.dlc, frame.data.ljust(8, b"\0"))


def unpack_frame(raw):
    """A Frame, or None for a kernel error frame."""
    can_id, dlc, data = struct.unpack(FRAME_FORMAT, raw[:FRAME_SIZE])
    if can_id & CAN_ERR_FLAG:
        return None
    extended = bool(can_id & CAN_EFF_FLAG)
    ident = can_id & (CAN_EFF_MASK if extended else CAN_SFF_MASK)
    dlc = min(dlc, 8)
    if can_id & CAN_RTR_FLAG:
        return Frame(ident, extended=extended, rtr=True, rtr_dlc=dlc)
    return Frame(ident, bytes(data[:dlc]), extended=extended)


def _timestamp(ancillary):
    for level, kind, data in ancillary:
        if level == socket.SOL_SOCKET and kind == SO_TIMESTAMPNS:
            seconds, nanoseconds = struct.unpack(TIMESPEC_FORMAT, data[: struct.calcsize(TIMESPEC_FORMAT)])
            return seconds + nanoseconds / 1e9
    return None


class CanSocket:
    def __init__(self, interface):
        self.interface = interface
        self.sock = socket.socket(socket.AF_CAN, socket.SOCK_RAW, socket.CAN_RAW)
        self.sock.bind((interface,))
        self.sock.setsockopt(socket.SOL_SOCKET, SO_TIMESTAMPNS, 1)
        self.sock.setblocking(False)
        self._held = None  # one frame read too early, returned by the next read_all()
        self.write_errors = 0  # frames the kernel refused (queue full, interface down)

    def read_all(self, until=None):
        """Frames waiting on the interface, as (Frame, kernel receive time in
        seconds since the epoch, or None) pairs.

        With `until`, frames received after that time are left for the next
        call. Without it, a sender writing faster than this loop reads would
        keep it reading forever.
        """
        received = []
        if self._held is not None:
            received.append(self._held)
            self._held = None
        while True:
            try:
                raw, ancillary, _, _ = self.sock.recvmsg(FRAME_SIZE, socket.CMSG_SPACE(struct.calcsize(TIMESPEC_FORMAT)))
            except BlockingIOError:
                return received
            frame = unpack_frame(raw)
            if frame is None:
                continue
            stamp = _timestamp(ancillary)
            if until is not None and stamp is not None and stamp > until:
                self._held = (frame, stamp)
                return received
            received.append((frame, stamp))

    def write(self, frame):
        try:
            self.sock.send(pack_frame(frame))
        except OSError as exc:
            if exc.errno not in WRITE_ERRORS_TO_COUNT:
                raise
            self.write_errors += 1
            return False
        return True

    def close(self):
        self.sock.close()
