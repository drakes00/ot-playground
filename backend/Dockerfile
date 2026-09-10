# Single backend container: Soft-PLC + World Simulation + Modbus TCP
# server + WebSocket server (ARCHITECTURE.md §7). Kept lightweight since
# the eventual deployment target is a small single-board computer (§8).
FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm install --omit=dev

COPY src ./src

# Modbus TCP (attack surface, must stay reachable from outside the
# container — ARCHITECTURE.md §3.3) and backend HTTP/WebSocket.
EXPOSE 502 3000

CMD ["node", "src/server.js"]
