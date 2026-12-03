import type { Command, Event } from './protocol/generated';
import { errorText, frame, openSocket, reconnectDelay, serverEvent } from './network';

export type ConnectionUpdate =
  | { kind: 'connection'; status: 'connecting' | 'connected' | 'reconnecting' | 'idle'; message?: string }
  | { kind: 'event'; event: Event; resumed?: boolean }
  | { kind: 'clock'; offset: number; latency: number };

type Auth = Extract<Command, { type: 'create' | 'join' | 'resume' }>;

export class RoomConnection {
  private socket?: WebSocket;
  private heartbeat?: ReturnType<typeof setInterval>;
  private retry?: ReturnType<typeof setTimeout>;
  private attempts = 0;
  private authenticated = false;
  private readonly pendingChat = new Map<string, Command>();
  private stopped = false;
  private samples: { offset: number; latency: number }[] = [];

  constructor(
    private readonly backend: string,
    private auth: Auth,
    private readonly update: (message: ConnectionUpdate) => void,
  ) {}

  start() {
    if (this.stopped) return;
    this.update({ kind: 'connection', status: this.attempts ? 'reconnecting' : 'connecting' });
    let socket: WebSocket;
    try {
      socket = openSocket(this.backend);
    } catch {
      this.stop('The server address is invalid.');
      return;
    }
    this.socket = socket;
    const auth = frame(this.auth);
    let lastMessage = Date.now();
    let ticks = 0;
    this.heartbeat = setInterval(() => {
      if (Date.now() - lastMessage > (this.authenticated ? 18_000 : 8_000)) {
        socket.close();
      } else {
        this.write({ type: 'ping', client_ms: Date.now() });
        if (this.authenticated && ++ticks % 3 === 0) this.write({ type: 'sync' });
      }
    }, 4_000);
    socket.onopen = () => {
      socket.send(JSON.stringify(auth));
      this.write({ type: 'ping', client_ms: Date.now() });
    };
    socket.onmessage = ({ data }) => {
      const event = serverEvent(data);
      if (this.socket !== socket || !event) return;
      const now = Date.now();
      lastMessage = now;
      if (event.type === 'pong') {
        const latency = now - event.client_ms;
        if (latency < 0 || latency > 10_000) return;
        this.samples.push({ latency, offset: event.server_ms - (event.client_ms + latency / 2) });
        if (this.samples.length > 8) this.samples.shift();
        const sample = this.samples.reduce((best, item) => item.latency < best.latency ? item : best);
        this.update({ kind: 'clock', ...sample });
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
      if (event.type === 'closed') this.stop(event.reason);
      if (event.type === 'error' && event.id === auth.id && !this.authenticated) this.stop(errorText[event.code]);
    };
    socket.onclose = () => {
      if (this.socket !== socket || this.stopped) return;
      this.authenticated = false;
      this.samples = [];
      clearInterval(this.heartbeat);
      if (this.auth.type !== 'resume' && this.attempts >= 4) {
        this.stop('Could not connect to the room server. Check the endpoint and try again.');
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

  stop(message?: string) {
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
