import Database from 'better-sqlite3';

export type DatabaseConnection = Database.Database;

// AUTOINCREMENT ids are never reused — the anchor for collision-free codes.
// UNIQUE(code) is the atomic arbiter of alias ownership; long_url is
// deliberately not unique (see UrlService.shorten duplicate strategy).
export function openDatabase(path: string): DatabaseConnection {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS urls (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      code       TEXT UNIQUE,
      long_url   TEXT NOT NULL,
      is_alias   INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
    );
  `);

  return db;
}
