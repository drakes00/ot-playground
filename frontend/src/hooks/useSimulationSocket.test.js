import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useSimulationSocket } from './useSimulationSocket';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSED = 3;
  static instances = [];

  constructor(url) {
    this.url = url;
    this.readyState = MockWebSocket.CONNECTING;
    this.sent = [];
    MockWebSocket.instances.push(this);
  }

  send(data) {
    this.sent.push(data);
  }

  close() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }

  // Test helpers, not part of the real WebSocket API.
  _open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  _message(payload) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  // Sends a raw string as-is, bypassing JSON.stringify — for testing
  // malformed/non-JSON frames.
  _rawMessage(data) {
    this.onmessage?.({ data });
  }

  _serverClose() {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.();
  }
}

beforeEach(() => {
  MockWebSocket.instances = [];
  vi.stubGlobal('WebSocket', MockWebSocket);
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('useSimulationSocket', () => {
  it('opens a WebSocket to the backend and starts disconnected', () => {
    const { result } = renderHook(() => useSimulationSocket());
    expect(MockWebSocket.instances).toHaveLength(1);
    expect(result.current.connected).toBe(false);
    expect(result.current.state).toBeNull();
  });

  it('flips connected to true once the socket opens', () => {
    const { result } = renderHook(() => useSimulationSocket());
    act(() => MockWebSocket.instances[0]._open());
    expect(result.current.connected).toBe(true);
  });

  it('stores the payload of a state_update message', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const ws = MockWebSocket.instances[0];
    act(() => ws._open());

    const payload = { RUN: true, MOTOR: true, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    act(() => ws._message({ type: 'state_update', payload }));

    expect(result.current.state).toEqual(payload);
  });

  it('ignores messages that are not state_update', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const ws = MockWebSocket.instances[0];
    act(() => ws._open());
    act(() => ws._message({ type: 'something_else', payload: { foo: 'bar' } }));
    expect(result.current.state).toBeNull();
  });

  it('does not throw on a non-JSON frame, and keeps working afterward', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const ws = MockWebSocket.instances[0];
    act(() => ws._open());

    expect(() => act(() => ws._rawMessage('not json'))).not.toThrow();
    expect(result.current.state).toBeNull();

    const payload = { RUN: true, MOTOR: false, NOZZLE: false, LEVEL: false, CONTACT: false, bottles: [] };
    act(() => ws._message({ type: 'state_update', payload }));
    expect(result.current.state).toEqual(payload);
  });

  it('sendCommand serializes a command message once the socket is open', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const ws = MockWebSocket.instances[0];
    act(() => ws._open());

    act(() => result.current.sendCommand('RUN', true));

    expect(ws.sent).toHaveLength(1);
    expect(JSON.parse(ws.sent[0])).toEqual({ type: 'command', tag: 'RUN', value: true });
  });

  it('sendCommand is a no-op before the socket is open', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const ws = MockWebSocket.instances[0];

    act(() => result.current.sendCommand('RUN', true));

    expect(ws.sent).toHaveLength(0);
  });

  it('reconnects with a new socket after a drop, and marks disconnected in the meantime', () => {
    const { result } = renderHook(() => useSimulationSocket());
    const first = MockWebSocket.instances[0];
    act(() => first._open());
    expect(result.current.connected).toBe(true);

    act(() => first._serverClose());
    expect(result.current.connected).toBe(false);
    expect(MockWebSocket.instances).toHaveLength(1); // not yet reconnected

    act(() => vi.advanceTimersByTime(1000));
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it('stops reconnecting once unmounted', () => {
    const { unmount } = renderHook(() => useSimulationSocket());
    const first = MockWebSocket.instances[0];
    act(() => first._open());
    unmount();

    act(() => first._serverClose());
    act(() => vi.advanceTimersByTime(5000));
    expect(MockWebSocket.instances).toHaveLength(1);
  });
});
