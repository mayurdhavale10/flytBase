import { describe, expect, it } from 'vitest';
import { freshness, type FreshnessInput } from '../src/index';

const base: FreshnessInput = {
  available: true,
  viewerConnected: true,
  sourceConnected: true,
  sourceAt: 10_000,
  receivedAt: 10_050,
  now: 10_500,
};
const state = (o: Partial<FreshnessInput>) => freshness({ ...base, ...o });

describe('freshness', () => {
  it('has one answer per situation', () => {
    expect(state({})).toBe('live');
    expect(state({ receivedAt: 11_000, now: 11_100 })).toBe('delayed');
    expect(state({ now: 15_051 })).toBe('stale');
    expect(state({ receivedAt: 11_000, now: 17_000 })).toBe('stale');
    expect(state({ viewerConnected: false })).toBe('disconnected');
    expect(state({ sourceConnected: false, now: 99_000 })).toBe('disconnected');
    expect(state({ available: false, viewerConnected: false })).toBe('unavailable');
    expect(state({ sourceAt: null, receivedAt: null })).toBe('unavailable');
  });
});
