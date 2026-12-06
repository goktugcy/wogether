import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { BreakEnd, BreakPlan } from '../protocol/generated';
import type { Control } from '../entrypoints/background';
import { translate as t } from '../i18n';
import { breakMinutes, MAX_BREAK_MINUTES } from '../network';

const delays = [0, 5, 10];
const durations = [5, 10, 15];

function countdown(at: number, now: number) {
  const remaining = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
}

function Choice({ selected, select, children }: { selected: boolean; select: () => void; children: ReactNode }) {
  return <button type="button" aria-pressed={selected} onClick={select}>{children}</button>;
}

function MinutesField({ label, value, change }: { label: string; value: string; change: (value: string) => void }) {
  const valid = breakMinutes(Number(value), 1);
  return <label className="break-minutes">{label}
    <input type="number" inputMode="numeric" min={1} max={MAX_BREAK_MINUTES} step={1} autoFocus
      value={value} aria-invalid={!valid} onChange={event => change(event.target.value)} />
    {!valid && <small>{t('breakMinutesRange', { max: MAX_BREAK_MINUTES })}</small>}
  </label>;
}

export function BreakControls({ plan, connected, host, participant, clockOffset, send }: {
  plan: BreakPlan | null;
  connected: boolean;
  host: boolean;
  participant?: string;
  clockOffset: number;
  send: (command: Control) => void;
}) {
  const [start, setStart] = useState('0');
  const [startMinutes, setStartMinutes] = useState('15');
  const [length, setLength] = useState('10');
  const [lengthMinutes, setLengthMinutes] = useState('30');
  const [note, setNote] = useState('');
  const [now, setNow] = useState(Date.now);
  const deadline = plan?.active ? plan.ends_at_ms : plan?.starts_at_ms;

  useEffect(() => {
    if (deadline == null) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [deadline]);

  useEffect(() => { if (plan) setNote(''); }, [plan?.id]);

  const delayMinutes = start === 'ready' ? null : Number(start === 'custom' ? startMinutes : start);
  const minutes = Number(length === 'custom' ? lengthMinutes : length);
  const complete = (start !== 'custom' || breakMinutes(delayMinutes, 1)) && (length === 'open' || breakMinutes(minutes, 1));

  function schedule(event: FormEvent) {
    event.preventDefault();
    if (!complete) return;
    const end: BreakEnd = length === 'open' ? { type: 'manual' } : { type: 'timed', minutes };
    send({ type: 'schedule_break', delay_minutes: delayMinutes, end, note: note.trim() || null });
  }

  if (plan) {
    const planner = plan.planner_id === participant;
    const canEnd = host || planner && plan.end.type !== 'until_host_resumes';
    const clockText = deadline == null ? (plan.active ? undefined : t('waitingToStartBreak'))
      : t(plan.active ? 'endsIn' : 'startsIn', { time: countdown(deadline, now + clockOffset) });
    const durationText = plan.end.type === 'timed' ? t('minutesLong', { minutes: plan.end.minutes })
      : t(plan.end.type === 'manual' ? 'openEnded' : 'untilHostResumes');
    return <section className="break-card" aria-label={t(plan.active ? 'breakInProgress' : 'breakPlanned')}>
      <div className="break-heading">
        <strong>{t(plan.active ? 'breakInProgress' : 'breakPlanned')}</strong>
        {clockText && <span className="break-clock">{clockText}</span>}
      </div>
      <p className="break-meta">{t('breakBy', { name: plan.planner_name })} · {durationText}</p>
      {plan.note && <p className="break-note">{plan.note}</p>}
      {plan.active
        ? canEnd && <div className="break-actions">
          <button className="primary" disabled={!connected} onClick={() =>
            send({ type: 'end_break', break_id: plan.id })}>{t('breakOver')}</button>
        </div>
        : (host || planner) && <div className="break-actions">
          <button disabled={!connected} onClick={() => send({ type: 'start_break', break_id: plan.id })}>{t('startNow')}</button>
          <button className="quiet" disabled={!connected} onClick={() =>
            send({ type: 'cancel_break', break_id: plan.id })}>{t('cancelBreak')}</button>
        </div>}
    </section>;
  }

  return <form className="break-form" onSubmit={schedule}>
    <fieldset className="break-choice" disabled={!connected}>
      <legend>{t('startTime')}</legend>
      <div className="break-options">
        {delays.map(value => <Choice key={value} selected={start === String(value)} select={() => setStart(String(value))}>
          {value === 0 ? t('rightNow') : t('inMinutes', { minutes: value })}
        </Choice>)}
        <Choice selected={start === 'ready'} select={() => setStart('ready')}>{t('whenReady')}</Choice>
        <Choice selected={start === 'custom'} select={() => setStart('custom')}>{t('custom')}</Choice>
      </div>
      {start === 'custom' && <MinutesField label={t('customDelay')} value={startMinutes} change={setStartMinutes} />}
      {start === 'ready' && <small>{t('whenReadyHint')}</small>}
    </fieldset>
    <fieldset className="break-choice" disabled={!connected}>
      <legend>{t('breakDuration')}</legend>
      <div className="break-options">
        {durations.map(value => <Choice key={value} selected={length === String(value)} select={() => setLength(String(value))}>
          {t('minutesLong', { minutes: value })}
        </Choice>)}
        <Choice selected={length === 'open'} select={() => setLength('open')}>{t('openEnded')}</Choice>
        <Choice selected={length === 'custom'} select={() => setLength('custom')}>{t('custom')}</Choice>
      </div>
      {length === 'custom' && <MinutesField label={t('customDuration')} value={lengthMinutes} change={setLengthMinutes} />}
      {length === 'open' && <small>{t('openEndedHint')}</small>}
    </fieldset>
    <label>{t('breakNote')}<input name="break-note" value={note} maxLength={240} onChange={event => setNote(event.target.value)} /></label>
    <button className="primary" disabled={!connected || !complete}>{t(delayMinutes === 0 ? 'startBreak' : 'scheduleBreak')}</button>
  </form>;
}
