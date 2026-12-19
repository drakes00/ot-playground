"""Loads config.toml and the DBC it refers to, and checks them against each other.

See ARCHITECTURE.md section 2.2. Any inconsistency raises ConfigError, so
the car process refuses to start instead of running with a wrong binding.
"""

import tomllib
from dataclasses import dataclass
from pathlib import Path

import cantools

WRITER_GUI = "gui"
WRITER_PHYSICS = "physics"
WRITER_BUS = "bus"  # the bus layer writes every ecu.<node>.rx.* key


class ConfigError(ValueError):
    pass


def ms_to_bits(ms, bitrate):
    return ms * bitrate // 1000


@dataclass(frozen=True)
class MessageSpec:
    name: str
    frame_id: int
    length: int
    sender: str
    cycle_bits: int
    timeout_bits: int
    tx: dict  # signal name -> tag-store key the sender reads it from
    dbc: object  # the cantools message


@dataclass(frozen=True)
class Model:
    bitrate: int
    interframe_bits: int
    slice_ms: int
    tx_queue_len: int
    external_node: str
    interface_input: str
    interface_mirror: str
    physics_rate_hz: int
    speed_factor: float
    nodes: tuple
    messages: dict  # message name -> MessageSpec
    receive: dict  # node name -> tuple of message names it decodes
    writers: dict  # tag-store key -> writer name
    by_id: dict  # standard frame ID -> MessageSpec
    signal_message: dict  # signal name -> MessageSpec

    def receivers_of(self, message_name):
        return [n for n, names in self.receive.items() if message_name in names]


def load_model(config_path):
    config_path = Path(config_path)
    with open(config_path, "rb") as fh:
        cfg = tomllib.load(fh)
    try:
        dbc_path = config_path.parent / cfg["dbc"]["path"]
        db = cantools.database.load_file(dbc_path)
    except (KeyError, OSError, cantools.database.errors.Error) as exc:
        raise ConfigError(f"cannot load the DBC: {exc}") from exc

    bus = cfg.get("bus", {})
    bitrate = bus.get("bitrate")
    dbc_rate = db.dbc.attributes["Baudrate"].value if db.dbc and "Baudrate" in db.dbc.attributes else None
    if bitrate != dbc_rate:
        raise ConfigError(f"bitrate {bitrate} in config.toml, {dbc_rate} in the DBC")

    nodes = tuple(n.name for n in db.nodes)
    writers = dict(cfg.get("writers", {}))
    _check_writers(writers, nodes)

    messages = _build_messages(cfg, db, bitrate, writers, nodes)
    receive = _check_receive(cfg.get("receive", {}), messages, nodes)

    signal_message = {}
    for spec in messages.values():
        for sig in spec.dbc.signals:
            if sig.name in signal_message:
                raise ConfigError(f"signal name used in two messages: {sig.name}")
            signal_message[sig.name] = spec

    interfaces = cfg.get("interfaces", {})
    physics = cfg.get("physics", {})
    return Model(
        bitrate=bitrate,
        interframe_bits=bus.get("interframe_bits", 3),
        slice_ms=bus.get("slice_ms", 5),
        tx_queue_len=bus.get("tx_queue_len", 8),
        external_node=bus.get("external_node", "EXTERNAL"),
        interface_input=interfaces.get("input", "vcan0"),
        interface_mirror=interfaces.get("mirror", "vcanbus"),
        physics_rate_hz=physics.get("rate_hz", 50),
        speed_factor=physics.get("speed_factor", 1.0),
        nodes=nodes,
        messages=messages,
        receive=receive,
        writers=writers,
        by_id={m.frame_id: m for m in messages.values()},
        signal_message=signal_message,
    )


def _check_writers(writers, nodes):
    allowed = {WRITER_GUI, WRITER_PHYSICS, *nodes}
    for key, writer in writers.items():
        if key.startswith("ecu."):
            raise ConfigError(f"{key}: ecu.* keys are written by the bus layer only")
        if writer not in allowed:
            raise ConfigError(f"{key}: unknown writer {writer!r}")
        if key.startswith("act.") and writer not in nodes:
            raise ConfigError(f"{key}: an act.* key must be written by an ECU, not {writer!r}")


def _build_messages(cfg, db, bitrate, writers, nodes):
    messages = {}
    for entry in cfg.get("message", []):
        name = entry["name"]
        try:
            dbc_msg = db.get_message_by_name(name)
        except KeyError as exc:
            raise ConfigError(f"message {name} is not in the DBC") from exc
        if name in messages:
            raise ConfigError(f"message {name} is bound twice")
        tx = dict(entry.get("tx", {}))
        dbc_signals = {s.name for s in dbc_msg.signals}
        if set(tx) != dbc_signals:
            missing = sorted(dbc_signals - set(tx))
            extra = sorted(set(tx) - dbc_signals)
            raise ConfigError(f"message {name}: signals not bound {missing}, not in the DBC {extra}")
        for signal, key in tx.items():
            if key not in writers:
                raise ConfigError(f"{name}.{signal}: key {key} has no writer")
        if len(dbc_msg.senders) != 1 or dbc_msg.senders[0] not in nodes:
            raise ConfigError(f"message {name}: needs exactly one sender node in the DBC")
        attrs = {k: v.value for k, v in dbc_msg.dbc.attributes.items()} if dbc_msg.dbc else {}
        cycle_ms, timeout_ms = attrs.get("GenMsgCycleTime"), attrs.get("GenMsgTimeout")
        if not cycle_ms or not timeout_ms:
            raise ConfigError(f"message {name}: GenMsgCycleTime and GenMsgTimeout are required in the DBC")
        messages[name] = MessageSpec(
            name=name,
            frame_id=dbc_msg.frame_id,
            length=dbc_msg.length,
            sender=dbc_msg.senders[0],
            cycle_bits=ms_to_bits(cycle_ms, bitrate),
            timeout_bits=ms_to_bits(timeout_ms, bitrate),
            tx=tx,
            dbc=dbc_msg,
        )
    unbound = sorted(m.name for m in db.messages if m.name not in messages)
    if unbound:
        raise ConfigError(f"DBC messages with no binding in config.toml: {unbound}")
    return messages


def _check_receive(receive, messages, nodes):
    result = {}
    for node, names in receive.items():
        if node not in nodes:
            raise ConfigError(f"[receive]: unknown node {node}")
        for name in names:
            spec = messages.get(name)
            if spec is None:
                raise ConfigError(f"[receive] {node}: unknown message {name}")
            listed = {r for s in spec.dbc.signals for r in s.receivers}
            if node not in listed:
                raise ConfigError(f"[receive] {node} decodes {name}, but the DBC lists no signal of it for {node}")
        result[node] = tuple(names)
    return result
