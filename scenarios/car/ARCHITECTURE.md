# Car scenario (CAN bus) — Architecture

Status: draft, 2026-12-14. No code exists yet. This document covers the
simulator only (the normal, unattacked car and its CAN bus). Attacks are
out of scope here, as they are for the bottle plant.

## 1. Overview

A second scenario in this repository: a car whose ECUs exchange messages
over a simulated CAN bus. Students use standard tools against it
(can-utils: `candump`, `cansend`, `cangen`; python-can; cantools;
SavvyCAN). The bus model arbitrates frames by ID, which a plain Linux
`vcan` interface does not do. Without arbitration, flooding the bus with
a low ID would have no effect on other messages, and the starvation and
timeout behaviour the course wants to show would not appear.

The bottle plant (`../plant/`) is a separate scenario. Its constraints in the
root `CLAUDE.md` (#1–#6) concern Modbus and the Soft-PLC and do not apply
to this scenario. The two scenarios share no code: each has its own
`backend/`, `frontend/`, Dockerfile and documentation.

GUI controls: start/stop (ignition), accelerator, brake, steering.
GUI displays: speedometer, tachometer, ignition lamp, bus statistics.

## 2. Process layout

One Python 3 process, one asyncio event loop, one thread. All modules are
in `backend/` (next to this file).

| Module | Role |
|---|---|
| `config.py` | Loads `config.toml` and the DBC, checks them against each other (section 2.2) and builds the model used by the other modules. |
| `store.py` | In-memory tag store. Each value is stored with the virtual time of its last write. Accessed through a small interface (`get`, `set`, `age`), so another implementation could replace it. None is planned. |
| `physics.py` | Vehicle model, 50 Hz virtual time. Longitudinal: engine torque, brake force, rolling and air drag. Lateral: bicycle model for heading and position. |
| `ecus.py` | One object per ECU: PEDALS, STEERING, BRAKE, ENGINE, BCM, DASH, EPS. Each queues its periodic frames, reads the signals it decoded from the bus (stale after the DBC timeout) and writes its outputs. |
| `network.py` | One call per slice: ECUs queue their due frames, the bus runs, delivered frames (from ECUs and from `EXTERNAL`) are decoded into the receivers' `ecu.<node>.rx.*` keys, then ECUs compute their outputs. |
| `bus.py` | Virtual-time arbitration (section 4). |
| `socketcan.py` | Raw `socket.AF_CAN` sockets for `vcan0` and `vcanbus`. Standard library only. |
| `server.py` | WebSocket server and static frontend files. |

Dependencies: `cantools` (DBC parsing, signal encode/decode), `websockets`. Python 3.11 or later (`tomllib`). Managed with uv.
No Valkey and no native build step.

### 2.1 Tag store namespaces

| Prefix | Written by | Meaning |
|---|---|---|
| `sensor.*` | GUI or physics | Wiring into an ECU: pedal positions, steering angle, ignition request, wheel speed, rpm. |
| `act.*` | an ECU | Wiring out of an ECU into physics: engine torque, brake pressure, steering angle (from EPS). |
| `phys.*` | physics | True state of the car: speed, heading, position. |
| `ecu.<node>.rx.<signal>` | bus layer | What that node last decoded from the bus, with its timestamp. |

Because `phys.speed_kph` (true) and `ecu.DASH.rx.vehicle_speed_kph`
(decoded by the dashboard) are separate keys, the GUI can show both side
by side.

GUI controls are written to `sensor.*` keys of PEDALS, STEERING and BCM.
They never enter the bus as CAN frames, only as the ECU's own sensor
input.

### 2.2 Binding file and startup checks

`backend/config.toml` holds bus settings, interface names, the DBC path and
the binding between DBC signals and tag-store keys. `backend/can/car.dbc`
holds messages and signals. At startup the process checks that:

1. every `[[message]]` in `config.toml` exists in the DBC, binds exactly
   its signals, and has one sender node in the DBC; every DBC message is
   bound; signal names are unique;
2. every tag-store key read by a transmitter has a declared writer (`gui`,
   `physics` or a DBC node); `act.*` keys are written by an ECU; `ecu.*`
   keys are written by the bus layer only (the store refuses any other
   write);
3. each `[receive]` node exists and the DBC lists it as a receiver of a
   signal of each message it decodes;
4. the bitrate equals the DBC `Baudrate`, and every message has
   `GenMsgCycleTime` and `GenMsgTimeout`.

If either check fails the process exits with a message naming the
signal or key. The DBC may be given to students or withheld, depending on
the exercise; the simulator reads it either way.

## 3. Time model

The bus has its own virtual clock. Real time advances in slices of
`slice_ms` (5 ms). In each slice the process does, in order:

1. Read the frames waiting on `vcan0` that the kernel received before the
   start of the slice (non-blocking; a frame stamped later is kept for the
   next slice, so a sender faster than the loop cannot block it). Each
   goes into the transmit queue of the node `EXTERNAL`, stamped with its
   kernel receive time (`SO_TIMESTAMPNS`) converted to bus virtual time.
   The frames are queued in time order and the bus runs up to each
   frame's stamp before it is queued, so the queue is as full as it was
   when the frame was sent. If the queue then holds `tx_queue_len` frames,
   the frame is dropped and a counter is incremented (this stands in for
   the `ENOBUFS` error a real driver returns).
2. Each internal ECU queues the periodic frames that are due.
3. Run the arbitration loop (section 4) until the bus virtual time reaches
   the end of the slice.
4. For each frame transmitted: write it to `vcanbus`; write it to `vcan0`
   if it came from an internal ECU; decode it into the `ecu.<node>.rx.*`
   keys of its receivers.

The bus virtual time never runs ahead of the wall clock. If the queues
hold more frames than fit in a slice, the rest wait for the next slice. A
frame therefore reaches `vcanbus` at most one slice after its virtual
transmission time.

The speed factor in `config.toml` scales vehicle physics only. External
tools such as `cangen` send in real time, and the bitrate is the setting
that makes saturation visible. If the bus clock were also scaled, the
arbitration students observe would no longer match the bitrate they were
told.

## 4. Arbitration and errors

The arbitration loop works on whole frames, not bits. The error model
(section 4.2) is part of the design but is implemented after the first
working arbitration loop.

### 4.1 Arbitration

- The bus becomes idle at virtual time T. The nodes whose head-of-queue
  frame is already queued at T are the contenders.
- The arbitration field of a frame is the bit string sent from the first
  ID bit up to and including the RTR bit (standard frame: base ID,
  RTR; extended frame: base ID, SRR, IDE, extended ID, RTR). Bits are
  compared in wire order. A dominant bit (0) beats a recessive bit (1).
  The frame whose arbitration field is lowest wins. Consequences: the
  lowest ID wins; a data frame beats a remote frame with the same ID; a
  standard frame beats an extended frame with the same base ID.
- The winner occupies the bus for its duration, then T advances by that
  duration. The duration is the number of bits of the frame, including
  stuff bits computed from the actual bit sequence, plus
  `interframe_bits` (3), divided by the bitrate. Standard frame:
  47 + 8n bits before stuffing (n = data bytes). Extended frame:
  67 + 8n bits.
- Arbitration is not preemptive. A frame that becomes ready while another
  frame is on the bus waits until that frame ends. The longest standard
  frame (8 data bytes, worst-case stuffing) lasts 135 bits, which is
  1.08 ms at 125 kbit/s. This is the maximum blocking delay of the
  highest-priority message.
- If no frame is queued, T jumps to the time the next frame is queued.
- IDs `0x7F0`-`0x7FF` (first 7 bits all recessive) are forbidden by the
  CAN specification for receivers but SocketCAN accepts them. The
  simulator transmits them like any other ID.
- Each node has one FIFO transmit queue. Mailboxes with priority are not
  modelled.
- Frame types: standard and extended data frames, remote frames (no data
  bytes, DLC only). Not modelled: CAN FD (the vcan interfaces are created
  with the classical MTU, so the kernel rejects FD frames), overload
  frames.

A frame read from `vcan0` with fewer data bytes than the DBC defines for
its ID is still transmitted and arbitrates normally. Receivers that
decode it ignore it, because the decoder reports a length error. A
receiver that never gets a valid frame goes into timeout (section 6).

### 4.2 Error model

Implemented in `bus.py`. Applies when two or more contenders have the same
arbitration field.

- Same arbitration field, same control field and same data: one
  transmission, all senders succeed (valid on a real bus).
- Same arbitration field, different control field or data: the frames are
  identical up to a first differing bit. At that bit one node sends a
  dominant bit (0) and the other a recessive bit (1), and the bus carries
  0. The node that sent 1 detects a bit error. The first differing bit is
  computed from the stuffed bit sequences.
  - If at least one node that detected the error is error-active, it sends
    an active error flag. The frames of all colliding nodes are destroyed.
    The bus is occupied by the bits up to and including the first differing
    one, 6 bits of error flag, 8 bits of error delimiter and the interframe
    space. All colliding nodes keep their frame queued and retransmit. The
    node that sent the dominant bit also counts a transmit error: it hears
    the dominant error flag, and stuffing forces it to send a recessive
    bit within the next 6 bits.
  - If every node that detected the error is error-passive, their error
    flag is recessive and the bus is not disturbed. The frame of the
    dominant sender is transmitted completely and succeeds. The detecting
    nodes count a transmit error and retransmit later.
  - With more than two different frames, the same rule is applied again to
    the nodes still sending after the first differing bit.
- Counters per node, TEC (transmit) and REC (receive):
  - transmit error (including a bit error detected by the sender): TEC += 8;
  - receiver that sees an error frame: REC += 1;
  - successful transmission: TEC −= 1; successful reception of a frame the
    node did not send: REC −= 1; neither goes below 0.
- Node states:
  - error-active: TEC and REC ≤ 127.
  - error-passive: TEC > 127 or REC > 127. After each transmission or
    transmit error, the node waits 8 extra bit times before it may start
    another transmission.
  - bus-off: TEC > 255. The node discards its queued frames (counted as
    dropped) and refuses new ones. It returns to error-active, with TEC and
    REC set to 0, 128 × 11 bit times after it went bus-off. The real
    recovery counts 128 occurrences of 11 recessive bits on the bus; this
    is the same duration on an idle bus.
- A bus-off internal ECU stops sending its periodic messages until it
  recovers. A bus-off `EXTERNAL` node refuses everything read from `vcan0`
  and increments its dropped counter.
- Consequence for same-ID collisions between two nodes that both retransmit
  every time: both reach error-passive after 16 error frames (TEC = 128).
  From then on the node that sends the recessive bit at the first
  differing bit gains 8 per round, the other loses 1, and the first one
  reaches bus-off after 16 more rounds. The unit tests check this
  sequence.
- All frames read from `vcan0` belong to one node, `EXTERNAL`. A student
  who wants two separate attacker nodes cannot get them in version 1.
- Queue time of an external frame: the kernel receive timestamp of the
  frame on `vcan0` (`SO_TIMESTAMPNS`), converted to bus virtual time.

Not modelled: ACK errors (a node alone on the bus), CRC, form or stuff
errors injected from outside; dominant bits injected into the interframe
space or the end-of-frame (double-receive and freeze-loop attacks);
physical-layer effects. These need bit-level access to the bus, which vcan
does not provide.

## 5. Interfaces and Docker

Students run Docker on Linux without root on the host.

- The `vcan` kernel module must be loaded on the host once, by someone
  with root (`modprobe vcan`, or a file in `/etc/modules-load.d/`). A
  container cannot load kernel modules.
- The car container runs with `--cap-add NET_ADMIN`. Its entrypoint
  creates `vcan0` and `vcanbus` inside the container's network namespace,
  so the host's network is untouched.
- Students run their tools in a second container that shares the car
  container's network namespace (`docker run --network container:car ...`)
  or with `docker exec`.
- The web interface is served on port 3000 like the plant.

Implementation (`socketcan.py`, `runtime.py`, `main.py`):

- One raw `AF_CAN` socket per interface, used for reading and writing. The
  kernel does not deliver a socket's own frames back to it, so what the
  simulator reads on `vcan0` was sent by someone else, and what it reads on
  `vcanbus` was not written by the simulator.
- The bus virtual time follows the wall clock: bit time = seconds since
  start × bitrate. A frame started before the end of a slice is carried
  completely, so the bus can end up to 135 bit times ahead.
- `python main.py --ignition 2 --accel 30` runs the simulator with fixed
  driver inputs (`--brake`, `--steering` also exist) until there is a GUI.
  It prints speed, rpm, error frames and foreign frames once per second.
- `Dockerfile` and `backend/entrypoint.sh` create `vcan0` and `vcanbus` in the
  container and run the command. Tested with
  `docker run --cap-add NET_ADMIN`, then a second container started with
  `--network container:car` running `candump vcanbus`.
- `backend/test-in-netns.sh` runs the whole test suite with real vcan
  interfaces, without root, in a private user and network namespace
  (`unshare`). Without it, the tests that need vcan are skipped.

What each interface carries:

| Interface | Content |
|---|---|
| `vcan0` | Frames students send, as soon as they are sent (including frames the simulator later drops or delays), and frames from internal ECUs after they win arbitration. |
| `vcanbus` | Only frames that were transmitted on the simulated bus, in the arbitrated order. The simulator is the only intended writer. |

Two limits to document for students:

- Linux allows anyone with access to the namespace to write to `vcanbus`.
  Frames written there skip arbitration. The simulator reads `vcanbus`,
  recognises frames it did not write itself, counts them and shows a
  warning in the web interface.
- vcan carries no sender identity, so every frame read from `vcan0` is
  attributed to the single node `EXTERNAL` and shares one transmit queue.

## 6. Timeouts and starvation

Each DBC message has `GenMsgCycleTime` and `GenMsgTimeout` attributes
(milliseconds). A receiver treats a signal as stale when no valid frame of
its message has arrived within the timeout.

| Receiver | When a message is stale |
|---|---|
| DASH | Displays `---` instead of the stale value (speed, rpm, steering, ignition). |
| ENGINE | Stale PEDALS: torque command set to zero. Stale IGNITION: engine stops. Stale WHEEL_SPEED: no effect in version 1 (ENGINE receives it but does not use it yet). |
| BRAKE | Stale PEDALS: brake pressure set to zero. |
| EPS | Stale STEERING: steering wheel angle centered (0°), not held at its last value. |

ECU outputs in the current code (`ecus.py`):

- ENGINE: `running` is 1 when a fresh IGNITION frame says ON (2) or START
  (3), else 0. Torque is `accel_pct / 100 × 250 Nm` when running and the
  pedal frame is fresh, else 0. Before any IGNITION frame has been
  delivered the engine is stopped.
- BRAKE: pressure is `brake_pct × 0.8 bar` when the pedal frame is fresh,
  else 0.
- EPS: passes `steering_angle_deg` straight through to
  `act.steering.angle_deg`, which `physics.py` reads instead of the GUI's
  `sensor.steering.angle_deg` directly — steering is CAN-mediated like the
  other actuators, instead of going straight from the GUI to physics.
  Centers to 0° when STEERING is stale. This is the one ECU whose own
  signal is a straight pass-through rather than a computed value; its only
  job is giving steering a timeout and a spoofable path.
- DASH: `readings()` returns every decoded signal, or None when stale. The
  timeouts are those of the table in `CAN_MATRIX.md`: 500 ms for IGNITION
  (so a flood must last longer than that before the ignition value is
  stale), 100 ms for most messages, 50 ms for PEDALS.

A frame sent from `vcan0` with the ID of an ECU message is decoded by that
message's receivers like the real one; the last frame delivered wins. If it
is queued at the same time as the real frame, both have the same
arbitration field and the error model of section 4.2 applies (error
frames, TEC/REC). A frame with fewer data bytes than the DBC defines is
transmitted but ignored by the receivers (`undecodable` counter).

Consequences of arbitration:

- A flood at ID `0x000` wins every arbitration, so all internal messages
  stall.
- A flood at an ID between two internal IDs (for example `0x150`) stalls
  only the messages with higher IDs (`0x200`, `0x300`), while `0x100`,
  `0x110` and `0x120` continue.
- Nominal load of the internal traffic is about 17 % at 125 kbit/s (about
  20 % with worst-case stuffing); see `CAN_MATRIX.md`. A flood of 8-byte
  frames takes the rest: about 1100 frames per second fill the bus.

## 7. Frontend and web server

`server.py` serves the built frontend and a WebSocket on one port (3000),
like the plant. It pushes a full `state_update` snapshot 10 times per
second (and once when a client connects), and accepts commands:

| Command tag | Range | Tag-store key written (writer `gui`) |
|---|---|---|
| `ACCEL` | 0–100 | `sensor.pedals.accel_pct` |
| `BRAKE` | 0–100 | `sensor.pedals.brake_pct` |
| `STEERING` | −540–540 | `sensor.steering.angle_deg` |
| `IGNITION` | 0–3 | `sensor.bcm.ignition_request` |

Values outside the range are clamped. Anything else (unknown tag, a plant
tag, a non-number, bad JSON) is ignored.

The snapshot has `"scenario": "car"` (informational: the car frontend does
not need it). The snapshot contains the driver inputs,
the true state of the car (`truth`), what the dashboard ECU decoded
(`dashboard`, with `null` for a stale value) and bus statistics: load and
frames per second per ID over the last second, error frames, frames ignored
by receivers, frames written on the mirror by someone else, and each node's
state, TEC, REC and dropped count.

`CarView` (`frontend/src/components/CarView.jsx`, the only view of the
car's own frontend) is laid out in three columns on a wide screen (top view;
dials and controls; bus tables) so that it fits a 1366×768 window without
scrolling. Below 1100 px wide it uses two columns, and below 720 px one. It
shows:

- a speedometer and a tachometer driven by the dashboard's values (`---`
  when stale), with the true value printed under each;
