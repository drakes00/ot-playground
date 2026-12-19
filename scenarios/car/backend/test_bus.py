import random

import pytest

from bus import (
    Bus,
    Frame,
    arbitration_key,
    crc15,
    frame_length_bits,
    stuff,
    unstuffed_bits,
)


def bits_of(text):
    return [int(c) for c in text]


def as_text(bits):
    return "".join(str(b) for b in bits)


def make_bus(*names, queue_len=8):
    bus = Bus(tx_queue_len=queue_len)
    for name in names:
        bus.add_node(name)
    return bus


def order(transmissions):
    return [t.frame.can_id for t in transmissions]


# --- CRC and stuffing ------------------------------------------------------


def test_crc15_matches_the_catalogue_check_value():
    # CRC-15/CAN, check value of the ASCII string "123456789".
    bits = [b for byte in b"123456789" for b in bits_of(format(byte, "08b"))]
    assert crc15(bits) == 0x059E


def test_stuffing_inserts_opposite_bit_after_five_identical_bits():
    assert as_text(stuff(bits_of("111111"))) == "1111101"
    assert as_text(stuff(bits_of("000000"))) == "0000010"


def test_inserted_bit_counts_in_the_next_run():
    # The inserted 0 is the first 0 of the next run, so four original
    # zeros are enough to trigger the next insertion.
    assert as_text(stuff(bits_of("1111100000"))) == "111110000010"
    assert as_text(stuff(bits_of("111110000011111"))) == "111110000010111110"


def test_no_stuffing_without_five_identical_bits():
    assert as_text(stuff(bits_of("1111011110"))) == "1111011110"


# --- frame length ----------------------------------------------------------


@pytest.mark.parametrize("n", range(9))
def test_unstuffed_length_matches_the_frame_layout(n):
    std = Frame(0x123, bytes(range(n)))
    ext = Frame(0x1234567, bytes(range(n)), extended=True)
    # 47 + 8n and 67 + 8n include 10 tail bits and 3 interframe bits.
    assert len(unstuffed_bits(std)) + 10 + 3 == 47 + 8 * n
    assert len(unstuffed_bits(ext)) + 10 + 3 == 67 + 8 * n


def test_frame_length_stays_within_the_worst_case():
    rng = random.Random(1)
    for _ in range(500):
        n = rng.randint(0, 8)
        frame = Frame(rng.randint(0, 0x7FF), bytes(rng.getrandbits(8) for _ in range(n)))
        length = frame_length_bits(frame)
        assert 47 + 8 * n <= length <= 47 + 8 * n + (34 + 8 * n - 1) // 4
    assert frame_length_bits(Frame(0x555, bytes([0x55] * 8))) <= 135


def test_stuffing_makes_a_frame_longer():
    plain = Frame(0x555, bytes([0x55] * 8))
    zeros = Frame(0x000, bytes(8))
    assert frame_length_bits(zeros) > frame_length_bits(plain)


def test_remote_frame_has_no_data_bits():
    remote = Frame(0x123, rtr=True, rtr_dlc=4)
    assert len(unstuffed_bits(remote)) + 10 + 3 == 47


# --- arbitration key -------------------------------------------------------


def test_lower_id_has_the_lower_key():
    assert arbitration_key(Frame(0x100)) < arbitration_key(Frame(0x101))


def test_data_frame_beats_remote_frame_with_same_id():
    assert arbitration_key(Frame(0x100)) < arbitration_key(Frame(0x100, rtr=True))


def test_standard_frame_beats_extended_frame_with_same_base_id():
    standard = Frame(0x100)
    extended = Frame(0x100 << 18, extended=True)
    assert arbitration_key(standard) < arbitration_key(extended)
    # Even a standard remote frame beats an extended data frame.
    assert arbitration_key(Frame(0x100, rtr=True)) < arbitration_key(extended)


def test_extended_frame_with_lower_base_id_beats_standard_frame():
    extended = Frame(0x0FF << 18, extended=True)
    assert arbitration_key(extended) < arbitration_key(Frame(0x100))


# --- bus behaviour ---------------------------------------------------------


def test_lowest_id_wins_among_frames_queued_together():
    bus = make_bus("A", "B", "C")
    bus.send("A", Frame(0x300), 0)
    bus.send("B", Frame(0x100), 0)
    bus.send("C", Frame(0x200), 0)
    assert order(bus.run_until(10_000)) == [0x100, 0x200, 0x300]


def test_frames_follow_each_other_with_the_interframe_space():
    bus = make_bus("A", "B")
    a, b = Frame(0x100, b"\x01"), Frame(0x200, b"\x02")
    bus.send("A", a, 0)
    bus.send("B", b, 0)
    first, second = bus.run_until(10_000)
    assert first.start == 0
    assert first.end == frame_length_bits(a)
    assert second.start == first.end
    assert second.end == first.end + frame_length_bits(b)


