import fs from 'node:fs';
import path from 'node:path';
import { analyzeLeakText } from '../dark/ail-analyzer';

export interface SQLiteStatement {
  run(...params: unknown[]): { changes: number | bigint; lastInsertRowid: number | bigint };
  get(...params: unknown[]): Record<string, unknown> | undefined;
  all(...params: unknown[]): Array<Record<string, unknown>>;
}

export interface SQLiteDatabase {
  exec(sql: string): void;
  prepare(sql: string): SQLiteStatement;
  close(): void;
}

type NodeSqliteModule = {
  DatabaseSync: new (location: string, options?: { readOnly?: boolean }) => SQLiteDatabase;
};

let singletonDb: SQLiteDatabase | null = null;
let singletonPath: string | null = null;

function loadNodeSqlite(): NodeSqliteModule {
  // Asks Node itself: the build tool of Next.js 16 breaks a require of node:sqlite.
  return process.getBuiltinModule('node:sqlite') as unknown as NodeSqliteModule;
}

export function openReadOnly(file: string): SQLiteDatabase {
  const { DatabaseSync } = loadNodeSqlite();
  return new DatabaseSync(file, { readOnly: true });
}

export function resolveDbPath(overridePath?: string): string {
  if (overridePath) return overridePath;
  const dataDir = process.env.DATA_DIR ?? './data';
  const absDir = path.isAbsolute(dataDir) ? dataDir : path.resolve(/* turbopackIgnore: true */ process.cwd(), dataDir);
  return path.join(/* turbopackIgnore: true */ absDir, 'threatintel.db');
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS intel_items (
  id TEXT PRIMARY KEY,
  item_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_name TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  published_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  ingested_at TEXT NOT NULL,
  cve_id TEXT,
  cvss_score REAL,
  cvss_vector TEXT,
  severity TEXT NOT NULL DEFAULT 'INFO',
  epss_score REAL,
  epss_percentile REAL,
  cwe_ids_json TEXT NOT NULL DEFAULT '[]',
  vendors_json TEXT NOT NULL DEFAULT '[]',
  products_json TEXT NOT NULL DEFAULT '[]',
  is_kev INTEGER NOT NULL DEFAULT 0,
  kev_date_added TEXT,
  kev_due_date TEXT,
  kev_ransomware_use TEXT,
  kev_required_action TEXT,
  raw_json TEXT,
  sector_hash TEXT NOT NULL DEFAULT '',
  sector_fit_score REAL NOT NULL DEFAULT 0,
  biso_priority_score REAL NOT NULL DEFAULT 0,
  matched_vendors_json TEXT NOT NULL DEFAULT '[]',
  matched_regulations_json TEXT NOT NULL DEFAULT '[]',
  matched_actors_json TEXT NOT NULL DEFAULT '[]',
  matched_keywords_json TEXT NOT NULL DEFAULT '[]',
  tags_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_intel_type_priority ON intel_items (item_type, biso_priority_score DESC, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_intel_kev_due ON intel_items (is_kev, kev_due_date);
CREATE INDEX IF NOT EXISTS idx_intel_published ON intel_items (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_intel_sector_fit ON intel_items (sector_fit_score DESC, biso_priority_score DESC);
CREATE INDEX IF NOT EXISTS idx_intel_cve ON intel_items (cve_id);

CREATE TABLE IF NOT EXISTS feed_status (
  source_id TEXT PRIMARY KEY,
  source_name TEXT NOT NULL,
  source_type TEXT NOT NULL,
  last_attempt_at TEXT,
  last_success_at TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  items_fetched INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT
);

CREATE TABLE IF NOT EXISTS biso_briefs (
  id TEXT PRIMARY KEY,
  sector_code TEXT NOT NULL,
  sector_hash TEXT NOT NULL,
  provider TEXT NOT NULL,
  model_label TEXT NOT NULL,
  generated_at TEXT NOT NULL,
  headline TEXT NOT NULL,
  threat_level TEXT NOT NULL,
  executive_summary TEXT NOT NULL,
  top_actions_json TEXT NOT NULL DEFAULT '[]',
  board_talking_points_json TEXT NOT NULL DEFAULT '[]',
  regulatory_alerts_json TEXT NOT NULL DEFAULT '[]',
  watch_items_json TEXT NOT NULL DEFAULT '[]'
);

CREATE INDEX IF NOT EXISTS idx_briefs_sector ON biso_briefs (sector_code, sector_hash, generated_at DESC);

CREATE TABLE IF NOT EXISTS app_meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS watchlist_entries (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('item','term')),
  item_id TEXT,
  title TEXT,
  term TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  item_id TEXT,
  item_title TEXT,
  change_seq INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  status TEXT NOT NULL CHECK (status IN ('open','done','hidden')),
  suggestion_key TEXT UNIQUE,
  text TEXT NOT NULL,
  priority TEXT,
  owner TEXT,
  timeline TEXT,
  related_ids_json TEXT,
  created_at TEXT NOT NULL,
  done_at TEXT
);

-- turns_json is last, so that listing need not read through the large text.
CREATE TABLE IF NOT EXISTS chat_conversations (
  id TEXT PRIMARY KEY,
  first_question TEXT NOT NULL,
  engine TEXT NOT NULL CHECK (engine IN ('LOCAL','API','BOTH')),
  turn_count INTEGER NOT NULL,
  analysis_locked INTEGER NOT NULL CHECK (analysis_locked IN (0,1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  turns_json TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS dark_sources (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  name TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'UNKNOWN',
  url_raw TEXT NOT NULL DEFAULT '',
  url_defanged TEXT NOT NULL DEFAULT '',
  clickable_url TEXT NOT NULL DEFAULT '',
  is_onion INTEGER NOT NULL DEFAULT 0,
  actor_name TEXT,
  attack_type TEXT,
  cve_id TEXT,
  vendor TEXT,
  description TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dark_sources_cat_status ON dark_sources (category, status);
CREATE INDEX IF NOT EXISTS idx_dark_sources_cve ON dark_sources (cve_id);

CREATE TABLE IF NOT EXISTS dark_triage_scans (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  scanned_at TEXT NOT NULL,
  char_count INTEGER NOT NULL DEFAULT 0,
  risk_level TEXT NOT NULL DEFAULT 'LOW',
  artifacts_json TEXT NOT NULL DEFAULT '[]',
  leak_watch_hits_json TEXT NOT NULL DEFAULT '[]',
  matched_regulations_json TEXT NOT NULL DEFAULT '[]',
  redacted_excerpt TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_dark_scans_time ON dark_triage_scans (scanned_at DESC);
`;

const INTEL_ITEM_MIGRATION_COLUMNS: Array<[string, string]> = [
  ['has_dark_poc', 'INTEGER NOT NULL DEFAULT 0'],
  ['poc_urls_json', "TEXT NOT NULL DEFAULT '[]'"],
  ['leak_watch_hit', 'INTEGER NOT NULL DEFAULT 0'],
  ['dark_group', 'TEXT'],
  ['dark_sector', 'TEXT'],
  ['dark_country', 'TEXT'],
  ['artifacts_json', "TEXT NOT NULL DEFAULT '[]'"],
];

function ensureIntelItemColumns(db: SQLiteDatabase): void {
  const existing = new Set(
    db
      .prepare('PRAGMA table_info(intel_items)')
      .all()
      .map((r) => String(r.name))
  );
  for (const [col, def] of INTEL_ITEM_MIGRATION_COLUMNS) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE intel_items ADD COLUMN ${col} ${def};`);
    }
  }
}

/** Leak text stored by older builds is masked once; raw_json marks a row as done. */
function maskOldDarkLeaks(db: SQLiteDatabase): void {
  const rows = db
    .prepare("SELECT id, title, summary FROM intel_items WHERE item_type = 'dark_leak' AND raw_json IS NULL")
    .all();
  if (rows.length === 0) return;
  const update = db.prepare('UPDATE intel_items SET title = ?, summary = ?, raw_json = ? WHERE id = ?');
  // The masked text has its whitespace collapsed: a text without secrets stays exactly as it was.
  const mask = (v: unknown) => {
    const old = String(v ?? '');
    const masked = analyzeLeakText(old, { excerptChars: Infinity }).redacted_excerpt;
    return masked === old.replace(/\s+/g, ' ').trim() ? old : masked;
  };
  for (const row of rows) {
    update.run(mask(row.title), mask(row.summary), '{}', row.id);
  }
}

export function initDatabase(db: SQLiteDatabase, isMemory = false): void {
  if (!isMemory) {
    db.exec('PRAGMA journal_mode = WAL;');
    db.exec('PRAGMA synchronous = NORMAL;');
  }
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  ensureIntelItemColumns(db);
  maskOldDarkLeaks(db);
}

export function createDatabase(dbPath: string): SQLiteDatabase {
  const { DatabaseSync } = loadNodeSqlite();
  const isMemory = dbPath === ':memory:';
  if (!isMemory) {
    const dir = path.dirname(dbPath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
  }
  const db = new DatabaseSync(dbPath);
  initDatabase(db, isMemory);
  return db;
}

export function getDb(): SQLiteDatabase {
  const targetPath = resolveDbPath();
  if (singletonDb && singletonPath === targetPath) {
    return singletonDb;
  }
  if (singletonDb) {
    try {
      singletonDb.close();
    } catch {
      // ignore close errors during re-init
    }
  }
  singletonDb = createDatabase(targetPath);
  singletonPath = targetPath;
  return singletonDb;
}

export function resetSingletonDbForTests(db?: SQLiteDatabase): void {
  if (singletonDb && singletonDb !== db) {
    try {
      singletonDb.close();
    } catch {
      // ignore
    }
  }
  singletonDb = db ?? null;
  singletonPath = db ? resolveDbPath() : null;
}
