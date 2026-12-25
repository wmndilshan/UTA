/**
 * Deterministic seeded RNG (mulberry32).
 *
 * Every generator in the agent draws from this so that runs are reproducible
 * given a seed. No Math.random() is allowed anywhere in the engine.
 */

export interface Rng {
  readonly seed: number;
  /** Uniform float in [0, 1). */
  next(): number;
  /** Uniform integer in [min, max] inclusive. */
  int(min: number, max: number): number;
  /** Uniform float in [min, max). */
  float(min: number, max: number): number;
  bool(): boolean;
  pick<T>(items: readonly T[]): T;
  /** Pick without replacement, bounded. */
  sample<T>(items: readonly T[], count: number): T[];
}

function mulberry32(a: number): () => number {
  let t = a >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let x = t;
    x = Math.imul(x ^ (x >>> 15), x | 1);
    x ^= x + Math.imul(x ^ (x >>> 7), x | 61);
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export function createRng(seed: number): Rng {
  const rand = mulberry32(seed);
  const api: Rng = {
    seed,
    next: () => rand(),
    int(min, max) {
      if (max < min) throw new Error(`rng.int: max (${max}) < min (${min})`);
      return min + Math.floor(rand() * (max - min + 1));
    },
    float(min, max) {
      return min + rand() * (max - min);
    },
    bool() {
      return rand() < 0.5;
    },
    pick: <T,>(items: readonly T[]): T => {
      if (items.length === 0) throw new Error('rng.pick: empty items');
      return items[Math.floor(rand() * items.length)] as T;
    },
    sample: <T,>(items: readonly T[], count: number): T[] => {
      const copy = [...items];
      const n = Math.min(count, copy.length);
      const out: T[] = [];
      for (let i = 0; i < n; i++) {
        const idx = Math.floor(rand() * copy.length);
        out.push(copy.splice(idx, 1)[0] as T);
      }
      return out;
    }
  };
  return api;
}

/** FNV-1a 32-bit string hash. */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Deterministically derive a sub-seed from a base seed and string parts. */
export function deriveSeed(base: number, ...parts: Array<string | number>): number {
  return hashString(`${base}::${parts.join('::')}`) >>> 0;
}
