import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { ChatMessage, ReactionEmoji, RoomState } from '../protocol/generated';
import type { Control } from '../entrypoints/background';
import type { ConnectionUpdate } from '../room-connection';
import { translate as t } from '../i18n';
import { reactions } from '../network';
import { BreakControls } from './room-break';

export interface PanelState {
  room?: RoomState;
  participant?: string;
  status: Extract<ConnectionUpdate, { kind: 'connection' }>['status'];
  message?: string;
  chat: ChatMessage[];
  invite?: { token: string; expires: number };
  latency?: number;
  clockOffset?: number;
  diagnostics: boolean;
  pending: boolean;
}

const labels: Partial<Record<string, Parameters<typeof t>[0]>> = {
  waiting: 'waiting', paused: 'paused', blocked: 'blocked',
  scheduled: 'scheduled', playing: 'playing',
  initializing: 'initializing', ready: 'ready', buffering: 'buffering', seeking: 'seeking',
  advertisement: 'advertisement', transition: 'transition', playback_error: 'playbackError',
  disconnected: 'disconnected', connecting: 'connecting', reconnecting: 'reconnecting',
};

function label(value: string) {
  const key = labels[value];
  return key ? t(key) : undefined;
}

export function Panel({ value, logo, collapsed, collapse, send, retry, options, inviteLink, openCall }: {
  value: PanelState;
  logo: string;
  collapsed: boolean;
  collapse: (value: boolean) => void;
  send: (command: Control) => void;
  retry: () => void;
  options: () => void;
  inviteLink: (token: string) => Promise<string | undefined>;
  openCall: () => void;
}) {
  const [displayLink, setDisplayLink] = useState('');
  const [clipboard, setClipboard] = useState('');
  const [body, setBody] = useState('');
  const [password, setPassword] = useState('');
  const conversation = useRef<HTMLOListElement>(null);
  const lastMessage = value.chat.at(-1)?.id;
  useEffect(() => {
    const list = conversation.current;
    if (list && list.scrollHeight - list.scrollTop - list.clientHeight < 180) list.scrollTop = list.scrollHeight;
  }, [lastMessage, collapsed]);
  useEffect(() => {
    let active = true;
    setDisplayLink('');
    if (value.invite) void inviteLink(value.invite.token).then(link => { if (active) setDisplayLink(link ?? ''); });
    return () => { active = false; };
  }, [value.invite, inviteLink]);

  const room = value.room;
  const host = !!room && room.host_id === value.participant;
  const connected = value.status === 'connected' && !!room;
  if (!room && value.status === 'idle' && !value.message) return null;
  const status = value.status === 'connected' && room ? label(room.playback.phase) : label(value.status);
  const typing = room?.participants.filter(member => member.id !== value.participant && member.typing) ?? [];
  const passwordBytes = new TextEncoder().encode(password).length;
  const validPassword = passwordBytes >= 4 && passwordBytes <= 72;
  const playable = room && connected && !room.break_plan?.active && (!room.settings.host_only || host);

  function post(event: FormEvent) {
    event.preventDefault();
    if (!body.trim() || value.pending) return;
    send({ type: 'chat', body: body.trim() });
    setBody('');
  }

  return <aside className="panel" aria-label={t('roomPanel')}>
    <header className="room-header">
      <span className="brand-mark"><img src={logo} alt="" width="32" height="32" /></span>
      <div className="room-title"><h2>{t('watchTogether')}</h2>
        {room?.password_required && <p className="room-status">{t('roomPasswordProtected')}</p>}
        <p className="room-status" data-connected={connected} role="status">{room?.break_plan?.active ? t('breakInProgress') : status}</p>
      </div>
      <button className="icon" title={t('collapseRoom')} aria-label={t('collapseRoom')} onClick={() => collapse(true)}>−</button>
    </header>
    {value.message && <p className="notice" role="status">{value.message}</p>}
    {!room && <button className="item" onClick={options}>{t('openSettings')}</button>}
    {room && <>
      {value.diagnostics && <p className="diagnostics">Protocol v1 · Revision {room.playback.revision} · RTT {value.latency === undefined ? 'pending' : `${value.latency} ms`}</p>}
      <div className="toolbar">
        {playable && <button className="primary" onClick={() => send({
          type: room.playback.intent === 'play' ? 'pause' : 'play', revision: room.playback.revision,
        })}>{room.playback.intent === 'play' ? t('pauseRoom') : t('playRoom')}</button>}
        {value.message?.startsWith('Your browser blocked') && <button onClick={retry}>{t('enablePlayback')}</button>}
        {host && <button disabled={!connected} onClick={() => send({ type: 'invite' })}>{t('invite')}</button>}
        {room.calls_enabled && <button disabled={!connected} onClick={openCall}>{t('roomCall')}</button>}
      </div>
      {displayLink && <div className="invite">
        <input aria-label={t('invitationLink')} readOnly value={displayLink} onFocus={event => event.currentTarget.select()} />
        <button onClick={() => void navigator.clipboard.writeText(displayLink).then(() => setClipboard('Copied'),
          () => setClipboard('Select the link to copy it.'))}>{t('copy')}</button>
        <span role="status">{clipboard}</span>
      </div>}
      {room.break_plan !== undefined && <BreakControls key={room.id} plan={room.break_plan} host={host}
        clockOffset={value.clockOffset ?? 0} participant={value.participant} connected={connected} send={send} />}
      <details className="people">
        <summary>{t('participants')} <span>{room.participants.length}</span></summary>
        <ul>{room.participants.map(member => <li key={member.id}>
          <span className="avatar" aria-hidden="true">{[...member.name][0]?.toUpperCase()}</span>
          <span className="member"><strong>{member.name}{member.id === value.participant ? ' (you)' : ''}</strong>
            <small>{member.id === room.host_id ? 'Host · ' : ''}{label(member.readiness)}</small>
          </span>
          {host && member.id !== value.participant && <span className="actions">
            <button disabled={!connected || member.readiness === 'disconnected'} onClick={() => send({ type: 'transfer', participant_id: member.id })}>Make host</button>
            <button disabled={!connected} onClick={() => send({ type: 'remove', participant_id: member.id })}>Remove</button>
          </span>}
        </li>)}</ul>
      </details>
      <ol className="messages" ref={conversation} role="log" aria-label={t('roomChat')}>
        {value.chat.map(message => <li key={message.id} className={message.participant_id ? 'chat' : 'system'}>
          {message.name && <div className="by"><strong>{message.name}</strong>
            <time dateTime={new Date(message.at_ms).toISOString()}>{new Date(message.at_ms).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</time></div>}
          <span>{message.body}</span>
        </li>)}
      </ol>
      {typing.length > 0 && <div className="typing" aria-live="polite">{typing.length === 1 ? `${typing[0]?.name} is typing…` : `${typing.length} people are typing…`}</div>}
      {room.break_plan !== undefined && <div className="reactions" role="group" aria-label={t('emojiRain')}>
        <span className="reaction-title">{t('emojiRain')}</span>
        {(Object.keys(reactions) as ReactionEmoji[]).map(emoji => <button key={emoji} type="button"
          title={t(emoji)} aria-label={t(emoji)} disabled={!connected} onClick={() =>
            send({ type: 'react', emoji })}>{reactions[emoji]}</button>)}
      </div>}
      <form className="composer" onSubmit={post}>
        <input aria-label={t('messageLabel')} placeholder={t('messagePrompt')} maxLength={400} disabled={!connected}
          value={body} onChange={event => {
            setBody(event.target.value);
            send({ type: 'typing', active: !!event.target.value });
          }} />
        <button className="primary" disabled={!connected || !body.trim() || value.pending}>{t('send')}</button>
      </form>
      <details className="settings">
        <summary>{t('roomSettings')}</summary>
        {host && <div className="settings-list">
          <label><input type="checkbox" checked={room.settings.strict} disabled={!connected} onChange={event => send({
            type: 'settings', settings: { ...room.settings, strict: event.target.checked },
          })} /> Wait for every participant</label>
          <label><input type="checkbox" checked={room.settings.host_only} disabled={!connected} onChange={event => send({
            type: 'settings', settings: { ...room.settings, host_only: event.target.checked },
          })} /> Host-only playback controls</label>
          <label>Capacity <select value={room.settings.capacity} disabled={!connected} onChange={event => send({
            type: 'settings', settings: { ...room.settings, capacity: Number(event.target.value) },
          })}>{Array.from({ length: 15 }, (_, index) => index + 2).map(cap => <option key={cap} disabled={cap < room.participants.length}>{cap}</option>)}</select></label>
          <label>Room lifetime <select value={room.settings.lifetime_minutes} disabled={!connected} onChange={event => send({
            type: 'settings', settings: { ...room.settings, lifetime_minutes: Number(event.target.value) },
          })}>
            {![30, 60, 240, 720].includes(room.settings.lifetime_minutes) && <option value={room.settings.lifetime_minutes}>{room.settings.lifetime_minutes} min</option>}
            <option value={30}>30 minutes</option><option value={60}>1 hour</option><option value={240}>4 hours</option><option value={720}>12 hours</option>
          </select></label>
          {room.password_required !== undefined && <form className="room-password" onSubmit={event => {
            event.preventDefault();
            if (!validPassword || !connected) return;
            send({ type: 'set_password', password });
            setPassword('');
          }}>
            <label>{t('roomPassword')}<input type="password" autoComplete="new-password" disabled={!connected} maxLength={72}
              value={password} onChange={event => setPassword(event.target.value)} /></label>
            {password && !validPassword && <small>{t('roomPasswordLength')}</small>}
            <div className="actions">
              <button disabled={!connected || !validPassword}>{t('roomPasswordSave')}</button>
              {room.password_required && <button type="button" disabled={!connected} onClick={() => {
                send({ type: 'set_password', password: null });
                setPassword('');
              }}>{t('roomPasswordClear')}</button>}
            </div>
          </form>}
          <button disabled={!connected} onClick={() => { setDisplayLink(''); send({ type: 'revoke' }); }}>Revoke invitation</button>
          <button disabled={!connected} onClick={() => { if (window.confirm('Close this room for everyone?')) send({ type: 'close' }); }}>{t('closeRoom')}</button>
        </div>}
        <button disabled={!connected} onClick={() => send({ type: 'leave' })}>{t('leaveRoom')}</button>
      </details>
    </>}
  </aside>;
}
