import { copyFileSync, existsSync } from 'node:fs'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'

/** Append only. Never change an entry after it has been released. */
export const MIGRATIONS: string[] = [
  `
  CREATE TABLE connections (id TEXT PRIMARY KEY, name TEXT NOT NULL, type TEXT NOT NULL, base_url TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
  CREATE TABLE models (
    id TEXT PRIMARY KEY, connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
    model_id TEXT NOT NULL, name TEXT NOT NULL, source TEXT NOT NULL,
    streaming TEXT NOT NULL DEFAULT 'unknown', tools TEXT NOT NULL DEFAULT 'unknown', images TEXT NOT NULL DEFAULT 'unknown', reasoning TEXT NOT NULL DEFAULT 'unknown',
    context_size INTEGER, max_output INTEGER, price_in REAL, price_out REAL, price_source TEXT,
    user_edited INTEGER NOT NULL DEFAULT 0, UNIQUE (connection_id, model_id)
  ) STRICT;
  CREATE TABLE route_permissions (
    model_ref TEXT PRIMARY KEY REFERENCES models(id) ON DELETE CASCADE, status TEXT NOT NULL, reason TEXT NOT NULL,
    terms_url TEXT, checked_on TEXT, written_permission TEXT
  ) STRICT;
  CREATE TABLE chat_projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, instructions TEXT NOT NULL, created_at INTEGER NOT NULL) STRICT;
  CREATE TABLE chat_project_files (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES chat_projects(id) ON DELETE CASCADE, name TEXT NOT NULL, text TEXT NOT NULL) STRICT;
  CREATE TABLE chats (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, project_id TEXT REFERENCES chat_projects(id) ON DELETE SET NULL,
    model_ref TEXT, pinned INTEGER NOT NULL DEFAULT 0, leaf_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE messages (
    seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    parent_id TEXT, role TEXT NOT NULL, text TEXT NOT NULL, reasoning TEXT NOT NULL DEFAULT '',
    tools TEXT NOT NULL DEFAULT '[]', wire TEXT, model_ref TEXT, model_label TEXT,
    status TEXT NOT NULL, error TEXT, usage TEXT, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX messages_chat ON messages(chat_id, parent_id);
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY, message_id TEXT, name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL, size INTEGER NOT NULL,
    text TEXT, data BLOB, created_at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX attachments_message ON attachments(message_id);
  CREATE TABLE mcp_servers (id TEXT PRIMARY KEY, name TEXT NOT NULL, transport TEXT NOT NULL, command TEXT NOT NULL, args TEXT NOT NULL, url TEXT NOT NULL, enabled INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL) STRICT;
  CREATE VIRTUAL TABLE messages_fts USING fts5(text, content='messages', content_rowid='seq');
  -- Without this, words from deleted chats stay readable in the search index.
  INSERT INTO messages_fts(messages_fts, rank) VALUES ('secure-delete', 1);
  CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN INSERT INTO messages_fts(rowid, text) VALUES (new.seq, new.text); END;
  CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.seq, old.text); END;
  CREATE TRIGGER messages_au AFTER UPDATE OF text ON messages BEGIN
    INSERT INTO messages_fts(messages_fts, rowid, text) VALUES ('delete', old.seq, old.text);
    INSERT INTO messages_fts(rowid, text) VALUES (new.seq, new.text);
  END;
  CREATE TRIGGER messages_attachments AFTER DELETE ON messages BEGIN DELETE FROM attachments WHERE message_id = old.id; END;
  `,
  `
  CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, mode TEXT NOT NULL, commands TEXT NOT NULL DEFAULT '[]', local_only INTEGER NOT NULL, created_at INTEGER NOT NULL) STRICT;
  -- The host is stored too, so permission for one server does not carry over when a connection is edited.
  CREATE TABLE cloud_consents (project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE, host TEXT NOT NULL, given_at INTEGER NOT NULL, PRIMARY KEY (project_id, connection_id, host)) STRICT;
  CREATE TABLE tasks (
    id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, title TEXT NOT NULL,
    model_ref TEXT, model_label TEXT NOT NULL, state TEXT NOT NULL, review TEXT NOT NULL, session_id TEXT,
    plan TEXT NOT NULL DEFAULT '[]', changes TEXT NOT NULL DEFAULT '[]', skipped TEXT NOT NULL DEFAULT '[]', created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE task_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, body TEXT NOT NULL) STRICT;
  CREATE INDEX task_steps_task ON task_steps(task_id);
  -- Every model that influenced a task, with its training permission at that moment. Rows are only ever added.
  CREATE TABLE model_calls (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, model_id TEXT NOT NULL, host TEXT NOT NULL,
    permission TEXT NOT NULL, tokens_in INTEGER, tokens_out INTEGER, cost REAL, ms INTEGER NOT NULL, outcome TEXT NOT NULL
  ) STRICT;
  CREATE INDEX model_calls_task ON model_calls(task_id);
  `,
  `
  ALTER TABLE projects ADD COLUMN reviewers TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tasks ADD COLUMN reviewers TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE model_calls ADD COLUMN role TEXT NOT NULL DEFAULT 'main';
  ALTER TABLE model_calls ADD COLUMN model_ref TEXT NOT NULL DEFAULT '';
  ALTER TABLE model_calls ADD COLUMN model_label TEXT NOT NULL DEFAULT '';
  UPDATE model_calls SET model_label = model_id;
  -- Not linked to tasks on purpose: deleting a task must not reset the daily limit.
  CREATE TABLE spending (id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, task_id TEXT NOT NULL, cost REAL, tokens INTEGER NOT NULL) STRICT;
  CREATE INDEX spending_at ON spending(at);
  CREATE INDEX spending_task ON spending(task_id);
  INSERT INTO spending (at, task_id, cost, tokens) SELECT at, task_id, cost, coalesce(tokens_in, 0) + coalesce(tokens_out, 0) FROM model_calls WHERE cost IS NOT NULL;
  CREATE TABLE reviews (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, kind TEXT NOT NULL, model_ref TEXT NOT NULL, model_label TEXT NOT NULL, state TEXT NOT NULL, summary TEXT NOT NULL) STRICT;
  CREATE INDEX reviews_task ON reviews(task_id);
  -- basis is the version of the code the finding is about. When it no longer matches, the finding is discarded.
  CREATE TABLE findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, review_id INTEGER NOT NULL, at INTEGER NOT NULL, severity TEXT NOT NULL, lowered INTEGER NOT NULL,
    file TEXT, line INTEGER, problem TEXT NOT NULL, evidence TEXT NOT NULL, quote TEXT, suggestion TEXT NOT NULL, proof TEXT, basis TEXT, models TEXT NOT NULL, status TEXT NOT NULL
  ) STRICT;
  CREATE INDEX findings_task ON findings(task_id);
  CREATE TABLE troubles (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, rule TEXT NOT NULL, found TEXT NOT NULL, evidence TEXT NOT NULL, action TEXT NOT NULL) STRICT;
  CREATE INDEX troubles_task ON troubles(task_id);
  CREATE TABLE help_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, asked_by TEXT NOT NULL, problem TEXT NOT NULL, rounds INTEGER NOT NULL, answers TEXT NOT NULL) STRICT;
  CREATE INDEX help_requests_task ON help_requests(task_id);
  -- What Zorqel added to a tool result. Kept, so the main model sees the same conversation every time.
  CREATE TABLE added_notes (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, call_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (task_id, call_id)) STRICT;
  `,
  `
  ALTER TABLE tasks ADD COLUMN teaching INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE tasks ADD COLUMN type TEXT NOT NULL DEFAULT 'other';
  ALTER TABLE tasks ADD COLUMN verdict TEXT NOT NULL DEFAULT 'null';
  ALTER TABLE model_calls ADD COLUMN local INTEGER NOT NULL DEFAULT 0;
  -- NULL for calls from before this version. They count as an influence.
  ALTER TABLE model_calls ADD COLUMN received INTEGER;
  CREATE TABLE checks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, command TEXT NOT NULL, kind TEXT NOT NULL,
    passed INTEGER NOT NULL, failures INTEGER, output TEXT NOT NULL, versions TEXT NOT NULL
  ) STRICT;
  CREATE INDEX checks_task ON checks(task_id);
  CREATE TABLE project_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE, task_id TEXT, at INTEGER NOT NULL, origin TEXT NOT NULL,
    situation TEXT NOT NULL, wrong TEXT NOT NULL, worked TEXT NOT NULL, evidence TEXT NOT NULL, files TEXT NOT NULL, sources TEXT NOT NULL,
    enabled INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0, flag TEXT NOT NULL DEFAULT ''
  ) STRICT;
  CREATE INDEX project_notes_project ON project_notes(project_id);
  -- Not linked to the note on purpose: deleting a note must not hide that it influenced a task.
  CREATE TABLE note_uses (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, note_id INTEGER NOT NULL, at INTEGER NOT NULL, outcome TEXT NOT NULL DEFAULT 'unknown', PRIMARY KEY (task_id, note_id)) STRICT;
  CREATE TABLE note_influences (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, note_id INTEGER NOT NULL, role TEXT NOT NULL, model_ref TEXT NOT NULL, model_label TEXT NOT NULL,
    host TEXT NOT NULL, local INTEGER NOT NULL, permission TEXT NOT NULL
  ) STRICT;
  CREATE INDEX note_influences_task ON note_influences(task_id);
  -- Everyone whose words reached a task, directly or through a note.
  CREATE VIEW influences AS
    SELECT task_id, 'call' kind, role, model_ref, model_label, host, local, permission FROM model_calls WHERE outcome = 'ok' OR received IS NULL OR received > 0
    UNION ALL SELECT task_id, 'note', role, model_ref, model_label, host, local, permission FROM note_influences;
  -- The training rule: the local main model itself, or a route marked Allowed. Everything else excludes the task.
  CREATE VIEW ineligible AS SELECT i.* FROM influences i JOIN tasks t ON t.id = i.task_id
    WHERE NOT (i.model_ref != '' AND (i.permission = 'allowed' OR (i.local = 1 AND i.permission != 'not_allowed' AND i.model_ref = coalesce(t.model_ref, ''))));
  -- Kept when a task or project is deleted, because an example carries its own source history.
  CREATE TABLE examples (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL UNIQUE, project_id TEXT NOT NULL, project_name TEXT NOT NULL, at INTEGER NOT NULL, main_ref TEXT NOT NULL, main_model TEXT NOT NULL,
    problem TEXT NOT NULL, files TEXT NOT NULL, evidence TEXT NOT NULL, accepted_at INTEGER NOT NULL, sources TEXT NOT NULL, shingles TEXT NOT NULL, excluded INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  -- The database itself refuses an example from a task that may not teach, whatever the program does.
  CREATE TRIGGER examples_only_eligible BEFORE INSERT ON examples WHEN
    NOT EXISTS (SELECT 1 FROM tasks WHERE id = new.task_id AND teaching = 1 AND model_ref = new.main_ref)
    OR NOT EXISTS (SELECT 1 FROM influences WHERE task_id = new.task_id AND kind = 'call')
    OR EXISTS (SELECT 1 FROM ineligible WHERE task_id = new.task_id)
    OR json_array_length(new.sources) = 0
    BEGIN SELECT RAISE(ABORT, 'This task may not be used for training.'); END;
  CREATE TRIGGER examples_sources_fixed BEFORE UPDATE OF task_id, sources, main_ref, problem, files ON examples BEGIN SELECT RAISE(ABORT, 'A saved example cannot be changed.'); END;
  -- Numbers only, without any text of the task. Kept when a task is deleted, so the progress page stays honest.
  CREATE TABLE task_stats (
    task_id TEXT PRIMARY KEY, at INTEGER NOT NULL, type TEXT NOT NULL, main_model TEXT NOT NULL, verified INTEGER NOT NULL, outside INTEGER NOT NULL,
    help INTEGER NOT NULL, loops INTEGER NOT NULL, troubles INTEGER NOT NULL, undone INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  `,
  `
  -- hint: what the provider's list says about a model. show: the user's own choice.
  ALTER TABLE models ADD COLUMN hint TEXT;
  ALTER TABLE models ADD COLUMN show INTEGER;
  ALTER TABLE mcp_servers ADD COLUMN preset TEXT;
  ALTER TABLE mcp_servers ADD COLUMN option TEXT NOT NULL DEFAULT '';
  -- The fingerprint covers the tool's name, description and input. If the server changes one of them, Zorqel asks again.
  CREATE TABLE allowed_tools (fingerprint TEXT PRIMARY KEY, server_id TEXT NOT NULL REFERENCES mcp_servers(id) ON DELETE CASCADE, tool TEXT NOT NULL, at INTEGER NOT NULL) STRICT;
  `,
  `
  -- Training was dropped (docs/DECISIONS.md, D16), and with it everything that only served it.
  DROP TRIGGER examples_only_eligible;
  DROP TRIGGER examples_sources_fixed;
  DROP TABLE examples;
  DROP VIEW ineligible;
  DROP VIEW influences;
  DROP TABLE note_influences;
  DROP TABLE route_permissions;
  ALTER TABLE tasks DROP COLUMN teaching;
  ALTER TABLE model_calls DROP COLUMN permission;
  UPDATE project_notes SET sources = (SELECT json_group_array(json_remove(value, '$.permission', '$.via')) FROM json_each(sources));
  -- Empty means Zorqel guesses the kind from the text.
  ALTER TABLE project_notes ADD COLUMN category TEXT NOT NULL DEFAULT '';
  ALTER TABLE note_uses ADD COLUMN found TEXT NOT NULL DEFAULT 'auto';
  `,
  `
  -- The user's own name for a model.
  ALTER TABLE models ADD COLUMN alias TEXT;
  `,
  `
  -- own: the user runs this server. Only asked for custom servers with an internet address.
  ALTER TABLE connections ADD COLUMN own INTEGER;
  UPDATE connections SET own = 1 WHERE type = 'custom';
  -- What the running server says. It wins over any other value.
  ALTER TABLE models ADD COLUMN live_context INTEGER;
  -- Permission now covers a whole tool server. Older ones were given for single tools, so they are not widened.
  DROP TABLE allowed_tools;
  ALTER TABLE mcp_servers ADD COLUMN mode TEXT NOT NULL DEFAULT 'ask';
  ALTER TABLE projects ADD COLUMN edits TEXT NOT NULL DEFAULT 'ask';
  ALTER TABLE projects ADD COLUMN shell TEXT NOT NULL DEFAULT 'ask';
  UPDATE projects SET edits = 'always' WHERE mode IN ('edits', 'list');
  -- The list only counted in one of the old modes.
  UPDATE projects SET commands = '[]' WHERE mode != 'list';
  ALTER TABLE projects DROP COLUMN mode;
  ALTER TABLE messages ADD COLUMN timing TEXT;
  ALTER TABLE tasks ADD COLUMN timing TEXT;
  -- Results of tool servers, which the engine never sees itself. Kept, so the model sees the same conversation every time.
  CREATE TABLE tool_results (task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, call_id TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY (task_id, call_id)) STRICT;
  -- The user's own servers were counted as cloud when their address was on the internet.
  UPDATE model_calls SET local = 1 WHERE model_ref IN (SELECT m.id FROM models m JOIN connections c ON c.id = m.connection_id WHERE c.own = 1);
  DELETE FROM spending WHERE cost IS NULL AND task_id IN (SELECT task_id FROM model_calls) AND task_id NOT IN (SELECT task_id FROM model_calls WHERE local = 0);
  UPDATE task_stats SET outside = 0 WHERE outside = 1 AND task_id IN (SELECT task_id FROM model_calls WHERE role = 'main') AND task_id NOT IN (SELECT task_id FROM model_calls WHERE role = 'main' AND local = 0)
    AND task_id NOT IN (SELECT task_id FROM findings WHERE status IN ('sent', 'changed')) AND task_id NOT IN (SELECT task_id FROM help_requests WHERE answers != '[]');
  `,
  `
  -- Kept apart from the model list, which changes with what the server offers at the moment.
  CREATE TABLE model_setup (connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE, model_id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY (connection_id, model_id)) STRICT;
  ALTER TABLE connections ADD COLUMN vpn INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE connections ADD COLUMN first_seconds INTEGER;
  ALTER TABLE connections ADD COLUMN idle_seconds INTEGER;

  -- Notes without a project are general lessons. SQLite cannot make a column optional, so the table is built again.
  CREATE TABLE project_notes_new (
    id INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT REFERENCES projects(id) ON DELETE CASCADE, task_id TEXT, at INTEGER NOT NULL, origin TEXT NOT NULL,
    situation TEXT NOT NULL, wrong TEXT NOT NULL, worked TEXT NOT NULL, evidence TEXT NOT NULL, files TEXT NOT NULL, sources TEXT NOT NULL,
    enabled INTEGER NOT NULL, edited INTEGER NOT NULL DEFAULT 0, flag TEXT NOT NULL DEFAULT '', category TEXT NOT NULL DEFAULT '',
    approved INTEGER NOT NULL DEFAULT 1, tags TEXT NOT NULL DEFAULT '{}', trusted_at INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  INSERT INTO project_notes_new (id, project_id, task_id, at, origin, situation, wrong, worked, evidence, files, sources, enabled, edited, flag, category)
    SELECT id, project_id, task_id, at, origin, situation, wrong, worked, evidence, files, sources, enabled, edited, flag, category FROM project_notes;
  -- A number is never used twice, because tasks remember which notes they had.
  DELETE FROM sqlite_sequence WHERE name = 'project_notes_new';
  INSERT INTO sqlite_sequence (name, seq) SELECT 'project_notes_new', seq FROM sqlite_sequence WHERE name = 'project_notes';
  DROP TABLE project_notes;
  ALTER TABLE project_notes_new RENAME TO project_notes;
  CREATE INDEX project_notes_project ON project_notes(project_id);

  ALTER TABLE task_stats ADD COLUMN steps_alone INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_stats ADD COLUMN steps_helped INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_stats ADD COLUMN steps_handed INTEGER NOT NULL DEFAULT 0;
  -- Tasks whose results the user reset. Undoing or continuing one later must not bring them back.
  CREATE TABLE forgotten_stats (task_id TEXT PRIMARY KEY) STRICT;

  ALTER TABLE tasks ADD COLUMN planner TEXT NOT NULL DEFAULT 'null';
  ALTER TABLE tasks ADD COLUMN parts TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tasks ADD COLUMN design TEXT NOT NULL DEFAULT 'null';
  ALTER TABLE reviews ADD COLUMN design_version INTEGER;
  CREATE TABLE designs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, version INTEGER NOT NULL, at INTEGER NOT NULL, file TEXT, text TEXT NOT NULL, UNIQUE (task_id, version)) STRICT;
  CREATE TABLE design_findings (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, cycle INTEGER NOT NULL, number INTEGER NOT NULL, round INTEGER NOT NULL, version INTEGER NOT NULL,
    severity TEXT NOT NULL, section TEXT NOT NULL, requirement TEXT NOT NULL, failure TEXT NOT NULL, fix TEXT NOT NULL, test TEXT NOT NULL, models TEXT NOT NULL,
    answer TEXT, answer_section TEXT NOT NULL DEFAULT '', answer_text TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, verdict TEXT NOT NULL DEFAULT '',
    code_file TEXT NOT NULL DEFAULT '', test_file TEXT NOT NULL DEFAULT '', test_name TEXT NOT NULL DEFAULT '', code_ok INTEGER, code_why TEXT NOT NULL DEFAULT '', UNIQUE (task_id, number)
  ) STRICT;
  `,
  `
  -- The old limits for thinking stopped local models in the middle of hard tasks. Values the user chose are kept.
  UPDATE settings SET value = json_set(value, '$.brain.thinkingTokens', 60000) WHERE key = 'app' AND json_extract(value, '$.brain.thinkingTokens') = 20000;
  UPDATE settings SET value = json_set(value, '$.brain.thinkingMinutes', 60) WHERE key = 'app' AND json_extract(value, '$.brain.thinkingMinutes') = 10;
  `,
  `
  -- For the log in the task screen: what a provider said, and how much of a request the server had read before.
  ALTER TABLE model_calls ADD COLUMN cached INTEGER;
  ALTER TABLE model_calls ADD COLUMN detail TEXT NOT NULL DEFAULT '';
  `,
  `
  -- Rescue mode replaces the reviewers (docs/DECISIONS.md, D26). The first chosen reviewer becomes the rescue model.
  ALTER TABLE projects ADD COLUMN rescue TEXT;
  UPDATE projects SET rescue = json_extract(reviewers, '$[0]');
  ALTER TABLE projects DROP COLUMN reviewers;
  -- What reviewers said in older tasks stays in its tables, but is no longer shown.
  ALTER TABLE tasks ADD COLUMN rescue TEXT NOT NULL DEFAULT 'null';
  UPDATE tasks SET rescue = coalesce(json_extract(reviewers, '$[0]'), 'null');
  ALTER TABLE tasks ADD COLUMN final TEXT NOT NULL DEFAULT 'null';
  CREATE TABLE rescues (
    id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, rule TEXT NOT NULL, why TEXT NOT NULL, model TEXT NOT NULL, state TEXT NOT NULL,
    report TEXT NOT NULL DEFAULT '', answer TEXT NOT NULL DEFAULT 'null', message TEXT NOT NULL DEFAULT '', problem TEXT NOT NULL DEFAULT '', restored TEXT NOT NULL DEFAULT 'null',
    -- The calls that belong to it, for its cost.
    first_call INTEGER NOT NULL, last_call INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX rescues_task ON rescues(task_id);
  ALTER TABLE task_stats ADD COLUMN rescues INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_stats ADD COLUMN rescued INTEGER NOT NULL DEFAULT 0;
  UPDATE settings SET value = json_remove(value, '$.brain.fileEdits', '$.brain.helpRounds', '$.brain.helpRequests', '$.brain.editsPerReview', '$.brain.designReview') WHERE key = 'app';
  `,
  // Earlier tasks ran their commands without a sandbox.
  `ALTER TABLE tasks ADD COLUMN sandboxed INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE projects ADD COLUMN run TEXT NOT NULL DEFAULT '';`,
  // The sandbox is always used, so there is nothing to show or to choose.
  `ALTER TABLE tasks DROP COLUMN sandboxed;
  ALTER TABLE projects DROP COLUMN run;
  CREATE TABLE tryouts (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, at INTEGER NOT NULL, command TEXT NOT NULL, checks TEXT NOT NULL, found TEXT NOT NULL DEFAULT '[]', state TEXT NOT NULL DEFAULT 'running', digest TEXT NOT NULL DEFAULT '', looked TEXT);
  CREATE TABLE task_pictures (id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE, tryout_id INTEGER NOT NULL, call_id TEXT NOT NULL, note TEXT NOT NULL);
  CREATE INDEX task_pictures_call ON task_pictures (task_id, call_id);
  CREATE INDEX tryouts_task ON tryouts (task_id);`,
  // What the user decided or ordered during a task, sites that are always allowed, and which files a visual test saw.
  `ALTER TABLE tasks ADD COLUMN rules TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE projects ADD COLUMN sites TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE tryouts ADD COLUMN files TEXT NOT NULL DEFAULT '{}';`,
  // Packages for the project got a permission of their own.
  "ALTER TABLE projects ADD COLUMN packages TEXT NOT NULL DEFAULT 'ask';",
  // The clean test in Windows Sandbox was removed.
  "DELETE FROM settings WHERE key = 'clean';",
  // The user may open the internet for the commands of a project.
  'ALTER TABLE projects ADD COLUMN online INTEGER NOT NULL DEFAULT 0;'
]

