import { useEffect, useRef, useState } from 'react';
import type { ReactionEmoji } from '../protocol/generated';
import { translate as t } from '../i18n';
import { defaultReactions, emojiCatalog, favoriteReactions, reactionCommand, reactionLabel } from '../reactions';
import { reactionUsage, recordReaction } from '../storage';
import { RoomIcon } from './room-icon';

function EmojiButton({ emoji, connected, react }: { emoji: string; connected: boolean; react: (emoji: string) => void }) {
  const key = reactionLabel(emoji);
  const name = key && t(key);
  return <button type="button" title={name} aria-label={name} disabled={!connected} onClick={() => react(emoji)}>{emoji}</button>;
}

export function RoomReactions({ connected, send }: { connected: boolean; send: (emoji: ReactionEmoji) => void }) {
  const [favorites, setFavorites] = useState(defaultReactions);
  const [open, setOpen] = useState(false);
  const usage = useRef<Record<string, number>>({});
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    let current = true;
    void reactionUsage().then(value => {
      if (!current) return;
      usage.current = value;
      setFavorites(favoriteReactions(value));
    });
    return () => { current = false; };
  }, []);

  // Favorites only reorder when the box closes, so repeated taps keep landing on the same emoji.
  function react(emoji: string) {
    send(reactionCommand(emoji));
    void recordReaction(emoji).then(value => { usage.current = value; }, () => undefined);
  }

  function show(value: boolean) {
    setOpen(value);
    if (!value) setFavorites(favoriteReactions(usage.current));
  }

  return <div className="reaction-area" onKeyDown={event => {
    if (event.key !== 'Escape' || !open) return;
    event.preventDefault();
    event.stopPropagation();
    show(false);
    toggle.current?.focus({ preventScroll: true });
  }}>
    <div className="reactions" role="group" aria-label={t('emojiRain')}>
      {favorites.map(emoji => <EmojiButton key={emoji} emoji={emoji} connected={connected} react={react} />)}
      <button className="more-emoji" type="button" ref={toggle} title={t('moreEmojis')} aria-label={t('moreEmojis')}
        aria-expanded={open} aria-controls={open ? 'room-emoji-box' : undefined} onClick={() => show(!open)}>
        <RoomIcon name="emoji" />
      </button>
    </div>
    {open && <div className="emoji-box" id="room-emoji-box" role="group" aria-label={t('moreEmojis')}>
      {emojiCatalog.map(emoji => <EmojiButton key={emoji} emoji={emoji} connected={connected} react={react} />)}
    </div>}
  </div>;
}
