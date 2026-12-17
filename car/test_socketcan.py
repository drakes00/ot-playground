"""SocketCAN adapter tests.

The pure tests need no kernel support. The integration tests use real vcan
interfaces and are skipped when they cannot be opened. To run them without
root, use `./test-in-netns.sh`, which creates the interfaces in a private
network namespace.
"""

import threading
import time

import pytest

from bus import Frame
from config import load_model
from runtime import Runtime
from socketcan import (
    CAN_EFF_FLAG,
    CAN_ERR_FLAG,
    CAN_RTR_FLAG,
    CanSocket,
    pack_frame,
    unpack_frame,
)

# --- frame conversion ------------------------------------------------------


@pytest.mark.parametrize(
    "frame",
    [
        Frame(0x123, b"\x01\x02\x03"),
        Frame(0x7FF, bytes(range(8))),
        Frame(0x000),
        Frame(0x1ABCDEF0, b"\xff", extended=True),
        Frame(0x100, rtr=True, rtr_dlc=4),
        Frame(0x1ABCDEF0, extended=True, rtr=True, rtr_dlc=2),
    ],
)
def test_frame_round_trip(frame):
    raw = pack_frame(frame)
    assert len(raw) == 16
    assert unpack_frame(raw) == frame


def test_flags_in_the_can_id_word():
    assert int.from_bytes(pack_frame(Frame(0x12, extended=True))[:4], "little") == 0x12 | CAN_EFF_FLAG
    assert int.from_bytes(pack_frame(Frame(0x12, rtr=True))[:4], "little") == 0x12 | CAN_RTR_FLAG


def test_kernel_error_frame_is_dropped():
    raw = bytearray(pack_frame(Frame(0x01)))
    raw[:4] = (CAN_ERR_FLAG | 0x04).to_bytes(4, "little")
    assert unpack_frame(bytes(raw)) is None


# --- runtime with fake sockets ---------------------------------------------


class FakeCan:
    def __init__(self, incoming=()):
        self.incoming = list(incoming)  # (Frame, timestamp) pairs returned once
        self.written = []

    def read_all(self, until=None):
        out, self.incoming = self.incoming, []
        return out

    def write(self, frame):
        self.written.append(frame)
        return True


class Clock:
    def __init__(self):
        self.now = 1000.0

    def __call__(self):
        return self.now


@pytest.fixture
def model():
    return load_model("config.toml")


def make_runtime(model, incoming=(), foreign=()):
    clock = Clock()
    input_can, mirror = FakeCan(incoming), FakeCan(foreign)
    return Runtime(model, input_can, mirror, clock), input_can, mirror, clock


def test_bit_time_follows_the_wall_clock(model):
    rt, _, _, clock = make_runtime(model)
    clock.now += 0.5
    assert rt.bit_time(clock.now) == 62_500
    assert rt.bit_time(clock.now - 10) == 0  # never negative


def test_bus_traffic_goes_to_the_mirror_and_ecu_frames_to_the_input(model):
    rt, input_can, mirror, clock = make_runtime(model)
    clock.now += 0.1
    done = rt.poll()
    ids = {t.frame.can_id for t in done if not t.error}
    assert {0x100, 0x110, 0x120, 0x200, 0x300} <= ids
    assert [f.can_id for f in mirror.written] == [t.frame.can_id for t in done if not t.error]
    assert [f.can_id for f in input_can.written] == [f.can_id for f in mirror.written]


def test_external_frames_are_mirrored_but_not_echoed_on_the_input(model):
    stamp = 1000.0 + 0.03  # 30 ms after the start
    rt, input_can, mirror, clock = make_runtime(model, incoming=[(Frame(0x7E0, b"\x01"), stamp)])
    clock.now += 0.1
    done = rt.poll()
    external = [t for t in done if t.frame and t.frame.can_id == 0x7E0]
    assert len(external) == 1 and external[0].senders == (model.external_node,)
    assert external[0].start >= rt.bit_time(stamp)  # not before the kernel timestamp
    assert Frame(0x7E0, b"\x01") in mirror.written
    assert Frame(0x7E0, b"\x01") not in input_can.written


