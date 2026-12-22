import { DatabaseSync } from 'node:sqlite'

/**
 * Each entry moves the schema up one version. Never edit an entry that has
 * shipped: add a new one.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    path TEXT NOT NULL UNIQUE,
    approval_level TEXT NOT NULL CHECK (approval_level IN ('auto','big_decisions','every_step')),
    created_at INTEGER NOT NULL,
    opened_at INTEGER NOT NULL
  ) STRICT;

  -- A team member: one CLI in one role, with its own worktree and branch.
  CREATE TABLE agents (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    adapter TEXT NOT NULL,            -- 'claude-code', 'codex', 'acp:antigravity-acp', ...
    model TEXT,
    role TEXT NOT NULL,
    is_manager INTEGER NOT NULL DEFAULT 0 CHECK (is_manager IN (0,1)),
    owned_paths TEXT NOT NULL DEFAULT '[]',   -- JSON array of folders
    worktree_path TEXT,
    branch TEXT,
    status TEXT NOT NULL DEFAULT 'idle'
      CHECK (status IN ('idle','working','waiting','stopped','error')),
    created_at INTEGER NOT NULL,
    UNIQUE (project_id, id)
  ) STRICT;
  CREATE UNIQUE INDEX one_manager_per_project ON agents(project_id) WHERE is_manager = 1;

  CREATE TABLE tasks (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    parent_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo'
      CHECK (status IN ('todo','in_progress','in_review','done','blocked','cancelled')),
    assignee_id TEXT,
    reviewer_id TEXT,
    result TEXT,
    position INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (project_id, assignee_id) REFERENCES agents(project_id, id),
    FOREIGN KEY (project_id, reviewer_id) REFERENCES agents(project_id, id)
  ) STRICT;
  CREATE INDEX tasks_by_project ON tasks(project_id, status, position);

  -- One run of a CLI. external_id is the CLI's own session id, used to resume.
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    external_id TEXT,
    cli_version TEXT,
    status TEXT NOT NULL DEFAULT 'running'
      CHECK (status IN ('running','finished','failed','stopped','interrupted')),
    error TEXT,
    started_at INTEGER NOT NULL,
    ended_at INTEGER
  ) STRICT;
  CREATE INDEX sessions_by_agent ON sessions(agent_id, started_at);

  -- sender_id NULL = the user. recipient_id NULL = the whole team.
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    sender_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
    recipient_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    body TEXT NOT NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX messages_by_project ON messages(project_id, id);

  CREATE TABLE approvals (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    agent_id TEXT REFERENCES agents(id) ON DELETE CASCADE,
    kind TEXT NOT NULL CHECK (kind IN ('question','decision','tool','paid_call')),
    title TEXT NOT NULL,
    detail TEXT NOT NULL DEFAULT '',
    options TEXT NOT NULL DEFAULT '[]',   -- JSON array
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending','approved','denied','answered','expired')),
    answer TEXT,
    created_at INTEGER NOT NULL,
    answered_at INTEGER
  ) STRICT;
  CREATE INDEX approvals_by_project ON approvals(project_id, status);

  CREATE TABLE checkpoints (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    commit_sha TEXT NOT NULL,
    label TEXT NOT NULL,
    task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
    agent_id TEXT REFERENCES agents(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX checkpoints_by_project ON checkpoints(project_id, created_at);

  -- Normalised agent output, kept so a card can be rebuilt after a restart.
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    payload TEXT NOT NULL,                -- JSON
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX events_by_session ON events(session_id, id);

  -- Feeds the usage estimate. used_percent is what the provider reports.
  CREATE TABLE usage_samples (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    adapter TEXT NOT NULL,
    session_id TEXT REFERENCES sessions(id) ON DELETE SET NULL,
    limit_name TEXT,
    used_percent REAL,
    resets_at INTEGER,
    input_tokens INTEGER,
    output_tokens INTEGER,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX usage_by_adapter ON usage_samples(adapter, created_at);
  `,
  // Milestone 2: the branch that holds a task's work until it is merged.
  'ALTER TABLE tasks ADD COLUMN branch TEXT;',
  // Milestone 3: a removed agent stays in the history of its tasks.
  'ALTER TABLE agents ADD COLUMN removed_at INTEGER;',
  // Milestone 4: the last message an agent has seen.
  'ALTER TABLE agents ADD COLUMN read_up_to INTEGER NOT NULL DEFAULT 0;',
  // Milestone 5: tasks that must be done first (a JSON array of ids), and questions that belong to a task.
  `
  ALTER TABLE tasks ADD COLUMN needs TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE approvals ADD COLUMN task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE;
  -- 1 once the agent has read the answer.
  ALTER TABLE approvals ADD COLUMN told INTEGER NOT NULL DEFAULT 0;
  `,
  // Milestone 6: tools that bill per use. Their keys are in the OS keychain, not here.
  `
  CREATE TABLE connectors (
    id TEXT PRIMARY KEY,
    -- 1: the user approves each paid use.
    ask INTEGER NOT NULL DEFAULT 1 CHECK (ask IN (0,1)),
    created_at INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- A conversation. Agents only read here: nothing in the folder changes.
  -- With a project it reads that project's folder; without one, an empty folder of its own.
  CREATE TABLE chats (
    id TEXT PRIMARY KEY,
    project_id TEXT REFERENCES projects(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    folder TEXT NOT NULL,
    with_adapters TEXT NOT NULL DEFAULT '[]',  -- JSON array: who the next message goes to
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  ) STRICT;

  -- Each agent's own session in a chat, so it remembers the conversation.
  CREATE TABLE chat_agents (
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    adapter TEXT NOT NULL,
    external_id TEXT,
    seen_id INTEGER NOT NULL DEFAULT 0,      -- the last message it was told about
    PRIMARY KEY (chat_id, adapter)
  ) STRICT;

  CREATE TABLE chat_messages (
    id INTEGER PRIMARY KEY,
    chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    adapter TEXT,                            -- NULL: the user
    reply_to INTEGER REFERENCES chat_messages(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    step TEXT,                               -- what the agent is doing while it answers
    status TEXT NOT NULL CHECK (status IN ('done','working','failed','stopped')),
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX chat_messages_by_chat ON chat_messages(chat_id, id);
  `,
  // Small choices of the user, such as which local model to use.
  'CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;',
  // Files the user gave along with a task or a message. Neither: not sent yet.
  `
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('image','file')),
    size INTEGER NOT NULL,
    task_id TEXT REFERENCES tasks(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES chat_messages(id) ON DELETE CASCADE,
    created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX attachments_by_task ON attachments(task_id);
  CREATE INDEX attachments_by_message ON attachments(message_id);
  `
]

export function readSetting(db: DatabaseSync, key: string): string | null {
  const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return row?.value ?? null
}

export function saveSetting(db: DatabaseSync, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?,?) ON CONFLICT DO UPDATE SET value = excluded.value').run(key, value)
}

export function openDatabase(file: string): DatabaseSync {
  const db = new DatabaseSync(file)
  try {
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;')
    migrate(db)
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function migrate(db: DatabaseSync): void {
  const row = db.prepare('PRAGMA user_version').get() as { user_version: number }
  if (row.user_version > MIGRATIONS.length) {
    throw new Error('This data was saved by a newer version of Ensemble. Please update the app.')
  }
  for (let v = row.user_version; v < MIGRATIONS.length; v++) {
    db.exec('BEGIN IMMEDIATE')
    try {
      db.exec(MIGRATIONS[v]!)
      db.exec(`PRAGMA user_version = ${v + 1}`)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
}
