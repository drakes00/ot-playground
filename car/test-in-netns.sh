#!/bin/sh
# Runs the tests with real vcan interfaces, without root: a private user and
# network namespace is created, so nothing changes on the host.
# Usage: ./test-in-netns.sh [pytest arguments]
exec unshare --user --map-root-user --net sh -c '
    ip link set up lo &&
    ip link add dev vcan0 type vcan &&
    ip link add dev vcanbus type vcan &&
    ip link set up vcan0 &&
    ip link set up vcanbus &&
    exec uv run pytest -p no:cacheprovider "$@"
' sh "$@"
