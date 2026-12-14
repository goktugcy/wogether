import { describe, expect, it, vi } from 'vitest';
import type { MediaAdapter, Sample } from '../adapters/media';
import type { Control } from '../entrypoints/background';
import type { Media, Playback, RoomState } from '../protocol/generated';
import { normalizeBackend, invitation, mediaFromUrl, mediaUrl, reconnectDelay, serverEvent } from '../network';
import { OperationGate, positionAt, Synchronizer } from '../synchronizer';
import { CLOCK_TTL_MS, monotonicTime } from '../sync-engine';

const media: Media = { platform: 'youtube', id: 'jNQXAC9IVRw' };

class FakePlayer implements MediaAdapter {
  current: Sample = { media, readiness: 'ready', paused: true, position: 0, duration: 3600, rate: 1, canAdjustRate: true };
  seeks: number[] = [];
  refresh() { /* The fake player has no element to find. */ }
  sample() { return { ...this.current }; }
  pause() { this.current.paused = true; }
  async play() { this.current.paused = false; }
  seek(seconds: number) {
    this.seeks.push(seconds);
    this.current.position = seconds;
  }
  rate() { /* Rate changes do not affect these cases. */ }
  destroy() { /* Nothing to release. */ }
}

function room(playback: Partial<Playback>, serial = 1, readiness: 'ready' | 'seeking' = 'ready'): RoomState {
  return {
    id: 'room', host_id: 'host', media, serial, created_at_ms: 0,
    playback: { intent: 'pause', phase: 'paused', position_ms: 0, at_ms: 0, revision: 1, operation: null, ...playback },
    participants: [{ id: 'guest', name: 'Guest', readiness, typing: false }],
    settings: { strict: false, host_only: false, capacity: 8, lifetime_minutes: 120 },
  };
}

function connect(initial: RoomState, position: number, clock = true) {
  const player = new FakePlayer();
  player.current.position = position;
  const sent: { command: Control; id?: string }[] = [];
  const sync = new Synchronizer(player, (command, id) => sent.push({ command, id }), () => {}, () => {});
  sync.connection(true);
  if (clock) sync.clock(0);
  sync.welcome(initial, 'guest');
  sent.length = 0;
  return { player, sent, sync };
}