def test_a_frame_queued_later_starts_when_it_is_queued():
    bus = make_bus("A")
    bus.send("A", Frame(0x100), 500)
    (t,) = bus.run_until(10_000)
    assert t.start == 500


def test_arbitration_is_not_preemptive():
    bus = make_bus("A", "B")
    low = Frame(0x700, bytes(8))
    bus.send("A", low, 0)
    bus.send("B", Frame(0x001), 10)  # higher priority, ready while A transmits
    first, second = bus.run_until(10_000)
    assert first.frame == low
    assert second.start == first.end  # waits for the frame in progress
    assert second.start - 10 <= 135  # maximum blocking time


def test_loser_keeps_its_place_and_goes_next():
    bus = make_bus("A", "B", "C")
    bus.send("A", Frame(0x100), 0)
    bus.send("B", Frame(0x200), 0)
    bus.send("C", Frame(0x150), 5)  # queued during A's frame
    assert order(bus.run_until(10_000)) == [0x100, 0x150, 0x200]


def test_a_node_sends_its_frames_in_queue_order():
    bus = make_bus("A", "B")
    bus.send("A", Frame(0x500), 0)
    bus.send("A", Frame(0x010), 0)  # behind 0x500 in the same FIFO
    bus.send("B", Frame(0x400), 0)
    assert order(bus.run_until(10_000)) == [0x400, 0x500, 0x010]


def test_flood_at_id_zero_delays_every_other_frame():
    bus = make_bus("FLOOD", "ECU", queue_len=50)
    for _ in range(20):
        bus.send("FLOOD", Frame(0x000, bytes(8)), 0)
    bus.send("ECU", Frame(0x100), 0)
    result = order(bus.run_until(100_000))
    assert result[:20] == [0x000] * 20
    assert result[20] == 0x100


def test_flood_between_ids_only_delays_higher_ids():
    bus = make_bus("FLOOD", "LOW", "HIGH", queue_len=50)
    for _ in range(10):
        bus.send("FLOOD", Frame(0x150, bytes(8)), 0)
    bus.send("LOW", Frame(0x100), 0)
    bus.send("HIGH", Frame(0x200), 0)
    result = order(bus.run_until(100_000))
    assert result[0] == 0x100
    assert result[-1] == 0x200


def test_full_queue_refuses_frames_and_counts_them():
    bus = make_bus("A", queue_len=2)
    assert bus.send("A", Frame(0x100), 0)
    assert bus.send("A", Frame(0x101), 0)
    assert not bus.send("A", Frame(0x102), 0)
    assert bus.nodes["A"].dropped == 1
    assert order(bus.run_until(10_000)) == [0x100, 0x101]


def test_identical_frames_from_two_nodes_are_one_transmission():
    bus = make_bus("A", "B")
    frame = Frame(0x100, b"\x01\x02")
    bus.send("A", frame, 0)
    bus.send("B", frame, 0)
    (t,) = bus.run_until(10_000)
    assert set(t.senders) == {"A", "B"}
    assert not bus.nodes["A"].queue and not bus.nodes["B"].queue


# --- error model -----------------------------------------------------------


def first_difference(frame_a, frame_b):
    a, b = stuff(unstuffed_bits(frame_a)), stuff(unstuffed_bits(frame_b))
    return next(i for i, (x, y) in enumerate(zip(a, b)) if x != y)


def test_same_arbitration_field_with_different_data_gives_an_error_frame():
    bus = make_bus("A", "B", "C")
    fa, fb = Frame(0x100, b"\x01"), Frame(0x100, b"\x02")
    bus.send("A", fa, 0)
    bus.send("B", fb, 0)
    bus.send("C", Frame(0x200), 0)
    first = bus.run_until(1)[0]
    assert first.error and first.frame is None
    assert set(first.senders) == {"A", "B"}
    # Bits up to the first difference, error flag, delimiter, interframe.
    assert first.end - first.start == first_difference(fa, fb) + 1 + 6 + 8 + 3
    assert bus.error_frames == 1


def test_error_frame_counters():
    bus = make_bus("A", "B", "C")
    bus.send("A", Frame(0x100, b"\x01"), 0)
    bus.send("B", Frame(0x100, b"\x02"), 0)
    bus.send("C", Frame(0x200), 0)
    bus.run_until(1)
    assert (bus.nodes["A"].tec, bus.nodes["B"].tec) == (8, 8)
    assert bus.nodes["C"].rec == 1  # saw the error frame
    # Both colliding frames are still queued for retransmission.
    assert len(bus.nodes["A"].queue) == 1 and len(bus.nodes["B"].queue) == 1


def test_other_traffic_waits_while_colliding_nodes_retransmit():
    bus = make_bus("A", "B", "C")
    bus.send("A", Frame(0x100, b"\x01"), 0)
    bus.send("B", Frame(0x100, b"\x02"), 0)
    bus.send("C", Frame(0x200), 0)
    result = bus.run_until(1_000_000)
    ok = [t for t in result if not t.error]
    # Both colliding frames and C's frame all get through in the end.
    assert sorted(t.frame.can_id for t in ok) == [0x100, 0x100, 0x200]
    # C saw every error frame and decrements only on frames it did not send.
    assert 0 < bus.nodes["C"].rec <= bus.error_frames


