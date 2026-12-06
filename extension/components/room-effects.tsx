import type { CSSProperties } from 'react';
import type { Event, ReactionEmoji } from '../protocol/generated';
import { reactionText } from '../reactions';
import { translate as t } from '../i18n';

export type BreakNotice = Extract<Event, { type: 'break_notice' }>;
export interface FloatingEmoji {
  id: string;
  emoji: ReactionEmoji;
  style: CSSProperties;
}

export const emojiLifetime = 1700;

export function floatingEmoji(emoji: ReactionEmoji): FloatingEmoji {
  return {
    id: crypto.randomUUID(),
    emoji,
    style: {
      '--emoji-x': `${6 + Math.random() * 88}%`,
      '--emoji-y': `${10 + Math.random() * 80}%`,
      '--emoji-duration': `${emojiLifetime}ms`,
    } as CSSProperties,
  };
}

function announcement({ kind, plan }: BreakNotice) {
  switch (kind) {
    case 'scheduled': return plan.delay_minutes === null ? t('breakManualToast', { name: plan.planner_name })
      : t('breakScheduledToast', { name: plan.planner_name, minutes: plan.delay_minutes });
    case 'started': return t('breakStartedToast');
    case 'ended': return t('breakEndedToast');
    case 'cancelled': return t('breakCancelledToast');
  }
}

export function RoomEffects({ notice, emojis }: { notice?: BreakNotice; emojis: FloatingEmoji[] }) {
  return <div className="effects">
    {notice && <div className="room-toast" role="status">
      <strong>Wogether</strong>
      <span>{announcement(notice)}</span>
    </div>}
    {emojis.map(({ id, emoji, style }) => <span className="floating-emoji" key={id}
      style={style} aria-hidden="true">{reactionText(emoji)}</span>)}
  </div>;
}