describe('playback reconciliation', () => {
  const playback: Playback = { position_ms: 12_000, at_ms: 1000, intent: 'play', phase: 'scheduled', revision: 1, operation: null };

  it('starts extrapolating only at the authoritative timestamp when playback can move', () => {
    expect(positionAt(playback, 900)).toBe(12);
    expect(positionAt(playback, 1500)).toBe(12.5);
    expect(positionAt({ ...playback, phase: 'blocked' }, 2000)).toBe(12);
  });

  it('suppresses a matching seek exactly once and preserves different local user actions', () => {
    const gate = new OperationGate();
    gate.expect('seek', 100, 10);
    expect(gate.consume('pause', 115, 0)).toBe(false);
    expect(gate.consume('seek', 130, 12)).toBe(false);
    expect(gate.consume('seek', 135, 10.08)).toBe(true);
    expect(gate.consume('seek', 138, 10.1)).toBe(false);
    gate.expect('play', 150);
    expect(gate.consume('play', 2200, 10)).toBe(false);
  });

  it('matches overlapping and late platform seeks to their own requests', () => {
    const gate = new OperationGate();
    gate.expect('seek', 0, 100);
    gate.expect('seek', 1750, 102);
    expect(gate.consume('seek', 6000, 100.9)).toBe(true);
    expect(gate.consume('seek', 6100, 102.2)).toBe(true);
    expect(gate.consume('seek', 6200, 102.2)).toBe(false);
    gate.expect('seek', 0, 50);
    expect(gate.consume('seek', 8100, 50)).toBe(false);
  });

  it('waits for the server clock before moving a joining participant to the live position', () => {
    const now = Date.now();
    const { player, sync } = connect(room({ intent: 'play', phase: 'playing', position_ms: 60_000, at_ms: now - 600_000 }), 0, false);
    expect(player.seeks).toEqual([]);
    sync.clock(0);
    sync.reconcile();
    expect(player.seeks).toHaveLength(1);
    expect(player.seeks[0]).toBeGreaterThanOrEqual(660);
    expect(player.seeks[0]).toBeLessThan(662);
    sync.clear();
  });

  it('updates signal quality as clock measurements change while playback is paused', () => {
    const report = vi.fn();
    const sync = new Synchronizer(new FakePlayer(), () => {}, () => {}, () => {}, report);
    try {
      sync.connection(true);
      sync.welcome(room({}), 'guest');
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'monitoring', quality: 'unknown' }));
      const clock = { offset: 0, latency: 40, jitter: 10, uncertainty: 20, measuredAt: monotonicTime(), skew: 0 };
      sync.clock(clock);
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'monitoring', quality: 'good' }));
      sync.clock({ ...clock, latency: 300, uncertainty: 150 });
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'monitoring', quality: 'fair' }));
      sync.clock({ ...clock, latency: 400, jitter: 180, uncertainty: 200 });
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'monitoring', quality: 'poor' }));
      sync.clock({ ...clock, measuredAt: clock.measuredAt - CLOCK_TTL_MS - 1 });
      expect(report).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'monitoring', quality: 'unknown' }));
    } finally { sync.clear(); }
  });

  it('keeps a local seek forward until the room accepts it', () => {
    const { player, sent, sync } = connect(room({ position_ms: 120_000, revision: 4 }), 120);
    player.current.position = 600;
    sync.local('seek');
    expect(sent).toEqual([{ command: { type: 'seek', revision: 4, position_ms: 600_000 }, id: expect.any(String) }]);
    sync.reconcile();
    expect(player.seeks).toEqual([]);
    sync.state(room({ phase: 'blocked', intent: 'play', position_ms: 600_000, revision: 5, operation: sent[0]!.id! }, 2, 'seeking'));
    expect(player.seeks).toEqual([]);
    expect(sent.at(-1)?.command).toEqual({ type: 'ready', readiness: 'ready', media });
    sync.clear();
  });

  it('retries a stale local seek once with the current revision before following the room', () => {
    const { player, sent, sync } = connect(room({ position_ms: 120_000, revision: 4 }), 120);
    player.current.position = 600;
    sync.local('seek');
    const first = sent[0]!.id!;
    expect(sync.rejected(first, 'stale')).toBe(true);
    sync.state(room({ position_ms: 300_000, revision: 6, operation: 'another-member' }, 2));
    const retry = sent.at(-1)!;
    expect(retry.command).toEqual({ type: 'seek', revision: 6, position_ms: 600_000 });
    expect(retry.id).not.toBe(first);
    expect(player.seeks).toEqual([]);
    expect(sync.rejected(retry.id!, 'stale')).toBe(false);
    expect(player.seeks).toEqual([300]);
    sync.clear();
  });

  it('does not broadcast a late platform seek that lands at the room position', () => {
    const { player, sent, sync } = connect(room({ phase: 'blocked', intent: 'play', position_ms: 600_000 }), 600);
    player.current.position = 600.4;
    sync.local('seek');
    expect(sent).toEqual([]);
    sync.clear();
  });

  it('reasserts a newer manual pause if the player emits a delayed remote play event', () => {
    vi.useFakeTimers();
    vi.setSystemTime(20_000);
    const { player, sent, sync } = connect(room({ phase: 'playing', intent: 'play', at_ms: Math.floor(monotonicTime()) }), 0);
    try {
      expect(player.current.paused).toBe(false);
      sync.state(room({ revision: 2 }, 2));
      expect(player.current.paused).toBe(true);
      vi.advanceTimersByTime(1100);
      player.current.paused = false;
      sync.local('play');
      expect(player.current.paused).toBe(true);
      expect(sent.some(item => item.command.type === 'play')).toBe(false);
    } finally {
      sync.clear();
      vi.useRealTimers();
    }
  });

  it('keeps the measured start delay for the playback revision', () => {
    vi.useFakeTimers();
    const player = new FakePlayer();
    const status = vi.fn();
    const sync = new Synchronizer(player, () => {}, () => {}, () => {}, status);
    try {
      sync.connection(true);
      sync.clock(0);
      sync.welcome(room({ intent: 'play', phase: 'playing', at_ms: Math.round(monotonicTime()) }), 'guest');
      expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ startDelay: undefined }));
      vi.advanceTimersByTime(160);
      player.current.position = 0.04;
      player.current.frame = { position: 0.04, count: 1, presentedAt: performance.now() - 60 };
      sync.reconcile();
      expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ startDelay: 100 }));

      player.current.frame = undefined;
      vi.advanceTimersByTime(2500);
      expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ startDelay: 100 }));
      sync.state(room({ revision: 2 }, 2));
      expect(status).toHaveBeenLastCalledWith(expect.objectContaining({ startDelay: undefined }));
    } finally {
      sync.clear();
      vi.useRealTimers();
    }
  });

  it('keeps strict rooms playing with old frame metrics until the media clock also stalls', () => {
    vi.useFakeTimers();
    const player = new FakePlayer();
    const send = vi.fn();
    const sync = new Synchronizer(player, send, () => {}, () => {});
    try {
      player.current.paused = false;
      player.current.bufferAhead = 36;
      player.current.frame = { position: 0, count: 1, presentedAt: performance.now() };
      sync.connection(true);
      sync.clock(0);
      sync.welcome({ ...room({ intent: 'play', phase: 'playing', at_ms: Math.round(monotonicTime()) }), sync_mode: 'strict' }, 'guest');

      const buffered = { type: 'ready', readiness: 'buffering', media };
      for (let i = 1; i <= 6; i++) {
        player.current.position = i * 0.4;
        vi.advanceTimersByTime(400);
      }
      expect(send).not.toHaveBeenCalledWith(buffered);
      expect(player.current.paused).toBe(false);

      vi.spyOn(player, 'seek').mockImplementation(() => {});
      vi.advanceTimersByTime(2000);
      expect(send).toHaveBeenCalledWith(buffered);
      expect(player.current.paused).toBe(true);
    } finally {
      sync.clear();
      vi.useRealTimers();
    }
  });

  it('uses the legacy command set when the server does not advertise an engine version', () => {
    const { player, sent, sync } = connect(room({}), 0);
    try {
      player.current.capabilities = {
        precise_position_read: true, precise_seek: true, playback_rate_control: true,
        buffer_metrics: true, frame_metrics: true, scheduled_playback: true,
        playback_state_observation: true, advertisement_detection: true, remote_control_only: false,
      };
      sync.reconcile();
      expect(sent.every(item => ['ready', 'sync'].includes(item.command.type))).toBe(true);
    } finally { sync.clear(); }
  });
});

