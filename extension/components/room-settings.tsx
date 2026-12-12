import { useLayoutEffect, useRef, useState } from 'react';
import type { Control } from '../entrypoints/background';
import type { RoomState, Settings, SyncMode } from '../protocol/generated';
import { translate as t } from '../i18n';
import { SYNC_ENGINE } from '../sync-engine';
import { LanguagePicker } from './language';
import { ProfileSettings } from './profile-settings';
import { RoomIcon } from './room-icon';

const capacities = Array.from({ length: 15 }, (_, index) => index + 2);
const standardLifetimes = [30, 60, 240, 720];

export function RoomSettings({ room, host, connected, send, close }: {
  room: RoomState;
  host: boolean;
  connected: boolean;
  send: (command: Control) => void;
  close: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState('');
  const passwordBytes = new TextEncoder().encode(password).length;
  const validPassword = passwordBytes >= 4 && passwordBytes <= 72;
  const { capacity, lifetime_minutes: lifetime, strict, host_only: hostOnly } = room.settings;
  const lifetimes = standardLifetimes.includes(lifetime) ? standardLifetimes : [...standardLifetimes, lifetime].sort((a, b) => a - b);

  useLayoutEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  function updateSettings(update: Partial<Settings>) {
    send({ type: 'settings', settings: { ...room.settings, ...update } });
  }

  return <dialog className="settings-dialog" id="room-settings-dialog" aria-labelledby="room-settings-title" ref={dialog}
    onCancel={event => { event.preventDefault(); close(); }}
    onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <header className="settings-header">
      <span className="settings-mark"><RoomIcon name="settings" /></span>
      <h3 id="room-settings-title">{t('roomSettings')}</h3>
      <button className="sheet-close" type="button" title={t('callClose')} aria-label={t('callClose')} onClick={close}>
        <RoomIcon name="close" />
      </button>
    </header>
    <div className="settings-body">
      <fieldset className="settings-group">
        <legend>{t('personalSettings')}</legend>
        <ProfileSettings roomProfiles={room.profile_enabled === true} />
        <div className="settings-fields"><LanguagePicker /></div>
      </fieldset>
      {host && <>
        <fieldset className="settings-group" disabled={!connected}>
          <legend>{t('roomPlaybackSettings')}</legend>
          {room.sync_engine === SYNC_ENGINE ? <div className="settings-fields">
            <label>{t('syncMode')}<select value={room.sync_mode ?? (strict ? 'strict' : 'continuous')}
              onChange={event => send({ type: 'sync_mode', mode: event.currentTarget.value as SyncMode })}>
              <option value="strict">{t('syncStrict')}</option>
              <option value="adaptive">{t('syncAdaptive')}</option>
              <option value="continuous">{t('syncContinuous')}</option>
            </select></label>
          </div> : <label className="switch-row">
            <span>{t('waitForParticipants')}</span>
            <input type="checkbox" role="switch" checked={strict} onChange={event => updateSettings({ strict: event.currentTarget.checked })} />
          </label>}
          <label className="switch-row">
            <span>{t('hostOnlyPlayback')}</span>
            <input type="checkbox" role="switch" checked={hostOnly} onChange={event => updateSettings({ host_only: event.currentTarget.checked })} />
          </label>
        </fieldset>
        <fieldset className="settings-group" disabled={!connected}>
          <legend>{t('roomLimits')}</legend>
          <div className="settings-fields">
            <label>{t('roomCapacity')}<select value={capacity} onChange={event => updateSettings({ capacity: Number(event.currentTarget.value) })}>
              {capacities.map(size => <option key={size} disabled={size < room.participants.length}>{size}</option>)}
            </select></label>
            <label>{t('roomLifetime')}<select value={lifetime}
              onChange={event => updateSettings({ lifetime_minutes: Number(event.currentTarget.value) })}>
              {lifetimes.map(minutes => <option key={minutes} value={minutes}>
                {minutes >= 60 && minutes % 60 === 0
                  ? t(minutes === 60 ? 'oneHour' : 'hoursLong', { hours: minutes / 60 })
                  : t('minutesLong', { minutes })}
              </option>)}
            </select></label>
          </div>
        </fieldset>
        {room.password_required !== undefined && <form className="settings-group room-password" onSubmit={event => {
          event.preventDefault();
          if (!validPassword || !connected) return;
          send({ type: 'set_password', password });
          setPassword('');
        }}>
          <label>{t('roomPassword')}<input type="password" autoComplete="new-password" disabled={!connected} maxLength={72}
            value={password} onChange={event => setPassword(event.target.value)} /></label>
          {password && !validPassword && <small>{t('roomPasswordLength')}</small>}
          <div className="actions">
            <button type="submit" disabled={!connected || !validPassword}>{t('roomPasswordSave')}</button>
            {room.password_required && <button type="button" disabled={!connected} onClick={() =>
              send({ type: 'set_password', password: null })}>{t('roomPasswordClear')}</button>}
          </div>
        </form>}
      </>}
      <footer className="settings-actions">
        {host && <>
          <button type="button" disabled={!connected} onClick={() => send({ type: 'revoke' })}>{t('revokeInvitation')}</button>
          <button type="button" className="quiet" disabled={!connected} onClick={() => {
            if (window.confirm(t('confirmCloseRoom'))) send({ type: 'close' });
          }}>{t('closeRoom')}</button>
        </>}
        <button type="button" disabled={!connected} onClick={() => send({ type: 'leave' })}>{t('leaveRoom')}</button>
      </footer>
    </div>
  </dialog>;
}