- Start/Stop (ignition 2 or 0), an accelerator slider, a brake slider, and
  left/right steering arrows (30° per click) with a Center button;
- the bus load, the frame rate of each known message and of any unknown ID
  seen, and the node table;
- a warning when frames were written directly on `vcanbus`.
- the top view described below.

A slider the user has moved keeps the user's value; before that it shows
the server's value. Two browsers do not follow each other's slider moves.

`TopView` (`frontend/src/components/TopView.jsx`) draws the car from above
with a follow camera: the car stays at a fixed place on screen, pointing up,
and a grid with a trail of the last ~20 s moves and rotates around it. The
front wheels turn by the steering wheel angle divided by 15 (the same ratio
as `backend/physics.py`), a compass shows north, and the grid zooms out as
the speed rises. It uses `phys.x_m`, `phys.y_m`, `phys.heading_deg` and the
speed from the snapshot. The trail is built in the browser from the
snapshots received since the page was opened, so it starts empty after a
reload. The car model has no road edges and no tyre grip limit.

Run in Docker (build context is `scenarios/car`, from the repository root):

```
docker build -t virtuaplant-car scenarios/car
docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 virtuaplant-car
```

## 8. Tests

- Unit tests (pytest): arbitration order (including standard against
  extended, data against remote), frame duration with stuffing, blocking
  by the frame on the bus, same-key rules and error counters (TEC/REC,
  error-passive, bus-off and recovery), queue overflow, ECU timeouts,
  physics step, startup checks, DBC round trip.
- Container check: start the container, run `cangen vcan0 -I 000 -g 1`,
  confirm DASH marks speed stale within its timeout; stop `cangen`,
  confirm recovery.
- Register-map style sync test: `config.toml` signals against the DBC,
  same idea as `backend/test/frontendWorldConstantsSync.test.js`.

## 9. Open points

- Mailboxes with priority per ECU instead of one FIFO per node: not
  needed for version 1; revisit if students should see priority
  inversion inside one node.
- Running the plant over CAN or the car over Modbus: not planned. The
  separation of physics, store and network adapter is kept in the code so
  that it stays possible.
- Raspberry Pi as a deployment target for the car: not checked. It needs
  the `vcan` module in the Pi kernel.
