import { useEffect, useRef, useState } from 'react';

const WS_URL = import.meta.env.VITE_WS_URL ?? `ws://${window.location.hostname}:3000`;
const RECONNECT_DELAY_MS = 1000;

/**
 * Connects to the backend's WebSocket (ARCHITECTURE.md §5.2) and keeps the
 * latest `state_update` payload. The backend always sends a full snapshot
 * as soon as a socket opens (on first connect and on every reconnect), so
 * a plain "open a new socket" reconnect is all a client ever needs here —
 * no resume/replay logic required on this side.
 */
export function useSimulationSocket() {
  const [state, setState] = useState(null);
  const [connected, setConnected] = useState(false);
  const socketRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    let reconnectTimer;

    function connect() {
      const ws = new WebSocket(WS_URL);
      socketRef.current = ws;

      ws.onopen = () => setConnected(true);

      ws.onmessage = (event) => {
        let msg;
        try {
          msg = JSON.parse(event.data);
        } catch {
          return; // not valid JSON — ignore, matches the backend's own handling of a bad message
        }
        if (msg && msg.type === 'state_update') {
          setState(msg.payload);
        }
      };

      ws.onclose = () => {
        setConnected(false);
        if (!cancelled) {
          reconnectTimer = setTimeout(connect, RECONNECT_DELAY_MS);
        }
      };

      ws.onerror = () => ws.close();
    }

    connect();

    return () => {
      cancelled = true;
      clearTimeout(reconnectTimer);
      socketRef.current?.close();
    };
  }, []);

  function sendCommand(tag, value) {
    if (socketRef.current?.readyState === WebSocket.OPEN) {
      socketRef.current.send(JSON.stringify({ type: 'command', tag, value }));
    }
  }

  return { state, connected, sendCommand };
}
