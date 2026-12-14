import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ChatMessage, RoomState } from '../protocol/generated';
import type { Control } from '../entrypoints/background';
import type { ConnectionUpdate } from '../room-connection';
import type { SyncStatus } from '../synchronizer';
import { currentLanguage, noticeText, translate as t, type Notice } from '../i18n';
import { BreakControls } from './room-break';
import { CallIcon } from './call-icon';
import { RoomIcon } from './room-icon';
import { InviteShare } from './room-invite';
import { RoomReactions } from './room-reactions';
import { RoomSettings } from './room-settings';
import { ParticipantAvatar } from './profile-settings';

const modalTools = [
  { name: 'settings', label: 'roomSettings', icon: 'settings' },
  { name: 'diagnostics', label: 'syncDiagnostics', icon: 'activity' },
  { name: 'participants', label: 'participants', icon: 'people' },
] as const;

type ModalTool = typeof modalTools[number];
type RoomTool = 'invite' | 'break' | ModalTool['name'];

export interface PanelState {
  room?: RoomState;
  participant?: string;
  status: Extract<ConnectionUpdate, { kind: 'connection' }>['status'];
  message?: Notice;
  chat: ChatMessage[];
  invite?: { token: string; expires: number };
  clockOffset?: number;
  sync?: SyncStatus;
  diagnostics: boolean;
  pending: boolean;
}

const labels: Partial<Record<string, Parameters<typeof t>[0]>> = {
  waiting: 'waiting', paused: 'paused', blocked: 'blocked',
  scheduled: 'scheduled', playing: 'playing',
  initializing: 'initializing', ready: 'ready', buffering: 'buffering', seeking: 'seeking',
  advertisement: 'advertisement', transition: 'transition', playback_error: 'playbackError',
  disconnected: 'disconnected', connecting: 'connecting', reconnecting: 'reconnecting',
  synchronized: 'syncSynchronized', monitoring: 'syncObserve', recovering: 'syncRecovering',
  realigning: 'syncRealigning', degraded: 'syncUnstable', at_risk: 'syncAtRisk', critical: 'syncAtRisk',
  healthy: 'syncHealthy', unknown: 'syncUnknown', observe: 'syncObserve', rate: 'syncRate', seek: 'seeking',
};

function label(value: string) {
  const key = labels[value];
  return key ? t(key) : undefined;
}

const signalLabels = {
  good: 'connectionGood', fair: 'connectionFair', poor: 'connectionPoor', unknown: 'connectionMeasuring',
} as const;

