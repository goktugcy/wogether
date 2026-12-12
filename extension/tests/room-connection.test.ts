import { afterEach, expect, it, vi } from 'vitest';
import type { ClientFrame, Event, RoomState } from '../protocol/generated';
import { RoomConnection, type ConnectionUpdate } from '../room-connection';

class TestSocket {
  static OPEN = 1;
  static CLOSING = 2;
  static sockets: TestSocket[] = [];
  readyState = 0;
  bufferedAmount = 0;
  sent: ClientFrame[] = [];
  onopen: () => void = () => {};
  onclose: () => void = () => {};
  onmessage: (event: { data: string }) => void = () => {};

  constructor() { TestSocket.sockets.push(this); }
  send(data: string) { this.sent.push(JSON.parse(data)); }
  open() { this.readyState = 1; this.onopen(); }
  close() { this.readyState = 3; this.onclose(); }
  receive(event: Event) { this.onmessage({ data: JSON.stringify({ v: 1, event }) }); }
}

const principal = 'a'.repeat(24);
const credential = 'b'.repeat(64);
const state: RoomState = {
  id: 'c'.repeat(32),
  host_id: principal,
  media: { id: 'jNQXAC9IVRw', platform: 'youtube' },
  playback: { at_ms: 1000, position_ms: 0, revision: 1, intent: 'pause', phase: 'paused', operation: null },
  participants: [{ id: principal, name: 'Host', readiness: 'ready', typing: false }],
  settings: { host_only: false, strict: true, capacity: 8, lifetime_minutes: 720 },
  serial: 1,
  created_at_ms: 1000,
};

function room() {
  TestSocket.sockets = [];
  vi.useFakeTimers();
  vi.setSystemTime(10_000);
  vi.stubGlobal('WebSocket', TestSocket);
  const updates: ConnectionUpdate[] = [];
  const connection = new RoomConnection('http://localhost:8000', {
    type: 'create', credential, media: state.media, name: 'Host', position_ms: 0,
  }, update => updates.push(update), () => performance.now() + 10_000);
  connection.start();
  return { connection, updates, socket: TestSocket.sockets[0]! };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('reconnects with the saved identity and retries unacknowledged chat with its original ID', () => {
  const { connection, updates, socket } = room();
  socket.open();
  socket.receive({ type: 'welcome', participant_id: principal, state, history: [] });
  connection.send({ type: 'chat', body: 'Hello' }, 'one-message');
  socket.close();
  vi.advanceTimersByTime(500);
  const second = TestSocket.sockets[1]!;
  second.open();
  expect(second.sent[0]?.command).toEqual({ type: 'resume', credential, room_id: state.id });
  second.receive({ type: 'welcome', participant_id: principal, state, history: [] });
  expect(second.sent.some(item => item.id === 'one-message')).toBe(true);
  second.receive({ type: 'ack', id: 'one-message', revision: 1 });
  second.close();
  vi.advanceTimersByTime(500);
  const third = TestSocket.sockets[2]!;
  third.open();
  third.receive({ type: 'welcome', participant_id: principal, state, history: [] });
  expect(third.sent.some(item => item.id === 'one-message')).toBe(false);
  expect(updates).toContainEqual({ kind: 'connection', status: 'reconnecting' });
  connection.stop();
});

it('uses a low-latency clock sample and reconnects after missed heartbeats', () => {
  const { connection, updates, socket } = room();
  socket.open();
  socket.receive({ type: 'welcome', participant_id: principal, state, history: [] });
  vi.advanceTimersByTime(200);
  socket.receive({ type: 'pong', client_ms: 1, server_ms: 10_230 });
  vi.advanceTimersByTime(3820);
  socket.receive({ type: 'pong', client_ms: 2, server_ms: 14_110 });
  expect(updates.at(-1)).toMatchObject({ kind: 'clock', latency: 20, offset: 100, uncertainty: 10 });
  socket.receive({ type: 'pong', client_ms: 999, server_ms: 999_999 });
  expect(updates.at(-1)).toMatchObject({ kind: 'clock', latency: 20, offset: 100 });
  vi.advanceTimersByTime(23_000);
  expect(updates).toContainEqual({ kind: 'connection', status: 'reconnecting' });
  expect(TestSocket.sockets.length).toBeGreaterThan(1);
  connection.stop();
});
