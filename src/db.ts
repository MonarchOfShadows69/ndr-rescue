import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS tenants (
  id TEXT PRIMARY KEY, api_key TEXT NOT NULL, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  token TEXT NOT NULL UNIQUE,            -- secret part of the customer's chat link
  tenant_id TEXT NOT NULL REFERENCES tenants(id),
  source TEXT NOT NULL,                  -- pilot | demo | eval
  ndr_id TEXT NOT NULL, awb TEXT NOT NULL, brand TEXT NOT NULL, reason TEXT NOT NULL,
  customer_name TEXT NOT NULL, attempted_at TEXT NOT NULL,
  ndr TEXT NOT NULL,                     -- the NDR event as JSON
  state TEXT NOT NULL,                   -- AgentState as JSON
  lang TEXT NOT NULL,
  status TEXT NOT NULL,                  -- queued | active | waiting_tms | resolved | closed | no_reply | opted_out
  outcome TEXT,
  needs_human TEXT,                      -- why, or null
  human_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL, contacted_at TEXT, last_in_at TEXT, last_out_at TEXT, reminded_at TEXT, resolved_at TEXT
);
CREATE INDEX IF NOT EXISTS conv_ndr ON conversations(tenant_id, ndr_id);
CREATE INDEX IF NOT EXISTS conv_status ON conversations(source, status, attempted_at);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
  at TEXT NOT NULL, author TEXT NOT NULL,  -- customer | agent | human
  text TEXT NOT NULL,
  client_id TEXT                         -- made by the customer's browser, so a message sent twice is kept once
);
CREATE INDEX IF NOT EXISTS msg_conv ON messages(conversation_id, id);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
  at TEXT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ev_conv ON events(conversation_id, id);
-- Outbox: a row exists before the TMS is called, so a crash or a lost response can always be resumed with the same key.
CREATE TABLE IF NOT EXISTS writes (
  id INTEGER PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id),
  tenant_id TEXT NOT NULL, idempotency_key TEXT NOT NULL,
  type TEXT NOT NULL, action TEXT NOT NULL,
  status TEXT NOT NULL,                  -- pending | done | rejected
  tries INTEGER NOT NULL DEFAULT 0, code TEXT, next_try_at TEXT, created_at TEXT NOT NULL, done_at TEXT,
  UNIQUE (tenant_id, idempotency_key)
);
CREATE TABLE IF NOT EXISTS opt_outs (scope TEXT PRIMARY KEY, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS llm_calls (
  id INTEGER PRIMARY KEY, conversation_id TEXT, at TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
  ok INTEGER NOT NULL, ms INTEGER NOT NULL, input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL, cost_usd REAL NOT NULL,
  prompt TEXT NOT NULL                   -- masked, exactly as sent, so Legal can audit it
);
CREATE INDEX IF NOT EXISTS llm_conv ON llm_calls(conversation_id);
`;

type Value = string | number | null;

export class Db {
  private db: DatabaseSync;

  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    this.db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    this.db.exec(SCHEMA);
    // Databases from before this column existed.
    if (!this.all<{ name: string }>('PRAGMA table_info(messages)').some((c) => c.name === 'client_id')) this.db.exec('ALTER TABLE messages ADD COLUMN client_id TEXT');
    this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS msg_client ON messages(conversation_id, client_id) WHERE client_id IS NOT NULL');
  }
  all<T>(sql: string, ...params: Value[]): T[] {
    return this.db.prepare(sql).all(...params) as T[];
  }
  get<T>(sql: string, ...params: Value[]): T | undefined {
    return this.db.prepare(sql).get(...params) as T | undefined;
  }
  run(sql: string, ...params: Value[]) {
    return this.db.prepare(sql).run(...params);
  }
  insert(table: string, row: Record<string, Value>) {
    const keys = Object.keys(row);
    return this.run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, ...Object.values(row));
  }
  update(table: string, id: string | number, changes: Record<string, Value>) {
    this.run(`UPDATE ${table} SET ${Object.keys(changes).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, ...Object.values(changes), id);
  }
  close() {
    this.db.close();
  }
}

export interface ConversationRow {
  id: string; token: string; tenant_id: string; source: 'pilot' | 'demo' | 'eval';
  ndr_id: string; awb: string; brand: string; reason: string; customer_name: string; attempted_at: string;
  ndr: string; state: string; lang: string;
  status: 'queued' | 'active' | 'waiting_tms' | 'resolved' | 'closed' | 'no_reply' | 'opted_out';
  outcome: string | null; needs_human: string | null; human_active: number;
  created_at: string; contacted_at: string | null; last_in_at: string | null; last_out_at: string | null; reminded_at: string | null; resolved_at: string | null;
}
export interface MessageRow { id: number; conversation_id: string; at: string; author: 'customer' | 'agent' | 'human'; text: string; client_id: string | null }
export interface EventRow { id: number; conversation_id: string; at: string; kind: string; detail: string }
export interface WriteRow {
  id: number; conversation_id: string; tenant_id: string; idempotency_key: string; type: string; action: string;
  status: 'pending' | 'done' | 'rejected'; tries: number; code: string | null; next_try_at: string | null; created_at: string; done_at: string | null;
}
