# Single container: Soft-PLC + World Simulation + Modbus TCP server +
# WebSocket server, also serving the built frontend as static files on
# the same port (ARCHITECTURE.md §7, backend/src/staticServer.js). Kept
# lightweight since the eventual deployment target is a small
# single-board computer (§8) — build context is this directory
# (`docker build -t ot-playground-plant scenarios/plant`) because the image needs
# both frontend/ and backend/.

FROM node:22-alpine AS frontend-build
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json* ./
RUN npm ci
COPY frontend ./
RUN npm run build

FROM node:22-alpine
WORKDIR /app

COPY backend/package.json backend/package-lock.json* ./
RUN npm install --omit=dev

COPY backend/src ./src
COPY backend/certs ./certs
COPY --from=frontend-build /frontend/dist ./public

# Modbus TCP (attack surface, must stay reachable from outside the
# container — ARCHITECTURE.md §3.3) and backend HTTP/WebSocket, which
# also now serves the frontend (§7). 802 is mbaps (ARCHITECTURE.md §6.3)
# — opt-in, only listens if MODBUS_SECURITY_ENABLED=true and certs/ was
# populated (certs/generate-certs.sh) before this image was built;
# EXPOSEd unconditionally since it's just documentation, not a bind.
EXPOSE 502 3000 802

CMD ["node", "src/server.js"]