describe('trust boundaries', () => {
  it('accepts HTTPS and explicitly supported loopback origins', () => {
    expect(normalizeBackend('https://example.com/')).toBe('https://example.com');
    expect(normalizeBackend('http://127.0.0.1:8000')).toBe('http://127.0.0.1:8000');
    expect(() => normalizeBackend('http://example.com/')).toThrow();
    expect(() => normalizeBackend('https://admin@example.com/')).toThrow();
  });

  it('keeps invitation secrets in the fragment and limits media URLs to canonical origins', () => {
    const token = 'a'.repeat(64);
    expect(invitation(`https://example.com/join#${token}`)).toEqual({ backend: 'https://example.com', token });
    expect(() => invitation(`https://example.com/join?token=${token}`)).toThrow();
    expect(mediaFromUrl('https://www.youtube.com.example.org/watch?v=jNQXAC9IVRw')).toBeUndefined();
    expect(mediaFromUrl('https://www.netflix.com/watch/12345678')).toEqual({ platform: 'netflix', id: '12345678' });
  });

  it('reads Disney+ play pages with or without a region and opens the canonical player address', () => {
    const id = '86e14fdb-3841-4282-ad38-07c8c4aab4b6';
    const disney: Media = { platform: 'disney', id };
    expect(mediaFromUrl(`https://www.disneyplus.com/play/${id}`)).toEqual(disney);
    expect(mediaFromUrl(`https://www.disneyplus.com/pl-pl/play/${id.toUpperCase()}/`)).toEqual(disney);
    expect(mediaFromUrl(`https://www.disneyplus.com/es-419/play/${id}?tab=episodes`)).toEqual(disney);
    expect(mediaFromUrl(`https://www.disneyplus.com/browse/entity-${id}`)).toBeUndefined();
    expect(mediaFromUrl(`https://www.disneyplus.com/play/${id.replaceAll('-', '')}`)).toBeUndefined();
    expect(mediaFromUrl(`https://disneyplus.com/play/${id}`)).toBeUndefined();
    expect(mediaUrl(disney)).toBe(`https://www.disneyplus.com/play/${id}`);
  });

  it('rejects malformed frames and bounds reconnect delays', () => {
    expect(serverEvent('{"v":1,"event":{"type":"closed","reason":"Room closed."}}')).toEqual({ type: 'closed', reason: 'Room closed.' });
    expect(serverEvent('{"v":1,"event":{"type":"welcome","state":{}}}')).toBeUndefined();
    expect(serverEvent('{"v":99,"event":{"type":"closed","reason":"x"}}')).toBeUndefined();
    expect(reconnectDelay(20, 0.99)).toBeLessThan(10_000);
  });
});
