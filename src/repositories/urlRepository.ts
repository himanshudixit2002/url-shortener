import type { DatabaseConnection } from '../db/database';
import { encode, decode } from '../lib/base62';

export interface UrlRecord {
  id: number | bigint;
  code: string;
  longUrl: string;
  isAlias: boolean;
  createdAt: string;
}

const MAX_ROWID = 2n ** 63n - 1n;

// Returns the row id whose generated code would equal `alias`, if one exists.
function generatedCodePreimage(alias: string): bigint | null {
  if (!/^[0-9a-zA-Z]+$/.test(alias)) return null;
  if (alias.length > 1 && alias.startsWith('0')) return null; // encode() never emits leading zeros
  const n = decode(alias);
  return n <= MAX_ROWID ? n : null;
}

export class UrlRepository {
  private readonly insertStmt;
  private readonly setCodeStmt;
  private readonly insertAliasStmt;
  private readonly ensureSequenceRowStmt;
  private readonly reserveSequenceStmt;
  private readonly findByCodeStmt;
  private readonly createWithGeneratedCodeTx;
  private readonly createWithAliasTx;

  constructor(db: DatabaseConnection) {
    this.insertStmt = db.prepare(
      `INSERT INTO urls (long_url, is_alias) VALUES (?, 0)`,
    );
    this.setCodeStmt = db.prepare(
      `UPDATE urls SET code = ? WHERE id = ?`,
    );
    this.insertAliasStmt = db.prepare(
      `INSERT INTO urls (code, long_url, is_alias) VALUES (?, ?, 1)`,
    );
    // sqlite_sequence only gets a row after the first AUTOINCREMENT insert.
    this.ensureSequenceRowStmt = db.prepare(
      `INSERT INTO sqlite_sequence (name, seq)
       SELECT 'urls', 0
       WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = 'urls')`,
    );
    this.reserveSequenceStmt = db.prepare(
      `UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'urls'`,
    );
    this.findByCodeStmt = db.prepare(
      `SELECT id, code, long_url, is_alias, created_at FROM urls WHERE code = ?`,
    );

    // Collision-free by construction: Base62-encode the never-reused
    // AUTOINCREMENT id (see src/lib/base62.ts), atomically in one transaction.
    this.createWithGeneratedCodeTx = db.transaction((longUrl: string): UrlRecord => {
      const { lastInsertRowid } = this.insertStmt.run(longUrl);
      const code = encode(BigInt(lastInsertRowid));
      this.setCodeStmt.run(code, lastInsertRowid);
      return this.mustFindByCode(code);
    });

    // An alias may equal a FUTURE generated code (e.g. "b0" = encode(682)),
    // so bump the sequence past its preimage — the generator then skips it
    // forever, keeping the zero-collision guarantee airtight.
    this.createWithAliasTx = db.transaction((alias: string, longUrl: string): UrlRecord => {
      this.insertAliasStmt.run(alias, longUrl);
      const preimage = generatedCodePreimage(alias);
      if (preimage !== null) {
        this.ensureSequenceRowStmt.run();
        this.reserveSequenceStmt.run(preimage);
      }
      return this.mustFindByCode(alias);
    });
  }

  createWithGeneratedCode(longUrl: string): UrlRecord {
    return this.createWithGeneratedCodeTx(longUrl);
  }

  /** Throws SqliteError (SQLITE_CONSTRAINT_UNIQUE) if the alias is taken. */
  createWithAlias(alias: string, longUrl: string): UrlRecord {
    return this.createWithAliasTx(alias, longUrl);
  }

  findByCode(code: string): UrlRecord | null {
    const row = this.findByCodeStmt.get(code) as
      | { id: number | bigint; code: string; long_url: string; is_alias: number; created_at: string }
      | undefined;
    if (!row) return null;
    return {
      id: row.id,
      code: row.code,
      longUrl: row.long_url,
      isAlias: row.is_alias === 1,
      createdAt: row.created_at,
    };
  }

  private mustFindByCode(code: string): UrlRecord {
    const record = this.findByCode(code);
    if (!record) throw new Error(`Invariant violation: row for code ${code} not found after insert`);
    return record;
  }
}
