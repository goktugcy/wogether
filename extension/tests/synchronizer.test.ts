import { describe, expect, it } from 'vitest';
import type { Playback } from '../protocol/generated';
import { normalizeBackend, invitation, mediaFromUrl, reconnectDelay, serverEvent } from '../network';
import { OperationGate, positionAt } from '../synchronizer';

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
    expect(gate.consume('play', 1500, 10)).toBe(false);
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

  it('rejects malformed frames and bounds reconnect delays', () => {
    expect(serverEvent('{"v":1,"event":{"type":"closed","reason":"Room closed."}}')).toEqual({ type: 'closed', reason: 'Room closed.' });
    expect(serverEvent('{"v":1,"event":{"type":"welcome","state":{}}}')).toBeUndefined();
    expect(serverEvent('{"v":99,"event":{"type":"closed","reason":"x"}}')).toBeUndefined();
    expect(reconnectDelay(20, 0.99)).toBeLessThan(10_000);
  });
});
