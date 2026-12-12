import { describe, expect, it } from 'vitest';
import type { Sample } from '../adapters/media';
import type { Playback } from '../protocol/generated';
import { BufferHealthModel, ClockEstimator, DriftController, recoveryState } from '../sync-engine';

const sample: Sample = {
  position: 0, duration: 100, paused: false, readiness: 'ready', rate: 1, canAdjustRate: true,
};

describe('buffer health', () => {
  it('requires a sustained, confident loss of contiguous playable media', () => {
    const model = new BufferHealthModel();
    expect(model.observe({ ...sample, bufferAhead: 4 }, 0, true).state).toBe('unknown');
    expect(model.observe({ ...sample, bufferAhead: 3.6, position: 0.4 }, 400, true).state).toBe('degraded');
    let ahead = 0;
    let health;
    for (let tick = 2; tick <= 5; tick++) {
      ahead = 4 - tick * 0.4;
      health = model.observe({ ...sample, bufferAhead: ahead, position: tick * 0.4 }, tick * 400, true);
    }
    expect(health).toMatchObject({ state: 'at_risk', confidence: 100 });
    expect(health?.exhaustion).toBeCloseTo(ahead, 6);
    expect(model.observe({ ...sample, bufferAhead: 3, paused: true, position: 2 }, 2250, true, true).state).toBe('unknown');
  });

  it('clears predictions on seeks, ads, hidden tabs, and missing observations', () => {
    for (const [gated, visible] of [
      [{ seeking: true }, true],
      [{ readiness: 'advertisement' }, true],
      [{ bufferAhead: undefined }, true],
      [{}, false],
    ] as [Partial<Sample>, boolean][]) {
      const model = new BufferHealthModel();
      for (let tick = 0; tick < 6; tick++) {
        model.observe({ ...sample, bufferAhead: 4 - tick * 0.4, position: tick * 0.4 }, tick * 400, true);
      }
      expect(model.observe({ ...sample, bufferAhead: 1, position: 2.4, ...gated }, 2400, visible).state).toBe('unknown');
    }
  });

  it('isolates transient outliers, measures recovery, and avoids treating absent metrics as a stall', () => {
    const model = new BufferHealthModel();
    for (let tick = 0; tick < 8; tick++) {
      const health = model.observe({ ...sample, position: tick * 0.4, bufferAhead: tick === 3 ? 0.2 : 6 }, tick * 400, true);
      expect(['unknown', 'healthy', 'degraded']).toContain(health.state);
    }
    expect(model.observe({ ...sample, readiness: 'buffering' }, 3300, true).state).toBe('buffering');
    expect(model.observe({ ...sample, paused: true, bufferAhead: 0.5 }, 3500, true).state).toBe('recovering');
    expect(model.observe({ ...sample, paused: true }, 3900, true).state).toBe('unknown');
  });

  it('treats the remaining fully buffered media as healthy at the natural end', () => {
    const model = new BufferHealthModel();
    for (let tick = 0; tick < 8; tick++) {
      const remaining = 4 - tick * 0.4;
      const health = model.observe({ ...sample, position: 100 - remaining, bufferAhead: remaining }, tick * 400, true);
      expect(health.state).toBe('healthy');
    }
  });
});

it('uses low-delay monotonic samples, expresses uncertainty, and expires old observations', () => {
  const clock = new ClockEstimator();
  expect(clock.observe(0, 5000, 1)).toBeUndefined();
  expect(clock.observe(100, 120, 210)).toMatchObject({ offset: 100, latency: 20, uncertainty: 10 });
  expect(clock.observe(400, 600, 650)).toMatchObject({ offset: 100, latency: 20, jitter: 45 });
  expect(clock.observe(22_000, 22_100, 23_050)).toMatchObject({ offset: 1000, latency: 100, uncertainty: 50 });
  clock.reset();
  expect(clock.observe(25_000, 25_010, 25_805)).toMatchObject({ offset: 800, jitter: 0, skew: 0 });
});

it('uses drift trends and cooldowns and protects a low buffer from acceleration', () => {
  const controller = new DriftController();
  const input = { now: 0, drift: 0.2, uncertainty: 10, aligning: false, moving: true,
    canRate: true, atRisk: false, correcting: false, visible: true };
  expect(controller.decide(input)).toBe('observe');
  expect(controller.decide({ ...input, now: 400, atRisk: true })).toBe('observe');
  expect(controller.decide({ ...input, now: 800 })).toBe('rate');
  expect(controller.decide({ ...input, now: 1200, correcting: true })).toBe('observe');
  expect(controller.decide({ ...input, now: 1800, drift: 0.04, correcting: true })).toBe('observe');
  expect(controller.decide({ ...input, now: 2500, drift: 4 })).toBe('seek');
  expect(controller.decide({ ...input, now: 3200, drift: 4, canRate: false })).toBe('observe');
  expect(controller.decide({ ...input, now: 8000, drift: 4, visible: false })).toBe('observe');
});

it('only reports synchronization when verified drift fits the uncertainty budget', () => {
  const playback: Playback = { intent: 'play', phase: 'playing', position_ms: 0, at_ms: 0, revision: 1, operation: null };
  const health = { state: 'unknown', confidence: 0 } as const;
  expect(recoveryState(playback, 'strict', health, true, 0.06, 20, false, false)).toBe('synchronized');
  expect(recoveryState(playback, 'strict', health, true, undefined, 20, false, false)).toBe('monitoring');
  expect(recoveryState(playback, 'continuous', health, true, 0.5, 20, false, false)).toBe('realigning');
  expect(recoveryState(playback, 'adaptive', health, false, undefined, 0, false, true)).toBe('recovering');
});
