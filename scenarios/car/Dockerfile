# Car scenario: ECUs on a simulated CAN bus, plus the web GUI
# (car/ARCHITECTURE.md sections 5 and 7). Build context is the repository
# root, because the GUI is the shared frontend/ app:
#
#   docker build -f car/Dockerfile -t virtuaplant-car .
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
RUN apk add --no-cache iproute2
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv

WORKDIR /app
COPY car/pyproject.toml car/uv.lock ./
RUN uv sync --locked --no-dev --no-install-project
ENV PATH="/app/.venv/bin:$PATH"

COPY car/bus.py car/config.py car/store.py car/ecus.py car/network.py car/physics.py \
     car/socketcan.py car/runtime.py car/server.py car/main.py car/config.toml ./
COPY car/can ./can
COPY car/entrypoint.sh ./
COPY --from=frontend-build /frontend/dist ./public

EXPOSE 3000
ENTRYPOINT ["./entrypoint.sh"]
CMD ["python", "main.py"]
