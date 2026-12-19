# CAN matrix — car scenario

Reference for people writing tools against the car simulator. It lists
what is on the bus, with no design history (see `ARCHITECTURE.md` for
that). The source of truth is `can/car.dbc`.

Bus: classical CAN (no CAN FD), 125 kbit/s. The car's own messages use
11-bit IDs; the bus also carries 29-bit extended and remote frames sent
by external tools. Byte order little-endian
(Intel). Interfaces: send on `vcan0`; the arbitrated traffic is on
`vcanbus` (`ARCHITECTURE.md` section 5).

## Messages

| ID | Name | Sender | Length | Period | Timeout | Receivers |
|---|---|---|---|---|---|---|
| `0x100` | PEDALS | PEDALS | 2 | 10 ms | 50 ms | ENGINE, BRAKE |
| `0x110` | STEERING | STEERING | 2 | 10 ms | 100 ms | DASH, EPS |
| `0x120` | WHEEL_SPEED | BRAKE | 3 | 20 ms | 100 ms | DASH, ENGINE |
| `0x200` | ENGINE_STATUS | ENGINE | 5 | 20 ms | 100 ms | DASH |
| `0x300` | IGNITION | BCM | 1 | 100 ms | 500 ms | ENGINE, DASH |

## Signals

| Message | Signal | Start\|bits | Type | Factor | Offset | Range | Unit |
|---|---|---|---|---|---|---|---|
| PEDALS | `accel_pct` | 0\|8 | unsigned | 0.5 | 0 | 0–100 | % |
| PEDALS | `brake_pct` | 8\|8 | unsigned | 0.5 | 0 | 0–100 | % |
| STEERING | `steering_angle_deg` | 0\|16 | signed | 0.1 | 0 | −540–540 | deg (positive = right) |
| WHEEL_SPEED | `vehicle_speed_kph` | 0\|16 | unsigned | 0.01 | 0 | 0–300 | km/h |
| WHEEL_SPEED | `brake_pressure_bar` | 16\|8 | unsigned | 0.5 | 0 | 0–100 | bar |
| ENGINE_STATUS | `rpm` | 0\|16 | unsigned | 0.25 | 0 | 0–8000 | rpm |
| ENGINE_STATUS | `torque_nm` | 16\|16 | signed | 0.1 | 0 | −100–400 | Nm |
| ENGINE_STATUS | `running` | 32\|1 | unsigned | 1 | 0 | 0–1 | 0 stopped, 1 running |
| IGNITION | `ignition_state` | 0\|2 | unsigned | 1 | 0 | 0–3 | 0 off, 1 accessory, 2 on, 3 start |

## Bus load

Frame length on the bus, standard frame: 47 + 8 × data bytes bits
(including 3 bits of interframe space), plus stuff bits (at most one per
4 bits of the stuffed part).

| Message | Frames/s | Bits (no stuffing) | Bits (worst case) |
|---|---|---|---|
| PEDALS | 100 | 63 | 75 |
| STEERING | 100 | 63 | 75 |
| WHEEL_SPEED | 50 | 71 | 85 |
| ENGINE_STATUS | 50 | 87 | 105 |
| IGNITION | 10 | 55 | 65 |
| Total | 310 | 21 050 bit/s (16.8 %) | 25 150 bit/s (20.1 %) |

Free capacity: about 100 000 bit/s, which is about 900 8-byte frames per
second (111 bits each without stuffing).

## Behaviour when a message is late

See `ARCHITECTURE.md` section 6. In short: the dashboard shows `---` for
stale values, the engine cuts torque without pedal data and stops without
ignition data, the brake releases without pedal data, and EPS centers the
steering wheel without fresh steering data — it applies `STEERING` to the
car, not just the dashboard, so a flood or a timeout here has a real
physical effect, not only a cosmetic one.
