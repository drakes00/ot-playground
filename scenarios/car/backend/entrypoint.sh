#!/bin/sh
# Creates the two virtual CAN interfaces in this container's network
# namespace, then runs the given command. Needs --cap-add NET_ADMIN and the
# vcan kernel module on the host.
set -e
for interface in vcan0 vcanbus; do
    ip link add dev "$interface" type vcan
    ip link set up "$interface"
done
exec "$@"
