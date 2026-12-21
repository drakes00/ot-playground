# Car scenario: ECUs on a simulated CAN bus, plus the web GUI
# (ARCHITECTURE.md sections 5 and 7). Build context is this directory:
#
#   docker build -t virtuaplant-car scenarios/car
#   docker run -d --name car --cap-add NET_ADMIN -p 3000:3000 virtuaplant-car
#   docker run --rm -it --network container:car <image with can-utils> candump vcanbus
#
# The host must have the vcan kernel module available (`modprobe vcan`,
# once, as root; it can also load by itself when the container creates the
# interface). The container needs NET_ADMIN to create vcan0 and vcanbus in
# its own network namespace; students attach their tools to that namespace.

FROM node:22-alpine AS frontend-build
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM python:3.12-alpine
# apk upgrade: the base image's own packages (busybox, sqlite-libs, ...) can lag behind
# Alpine's current security fixes even with `docker build --pull`; this patches them at
# build time instead of waiting for a new base image tag. Trivy's vuln scan in
# release.yaml blocks the build on exactly this kind of fixable finding.
RUN apk update && apk upgrade --no-cache && apk add --no-cache iproute2
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app
COPY backend/pyproject.toml backend/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
ENV PATH="/app/.venv/bin:$PATH"

COPY backend/bus.py backend/config.py backend/store.py backend/ecus.py backend/network.py \
     backend/physics.py backend/socketcan.py backend/runtime.py backend/server.py \
     backend/main.py backend/config.toml ./
COPY backend/can ./can
COPY backend/entrypoint.sh ./
COPY --from=frontend-build /frontend/dist ./public

EXPOSE 3000
ENTRYPOINT ["./entrypoint.sh"]
CMD ["python", "main.py"]
