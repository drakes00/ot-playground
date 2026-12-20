# Attacker toolbox for the 3-container MITM topology (see mitm/README.md):
# ARP spoofing and traffic capture/modification tools, no attack logic.
# Debian-based, not Alpine, since ettercap-text-only has no Alpine package.

FROM debian:bookworm-slim

RUN apt-get update -qq \
    && apt-get install -y -qq --no-install-recommends \
        ettercap-text-only \
        tcpdump \
        iproute2 \
        python3 \
        python3-pip \
        python3-scapy \
    && pip install --break-system-packages --no-cache-dir "pymodbus<3.9" \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /work
CMD ["sleep", "infinity"]
