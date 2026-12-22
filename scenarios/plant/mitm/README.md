# Modbus MITM topology

Three containers on one Docker bridge network for a man-in-the-middle
exercise against the plant's plain Modbus TCP server (`:502`):

- `plant`: the simulator, from the released image
  `ghcr.io/drakes00/ot-playground/plant:1.0.0`.
- `operator`: a headless Modbus client (`../client/operator_cli.py`)
  continuously polling `plant`, standing in for a real operator terminal.
- `attacker`: ARP spoofing and traffic-capture tools (`attacker.Dockerfile`)
  — no attack logic, just the toolbox.

A Docker bridge network is a real, shared broadcast domain, so ARP
spoofing between peer containers on it behaves the same way it would
between two hosts on a real network segment.

## Run it

```
docker compose up -d --build
docker attach mitm-operator-1     # Ctrl-P Ctrl-Q to detach without stopping it
docker exec -it mitm-attacker-1 sh
```

Inside the attacker container, find both other containers' addresses
(`ip neigh`, or resolve `plant`/`operator` via Docker's embedded DNS),
then ARP-poison the `plant`↔`operator` link and capture or modify the
traffic between them (`tcpdump`, `ettercap -T`, or a `scapy` script — all
installed in the image).

## Tear down

```
docker compose down
```
