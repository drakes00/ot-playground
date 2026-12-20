#!/usr/bin/env python3
"""Operator client: a headless terminal Modbus client against this
project's Modbus TCP server, for environments with no display (the GTK
client, `hmi_client.py`, needs one). Reads and writes the same real
register map (Coils/Discrete Inputs, ARCHITECTURE.md §4) over real
Modbus TCP, with the same functionality and conventions as
`hmi_client.py`: a 1s status poll, Run/Stop, clearing
`MOTOR_MAINTENANCE`/`NOZZLE_MAINTENANCE` (ARCHITECTURE.md §6.4) behind
a y/n confirmation, and a timestamped action log
(`operator_actions.log`, printed to stdout too).

Commands are typed on stdin, one per line, while the status line keeps
refreshing in the background: `run`, `stop`, `clear-motor`,
`clear-nozzle`, `quit`.

**`--secure`** switches this client onto mbaps (ARCHITECTURE.md §6.3)
instead of the plain, unauthenticated :502 server — see
`hmi_client.py`'s docstring for what this does and does not change.
"""

import argparse
import datetime
import sys
import threading
import time

from pymodbus.exceptions import ModbusException

from common import (
    LEVEL,
    MODBUS_PORT,
    MODBUS_SECURITY_PORT,
    MOTOR_MAINTENANCE,
    NOZZLE_MAINTENANCE,
    RUN,
    UNIT_ID,
    connect,
    connect_secure,
)

LOG_PATH = "operator_actions.log"


def _log_action(message):
    line = f"[{datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}"
    print(line)
    try:
        with open(LOG_PATH, "a") as f:
            f.write(line + "\n")
    except OSError as exc:
        print(f"(could not append to {LOG_PATH}: {exc})", file=sys.stderr)


class OperatorCli:
    def __init__(self, host, port, secure=False, certs_dir="../backend/certs"):
        self.host = host
        self.port = port
        self.secure = secure
        self.client = connect_secure(host, port, certs_dir) if secure else connect(host, port)
        self.connected = True

    def write_coil(self, address, value, description):
        try:
            self.client.write_coil(address, value, slave=UNIT_ID)
            _log_action(f"Wrote {description}")
        except ModbusException as exc:
            _log_action(f"FAILED to write {description}: {exc}")
            self.connected = False

    def clear_maintenance(self, address, label):
        transport_note = (
            f"over mbaps ({self.host}:{self.port}, authenticated as Operator)"
            if self.secure
            else f"over the plain, unauthenticated Modbus TCP server ({self.host}:{self.port})"
        )
        answer = input(f"Clear {label}? This writes {label} = False {transport_note}. [y/N] ")
        if answer.strip().lower() == "y":
            self.write_coil(address, False, f"Cleared {label}")
        else:
            _log_action(f"Cancelled clearing {label}")

    def poll_status(self):
        try:
            coils = self.client.read_coils(RUN, count=5, slave=UNIT_ID)
            inputs = self.client.read_discrete_inputs(LEVEL, count=2, slave=UNIT_ID)
            if coils.isError() or inputs.isError():
                raise ModbusException("Modbus read returned an error response")
            run, motor, nozzle, motor_maint, nozzle_maint = coils.bits[:5]
            level, contact = inputs.bits[:2]
            self.connected = True
            return {
                "bottle": contact,
                "level": level,
                "motor": motor,
                "nozzle": nozzle,
                "process": run,
                "motor_maint": motor_maint,
                "nozzle_maint": nozzle_maint,
            }
        except ModbusException:
            if not self.client.connect():
                self.connected = False
            return None

    def status_line(self, status):
        if status is None or not self.connected:
            return "OFFLINE"
        return (
            f"RUN={'on' if status['process'] else 'off'} "
            f"MOTOR={'on' if status['motor'] else 'off'} "
            f"NOZZLE={'open' if status['nozzle'] else 'closed'} "
            f"LEVEL={'yes' if status['level'] else 'no'} "
            f"CONTACT={'yes' if status['bottle'] else 'no'} "
            f"MOTOR_MAINTENANCE={'ACTIVE' if status['motor_maint'] else 'clear'} "
            f"NOZZLE_MAINTENANCE={'ACTIVE' if status['nozzle_maint'] else 'clear'}"
        )

    def poll_loop(self, stop_event):
        while not stop_event.is_set():
            status = self.poll_status()
            print(f"\r{self.status_line(status)}" + " " * 10, end="", flush=True)
            time.sleep(1)

    def run(self):
        stop_event = threading.Event()
        poller = threading.Thread(target=self.poll_loop, args=(stop_event,), daemon=True)
        poller.start()
        print("Commands: run, stop, clear-motor, clear-nozzle, quit")
        try:
            while True:
                line = input("\n> ").strip().lower()
                if line == "run":
                    self.write_coil(RUN, True, "RUN = 1 (Run)")
                elif line == "stop":
                    self.write_coil(RUN, False, "RUN = 0 (Stop)")
                elif line == "clear-motor":
                    self.clear_maintenance(MOTOR_MAINTENANCE, "Motor Maintenance")
                elif line == "clear-nozzle":
                    self.clear_maintenance(NOZZLE_MAINTENANCE, "Nozzle Maintenance")
                elif line == "quit":
                    break
                elif line:
                    print(f"Unknown command: {line}")
        except (EOFError, KeyboardInterrupt):
            pass
        finally:
            stop_event.set()
            print()


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=None, help=f"default: {MODBUS_SECURITY_PORT} with --secure, else {MODBUS_PORT}")
    parser.add_argument("--secure", action="store_true", help="connect over mbaps (mutual TLS, Operator role) instead of plain Modbus")
    parser.add_argument("--certs-dir", default="../backend/certs", help="only used with --secure")
    args = parser.parse_args(sys.argv[1:])

    port = args.port if args.port is not None else (MODBUS_SECURITY_PORT if args.secure else MODBUS_PORT)
    OperatorCli(args.host, port, secure=args.secure, certs_dir=args.certs_dir).run()


if __name__ == "__main__":
    sys.exit(main())
