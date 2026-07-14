import { describe, it, expect } from 'vitest';
import { encode, decode, BASE62_ALPHABET } from '../../src/lib/base62';

describe('base62', () => {
  it('encodes 0 to the first alphabet character', () => {
    expect(encode(0)).toBe('0');
  });

  it('encodes single-digit values to single characters', () => {
    expect(encode(1)).toBe('1');
    expect(encode(9)).toBe('9');
    expect(encode(10)).toBe('a');
    expect(encode(35)).toBe('z');
    expect(encode(36)).toBe('A');
    expect(encode(61)).toBe('Z');
  });

  it('rolls over at base boundaries', () => {
    expect(encode(62)).toBe('10');
    expect(encode(62 * 62)).toBe('100');
    expect(encode(62 ** 3)).toBe('1000');
  });

  it('round-trips numbers across the range', () => {
    const samples = [0n, 1n, 61n, 62n, 63n, 3843n, 3844n, 123456789n, 2n ** 53n, 2n ** 63n - 1n];
    for (const n of samples) {
      expect(decode(encode(n))).toBe(n);
    }
  });

  it('round-trips a dense range with no collisions', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 10_000; i++) {
      const code = encode(i);
      expect(seen.has(code)).toBe(false);
      seen.add(code);
      expect(Number(decode(code))).toBe(i);
    }
  });

  it('is strictly monotonic in code length', () => {
    expect(encode(61).length).toBe(1);
    expect(encode(62).length).toBe(2);
    expect(encode(62 ** 2 - 1).length).toBe(2);
    expect(encode(62 ** 2).length).toBe(3);
  });

  it('handles the max 64-bit signed rowid', () => {
    const max = 2n ** 63n - 1n;
    const code = encode(max);
    expect(code.length).toBeLessThanOrEqual(11);
    expect(decode(code)).toBe(max);
  });

  it('rejects negative input', () => {
    expect(() => encode(-1)).toThrow(RangeError);
    expect(() => encode(-1n)).toThrow(RangeError);
  });

  it('rejects invalid decode input', () => {
    expect(() => decode('')).toThrow(RangeError);
    expect(() => decode('ab$')).toThrow(RangeError);
    expect(() => decode('with space')).toThrow(RangeError);
  });

  it('uses a 62-character alphabet with unique characters', () => {
    expect(BASE62_ALPHABET.length).toBe(62);
    expect(new Set(BASE62_ALPHABET).size).toBe(62);
  });
});
