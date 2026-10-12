"""Shared connection helper and register map for the operator client.

Register map matches backend/src/registers.js exactly (ARCHITECTURE.md
§4), same convention as attacks/common.py — this is the client side's
own single source of truth, since there's no shared module between the
Node.js backend and these standalone Python scripts.
"""

import sys

from pymodbus.client import ModbusTcpClient

UNIT_ID = 1

# Coils (RW)
RUN = 0
MOTOR = 1
NOZZLE = 2
MOTOR_MAINTENANCE = 3  # ARCHITECTURE.md §6.4 — suspends MOTOR's scan re-assert while set
NOZZLE_MAINTENANCE = 4  # ARCHITECTURE.md §6.4 — suspends NOZZLE's scan re-assert while set

# Discrete Inputs (RO)
LEVEL = 0
CONTACT = 1


def connect(host="127.0.0.1", port=502):
    client = ModbusTcpClient(host, port=port)
    if not client.connect():
        print(f"Unable to connect to {host}:{port}", file=sys.stderr)
        sys.exit(1)
    return client
