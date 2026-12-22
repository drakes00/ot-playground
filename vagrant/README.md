# Lab VM (Vagrant)

A ready-to-use virtual machine for the two OT Playground labs: the
Modbus bottle-filling plant (`scenarios/plant`) and the CAN car
(`scenarios/car`). It saves setting up Docker and the attack tools by
hand, and it works offline once provisioned.

## What's inside

Kali Rolling, with:

- Docker (`docker` and `docker compose`), the login user already in the
  `docker` group.
- The attack tools: Wireshark/tshark, Ettercap, can-utils, and `uv` (for
  the Python scripts you write).
- The released simulator images, already pulled:
  `ghcr.io/drakes00/ot-playground/{plant,car}:1.0.0`.
- The simulator source cloned to `~/ot-playground` (for `REGISTER_MAP.md`,
  `CAN_MATRIX.md`, the mbaps certificates, and the MITM topology under
  `scenarios/plant/mitm/`).
- The `vcan` kernel module loaded (the car needs it).

## Use it

```sh
vagrant up        # first run provisions the box (needs internet)
vagrant ssh
```

Works with VirtualBox or libvirt. The simulator GUIs are forwarded to the
host, so `http://localhost:3000` in your own browser reaches whichever
scenario is running inside the VM. Run one scenario at a time (both GUIs
use port 3000).

Inside the VM, Modbus and mbaps are on their standard ports `:502` and
`:802`, which is where the labs operate (the attack tools all run in the
guest). Those are also forwarded to the host, but on high ports, because a
VirtualBox host cannot bind privileged ports: from the host, reach plain
Modbus at `localhost:1502` and mbaps at `localhost:1802`.

Follow [`labs/5/lab5.md`](../../5/lab5.md) (Modbus) or
[`labs/4/lab4.md`](../../4/lab4.md) (CAN). They tell you to `docker run`
the pulled images — the VM already has them, so the containers start with
no download.

## macOS / no-vcan note

The car scenario needs the Linux `vcan` kernel module, which the
provisioning step loads inside the VM. This works on any host that can run
a Linux VM (VirtualBox or libvirt on Linux, Windows or Intel macOS).

On Apple-silicon macOS, a Kali VM runs under emulation and `vcan` may be
unavailable in the guest kernel; if `modprobe vcan` failed during
provisioning (it prints a warning but does not stop), the **plant**
scenario still works fully — only the **car** scenario is affected. In
that case run the car lab on a Linux host instead.