function RoomDialog({ tool, title, close, children }: { tool: ModalTool; title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = `room-${tool.name}-title`;
  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  return <dialog className="room-dialog" id={`room-${tool.name}-dialog`} aria-labelledby={titleId} ref={dialog}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header className="room-dialog-header">
      <span className="room-dialog-mark"><RoomIcon name={tool.icon} /></span>
      <h3 id={titleId}>{title}</h3>
      <button className="sheet-close" type="button" title={t('callClose')} aria-label={t('callClose')} onClick={close}>
        <RoomIcon name="close" />
      </button>
    </header>
    <div className="room-dialog-body">{children}</div>
  </dialog>;
}

function SyncDiagnostics({ value, revision }: { value: SyncStatus; revision: number }) {
  const ms = (number?: number) => number === undefined || !Number.isFinite(number) ? '—' : `${Math.round(number)} ms`;
  const available = (flag?: boolean) => flag ? '✓' : '—';
  const { clock, health, drift, startDelay, capabilities } = value;
  const buffer = health.ahead !== undefined
    ? new Intl.NumberFormat(currentLanguage(), { style: 'unit', unit: 'second', maximumFractionDigits: 1 }).format(health.ahead)
    : '—';
  const sections = [
    {
      title: 'diagnosticsConnection', icon: 'signal', metrics: [
        ['diagnosticsLatency', ms(clock?.latency)],
        ['diagnosticsJitter', ms(clock?.jitter)],
        ['diagnosticsOffset', ms(clock?.offset)],
        ['diagnosticsUncertainty', ms(clock?.uncertainty)],
      ],
    },
    {
      title: 'diagnosticsPlayback', icon: 'play', metrics: [
        ['diagnosticsStatus', label(value.state) ?? '—'],
        ['diagnosticsHealth', label(health.state) ?? '—'],
        ['diagnosticsBuffer', buffer],
        ['diagnosticsDrift', ms(drift === undefined ? undefined : drift * 1000)],
        ['diagnosticsStartDelay', ms(startDelay)],
        ['diagnosticsCorrection', label(value.correction) ?? '—'],
      ],
    },
  ] as const;

  return <div className="diagnostic-body">
    {sections.map(({ title, icon, metrics }) => <section key={title}>
      <h4><RoomIcon name={icon} />{t(title)}</h4>
      <dl>{metrics.map(([name, measurement]) => <div key={name}>
        <dt>{t(name)}</dt><dd>{measurement}</dd>
      </div>)}</dl>
    </section>)}
    <footer>
      <p>{t('diagnosticsVersion', { engine: value.engine, revision })}</p>
      {capabilities && <p>{t('syncCapabilities', {
        position: available(capabilities.precise_position_read), seek: available(capabilities.precise_seek),
        rate: available(capabilities.playback_rate_control), buffer: available(capabilities.buffer_metrics),
        frames: available(capabilities.frame_metrics), schedule: available(capabilities.scheduled_playback),
      })}</p>}
    </footer>
  </div>;
}

export function Panel({ value, logo, collapsed, collapse, send, retry, dismiss, options, inviteLink, openCall }: {
  value: PanelState;
  logo: string;
  collapsed: boolean;
  collapse: (value: boolean) => void;
  send: (command: Control) => void;
  retry: () => void;
  dismiss: () => void;
  options: () => void;
  inviteLink: (token: string) => Promise<string | undefined>;
  openCall: () => void;
}) {
  const [openTool, setOpenTool] = useState<{ roomId: string; name: RoomTool }>();
  const [body, setBody] = useState('');
  const conversation = useRef<HTMLOListElement>(null);
  const followMessages = useRef(true);
  const sheetClose = useRef<HTMLButtonElement>(null);
  const toolTrigger = useRef<HTMLButtonElement>(null);
  const lastMessage = value.chat.at(-1)?.id;
  useEffect(() => {
    const list = conversation.current;
    if (list && !collapsed && followMessages.current) list.scrollTop = list.scrollHeight;
  }, [lastMessage, collapsed]);
  const room = value.room;
  const host = !!room && room.host_id === value.participant;
  const connected = value.status === 'connected' && !!room;
  const tool = room && !collapsed && openTool?.roomId === room.id
    && (openTool.name !== 'invite' || host) && (openTool.name !== 'diagnostics' || (value.diagnostics && value.sync))
    ? openTool.name : undefined;
  const inlineTool = tool === 'invite' || tool === 'break' ? tool : undefined;
  const modalTool = modalTools.find(item => item.name === tool);
  useEffect(() => {
    if (inlineTool) sheetClose.current?.focus({ preventScroll: true });
  }, [inlineTool]);

  if (!room && value.status === 'idle' && !value.message) return null;
  const syncState = value.sync?.state;
  const phase = room?.playback.phase === 'scheduled' && syncState === 'synchronized' ? 'playing' : room?.playback.phase;
  const onBreak = !!room?.break_plan?.active;
  let status = connected && phase ? label(phase) : label(value.status);
  if (connected && phase === 'playing' && syncState === 'buffering') status = t('buffering');
  if (connected && room.recovery_pause) status = t('syncRoomRecovery');
  if (onBreak) status = t('breakInProgress');
  const quality = connected ? value.sync?.quality ?? 'unknown' : 'poor';
  const syncing = connected && !onBreak && room.playback.intent === 'play'
    && (room.recovery_pause || phase === 'scheduled' || (phase === 'playing' && syncState !== 'synchronized'));
  const signalLabel = syncing ? `${t(signalLabels[quality])} · ${t('syncMonitoring')}` : t(signalLabels[quality]);
  const typing = room?.participants.filter(member => member.id !== value.participant && member.typing) ?? [];
  const members = new Map(room?.participants.map(member => [member.id, member]));
  const playable = room && connected && !room.break_plan?.active && (!room.settings.host_only || host);
  const canCall = !!room?.calls_enabled;
  const playing = room?.playback.intent === 'play';
  const playLabel = t(playing ? 'pauseRoom' : 'playRoom');
  const toolLabel = t(inlineTool === 'invite' ? 'invite' : 'takeBreak');

  function closeTool() {
    setOpenTool(undefined);
    toolTrigger.current?.focus({ preventScroll: true });
  }

  function toggleTool(name: RoomTool, trigger: HTMLButtonElement) {
    if (!room) return;
    if (tool === name) {
      closeTool();
      return;
    }
    toolTrigger.current = trigger;
    trigger.focus({ preventScroll: true });
    setOpenTool({ roomId: room.id, name });
    if (name === 'invite') send({ type: 'invite' });
  }

  function post(event: FormEvent) {
    event.preventDefault();
    if (!connected || !body.trim() || value.pending) return;
    followMessages.current = true;
    send({ type: 'chat', body: body.trim() });
    setBody('');
  }

  return <aside className="panel" lang={currentLanguage()} aria-label={t('roomPanel')} onKeyDown={event => {
    if (event.key === 'Escape' && inlineTool) {
      event.preventDefault();
      closeTool();
    }
  }}>
    <header className="room-header">
      <span className="brand-mark"><img src={logo} alt="" width="32" height="32" /></span>
      <div className="room-title"><h2>{t('watchTogether')}</h2>
        {room?.password_required && <p className="room-status">{t('roomPasswordProtected')}</p>}
        <div className="room-status">
          {room && <span className="room-signal" data-quality={quality} role="img" aria-label={signalLabel} title={signalLabel}>
            {syncing && <span className="room-sync-icon"><RoomIcon name="sync" /></span>}
            <RoomIcon name="signal" />
          </span>}
          {status && <span role="status">{status}</span>}
        </div>
      </div>
      <button className="icon" type="button" title={t('collapseRoom')} aria-label={t('collapseRoom')} onClick={() => collapse(true)}>
        <RoomIcon name="collapse" />
      </button>
    </header>
    {value.message && <div className="notice">
      <p role="status">{noticeText(value.message)}</p>
      {value.message !== 'playbackBlocked' && <button className="icon" type="button" onClick={dismiss}
        aria-label={t('callClose')} title={t('callClose')}><RoomIcon name="close" /></button>}
    </div>}
    {!room && <button className="item" onClick={options}>{t('openSettings')}</button>}
    {room && <>
      <div className="toolbar" role="group" aria-label={t('roomActions')}>
        <button className="primary tool-button" type="button" title={playLabel} aria-label={playLabel}
          disabled={!playable} onClick={() => send({ type: playing ? 'pause' : 'play', revision: room.playback.revision })}>
          <RoomIcon name={playing ? 'pause' : 'play'} />
        </button>
        {host && <button className="tool-button" type="button" title={t('invite')} aria-label={t('invite')}
          aria-expanded={tool === 'invite'} aria-controls={tool === 'invite' ? 'room-tool-sheet' : undefined}
          aria-haspopup="dialog" disabled={!connected} onClick={event => toggleTool('invite', event.currentTarget)}>
          <RoomIcon name="invite" />
        </button>}
        {room.break_plan !== undefined && <button className="tool-button" type="button" title={t('takeBreak')} aria-label={t('takeBreak')}
          aria-expanded={tool === 'break'} aria-controls={tool === 'break' ? 'room-tool-sheet' : undefined}
          aria-haspopup="dialog" disabled={!connected} onClick={event => toggleTool('break', event.currentTarget)}>
          <RoomIcon name="break" />
        </button>}
        {modalTools.map(item => {
          if (item.name === 'diagnostics' && !value.diagnostics) return null;
          return <button key={item.name} className="tool-button" type="button" title={t(item.label)} aria-label={t(item.label)}
            aria-expanded={tool === item.name} aria-controls={tool === item.name ? `room-${item.name}-dialog` : undefined}
            aria-haspopup="dialog" disabled={item.name === 'diagnostics' && !value.sync}
            onClick={event => toggleTool(item.name, event.currentTarget)}>
            <RoomIcon name={item.icon} />
          </button>;
        })}
      </div>
      {value.message === 'playbackBlocked' && <button onClick={retry}>{t('enablePlayback')}</button>}
      {inlineTool && <section className="toolbar-sheet" id="room-tool-sheet" role="dialog" aria-labelledby="room-tool-title">
        <header className="sheet-header">
          <h3 id="room-tool-title">{toolLabel}</h3>
          <button type="button" className="sheet-close" aria-label={t('callClose')} title={t('callClose')}
            ref={sheetClose} onClick={closeTool}>
            <RoomIcon name="close" />
          </button>
        </header>
        {inlineTool === 'invite'
          ? <InviteShare key={room.id} invite={value.invite} connected={connected} resolveLink={inviteLink}
            request={() => send({ type: 'invite' })} />
          : <BreakControls key={room.id} plan={room.break_plan ?? null} host={host}
            clockOffset={value.clockOffset ?? 0} participant={value.participant} connected={connected} send={send} />}
      </section>}
      {modalTool && <RoomDialog key={`${room.id}-${modalTool.name}`} tool={modalTool} close={closeTool}
        title={tool === 'participants' ? `${t('participants')} (${room.participants.length})` : t(modalTool.label)}>
        {tool === 'settings' && <RoomSettings room={room} host={host} connected={connected} send={send} />}
        {tool === 'diagnostics' && value.sync && <SyncDiagnostics value={value.sync} revision={room.playback.revision} />}
        {tool === 'participants' && <ul className="people">{room.participants.map(member => <li key={member.id}>
          <ParticipantAvatar name={member.name} avatar={member.avatar} />
          <span className="member"><strong>{member.id === value.participant ? t('callYou', { name: member.name }) : member.name}</strong>
            <small>{member.id === room.host_id ? `${t('roomHost')} · ` : ''}{label(member.readiness)}</small>
          </span>
          {host && member.id !== value.participant && <span className="actions">
            <button disabled={!connected || member.readiness === 'disconnected'} onClick={() => send({ type: 'transfer', participant_id: member.id })}>{t('makeRoomHost')}</button>
            <button disabled={!connected} onClick={() => send({ type: 'remove', participant_id: member.id })}>{t('removeRoomMember')}</button>
          </span>}
        </li>)}</ul>}
      </RoomDialog>}
      {room.break_plan && tool !== 'break' && <BreakControls key={`break-${room.id}`} plan={room.break_plan} host={host}
        clockOffset={value.clockOffset ?? 0} participant={value.participant} connected={connected} send={send} />}
      <section className="room-chat" aria-labelledby="room-chat-title">
        <header className="chat-header"><RoomIcon name="chat" /><h3 id="room-chat-title">{t('roomChat')}</h3></header>
        <ol className="messages" ref={conversation} role="log" aria-labelledby="room-chat-title" onScroll={event => {
          const list = event.currentTarget;
          followMessages.current = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
        }}>
          {value.chat.map(message => {
            if (!message.participant_id) return <li key={message.id} className="system"><span>
              {message.departed_name ? t('roomMemberLeft', { name: message.departed_name }) : message.body}
            </span></li>;
            const member = members.get(message.participant_id);
            const name = member?.name ?? message.name;
            const date = new Date(message.at_ms);
            return <li key={message.id} className="chat" data-own={message.participant_id === value.participant}>
              <ParticipantAvatar name={name || '?'} avatar={member?.avatar} />
              <div className="chat-bubble">
                <div className="by">
                  {name && <strong>{name}</strong>}
                  <time dateTime={date.toISOString()}>{date.toLocaleTimeString(currentLanguage(), { hour: '2-digit', minute: '2-digit' })}</time>
                </div>
                <span>{message.body}</span>
              </div>
            </li>;
          })}
        </ol>
        {typing.length > 0 && <div className="typing" aria-live="polite">{typing.length === 1 ? t('typingOne', { name: typing[0]?.name ?? '' }) : t('typingMany', { count: typing.length })}</div>}
        <div className="chat-actions">
          {room.break_plan !== undefined && <RoomReactions connected={connected} send={emoji => send({ type: 'react', emoji })} />}
          <form className="composer" onSubmit={post}>
            <input data-room-composer="" aria-label={t('messageLabel')} placeholder={t('messagePrompt')} maxLength={400}
              value={body} onChange={event => {
                setBody(event.target.value);
                if (connected) send({ type: 'typing', active: !!event.target.value });
              }} />
            <div className="composer-actions">
              <button className="primary" type="submit" aria-label={t('send')} title={t('send')}
                disabled={!connected || !body.trim() || value.pending}>
                <RoomIcon name="send" />
              </button>
              <span className="call-tooltip">
                <button className="call-control" type="button" aria-label={t('roomCall')} title={canCall ? t('roomCall') : undefined}
                  disabled={canCall && !connected} aria-disabled={!canCall || undefined}
                  aria-describedby={canCall ? undefined : 'room-call-disabled'} onClick={canCall ? openCall : undefined}>
                  <CallIcon device="camera" off={!canCall} />
                </button>
                {!canCall && <span className="tooltip" role="tooltip" id="room-call-disabled">{t('roomCallDisabled')}</span>}
              </span>
            </div>
          </form>
        </div>
      </section>
    </>}
  </aside>;
}
