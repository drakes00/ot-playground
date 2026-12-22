#!/bin/sh
# Provisions the OT Playground lab box (see Vagrantfile). Runs as root on
# first `vagrant up`. Installs Docker and the lab tools, loads the vcan
# kernel module (the car needs it), clones the simulator source for its
# reference docs and the MITM topology, then pre-pulls the released images
# and pre-builds the MITM operator/attacker images so the box runs the labs
# offline afterwards.
#
# Needs internet at provisioning time; nothing here runs on the lab day once
# the box is provisioned (or packaged with `vagrant package`).

set -eu

# The Kali Vagrant box's login user; everything student-facing lives in its home.
TARGET_USER=vagrant
TARGET_HOME="/home/$TARGET_USER"
REPO_URL="https://github.com/drakes00/ot-playground.git"
REPO_DIR="$TARGET_HOME/ot-playground"
IMAGE_TAG="1.0.0"
PLANT_IMAGE="ghcr.io/drakes00/ot-playground/plant:$IMAGE_TAG"
CAR_IMAGE="ghcr.io/drakes00/ot-playground/car:$IMAGE_TAG"

export DEBIAN_FRONTEND=noninteractive

echo "== Installing packages =="
apt-get update
# docker.io is the engine and docker-cli the client (Kali splits them, and
# docker.io only *recommends* the CLI, so with --no-install-recommends the
# client must be named explicitly or `docker` is missing); docker-buildx is
# the build plugin. Kali does not package the Compose v2 plugin (no
# docker-compose-v2 / docker-compose-plugin; only the legacy v1
# `docker-compose`), so `docker compose` is installed as a plugin binary
# below. The rest are the lab tools; ettercap-text-only is the CLI build used
# in the MITM part.
apt-get install -y --no-install-recommends \
    docker.io docker-cli docker-buildx \
    wireshark tshark ettercap-text-only can-utils \
    git curl ca-certificates

echo "== Installing the Docker Compose v2 plugin (not packaged by Kali) =="
# Give `docker compose` (v2) on top of Kali's docker.io engine. Fetches the
# latest release binary at provisioning time into Docker's system plugin dir;
# nothing here runs on the lab day. Box is amd64 (see Vagrantfile).
COMPOSE_PLUGIN_DIR=/usr/local/lib/docker/cli-plugins
mkdir -p "$COMPOSE_PLUGIN_DIR"
curl -SL \
    https://github.com/docker/compose/releases/latest/download/docker-compose-linux-x86_64 \
    -o "$COMPOSE_PLUGIN_DIR/docker-compose"
chmod 0755 "$COMPOSE_PLUGIN_DIR/docker-compose"

# Let the login user run docker and capture without sudo.
systemctl enable --now docker
usermod -aG docker "$TARGET_USER"
# wireshark's dumpcap-as-non-root group (the installer asks interactively otherwise).
if getent group wireshark >/dev/null; then
    usermod -aG wireshark "$TARGET_USER"
fi

echo "== Enabling the vcan kernel module (car scenario) =="
# Load now and on every boot. On a host/kernel without vcan this is the one
# hard limitation (see README.md); the plant scenario is unaffected.
modprobe vcan || echo "WARN: could not load vcan now; the car scenario needs it (see vagrant/README.md)"
echo vcan > /etc/modules-load.d/vcan.conf

echo "== Installing uv (for the students' Python attack scripts) =="
# System-wide so it is on PATH for the login user without extra setup.
curl -LsSf https://astral.sh/uv/install.sh | env UV_INSTALL_DIR=/usr/local/bin sh

echo "== Cloning the simulator source (REGISTER_MAP.md, certs, MITM topology) =="
if [ ! -d "$REPO_DIR/.git" ]; then
    git clone --depth 1 "$REPO_URL" "$REPO_DIR"
fi

echo "== Generating the mbaps demo certificates =="
# So the lab5 mbaps bonus can mount them straight into the container.
# Run with bash, not sh: the script is #!/usr/bin/env bash and uses process
# substitution, which Kali's /bin/sh (dash) does not support.
( cd "$REPO_DIR/scenarios/plant/backend/certs" && bash generate-certs.sh )

echo "== Pre-pulling the released simulator images ($IMAGE_TAG) =="
docker pull "$PLANT_IMAGE"
docker pull "$CAR_IMAGE"

echo "== Pre-building the MITM operator/attacker images =="
# The plant service in the compose file uses the pulled image; only operator
# and attacker are built locally.
docker compose -f "$REPO_DIR/scenarios/plant/mitm/docker-compose.yml" build operator attacker

echo "== Building the can-tools image (car scenario, offline) =="
# The released car image ships only iproute2, no can-utils. The lab's second
# container (sharing the car's network namespace) needs candump/cansend/etc.;
# lab4 installs them online with `apk add can-utils`. Pre-build a small image
# with them baked in so that step works on the lab day with no internet.
printf 'FROM alpine\nRUN apk add --no-cache can-utils\n' | docker build -t can-tools -

chown -R "$TARGET_USER:$TARGET_USER" "$REPO_DIR"

echo "== Done. Source in $REPO_DIR; images pulled: $PLANT_IMAGE, $CAR_IMAGE =="
