import { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Room, RoomEvent, Track, VideoPresets, type Participant } from 'livekit-client';
import { browser } from 'wxt/browser';
import type { CallMember, CallUpdate } from '../../call-windows';
import { avatarUrl } from '../../profile';
import { translate as t } from '../../i18n';
import { CallIcon } from '../../components/call-icon';
import { usePageLanguage } from '../../components/language';
import './call.css';

type Status = 'preview' | 'connecting' | 'connected' | 'reconnecting' | 'unavailable' | 'ended';
type Source = Track.Source.Camera | Track.Source.Microphone;
type DeviceKind = 'audioinput' | 'videoinput';
type Message = Parameters<typeof t>[0];

const statusText: Record<Status, Message> = {
  preview: 'callPreview', connecting: 'connecting', connected: 'callConnected',
  reconnecting: 'reconnecting', unavailable: 'callUnavailable', ended: 'callEnded',
};

function Video({ track, local }: { track: Track; local: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = ref.current!;
    track.attach(video);
    return () => { track.detach(video); };
  }, [track]);
  return <video ref={ref} autoPlay playsInline muted data-local={local} />;
}

function Audio({ track }: { track: Track }) {
  const ref = useRef<HTMLAudioElement>(null);
  useEffect(() => {
    const audio = ref.current!;
    track.attach(audio);
    return () => { track.detach(audio); };
  }, [track]);
  return <audio ref={ref} autoPlay />;
}

function Tile({ participant, member, local }: { participant: Participant; member?: CallMember; local: boolean }) {
  const name = member?.name || participant.name || t('callGuest');
  const avatar = avatarUrl(member?.avatar);
  const camera = participant.getTrackPublication(Track.Source.Camera);
  const mic = participant.getTrackPublication(Track.Source.Microphone);
  return <article className="tile" data-speaking={participant.isSpeaking}>
    <div className="picture">
      {camera?.track && !camera.isMuted
        ? <Video track={camera.track} local={local} />
        : avatar ? <img className="call-avatar" src={avatar} alt="" width="64" height="64" />
          : <span aria-hidden="true" className="initial">{[...name][0]?.toLocaleUpperCase()}</span>}
      {!local && mic?.track && <Audio track={mic.track} />}
    </div>
    <footer><strong>{local ? t('callYou', { name }) : name}</strong>
      <span>{t(mic && !mic.isMuted ? 'callMicLive' : 'callMicMuted')}</span>
    </footer>
  </article>;
}

