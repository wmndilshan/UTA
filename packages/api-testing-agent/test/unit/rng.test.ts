import { describe, expect, it } from 'vitest';
import { createRng, deriveSeed, hashString } from '../../src/generation/rng.js';

describe('seeded RNG', () => {
  it('produces identical sequences for identical seeds', () => {
    const a = createRng(42);
    const b = createRng(42);
    const seqA = Array.from({ length: 50 }, () => a.next());
    const seqB = Array.from({ length: 50 }, () => b.next());
    expect(seqA).toEqual(seqB);
  });

  it('produces different sequences for different seeds', () => {
    const a = createRng(1);
    const b = createRng(2);
    const seqA = Array.from({ length: 20 }, () => a.next());
    const seqB = Array.from({ length: 20 }, () => b.next());
    expect(seqA).not.toEqual(seqB);
  });

  it('int() stays within inclusive bounds', () => {
    const rng = createRng(7);
    for (let i = 0; i < 500; i++) {
      const v = rng.int(3, 9);
      expect(v).toBeGreaterThanOrEqual(3);
      expect(v).toBeLessThanOrEqual(9);
      expect(Number.isInteger(v)).toBe(true);
    }
  });

  it('pick() is deterministic for a given seed', () => {
    const items = ['alpha', 'beta', 'gamma', 'delta'];
    const a = createRng(99);
    const b = createRng(99);
    expect(Array.from({ length: 10 }, () => a.pick(items))).toEqual(
      Array.from({ length: 10 }, () => b.pick(items))
    );
  });

  it('sample() does not repeat items', () => {
    const rng = createRng(5);
    const sample = rng.sample([1, 2, 3, 4, 5, 6], 4);
    expect(new Set(sample).size).toBe(4);
  });

  it('hashString and deriveSeed are stable', () => {
    expect(hashString('users/{id}')).toBe(hashString('users/{id}'));
    expect(deriveSeed(42, 'POST', '/users')).toBe(deriveSeed(42, 'POST', '/users'));
    expect(deriveSeed(42, 'POST', '/users')).not.toBe(deriveSeed(43, 'POST', '/users'));
  });
});
