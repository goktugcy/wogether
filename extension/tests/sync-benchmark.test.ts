import { execFileSync } from 'node:child_process';
import { performance as hostClock } from 'node:perf_hooks';
import { runInThisContext } from 'node:vm';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import type { MediaAdapter, Sample } from '../adapters/media';
import type { Control } from '../entrypoints/background';
import * as network from '../network';
import type { RoomState } from '../protocol/generated';
import { BufferHealthModel, ClockEstimator, monotonicTime } from '../sync-engine';
import { Synchronizer } from '../synchronizer';

const media = { platform: 'youtube', id: 'jNQXAC9IVRw' } as const;
const capabilities = {
  precise_position_read: true, precise_seek: true, playback_rate_control: true, buffer_metrics: true,
  frame_metrics: false, scheduled_playback: true, playback_state_observation: true,
  advertisement_detection: true, remote_control_only: false,
};
const baseline = 'e3260e598ffe25c7b4bca2424be868f0222ee76f';

function legacySynchronizer(reference: string): typeof Synchronizer {
  const source = execFileSync('git', ['show', `${reference}:extension/synchronizer.ts`], { encoding: 'utf8' });
  const compiled = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } });
  const exports: { Synchronizer?: typeof Synchronizer } = {};
  const load = runInThisContext(`(function (require, exports) { ${compiled.outputText}\n })`) as
    (require: (name: string) => typeof network, exports: object) => void;
  load(name => {
    if (name !== './network') throw new Error(`Unexpected baseline import ${name}`);
    return network;
  }, exports);
  return exports.Synchronizer!;
}

class OrderedLink {
  private tail = 0;
  private seed: number;

  constructor(seed: number) { this.seed = seed; }

  send(now: number, delay: number, jitter: number, bytes: number) {
    this.seed = (Math.imul(this.seed, 1664525) + 1013904223) >>> 0;
    const variation = (this.seed / 0x100000000 - 0.5) * 2 * jitter;
    const bandwidth = now >= 12_000 && now < 14_000 ? 5 : 200;
    const arrival = Math.max(this.tail, now + Math.max(0, delay + variation)) + bytes / bandwidth;
    this.tail = arrival;
    return arrival;
  }
}

class SimulatedPlayer implements MediaAdapter {
  private position = 0;
  private speed = 1;
  private playing = false;
  private stalled = false;
  private command?: ReturnType<typeof setTimeout>;
  seeks = 0;
  rates = 0;
  firstProgress?: number;

  constructor(private readonly start: number, private readonly commandLatency: number) {}
  tick(elapsed: number, time: number) {
    this.stalled = time >= 9000 && time < 10_400;
    if (!this.playing || this.stalled) return;
    this.position += elapsed * this.speed / 1000;
    if (time >= 5500 && time < 7000) this.position -= elapsed * 0.28 / 1000;
    this.firstProgress ??= time - this.start;
  }
  refresh() { /* The benchmark drives the player clock. */ }
  sample(): Sample {
    return { media, capabilities, position: this.position, rate: this.speed, paused: !this.playing,
      readiness: this.stalled ? 'buffering' : 'ready', duration: 3600, canAdjustRate: true,
      bufferAhead: this.stalled ? 0 : 6 };
  }
  pause() { this.playing = false; clearTimeout(this.command); }
  async play() {
    clearTimeout(this.command);
    this.command = setTimeout(() => { this.playing = true; }, this.commandLatency);
  }
  seek(position: number) { this.seeks++; this.position = position; }
  rate(value: number) { this.rates++; this.speed = value; }
  destroy() { this.pause(); }
}

function percentile(values: number[], fraction: number) {
  const ordered = values.toSorted((a, b) => a - b);
  return Math.round(ordered[Math.ceil(ordered.length * fraction) - 1] ?? 0);
}

