import { useEffect, useState, type FormEvent } from 'react';
import type { BreakEnd, BreakPlan } from '../protocol/generated';
import type { Control } from '../entrypoints/background';
import { translate as t } from '../i18n';

const delays = [0, 1, 5, 10, 20];
const durations = [5, 10, 15, 20];

function countdown(at: number, now: number) {
  const remaining = Math.max(0, Math.ceil((at - now) / 1000));
  return `${Math.floor(remaining / 60)}:${String(remaining % 60).padStart(2, '0')}`;
}

export function BreakControls({ plan, connected, host, participant, clockOffset, send }: {
  plan: BreakPlan | null;
  connected: boolean;
  host: boolean;
  participant?: string;
  clockOffset: number;
  send: (command: Control) => void;
}) {
  const [formOpen, setFormOpen] = useState(false);
  const [delay, setDelay] = useState('0');
  const [duration, setDuration] = useState('5');
  const [note, setNote] = useState('');
  const [now, setNow] = useState(Date.now);
  const deadline = plan?.active ? plan.ends_at_ms : plan?.starts_at_ms;

  useEffect(() => {
    if (deadline == null) return;
    setNow(Date.now());
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(clock);
  }, [deadline]);

  useEffect(() => {
    if (plan) {
      setFormOpen(false);
      setNote('');
    }
  }, [plan?.id]);

  function schedule(event: FormEvent) {
    event.preventDefault();
    const end: BreakEnd = duration === 'manual' || duration === 'until_host_resumes'
      ? { type: duration } : { type: 'timed', minutes: Number(duration) };
    send({ type: 'schedule_break', delay_minutes: delay === 'manual' ? null : Number(delay), end, note: note.trim() || null });
  }

  if (plan) {
    const planner = plan.planner_id === participant;
    const clockText = deadline == null ? (plan.active ? undefined : t('waitingToStartBreak'))
      : t(plan.active ? 'endsIn' : 'startsIn', { time: countdown(deadline, now + clockOffset) });
    const durationText = plan.end.type === 'timed' ? t('minutesLong', { minutes: plan.end.minutes })
      : t(plan.end.type === 'manual' ? 'endManually' : 'untilHostResumes');
    return <section className="break-card" aria-label={t(plan.active ? 'breakInProgress' : 'breakPlanned')}>
      <div className="break-heading">
        <strong>{t(plan.active ? 'breakInProgress' : 'breakPlanned')}</strong>
        {clockText && <span className="break-clock">{clockText}</span>}
      </div>
      <p className="break-meta">{t('breakBy', { name: plan.planner_name })} · {durationText}</p>
      {plan.note && <p className="break-note">{plan.note}</p>}
      {(host || planner) && <div className="break-actions">
        {!plan.active && plan.starts_at_ms === null && <button disabled={!connected} onClick={() =>
          send({ type: 'start_break', break_id: plan.id })}>{t('startBreak')}</button>}
        {plan.active && (host || plan.end.type === 'manual') && <button disabled={!connected} onClick={() =>
          send({ type: 'end_break', break_id: plan.id })}>{t(plan.end.type === 'until_host_resumes' ? 'resumeTogether' : 'endBreak')}</button>}
        {host && <button className="quiet" disabled={!connected} onClick={() =>
          send({ type: 'cancel_break', break_id: plan.id })}>{t('cancelBreak')}</button>}
      </div>}
    </section>;
  }

  return <section className="break-control">
    <button className="break-toggle" disabled={!connected} aria-expanded={formOpen} onClick={() => setFormOpen(!formOpen)}>
      <span className="pause-mark" aria-hidden="true" /> {t('takeBreak')}
    </button>
    {formOpen && <form className="break-form" onSubmit={schedule}>
      <fieldset className="break-start" disabled={!connected}>
        <legend>{t('startTime')}</legend>
        <div className="break-delays">
          {delays.map(minutes => <button key={minutes} type="button" aria-pressed={delay === String(minutes)}
            onClick={() => setDelay(String(minutes))}>
            {minutes === 0 ? t('rightNow') : t('inMinutes', { minutes })}
          </button>)}
          <button type="button" aria-pressed={delay === 'manual'} onClick={() => setDelay('manual')}>{t('startManually')}</button>
        </div>
      </fieldset>
      <label>{t('breakDuration')}<select value={duration} onChange={event => setDuration(event.target.value)}>
        {durations.map(minutes => <option key={minutes} value={minutes}>{t('minutesLong', { minutes })}</option>)}
        <option value="manual">{t('endManually')}</option>
        <option value="until_host_resumes">{t('untilHostResumes')}</option>
      </select></label>
      <label>{t('breakNote')}<input name="break-note" value={note} maxLength={240} onChange={event => setNote(event.target.value)} /></label>
      <button className="primary" disabled={!connected}>{t(delay === '0' ? 'startBreak' : 'scheduleBreak')}</button>
    </form>}
  </section>;
}
