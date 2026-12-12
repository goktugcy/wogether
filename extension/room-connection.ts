import type { Command, Event } from './protocol/generated';
import type { Notice } from './i18n';
import { errorText, frame, openSocket, reconnectDelay, serverEvent } from './network';
import { ClockEstimator, monotonicTime, type ClockEstimate } from './sync-engine';

export type ConnectionUpdate =
  | { kind: 'connection'; status: 'connecting' | 'connected' | 'reconnecting' | 'idle'; message?: Notice }
  | { kind: 'event'; event: Event; resumed?: boolean }
  | ({ kind: 'clock'; sentAt: number; wallAt: number } & ClockEstimate)
  | { kind: 'clock_reset' };

type Auth = Extract<Command, { type: 'create' | 'join' | 'resume' }>;
const RESUME_ATTEMPTS = 16;

export class RoomConnection {
  private socket?: WebSocket;
  private heartbeat?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private authenticated = false;
  private readonly pendingChat = new Map<string, Command>();
  private stopped = false;
  private readonly clock = new ClockEstimator();
  private readonly pings = new Map<number, number>();
  private lastPing = -Infinity;
  private lastRefresh = -Infinity;
  private pingId = 0;

  constructor(
    private readonly backend: string,
    private auth: Auth,
    private readonly update: (message: ConnectionUpdate) => void,
    private readonly now = monotonicTime,
  ) {}

  start() {
    if (this.stopped) return;
    this.update({ kind: 'connection', status: this.attempts ? 'reconnecting' : 'connecting' });
    let socket: WebSocket;
    try {
      socket = openSocket(this.backend);
    } catch {
      this.stop('invalidServer');
      return;
    }
    this.socket = socket;
    const auth = frame(this.auth);
    let lastMessage = this.now();
    let lastTick = lastMessage;
    let wall = Date.now();
    let ticks = 0;
    this.heartbeat = setInterval(() => {
      const now = this.now();
      const currentWall = Date.now();
      if (now - lastMessage > (this.authenticated ? 18_000 : 8_000) || now - lastTick > 12_000) {
        socket.close();
      } else if (Math.abs((currentWall - wall) - (now - lastTick)) > 2000) {
        this.refreshClock();
      } else {
        this.ping();
        if (this.authenticated && ++ticks % 3 === 0) this.write({ type: 'sync' });
      }
      lastTick = now;
      wall = currentWall;
    }, 4_000);
    socket.onopen = () => {
      socket.send(JSON.stringify(auth));
      this.ping();
    };
    socket.onmessage = ({ data }) => {
      const event = serverEvent(data);
      if (this.socket !== socket || !event) return;
      const now = this.now();
      lastMessage = now;
      if (event.type === 'pong') {
        const sent = this.pings.get(event.client_ms);
        if (sent === undefined) return;
        this.pings.delete(event.client_ms);
        const estimate = this.clock.observe(sent, now, event.server_ms);
        if (estimate) this.update({ kind: 'clock', sentAt: now, wallAt: Date.now(), ...estimate });
        return;
      }
      const resumed = event.type === 'welcome' && auth.command.type === 'resume';
      if (event.type === 'welcome') {
        this.authenticated = true;
        this.attempts = 0;
        this.auth = { type: 'resume', credential: this.auth.credential, room_id: event.state.id };
        this.update({ kind: 'connection', status: 'connected' });
        for (const [id, command] of this.pendingChat) this.write(command, id);
      }
      if ((event.type === 'ack' || event.type === 'error') && event.id) this.pendingChat.delete(event.id);
      this.update({ kind: 'event', event, resumed });
      if (event.type === 'closed') this.stop({ text: event.reason });
      if (event.type === 'error' && event.id === auth.id && !this.authenticated) this.stop(errorText[event.code]);
    };
    socket.onclose = () => {
      if (this.socket !== socket || this.stopped) return;
      this.authenticated = false;
      this.clock.reset();
      this.pings.clear();
      this.lastPing = -Infinity;
      this.lastRefresh = -Infinity;
      clearInterval(this.heartbeat);
      if (this.attempts >= (this.auth.type === 'resume' ? RESUME_ATTEMPTS : 4)) {
        this.stop('connectionFailed');
        return;
      }
      this.update({ kind: 'connection', status: 'reconnecting' });
      this.retry = setTimeout(() => this.start(), reconnectDelay(this.attempts++));
    };
  }

  send(command: Command, id?: string) {
    if (command.type === 'chat' && id && this.pendingChat.size < 4) this.pendingChat.set(id, command);
    if (this.authenticated) this.write(command, id);
  }

  refreshClock() {
    const now = this.now();
    if (!this.authenticated || now - this.lastRefresh < 750) return;
    this.lastRefresh = now;
    this.clock.reset();
    this.pings.clear();
    this.lastPing = -Infinity;
    this.update({ kind: 'clock_reset' });
    this.ping();
    this.write({ type: 'sync' });
  }

  private ping() {
    const now = this.now();
    if (this.socket?.readyState !== WebSocket.OPEN || now - this.lastPing < 500) return;
    this.lastPing = now;
    const client_ms = ++this.pingId;
    if (this.pings.size >= 4) this.pings.delete(this.pings.keys().next().value!);
    this.pings.set(client_ms, now);
    this.write({ type: 'ping', client_ms });
  }

  stop(message?: Notice) {
    this.stopped = true;
    this.pendingChat.clear();
    this.authenticated = false;
    clearInterval(this.heartbeat);
    clearTimeout(this.retry);
    if (this.socket && this.socket.readyState < WebSocket.CLOSING) this.socket.close();
    this.socket = undefined;
    this.update({ kind: 'connection', status: 'idle', message });
  }

  private write(command: Command, id?: string) {
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.socket.bufferedAmount > 16_384) {
      this.socket.close();
      return;
    }
    this.socket.send(JSON.stringify(frame(command, id)));
  }
}