function measure(Engine: typeof Synchronizer, old: boolean, rtt: number, jitter: number, outage: number) {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  try {
    const epoch = Date.now();
    const origin = monotonicTime();
    const start = 2325;
    const client = new SimulatedPlayer(start, rtt > 100 ? 90 : 28);
    const receive = new OrderedLink(29);
    const send = new OrderedLink(67);
    const estimator = new ClockEstimator();
    const legacyClock: { offset: number; latency: number }[] = [];
    const drift: number[] = [];
    const initialDrift: number[] = [];
    const sustainedWindow: number[] = [];
    let sustained = 0;
    let receipts = 0;
    let bytes = 0;
    const sync = new Engine(client, (command: Control) => {
      const payload = JSON.stringify({ v: 1, id: '0'.repeat(36), command });
      receipts++;
      bytes += Buffer.byteLength(payload);
    }, () => {}, () => {});
    const room: RoomState = {
      id: 'room', host_id: 'participant', media, serial: 1, created_at_ms: epoch,
      settings: { strict: false, host_only: false, capacity: 8, lifetime_minutes: 720 },
      participants: [{ id: 'participant', name: 'Host', readiness: 'ready', typing: false }],
      sync_mode: 'continuous', sync_engine: 2,
      playback: { intent: 'play', phase: 'scheduled', position_ms: 0, at_ms: epoch + start, revision: 1, operation: 'play' },
    };
    const intervalEnd = 17_000 + outage;
    const duration = intervalEnd + 8000;
    let bufferRecovery: number | undefined;
    let networkRecovery: number | undefined;
    let firstAlignment: number | undefined;
    sync.connection(true);
    for (let time = 0; time <= duration; time += 20) {
      const offline = time >= 17_000 && time < intervalEnd;
      if (time === 17_000 && outage) {
        estimator.reset();
        legacyClock.length = 0;
        sync.connection(false);
      }
      if (!offline && (time % 2000 === 0 || time === intervalEnd)) {
        if (time === 12_000) receive.send(time, rtt * 0.65, jitter, 2500);
        const sent = time;
        const server = send.send(sent, rtt * 0.35, jitter, 100);
        const arrival = receive.send(server, rtt * 0.65, jitter, 90);
        setTimeout(() => {
          if (old) {
            const latency = arrival - sent;
            legacyClock.push({ latency, offset: Math.round(server) - (sent + latency / 2) });
            if (legacyClock.length > 8) legacyClock.shift();
            sync.clock(legacyClock.reduce((best, sample) => sample.latency < best.latency ? sample : best).offset);
          } else {
            const estimate = estimator.observe(origin + sent, origin + arrival, Math.round(epoch + server));
            if (estimate) sync.clock(estimate);
          }
        }, arrival - time);
        if (time === 2000 || time === intervalEnd && outage) {
          const stateArrival = receive.send(time, rtt * 0.65, jitter, 840);
          setTimeout(() => {
            sync.connection(true);
            sync.welcome({ ...room, playback: { ...room.playback, phase: time > start ? 'playing' : 'scheduled' } }, 'participant');
          }, stateArrival - time);
        } else if (time >= 12_000 && time % 12_000 === 0) {
          const snapshot = receive.send(time, rtt * 0.65, jitter, 840);
          setTimeout(() => sync.state({ ...room, playback: { ...room.playback, phase: 'playing' } }), snapshot - time);
        }
      }
      client.tick(20, time);
      if (time > start && !offline && !(time >= 9000 && time < 10_400)) {
        const error = Math.abs((time - start) - client.sample().position * 1000);
        drift.push(error);
        if (time < 5500) initialDrift.push(error);
        sustainedWindow.push(error);
        if (sustainedWindow.length > 50) sustainedWindow.shift();
        if (sustainedWindow.length === 50) sustained = Math.max(sustained, Math.min(...sustainedWindow));
        if (error <= 150 && !client.sample().paused) {
          firstAlignment ??= time - start;
          if (time >= 10_400) bufferRecovery ??= time - 10_400;
          if (time >= intervalEnd) networkRecovery ??= time - intervalEnd;
        }
      } else sustainedWindow.length = 0;
      vi.advanceTimersByTime(20);
    }
    sync.clear();
    client.destroy();
    return { drift, initialDrift, sustained, seeks: client.seeks, rates: client.rates, payloadBytes: bytes, commands: receipts,
      start: client.firstProgress, firstAlignment, bufferRecovery, networkRecovery, duration };
  } finally { vi.useRealTimers(); }
}

