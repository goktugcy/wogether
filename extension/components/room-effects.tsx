import type { CSSProperties } from 'react';
import type { Event, ReactionEmoji } from '../protocol/generated';
import { reactions } from '../network';
import { translate as t } from '../i18n';

export type BreakNotice = Extract<Event, { type: 'break_notice' }>;
export interface RainBurst {
  id: string;
  emoji: ReactionEmoji;
  particles: CSSProperties[];
}

export function emojiRain(emoji: ReactionEmoji): RainBurst {
  const particles = Array.from({ length: 16 }, (_, index) => ({
    '--left': `${((index + Math.random()) / 16) * 100}%`,
    '--drift': `${Math.round((Math.random() - 0.5) * 120)}px`,
    '--spin': `${Math.round((Math.random() - 0.5) * 115)}deg`,
    '--delay': `${Math.round(Math.random() * 620)}ms`,
    '--fall': `${1700 + Math.round(Math.random() * 680)}ms`,
    '--size': `${28 + Math.round(Math.random() * 20)}px`,
  } as CSSProperties));
  return { id: crypto.randomUUID(), emoji, particles };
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

export function RoomEffects({ notice, bursts }: { notice?: BreakNotice; bursts: RainBurst[] }) {
  return <div className="effects">
    {notice && <div className="room-toast" role="status">
      <strong>Wogether</strong>
      <span>{announcement(notice)}</span>
    </div>}
    {bursts.map(burst => <div className="rain" key={burst.id} aria-hidden="true">
      {burst.particles.map((style, index) => <span className="particle" style={style} key={index}>{reactions[burst.emoji]}</span>)}
    </div>)}
  </div>;
}
