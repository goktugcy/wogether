import { browser, type Browser } from 'wxt/browser';
import type { Event, Presence, RoomState } from './protocol/generated';

type Port = Browser.runtime.Port;
export type CallMember = Pick<Presence, 'id' | 'name' | 'avatar'>;
export type CallUpdate =
  | { type: 'roster'; members: CallMember[] }
  | { type: 'access'; url: string; token: string }
  | { type: 'unavailable' }
  | { type: 'ended' };

type Watch = {
  owner: Port;
  state: RoomState;
  request?: (id: string) => void;
  timer?: ReturnType<typeof setTimeout>;
};
type Call = {
  room: string;
  address: string;
  window?: number;
  port?: Port;
  request?: { id: string; timer: ReturnType<typeof setTimeout> };
};

export class CallWindows {
  private watches = new Map<number, Watch>();
  private calls = new Map<number, Call>();

  update(tab: number, owner: Port, state: RoomState, request: (id: string) => void) {
    const watch = this.watches.get(tab);
    if (!state.calls_enabled || watch && watch.state.id !== state.id) this.end(tab);
    if (!state.calls_enabled) return;
    clearTimeout(watch?.timer);
    this.watches.set(tab, { owner, state, request });
    const members = state.participants;
    const previous = watch?.state.participants ?? [];
    if (members.length !== previous.length || members.some(({ id, name, avatar }, index) =>
      id !== previous[index]?.id || name !== previous[index]?.name || avatar !== previous[index]?.avatar)) {
      this.roster(this.calls.get(tab), members);
    }
  }

  suspend(tab: number, owner: Port) {
    const watch = this.watches.get(tab);
    if (!watch || watch.owner !== owner || watch.timer) return;
    watch.request = undefined;
    watch.timer = setTimeout(() => this.end(tab, owner), 15_000);
  }

  end(tab: number, owner?: Port) {
    const watch = this.watches.get(tab);
    if (owner && watch?.owner !== owner) return;
    clearTimeout(watch?.timer);
    this.watches.delete(tab);
    const call = this.calls.get(tab);
    this.notify(call, { type: 'ended' });
    if (call) this.forget(tab, call);
  }

  async open(tab: number) {
    const watch = this.watches.get(tab);
    if (!watch?.request) return;
    const existing = this.calls.get(tab);
    if (existing) {
      if (existing.window === undefined) return;
      try {
        await browser.windows.update(existing.window, { focused: true });
        return;
      } catch {
        this.forget(tab, existing);
      }
    }
    if (this.watches.get(tab) !== watch || this.calls.has(tab)) return;
    const address = `${browser.runtime.getURL('/call.html')}#${crypto.randomUUID()}`;
    const call: Call = { room: watch.state.id, address };
    this.calls.set(tab, call);
    try {
      const window = await browser.windows.create({ url: address, type: 'popup', width: 560, height: 650 });
      call.window = window?.id;
      if (this.calls.get(tab) !== call && call.window !== undefined && !call.port) {
        await browser.windows.remove(call.window);
      }
    } catch {
      this.forget(tab, call);
    }
  }

  connect(port: Port) {
    const entry = [...this.calls].find(([, call]) => call.address === port.sender?.url && !call.port);
    if (!entry || (port.sender?.frameId ?? 0) !== 0) {
      port.disconnect();
      return;
    }
    const [tab, call] = entry;
    call.port = port;
    port.onDisconnect.addListener(() => this.forget(tab, call));
    port.onMessage.addListener(message => {
      if (this.calls.get(tab) !== call || message !== 'request-access' || call.request) return;
      const watch = this.watches.get(tab);
      if (!watch?.request || watch.state.id !== call.room) {
        this.notify(call, { type: 'unavailable' });
        return;
      }
      const id = crypto.randomUUID();
      call.request = {
        id,
        timer: setTimeout(() => {
          call.request = undefined;
          this.notify(call, { type: 'unavailable' });
        }, 5_000),
      };
      this.roster(call, watch.state.participants);
      watch.request(id);
    });
  }

  response(tab: number, event: Extract<Event, { type: 'call_access' | 'error' }>): boolean {
    const call = this.calls.get(tab);
    if (!call?.request || call.request.id !== event.id) return false;
    clearTimeout(call.request.timer);
    call.request = undefined;
    this.notify(call, event.type === 'call_access'
      ? { type: 'access', url: event.url, token: event.token }
      : { type: 'unavailable' });
    return true;
  }

  private forget(tab: number, call: Call) {
    if (this.calls.get(tab) !== call) return;
    clearTimeout(call.request?.timer);
    this.calls.delete(tab);
  }

  private notify(call: Call | undefined, message: CallUpdate) {
    try { call?.port?.postMessage(message); } catch { /* The call window closed. */ }
  }

  private roster(call: Call | undefined, members: Presence[]) {
    if (call?.port) this.notify(call, { type: 'roster', members: members.map(({ id, name, avatar }) => ({ id, name, avatar })) });
  }
}
