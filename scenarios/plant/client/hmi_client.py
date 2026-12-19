#!/usr/bin/env python
"""Operator client: a standalone GTK3 Modbus client against this
project's Modbus TCP server, independent of the React frontend.

This is the Linux-native counterpart to the original VirtuaPlant's
`hmi.py` (../../virtuaplant/plants/bottle-filling/hmi.py) — rebuilt
against this project's actual register map (Coils/Discrete Inputs,
ARCHITECTURE.md §4) instead of the original's single holding-register
block, and reading/writing over real Modbus TCP exactly like
`attacks/` does, not through a private in-process API.

Unlike the original `hmi.py`, this has no manual Open/Close
Nozzle/Start/Stop Conveyor buttons — `MOTOR`/`NOZZLE` are recomputed
unconditionally every 100ms scan from RUN/CONTACT/LEVEL (CLAUDE.md
constraint #6), so a direct write to either reverts before this
client's own 1s poll could ever show it (verified: ARCHITECTURE.md §9,
same transient-write effect `attacks/force_coil_lie.py` demonstrates).
`frontend/src/Hmi.jsx` made the same call for its own reasons; `RUN` is
the only Coil that's a genuine standing operator command here too.

It also adds something the original never had and `Hmi.jsx` still
doesn't: buttons to clear `MOTOR_MAINTENANCE`/`NOZZLE_MAINTENANCE`
(ARCHITECTURE.md §6.4) — unlike MOTOR/NOZZLE, the scan loop never
re-asserts these, so a write here genuinely sticks. Until now the only
way to clear them was `attacks/reset_maintenance.py` — a raw,
unauthenticated Modbus write indistinguishable from what an attacker
could do, not a model of legitimate incident recovery. A confirmation
dialog plus a timestamped action log (`operator_actions.log`, printed
to stdout too) gets this prototype a bit closer to that.

**`--secure`** switches this client onto mbaps (ARCHITECTURE.md §6.3,
`secureModbusServer.js`/:802) instead of the plain, unauthenticated
:502 server — mutual TLS, authenticated as Operator (see
`common.connect_secure`). Needs `../backend/certs/generate-certs.sh`
run first and the backend started with
`MODBUS_SECURITY_ENABLED=true`; `--certs-dir` points at a different
certs directory if needed. This doesn't change *what* this client can
do (mbaps authenticates identity, not the maintenance Coils
specifically — any Operator-certified client can still write them,
same as it could write RUN) — it changes *how* the connection itself is
authenticated, closing the "still unauthenticated" half of the
audit-log gap described above.
"""

import argparse
import datetime
import sys

import gi

gi.require_version("Gtk", "3.0")
from gi.repository import GLib, Gtk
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


def _markup(value_label, text, color):
    value_label.set_markup(f"<span weight='bold' foreground='{color}'>{text}</span>")


def _log_action(message):
    """Timestamped audit trail for every write this client makes — the
    gap `attacks/reset_maintenance.py`'s own docstring calls out
    (clearing a maintenance Coil otherwise leaves no record of who did
    it or when, indistinguishable from an attacker's write).
    """
    line = f"[{datetime.datetime.now().strftime('%Y-%m-%d %H:%M:%S')}] {message}"
    print(line)
    try:
        with open(LOG_PATH, "a") as f:
            f.write(line + "\n")
    except OSError as exc:
        print(f"(could not append to {LOG_PATH}: {exc})", file=sys.stderr)


