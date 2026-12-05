import { useEffect, useState } from 'react';
import { translate as t } from '../i18n';
import { RoomIcon } from './room-icon';

const channels = [
  { icon: 'x', label: 'X' },
  { icon: 'whatsapp', label: 'WhatsApp' },
  { icon: 'facebook', label: 'Facebook' },
  { icon: 'mail', label: undefined },
] as const;

function shareLinks(link: string) {
  const title = t('roomInviteSubject');
  const message = `${title}\n\n${link}`;
  const encoded = encodeURIComponent(link);
  return {
    x: `https://twitter.com/intent/tweet?text=${encodeURIComponent(title)}&url=${encoded}`,
    whatsapp: `https://wa.me/?text=${encodeURIComponent(message)}`,
    facebook: `https://www.facebook.com/sharer/sharer.php?u=${encoded}`,
    mail: `mailto:?subject=${encodeURIComponent(title)}&body=${encodeURIComponent(message)}`,
  };
}

export function InviteShare({ invite, connected, resolveLink, request }: {
  invite?: { token: string; expires: number };
  connected: boolean;
  resolveLink: (token: string) => Promise<string | undefined>;
  request: () => void;
}) {
  const [resolved, setResolved] = useState<{ token: string; url: string }>();
  const [copyState, setCopyState] = useState<{ url: string; message: 'inviteCopied' | 'inviteCopyFallback' }>();
  useEffect(() => {
    if (!invite) return;
    let active = true;
    const remaining = invite.expires - Date.now();
    if (remaining <= 0) return;
    const timer = setTimeout(() => {
      active = false;
      setResolved(undefined);
    }, remaining);
    void resolveLink(invite.token).then(url => {
      if (active && url) setResolved({ token: invite.token, url });
    });
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [invite, resolveLink]);
  useEffect(() => {
    if (copyState?.message !== 'inviteCopied') return;
    const timer = setTimeout(() => setCopyState(undefined), 1500);
    return () => clearTimeout(timer);
  }, [copyState]);

  const link = invite && resolved?.token === invite.token && invite.expires > Date.now() ? resolved.url : '';
  const links = link && connected ? shareLinks(link) : undefined;
  const copied = !!link && copyState?.url === link && copyState.message === 'inviteCopied';
  const copyFailed = !!link && copyState?.url === link && copyState.message === 'inviteCopyFallback';
  return <div className="invite">
    <div className="invite-link">
      <input aria-label={t('invitationLink')} placeholder={t('invitationLink')} readOnly value={link}
        onFocus={event => event.currentTarget.select()} />
      {link ? <button className="copy-action" type="button" aria-label={t('copy')} title={t('copy')} data-copied={copied} onClick={() => {
        void navigator.clipboard.writeText(link).then(
          () => setCopyState({ url: link, message: 'inviteCopied' }),
          () => setCopyState({ url: link, message: 'inviteCopyFallback' }),
        );
      }}>
        <RoomIcon name={copied ? 'check' : 'copy'} />
      </button> : <button type="button" disabled={!connected} onClick={request}>{t('getInviteLink')}</button>}
    </div>
    <span className="assistive-status" role="status">{copied ? t('inviteCopied') : ''}</span>
    {copyFailed && <p className="invite-feedback" role="status">{t('inviteCopyFallback')}</p>}
    <div className="share-actions">
      {channels.map(({ icon, label }) => {
        const content = <><RoomIcon name={icon} />{label ?? t('shareEmail')}</>;
        return links
          ? <a key={icon} className="share-action" href={links[icon]}
            target={icon === 'mail' ? undefined : '_blank'} rel="noopener noreferrer">{content}</a>
          : <button key={icon} className="share-action" type="button" disabled>{content}</button>;
      })}
    </div>
  </div>;
}
