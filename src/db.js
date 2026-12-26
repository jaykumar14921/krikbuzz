'use strict';
const fs = require('fs');
const path = require('path');
const Database = require('better-sqlite3');

const DB_PATH = process.env.DB_PATH || path.join(__dirname, '..', 'data', 'krikbuzz.db');
if (DB_PATH !== ':memory:') fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new Database(DB_PATH);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

// Migrations are inline and idempotent: safe to run on every boot.
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'fan',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS matches (
  id TEXT PRIMARY KEY,
  home_team TEXT NOT NULL,
  away_team TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'live',
  state TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS balls (
  match_id TEXT NOT NULL REFERENCES matches(id),
  seq INTEGER NOT NULL,
  innings INTEGER NOT NULL DEFAULT 1,
  over INTEGER NOT NULL,
  ball_in_over INTEGER NOT NULL,
  batter TEXT NOT NULL,
  bowler TEXT NOT NULL,
  runs INTEGER NOT NULL,
  extras TEXT NOT NULL DEFAULT '{}',
  wicket TEXT,
  event TEXT NOT NULL DEFAULT 'normal',
  commentary TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (match_id, seq)
);
CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
CREATE TABLE IF NOT EXISTS predictions (
  match_id TEXT NOT NULL,
  user_id INTEGER NOT NULL REFERENCES users(id),
  innings INTEGER NOT NULL,
  over INTEGER NOT NULL,
  bucket TEXT NOT NULL,
  points INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (match_id, user_id, innings, over)
);
CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, points);
CREATE TABLE IF NOT EXISTS chat (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL,
  user_id INTEGER NOT NULL,
  name TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_match ON chat(match_id, id);
`);

// Each loop of the demo match is a new "game". Balls and predictions are kept, so
// seq only ever increases and leaderboard points survive a restart.
const hasColumn = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some(x => x.name === c);
if (!hasColumn('balls', 'game')) db.exec('ALTER TABLE balls ADD COLUMN game INTEGER NOT NULL DEFAULT 1');
if (!hasColumn('predictions', 'game')) {
  db.transaction(() => db.exec(`
    ALTER TABLE predictions RENAME TO predictions_old;
    CREATE TABLE predictions (
      match_id TEXT NOT NULL, game INTEGER NOT NULL DEFAULT 1,
      user_id INTEGER NOT NULL REFERENCES users(id),
      innings INTEGER NOT NULL, over INTEGER NOT NULL, bucket TEXT NOT NULL,
      points INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (match_id, game, user_id, innings, over));
    INSERT INTO predictions (match_id, user_id, innings, over, bucket, points, created_at)
      SELECT match_id, user_id, innings, over, bucket, points, created_at FROM predictions_old;
    DROP TABLE predictions_old;
    CREATE INDEX IF NOT EXISTS idx_predictions_match ON predictions(match_id, points);`))();
}

module.exports = db;