class HMIWindow(Gtk.Window):
    def __init__(self, host, port, secure=False, certs_dir="../backend/certs"):
        super().__init__(title="Bottle-filling factory - Operator Client - VirtuaPlant Web")

        self.set_margin_start(20)
        self.set_margin_end(20)
        self.set_margin_top(20)
        self.set_margin_bottom(20)

        self.host = host
        self.port = port
        self.secure = secure
        self.client = connect_secure(host, port, certs_dir) if secure else connect(host, port)

        grid = Gtk.Grid()
        grid.set_row_spacing(15)
        grid.set_column_spacing(10)
        self.add(grid)

        row = 0

        title = Gtk.Label()
        title.set_markup("<span weight='bold' size='x-large'>Bottle-filling process status</span>")
        grid.attach(title, 0, row, 2, 1)
        row += 1

        self.status_values = {}
        for key, label in [
            ("bottle", "Bottle in position"),
            ("nozzle", "Nozzle Status"),
            ("motor", "Motor Status"),
            ("level", "Level Hit"),
            ("process", "Process Status"),
            ("motor_maint", "Motor Maintenance"),
            ("nozzle_maint", "Nozzle Maintenance"),
            ("connection", "Connection Status"),
        ]:
            name_label = Gtk.Label(label=label)
            value_label = Gtk.Label()
            grid.attach(name_label, 0, row, 1, 1)
            grid.attach(value_label, 1, row, 1, 1)
            self.status_values[key] = value_label
            row += 1

        run_button = Gtk.Button(label="Run")
        stop_button = Gtk.Button(label="Stop")
        run_button.connect("clicked", self.write_coil, RUN, True, "RUN = 1 (Run)")
        stop_button.connect("clicked", self.write_coil, RUN, False, "RUN = 0 (Stop)")
        grid.attach(run_button, 0, row, 1, 1)
        grid.attach(stop_button, 1, row, 1, 1)
        row += 1

        note = Gtk.Label()
        note.set_markup(
            "<span size='small' style='italic'>Motor/Nozzle are computed by the "
            "Soft-PLC every scan (~100ms) from Run/sensors — a manual override "
            "here would revert before this client's next refresh, same as "
            "attacks/force_coil_lie.py demonstrates. Run/Stop is the only "
            "standing manual command.</span>"
        )
        note.set_line_wrap(True)
        grid.attach(note, 0, row, 2, 1)
        row += 1

        clear_motor_maint_button = Gtk.Button(label="Clear Motor Maintenance")
        clear_nozzle_maint_button = Gtk.Button(label="Clear Nozzle Maintenance")
        clear_motor_maint_button.connect("clicked", self.clear_maintenance, MOTOR_MAINTENANCE, "Motor Maintenance")
        clear_nozzle_maint_button.connect("clicked", self.clear_maintenance, NOZZLE_MAINTENANCE, "Nozzle Maintenance")
        grid.attach(clear_motor_maint_button, 0, row, 1, 1)
        grid.attach(clear_nozzle_maint_button, 1, row, 1, 1)
        row += 1

        branding = Gtk.Label()
        branding.set_markup("<span size='small'>VirtuaPlant Web - Operator Client</span>")
        grid.attach(branding, 0, row, 2, 1)

        self.show_all()
        self.reset_status()
        GLib.timeout_add_seconds(1, self.update_status)

    def reset_status(self):
        for value_label in self.status_values.values():
            _markup(value_label, "N/A", "gray33")
        _markup(self.status_values["connection"], "OFFLINE", "red")

    def write_coil(self, _widget, address, value, description):
        try:
            self.client.write_coil(address, value, slave=UNIT_ID)
            _log_action(f"Wrote {description}")
        except ModbusException as exc:
            _log_action(f"FAILED to write {description}: {exc}")
            _markup(self.status_values["connection"], "WRITE FAILED", "red")

    def clear_maintenance(self, widget, address, label):
        dialog = Gtk.MessageDialog(
            transient_for=self,
            modal=True,
            message_type=Gtk.MessageType.WARNING,
            buttons=Gtk.ButtonsType.OK_CANCEL,
            text=f"Clear {label}?",
        )
        transport_note = (
            f"over mbaps ({self.host}:{self.port}, authenticated as Operator)"
            if self.secure
            else f"over the plain, unauthenticated Modbus TCP server "
            f"({self.host}:{self.port}) — the same access level any "
            "attacker script has"
        )
        dialog.format_secondary_text(
            f"This writes {label} = False {transport_note}. Confirm the "
            "override is actually safe to lift (e.g. the real-world cause "
            "is fixed) before proceeding."
        )
        response = dialog.run()
        dialog.destroy()
        if response == Gtk.ResponseType.OK:
            self.write_coil(widget, address, False, f"Cleared {label}")
        else:
            _log_action(f"Cancelled clearing {label}")

    def update_status(self):
        try:
            coils = self.client.read_coils(RUN, count=5, slave=UNIT_ID)
            inputs = self.client.read_discrete_inputs(LEVEL, count=2, slave=UNIT_ID)
            if coils.isError() or inputs.isError():
                raise ModbusException("Modbus read returned an error response")

            run, motor, nozzle, motor_maint, nozzle_maint = coils.bits[:5]
            level, contact = inputs.bits[:2]

            _markup(self.status_values["bottle"], "YES" if contact else "NO", "green" if contact else "red")
            _markup(self.status_values["level"], "YES" if level else "NO", "green" if level else "red")
            _markup(self.status_values["motor"], "ON" if motor else "OFF", "green" if motor else "red")
            _markup(self.status_values["nozzle"], "OPEN" if nozzle else "CLOSED", "green" if nozzle else "red")
            _markup(self.status_values["process"], "RUNNING" if run else "STOPPED", "green" if run else "red")
            _markup(
                self.status_values["motor_maint"],
                "ACTIVE" if motor_maint else "clear",
                "orange" if motor_maint else "gray33",
            )
            _markup(
                self.status_values["nozzle_maint"],
                "ACTIVE" if nozzle_maint else "clear",
                "orange" if nozzle_maint else "gray33",
            )
            _markup(self.status_values["connection"], "ONLINE", "green")
        except ModbusException:
            if not self.client.connect():
                self.reset_status()
        return True


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=None, help=f"default: {MODBUS_SECURITY_PORT} with --secure, else {MODBUS_PORT}")
    parser.add_argument("--secure", action="store_true", help="connect over mbaps (mutual TLS, Operator role) instead of plain Modbus")
    parser.add_argument("--certs-dir", default="../backend/certs", help="only used with --secure")
    args = parser.parse_args(sys.argv[1:])

    port = args.port if args.port is not None else (MODBUS_SECURITY_PORT if args.secure else MODBUS_PORT)

    app = Gtk.Application(application_id="org.virtuaplant.web.operatorclient")

    def on_activate(app):
        win = HMIWindow(args.host, port, secure=args.secure, certs_dir=args.certs_dir)
        win.set_application(app)
        win.present()

    app.connect("activate", on_activate)
    return app.run(None)


if __name__ == "__main__":
    sys.exit(main())