export type Row = Record<string, any>

export class Db {
  readonly raw: DatabaseSync

  constructor(file: string, migrations: string[] = MIGRATIONS) {
    this.raw = new DatabaseSync(file)
    try { this.migrate(file, migrations) } catch (error) { this.raw.close(); throw error }
  }

  private migrate(file: string, migrations: string[]): void {
    this.raw.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; PRAGMA foreign_keys = ON; PRAGMA secure_delete = ON;')
    const version = this.get('PRAGMA user_version')!.user_version as number
    if (version > migrations.length) throw new Error('This data was created by a newer version of Zorqel. Please install the newest version to open it.')
    if (version > 0 && version < migrations.length && existsSync(file)) {
      this.raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
      copyFileSync(file, `${file}.before-v${migrations.length}`)
    }
    for (let v = version; v < migrations.length; v++) {
      this.transaction(() => {
        this.raw.exec(migrations[v]!)
        this.raw.exec(`PRAGMA user_version = ${v + 1}`)
      })
    }
  }

  get(sql: string, ...args: SQLInputValue[]): Row | undefined { return this.raw.prepare(sql).get(...args) as Row | undefined }
  all(sql: string, ...args: SQLInputValue[]): Row[] { return this.raw.prepare(sql).all(...args) as Row[] }
  run(sql: string, ...args: SQLInputValue[]): void { this.raw.prepare(sql).run(...args) }

  transaction<T>(work: () => T): T {
    this.raw.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.raw.exec('COMMIT')
      return result
    } catch (error) {
      this.raw.exec('ROLLBACK')
      throw error
    }
  }

  close(): void { this.raw.close() }
}