function CallPage() {
  usePageLanguage();
  const [status, setStatus] = useState<Status>('preview');
  const [notice, setNotice] = useState<Message>();
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selection, setSelection] = useState<Record<DeviceKind, string>>({ audioinput: '', videoinput: '' });
  const [busy, setBusy] = useState(false);
  const [, render] = useState(0);
  const port = useRef<ReturnType<typeof browser.runtime.connect>>(undefined);
  const room = useRef<Room>(undefined);
  const roster = useRef(new Map<string, CallMember>());
  const operation = useRef(false);
  const refresh = () => render(value => value + 1);

  async function listDevices() {
    try {
      const items = await navigator.mediaDevices.enumerateDevices();
      setDevices(items.filter(item => item.deviceId && (item.kind === 'audioinput' || item.kind === 'videoinput')));
    } catch { /* Permissions or hardware can be unavailable. */ }
  }

  useEffect(() => {
    let active = true;
    const channel = browser.runtime.connect({ name: 'wogether-call' });
    port.current = channel;

    const updateSubscriptions = () => {
      const current = room.current;
      if (!current) return;
      const allowed = [...roster.current.keys()].filter(id => id !== current.localParticipant.identity);
      current.localParticipant.setTrackSubscriptionPermissions(false,
        allowed.map(participantIdentity => ({ participantIdentity, allowAll: true })));
      for (const participant of current.remoteParticipants.values()) {
        for (const publication of participant.trackPublications.values()) {
          const subscribe = roster.current.has(participant.identity);
          if (publication.isDesired !== subscribe) publication.setSubscribed(subscribe);
        }
      }
      refresh();
    };

    const stop = (next: Status) => {
      const current = room.current;
      room.current = undefined;
      void current?.disconnect();
      if (active) setStatus(next);
    };

    channel.onDisconnect.addListener(() => {
      port.current = undefined;
      stop('ended');
    });
    channel.onMessage.addListener((message: CallUpdate) => {
      if (message.type === 'roster') {
        const changed = message.members.length !== roster.current.size
          || message.members.some(member => !roster.current.has(member.id));
        roster.current = new Map(message.members.map(member => [member.id, member]));
        if (changed) updateSubscriptions();
        else refresh();
      } else if (message.type === 'ended') {
        stop('ended');
      } else if (message.type === 'unavailable') {
        stop('unavailable');
      } else if (message.type === 'access' && !room.current) {
        const current = new Room({
          adaptiveStream: true,
          dynacast: true,
          videoCaptureDefaults: { resolution: VideoPresets.h540.resolution },
          audioCaptureDefaults: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        });
        room.current = current;
        current
          .on(RoomEvent.ParticipantConnected, updateSubscriptions)
          .on(RoomEvent.TrackPublished, updateSubscriptions)
          .on(RoomEvent.ParticipantDisconnected, refresh)
          .on(RoomEvent.TrackSubscribed, refresh)
          .on(RoomEvent.TrackUnsubscribed, refresh)
          .on(RoomEvent.TrackMuted, refresh)
          .on(RoomEvent.TrackUnmuted, refresh)
          .on(RoomEvent.LocalTrackPublished, refresh)
          .on(RoomEvent.LocalTrackUnpublished, refresh)
          .on(RoomEvent.ActiveSpeakersChanged, refresh)
          .on(RoomEvent.AudioPlaybackStatusChanged, refresh)
          .on(RoomEvent.MediaDevicesError, () => setNotice('callDeviceError'))
          .on(RoomEvent.Reconnecting, () => {
            if (room.current === current) setStatus('reconnecting');
          })
          .on(RoomEvent.SignalReconnecting, () => {
            if (room.current === current) setStatus('reconnecting');
          })
          .on(RoomEvent.Reconnected, () => {
            if (room.current !== current) return;
            updateSubscriptions();
            setStatus('connected');
          })
          .on(RoomEvent.Disconnected, () => {
            if (room.current === current) stop('unavailable');
          });
        void current.connect(message.url, message.token, { autoSubscribe: false }).then(() => {
          if (room.current !== current) return;
          updateSubscriptions();
          setStatus('connected');
          void listDevices();
        }, () => {
          if (room.current === current) stop('unavailable');
        });
      }
    });
    const onDeviceChange = () => void listDevices();
    navigator.mediaDevices?.addEventListener('devicechange', onDeviceChange);
    const onPageHide = () => stop('ended');
    window.addEventListener('pagehide', onPageHide);
    return () => {
      active = false;
      navigator.mediaDevices?.removeEventListener('devicechange', onDeviceChange);
      window.removeEventListener('pagehide', onPageHide);
      port.current = undefined;
      channel.disconnect();
      stop('ended');
    };
  }, []);

  function join() {
    if (!port.current) return;
    setStatus('connecting');
    setNotice(undefined);
    try { port.current.postMessage('request-access'); } catch { setStatus('ended'); }
  }

  async function changeMedia(action: () => Promise<unknown>) {
    if (operation.current) return;
    operation.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      await action();
      await listDevices();
    } catch {
      setNotice('callDeviceError');
    } finally {
      operation.current = false;
      setBusy(false);
      refresh();
    }
  }

  async function toggle(source: Source) {
    const local = room.current?.localParticipant;
    if (!local) return;
    await changeMedia(async () => {
      const publication = local.getTrackPublication(source);
      if (publication?.track) {
        await local.unpublishTrack(publication.track, true);
      } else if (source === Track.Source.Microphone) {
        await local.setMicrophoneEnabled(true, { deviceId: selection.audioinput || undefined });
      } else {
        await local.setCameraEnabled(true, { deviceId: selection.videoinput || undefined });
      }
    });
  }

  function selectDevice(kind: DeviceKind, id: string) {
    const current = room.current;
    if (!current) return;
    void changeMedia(async () => {
      const device = id || devices.find(item => item.kind === kind)?.deviceId;
      if (device && !await current.switchActiveDevice(kind, device)) throw new Error();
      setSelection(value => ({ ...value, [kind]: id }));
    });
  }

  function leave() {
    const current = room.current;
    room.current = undefined;
    void current?.disconnect();
    window.close();
  }

  const current = room.current;
  const local = current?.localParticipant;
  const mic = local?.isMicrophoneEnabled ?? false;
  const camera = local?.isCameraEnabled ?? false;
  const participants = [...(current?.remoteParticipants.values() ?? [])].filter(member => roster.current.has(member.identity));
  const inCall = status === 'connected' || status === 'reconnecting';
  const showDevices = inCall || status === 'preview' || status === 'connecting';
  return <main>
    <header className="header">
      <img src="/logo.svg" width="38" height="38" alt="" />
      <div><h1>{t('roomCall')}</h1><p role="status" data-live={status === 'connected'}>{t(statusText[status])}</p></div>
    </header>
    {inCall && local && <section aria-label={t('participants')} className="grid">
      <Tile participant={local} member={roster.current.get(local.identity)} local />
      {participants.map(member => <Tile key={member.identity} participant={member} member={roster.current.get(member.identity)} local={false} />)}
    </section>}
    {notice && <p role="alert" className="notice">{t(notice)}</p>}
    {inCall && current && !current.canPlaybackAudio && <button className="start" onClick={() => {
      void current.startAudio().catch(() => setNotice('callAudioError'));
    }}>{t('callEnableAudio')}</button>}
    <div className="controls">
      {(status === 'preview' || status === 'unavailable') &&
        <button className="start" onClick={join}>{t(status === 'preview' ? 'callJoin' : 'callRetry')}</button>}
      {showDevices && <>
        <button className="media-control" aria-pressed={mic} disabled={busy || !mic && status !== 'connected'}
          onClick={() => void toggle(Track.Source.Microphone)}>
          <CallIcon device="mic" off={!mic} />{t('callMicrophone')}
        </button>
        <button className="media-control" aria-pressed={camera} disabled={busy || !camera && status !== 'connected'}
          onClick={() => void toggle(Track.Source.Camera)}>
          <CallIcon device="camera" off={!camera} />{t('callCamera')}
        </button>
      </>}
      <button className={inCall ? 'leave' : undefined} onClick={leave}>{t(inCall ? 'callLeave' : 'callClose')}</button>
    </div>
    {inCall && <details className="devices">
      <summary>{t('callDevices')}</summary>
      {(['audioinput', 'videoinput'] as const).map(kind => <label key={kind}>
        {t(kind === 'audioinput' ? 'callMicrophone' : 'callCamera')}
        <select disabled={busy || status !== 'connected'} value={selection[kind]} onChange={event => selectDevice(kind, event.target.value)}>
          <option value="">{t('callDefaultDevice')}</option>
          {devices.filter(device => device.kind === kind && device.deviceId !== 'default').map((device, index) =>
            <option key={device.deviceId} value={device.deviceId}>{device.label || t('callDeviceNumber', { index: index + 1 })}</option>)}
        </select>
      </label>)}
    </details>}
  </main>;
}

document.documentElement.lang = browser.i18n.getUILanguage();
document.title = `Wogether · ${t('roomCall')}`;
createRoot(document.getElementById('root')!).render(<CallPage />);