function predictionReplay() {
  const trials = [];
  for (const available of [true, false]) {
    for (const scenario of ['steady', 'burst', 'drain', 'brief_gap']) {
      const model = new BufferHealthModel();
      let firstRisk: number | undefined;
      const stalls = scenario === 'drain';
      for (let step = 0; step <= 20; step++) {
        const position = step * 0.4;
        const ahead = scenario === 'drain' ? Math.max(0, 8 - position)
          : scenario === 'burst' ? (step % 4 === 0 ? 4 : 8 - step % 4 * 0.4)
            : scenario === 'brief_gap' && step === 8 ? 0 : 6;
        const health = model.observe({ position, duration: 100, paused: false, readiness: 'ready', rate: 1, canAdjustRate: true,
          bufferAhead: available ? ahead : undefined }, position * 1000, true);
        if (health.state === 'at_risk' || health.state === 'critical') firstRisk ??= position * 1000;
      }
      trials.push({ available, scenario, stalls, risk: firstRisk !== undefined,
        leadMs: stalls && firstRisk !== undefined ? Math.round(8000 - firstRisk) : null });
    }
  }
  return trials;
}

it.skipIf(process.env.SYNC_BENCH !== '1')('measures the recorded baseline and current synchronization against identical timelines', () => {
  const reference = process.env.SYNC_BASE_REF ?? baseline;
  const Legacy = legacySynchronizer(reference);
  const matrix = [10, 50, 100, 200, 350, 500].flatMap((rtt, row) =>
    [0, 20, 50, 100].map((jitter, column) => ({ rtt, jitter, outage: [1000, 3000, 10_000, 30_000][(row + column) % 4]! })));
  for (const [name, Engine] of [['legacy', Legacy], ['engine2', Synchronizer]] as const) {
    const cpu = process.cpuUsage();
    const started = hostClock.now();
    const runs = matrix.map(({ rtt, jitter, outage }) => measure(Engine, name === 'legacy', rtt, jitter, outage));
    const elapsed = hostClock.now() - started;
    const usage = process.cpuUsage(cpu);
    const drift = runs.flatMap(run => run.drift);
    const sum = (metric: 'seeks' | 'rates' | 'payloadBytes' | 'commands') => runs.reduce((total, run) => total + run[metric], 0);
    const p95 = (metric: 'start' | 'firstAlignment' | 'bufferRecovery' | 'networkRecovery') =>
      percentile(runs.flatMap(run => run[metric] === undefined ? [] : [run[metric]]), 0.95);
    const favorable = runs.filter((_run, index) => matrix[index]!.rtt <= 50 && matrix[index]!.jitter <= 20).flatMap(run => run.initialDrift);
    process.stdout.write(JSON.stringify({
      engine: name, reference, scenarios: runs.length, driftMs: [0.5, 0.95, 0.99].map(p => percentile(drift, p)),
      favorableDriftMs: [0.5, 0.95, 0.99].map(p => percentile(favorable, p)), maximumDriftMs: Math.round(Math.max(...drift)),
      sustainedDriftMs: Math.round(Math.max(...runs.map(run => run.sustained))),
      startP95Ms: p95('start'), firstAlignmentP95Ms: p95('firstAlignment'), bufferRecoveryP95Ms: p95('bufferRecovery'),
      networkRecoveryP95Ms: p95('networkRecovery'), recovered: runs.filter(run => run.networkRecovery !== undefined).length,
      aligned: runs.filter(run => run.firstAlignment !== undefined).length,
      seeks: sum('seeks'), rateWrites: sum('rates'), payloadBytes: sum('payloadBytes'), commands: sum('commands'),
      simulationWallMs: Math.round(elapsed), simulationCpuMs: Math.round((usage.user + usage.system) / 1000),
    }) + '\n');
    expect(runs.some(run => run.firstAlignment !== undefined)).toBe(true);
  }
  process.stdout.write(JSON.stringify({ prediction: predictionReplay() }) + '\n');
});
