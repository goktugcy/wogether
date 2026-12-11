export const PLAYER_REQUEST = 'wogether:player-request';
export const PLAYER_RESPONSE = 'wogether:player-response';

export type PlayerOperation = 'probe' | 'state' | 'play' | 'pause' | 'seek';
export interface PlayerReply { position?: unknown; duration?: unknown }

// The main-world script answers while the request event is still being dispatched, so the reply is synchronous.
export function playerRequest(op: PlayerOperation, seconds?: number): PlayerReply | undefined {
  const id = crypto.randomUUID();
  let reply: PlayerReply | undefined;
  function receive(event: Event) {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string' || event.detail.length > 250) return;
    try {
      const value = JSON.parse(event.detail);
      if (value?.id === id && value.accepted === true) reply = value;
    } catch { /* Ignore non-player responses. */ }
  }
  window.addEventListener(PLAYER_RESPONSE, receive);
  try {
    window.dispatchEvent(new CustomEvent(PLAYER_REQUEST, { detail: JSON.stringify({ id, op, seconds }) }));
  } finally {
    window.removeEventListener(PLAYER_RESPONSE, receive);
  }
  return reply;
}
