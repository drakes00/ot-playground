"""Shared connection helper and register map for the operator client.

Register map matches backend/src/registers.js exactly (ARCHITECTURE.md
§4), same convention as attacks/common.py — this is the client side's
own single source of truth, since there's no shared module between the
Node.js backend and these standalone Python scripts.
"""

import ssl
import sys

from pymodbus.client import ModbusTcpClient, ModbusTlsClient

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

MODBUS_PORT = 502
MODBUS_SECURITY_PORT = 802  # mbaps (MODBUS/TCP Security), secureModbusServer.js, ARCHITECTURE.md §6.3


def connect(host="127.0.0.1", port=MODBUS_PORT):
    client = ModbusTcpClient(host, port=port)
    if not client.connect():
        print(f"Unable to connect to {host}:{port}", file=sys.stderr)
        sys.exit(1)
    return client


def connect_secure(host="127.0.0.1", port=MODBUS_SECURITY_PORT, certs_dir="../backend/certs", role="operator"):
    """mbaps (MODBUS/TCP Security, ARCHITECTURE.md §6.3) connection —
    mutual TLS, authenticated as `role` (Operator by default: this
    client writes RUN and clears maintenance Coils, same identity
    attacks/deny_stop_authenticated.py uses). Needs
    `certs_dir/generate-certs.sh` run first and the backend started
    with MODBUS_SECURITY_ENABLED=true (see ../README.md).

    SSL context setup mirrors attacks/mbaps_demo.py's
    build_ssl_context — duplicated, not imported, same reason the
    register map above is: no shared module between attacks/ and
    client/.
    """
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.load_verify_locations(cafile=f"{certs_dir}/ca.crt")  # verify the SERVER's cert too (mutual)
    # Hostname checking skipped: pymodbus's TLS transport doesn't pass
    # server_hostname through to wrap_socket(), which raises rather
    # than silently skipping the check if check_hostname is left on.
    # CERT_REQUIRED still verifies the server cert chains to our CA.
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_REQUIRED
    ctx.load_cert_chain(certfile=f"{certs_dir}/{role}.crt", keyfile=f"{certs_dir}/{role}.key")

    client = ModbusTlsClient(host, port=port, sslctx=ctx)
    if not client.connect():
        print(
            f"Unable to connect to {host}:{port} over mbaps — check that "
            f"{certs_dir} has {role}.crt/{role}.key/ca.crt (run "
            "generate-certs.sh) and that the backend was started with "
            "MODBUS_SECURITY_ENABLED=true",
            file=sys.stderr,
        )
        sys.exit(1)
    return client
