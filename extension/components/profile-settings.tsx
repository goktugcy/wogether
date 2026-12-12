import { useEffect, useState, type FormEvent } from 'react';
import { translate as t, type MessageKey } from '../i18n';
import type { Avatar } from '../protocol/generated';
import { avatarLabels, avatarUrl, isAvatar, validProfileName, type Profile } from '../profile';
import { preferences, saveProfile } from '../storage';

export function ParticipantAvatar({ name, avatar }: { name: string; avatar?: Avatar | null }) {
  const src = avatarUrl(avatar);
  return <span className="avatar" aria-hidden="true">
    {src ? <img src={src} alt="" width="28" height="28" />
      : [...name.trim()][0]?.toUpperCase()}
  </span>;
}

export function ProfileSettings({ roomProfiles }: { roomProfiles: boolean }) {
  const [saved, setSaved] = useState<Profile>();
  const [name, setName] = useState('');
  const [avatar, setAvatar] = useState<Avatar | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<MessageKey>();
  const changed = !!saved && (saved.name !== name.trim() || saved.avatar !== avatar);

  useEffect(() => {
    let active = true;
    void preferences().then(({ name, avatar }) => {
      if (!active) return;
      setSaved({ name, avatar });
      setName(name);
      setAvatar(avatar);
    }).catch(() => { if (active) setNotice('errorUnavailable'); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!saved || !changed || saving || !validProfileName(name)) return;
    setSaving(true);
    const profile = { name: name.trim(), avatar };
    try {
      await saveProfile({
        ...profile.name !== saved.name && { name: profile.name },
        ...profile.avatar !== saved.avatar && { avatar: profile.avatar },
      });
      const current = await preferences();
      setSaved({ name: current.name, avatar: current.avatar });
      setName(current.name);
      setAvatar(current.avatar);
      setNotice('profileSaved');
    } catch {
      setNotice('errorUnavailable');
    } finally {
      setSaving(false);
    }
  }

  return <form className="profile-form" onSubmit={event => void submit(event)}>
    <fieldset className="settings-group" disabled={!saved || saving}>
      <label className="profile-name">{t('displayName')}<input id="room-profile-name" value={name} required maxLength={64}
        aria-invalid={!!name && !validProfileName(name)} onChange={event => {
          setName(event.currentTarget.value);
          setNotice(undefined);
        }} /></label>
      {!!name && !validProfileName(name) && <small>{t('invalidProfileName')}</small>}
      <fieldset className="avatar-picker">
        <legend>{t('profileAvatar')}</legend>
        <div className="avatar-options">
          {[null, ...Object.keys(avatarLabels).filter(isAvatar)].map(option => {
            const label = t(option ? avatarLabels[option] : 'avatarInitial');
            return <label className="avatar-option" key={option ?? 'initial'} title={label}>
              <input type="radio" name="room-profile-avatar" aria-label={label} checked={avatar === option} onChange={() => {
                setAvatar(option);
                setNotice(undefined);
              }} />
              <ParticipantAvatar name={name} avatar={option} />
            </label>;
          })}
        </div>
      </fieldset>
      <button type="submit" disabled={!changed || !validProfileName(name)}>{t('saveProfile')}</button>
    </fieldset>
    {!roomProfiles && <small className="profile-feedback">{t('profileServerUpgrade')}</small>}
    <p className="profile-feedback" role="status">{notice && t(notice)}</p>
  </form>;
}