def test_error_frames_are_not_written_anywhere(model):
    # Stamped exactly 70 ms after the start, when PEDALS is due: both queue
    # a 0x100 frame at the same bit time, with different data.
    spoof = Frame(0x100, bytes([200, 0]))
    rt, _, mirror, clock = make_runtime(model, incoming=[(spoof, 1000.07)])
    clock.now += 0.1
    done = rt.poll()
    assert any(t.error for t in done)
    sent = [t.frame for t in done if not t.error]
    assert mirror.written == sent  # nothing written for the error frames


def test_frames_written_by_someone_else_on_the_mirror_are_counted(model):
    rt, _, _, clock = make_runtime(model, foreign=[(Frame(0x42), None), (Frame(0x42), None), (Frame(0x43), None)])
    clock.now += 0.01
    rt.poll()
    assert rt.foreign_frames[0x42] == 2 and rt.foreign_frames[0x43] == 1


# --- real vcan interfaces --------------------------------------------------


def vcan_available():
    try:
        CanSocket("vcan0").close()
        CanSocket("vcanbus").close()
    except OSError:
        return False
    return True


needs_vcan = pytest.mark.skipif(not vcan_available(), reason="vcan0/vcanbus not available (see test-in-netns.sh)")


def drain(sock):
    return [frame for frame, _ in sock.read_all()]


@needs_vcan
def test_frames_cross_the_real_interfaces(model):
    rt = Runtime(model, CanSocket("vcan0"), CanSocket("vcanbus"))
    student_in, student_bus = CanSocket("vcan0"), CanSocket("vcanbus")
    student_in.write(Frame(0x7E0, b"\xaa\xbb"))
    seen_input, seen_bus = [], []
    deadline = time.time() + 0.3
    while time.time() < deadline:
        rt.poll()
        seen_input += drain(student_in)
        seen_bus += drain(student_bus)
        time.sleep(0.005)
    # The mirror carries the student's frame and the ECUs' frames.
    assert Frame(0x7E0, b"\xaa\xbb") in seen_bus
    assert {0x100, 0x110, 0x120, 0x200, 0x300} <= {f.can_id for f in seen_bus}
    # The input interface carries the ECUs' frames too (the student's own
    # frame is not delivered back to the socket that sent it).
    assert 0x100 in {f.can_id for f in seen_input}
    assert rt.foreign_frames == {}


@needs_vcan
def test_a_frame_written_on_the_mirror_by_a_student_is_counted(model):
    rt = Runtime(model, CanSocket("vcan0"), CanSocket("vcanbus"))
    student_bus = CanSocket("vcanbus")
    student_bus.write(Frame(0x555, b"\x01"))
    time.sleep(0.01)
    rt.poll()
    assert rt.foreign_frames[0x555] == 1


@needs_vcan
def test_flood_on_the_input_interface_starves_the_dashboard(model):
    rt = Runtime(model, CanSocket("vcan0"), CanSocket("vcanbus"))
    rt.net.store.set("sensor.bcm.ignition_request", 2, 0, "gui")
    flooder = CanSocket("vcan0")
    stop = threading.Event()

    def flood():
        while not stop.is_set():
            for _ in range(4):
                flooder.write(Frame(0x000, bytes(8)))
            time.sleep(0.0005)

    thread = threading.Thread(target=flood)
    thread.start()
    try:
        end = time.time() + 0.9
        while time.time() < end:
            rt.poll()
            time.sleep(0.005)
    finally:
        stop.set()
        thread.join()
    readings = rt.net.ecus["DASH"].readings(rt.net.bus.time)
    assert all(v is None for v in readings.values())
    assert rt.net.bus.nodes[model.external_node].dropped > 0  # the flood overran its queue


@needs_vcan
def test_read_all_stops_at_the_given_time_and_keeps_the_rest():
    reader, writer = CanSocket("vcan0"), CanSocket("vcan0")
    writer.write(Frame(0x01))
    time.sleep(0.01)
    boundary = time.time()
    time.sleep(0.01)
    writer.write(Frame(0x02))
    time.sleep(0.01)
    assert [f.can_id for f, _ in reader.read_all(until=boundary)] == [0x01]
    assert [f.can_id for f, _ in reader.read_all()] == [0x02]