def test_receiver_counter_decreases_after_a_good_frame():
    bus = make_bus("A", "C")
    bus.nodes["C"].rec = 5
    bus.send("A", Frame(0x300), 0)
    bus.run_until(1)
    assert bus.nodes["C"].rec == 4


def fill(bus, node, frame, n):
    for _ in range(n):
        assert bus.send(node, frame, 0)


def test_repeated_collisions_end_with_the_recessive_sender_bus_off():
    bus = make_bus("A", "B", queue_len=64)
    # A sends the dominant bit where the two frames first differ.
    fill(bus, "A", Frame(0x100, b"\x01"), 40)
    fill(bus, "B", Frame(0x100, b"\x02"), 40)
    result = bus.run_until(10_000_000)
    a, b = bus.nodes["A"], bus.nodes["B"]
    # Both nodes count 8 per error frame; after 16 they are error-passive.
    assert bus.error_frames == 16
    assert b.state == "bus-off"
    assert a.state == "error-active"
    # B's remaining frames were discarded; every frame of A got through.
    assert b.dropped > 0
    assert not a.queue
    assert sum(1 for t in result if not t.error and t.senders == ("A",)) == 40


def test_bus_off_node_refuses_frames_until_it_recovers():
    bus = make_bus("A", "B", queue_len=64)
    fill(bus, "A", Frame(0x100, b"\x01"), 40)
    fill(bus, "B", Frame(0x100, b"\x02"), 40)
    b = bus.nodes["B"]
    while not b.bus_off:
        bus.run_until(bus.time + 100)
    dropped = b.dropped
    assert not bus.send("B", Frame(0x300), bus.time)
    assert b.dropped == dropped + 1
    assert b.recovery_at - bus.time <= 128 * 11
    assert bus.send("B", Frame(0x300), b.recovery_at)
    assert b.state == "error-active" and (b.tec, b.rec) == (0, 0)


def test_error_passive_node_waits_before_its_next_transmission():
    bus = make_bus("A")
    bus.nodes["A"].tec = 200  # error-passive
    bus.send("A", Frame(0x100), 0)
    bus.send("A", Frame(0x101), 0)
    first, second = bus.run_until(10_000)
    assert second.start == first.end + 8


def test_error_active_node_does_not_wait():
    bus = make_bus("A")
    bus.send("A", Frame(0x100), 0)
    bus.send("A", Frame(0x101), 0)
    first, second = bus.run_until(10_000)
    assert second.start == first.end


def test_error_passive_loser_of_a_collision_does_not_destroy_the_frame():
    bus = make_bus("A", "B")
    bus.nodes["B"].tec = 200  # error-passive, sends the recessive bit
    fa, fb = Frame(0x100, b"\x01"), Frame(0x100, b"\x02")
    bus.send("A", fa, 0)
    bus.send("B", fb, 0)
    first = bus.run_until(1)[0]
    assert not first.error
    assert first.frame == fa and first.senders == ("A",)
    assert bus.nodes["B"].tec == 208
    assert len(bus.nodes["B"].queue) == 1  # B retransmits later


def test_run_until_stops_at_the_end_time_when_idle():
    bus = make_bus("A")
    assert bus.run_until(1000) == []
    assert bus.time == 1000


def test_a_frame_started_before_the_end_time_finishes():
    bus = make_bus("A")
    bus.send("A", Frame(0x100, bytes(8)), 0)
    (t,) = bus.run_until(10)
    assert t.end > 10
    assert bus.time == t.end
    assert bus.run_until(20) == []  # already past 20, nothing runs


def test_frame_queued_after_the_end_time_waits_for_the_next_run():
    bus = make_bus("A")
    bus.send("A", Frame(0x100), 600)
    assert bus.run_until(500) == []
    (t,) = bus.run_until(1000)
    assert t.start == 600


def test_busy_bits_count_transmitted_bits():
    bus = make_bus("A")
    frames = [Frame(0x100, b"\x01"), Frame(0x101, b"\x02")]
    for f in frames:
        bus.send("A", f, 0)
    bus.run_until(10_000)
    assert bus.busy_bits == sum(frame_length_bits(f) for f in frames)


def test_same_inputs_give_the_same_result():
    def run():
        bus = make_bus("A", "B", "C", queue_len=100)
        rng = random.Random(7)
        for i in range(60):
            node = "ABC"[i % 3]
            frame = Frame(rng.randint(0, 0x7FF), bytes(rng.getrandbits(8) for _ in range(3)))
            bus.send(node, frame, rng.randint(0, 2000))
        return bus.run_until(1_000_000)

    # Frames with equal IDs but different data would raise; fix the seed so
    # the generated set has none, and compare two runs.
    assert run() == run()
