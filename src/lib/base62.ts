/**
 * Base62 codec anchored to the database sequence — collisions are impossible
 * by construction: SQLite AUTOINCREMENT ids never repeat (injective), and
 * positional Base62 is a bijection between non-negative integers and their
 * canonical digit strings. Injective ∘ bijective = injective, so two rows can
 * never share a code — no randomness, no birthday paradox, no retry loops.
 */

const ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
const BASE = 62n;

const CHAR_TO_VALUE = new Map<string, bigint>(
  [...ALPHABET].map((ch, i) => [ch, BigInt(i)]),
);

// bigint input covers the full 64-bit rowid range (numbers lose precision past 2^53).
export function encode(id: number | bigint): string {
  let n = typeof id === 'bigint' ? id : BigInt(id);
  if (n < 0n) {
    throw new RangeError(`Base62 encode requires a non-negative integer, got ${n}`);
  }
  if (n === 0n) return ALPHABET[0]!;

  let out = '';
  while (n > 0n) {
    out = ALPHABET[Number(n % BASE)]! + out;
    n /= BASE;
  }
  return out;
}

export function decode(code: string): bigint {
  if (code.length === 0) {
    throw new RangeError('Base62 decode requires a non-empty string');
  }
  let n = 0n;
  for (const ch of code) {
    const v = CHAR_TO_VALUE.get(ch);
    if (v === undefined) {
      throw new RangeError(`Invalid Base62 character: ${JSON.stringify(ch)}`);
    }
    n = n * BASE + v;
  }
  return n;
}

export const BASE62_ALPHABET = ALPHABET;
