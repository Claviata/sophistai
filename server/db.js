import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MENTORS } from './constants.js';
import { normalizeReasoningEffort } from './reasoning.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.join(__dirname, '..');
const dataDir = path.join(rootDir, 'data');
const dbPath =
  process.env.SOPHISTAI_DB_PATH || path.join(dataDir, 'sophistai.sqlite');
const legacyDbPath = path.join(dataDir, 'sofistai.sqlite');

if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

function adoptLegacyDbFile(fromPath, toPath) {
  if (fs.existsSync(toPath) || !fs.existsSync(fromPath)) return;
  fs.renameSync(fromPath, toPath);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    const fromSide = `${fromPath}${suffix}`;
    const toSide = `${toPath}${suffix}`;
    if (fs.existsSync(fromSide) && !fs.existsSync(toSide)) {
      fs.renameSync(fromSide, toSide);
    }
  }
}

if (!process.env.SOPHISTAI_DB_PATH) {
  adoptLegacyDbFile(legacyDbPath, dbPath);
}

const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');
db.pragma('busy_timeout = 5000');

function ensureColumn(table, column, definition) {
  // table/column identifiers are hardcoded at call sites, never request input
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

db.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL DEFAULT 'Nueva sala',
    language TEXT NOT NULL DEFAULT 'es' CHECK (language IN ('es', 'en')),
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS mentors (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    model_id TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('user', 'mentor')),
    mentor_id INTEGER REFERENCES mentors(id) ON DELETE SET NULL,
    speaker_name TEXT,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS candidates (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    user_message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    mentor_id INTEGER REFERENCES mentors(id) ON DELETE SET NULL,
    mentor_name TEXT NOT NULL DEFAULT 'Mentor',
    model_id TEXT,
    message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
    content TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'selected', 'dismissed')),
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS projects (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    instructions TEXT NOT NULL DEFAULT '',
    scribe_model_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS memory_revisions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
    conversation_id INTEGER REFERENCES conversations(id) ON DELETE CASCADE,
    content TEXT NOT NULL,
    author TEXT NOT NULL CHECK (author IN ('scribe', 'user')),
    model_id TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now')),
    CHECK ((project_id IS NULL) <> (conversation_id IS NULL))
  );

  CREATE TABLE IF NOT EXISTS attachments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    message_id INTEGER REFERENCES messages(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    data BLOB NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE INDEX IF NOT EXISTS idx_memory_project ON memory_revisions(project_id);
  CREATE INDEX IF NOT EXISTS idx_memory_conversation ON memory_revisions(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_attachments_conversation ON attachments(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
  CREATE INDEX IF NOT EXISTS idx_mentors_conversation ON mentors(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_messages_conversation ON messages(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_candidates_conversation ON candidates(conversation_id);
  CREATE INDEX IF NOT EXISTS idx_candidates_user_message ON candidates(user_message_id);
`);

ensureColumn('messages', 'speaker_name', 'TEXT');
ensureColumn('mentors', 'reasoning_effort', 'TEXT');
ensureColumn(
  'conversations',
  'project_id',
  'INTEGER REFERENCES projects(id) ON DELETE SET NULL'
);
ensureColumn('conversations', 'scribe_model_id', 'TEXT');
ensureColumn('conversations', 'scribed_message_id', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('conversations', 'mcp_servers', `TEXT NOT NULL DEFAULT '[]'`);

const MENTOR_COLUMNS = `id, conversation_id, name, model_id, reasoning_effort, sort_order`;

const CANDIDATE_COLUMNS = `
  c.id, c.conversation_id, c.user_message_id, c.mentor_id, c.message_id,
  c.content, c.status, c.created_at, c.tool_trace,
  COALESCE(c.mentor_name, mentors.name, 'Sofista') AS mentor_name,
  COALESCE(c.model_id, mentors.model_id) AS model_id
`;

const CANDIDATE_FROM = `
  FROM candidates c
  LEFT JOIN mentors ON mentors.id = c.mentor_id
`;

const CANDIDATE_SELECT = `SELECT ${CANDIDATE_COLUMNS} ${CANDIDATE_FROM}`;

function parseList(json) {
  try {
    const value = JSON.parse(json || '[]');
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}

function hydrateCandidate(row) {
  return row && { ...row, tool_trace: parseList(row.tool_trace) };
}

function candidatesNeedRebuild() {
  const row = db
    .prepare(
      `SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'candidates'`
    )
    .get();
  if (!row?.sql) return false;
  const info = db.prepare(`PRAGMA table_info(candidates)`).all();
  const names = new Set(info.map((c) => c.name));
  if (!names.has('mentor_name') || !names.has('model_id') || !names.has('message_id')) {
    return true;
  }
  if (row.sql.includes("'rejected'")) return true;
  const mentorCol = info.find((c) => c.name === 'mentor_id');
  if (mentorCol && mentorCol.notnull === 1) return true;
  return false;
}

function migrateCandidatesSchema() {
  if (!candidatesNeedRebuild()) return;

  db.pragma('foreign_keys = OFF');
  try {
    const migrate = db.transaction(() => {
      db.exec(`
        CREATE TABLE candidates_new (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
          user_message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
          mentor_id INTEGER REFERENCES mentors(id) ON DELETE SET NULL,
          mentor_name TEXT NOT NULL DEFAULT 'Mentor',
          model_id TEXT,
          message_id INTEGER REFERENCES messages(id) ON DELETE SET NULL,
          content TEXT NOT NULL,
          status TEXT NOT NULL DEFAULT 'pending'
            CHECK (status IN ('pending', 'selected', 'dismissed')),
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
        INSERT INTO candidates_new
          (id, conversation_id, user_message_id, mentor_id, mentor_name, model_id,
           message_id, content, status, created_at)
        SELECT
          c.id,
          c.conversation_id,
          c.user_message_id,
          c.mentor_id,
          COALESCE(m.name, 'Mentor'),
          m.model_id,
          NULL,
          c.content,
          CASE c.status WHEN 'rejected' THEN 'dismissed' ELSE c.status END,
          c.created_at
        FROM candidates c
        LEFT JOIN mentors m ON m.id = c.mentor_id;
        DROP TABLE candidates;
        ALTER TABLE candidates_new RENAME TO candidates;
        CREATE INDEX IF NOT EXISTS idx_candidates_conversation ON candidates(conversation_id);
        CREATE INDEX IF NOT EXISTS idx_candidates_user_message ON candidates(user_message_id);
      `);

      const selected = db
        .prepare(
          `SELECT id, conversation_id, mentor_id, content
           FROM candidates WHERE status = 'selected'`
        )
        .all();
      const findMsg = db.prepare(
        `SELECT id FROM messages
         WHERE conversation_id = ?
           AND role = 'mentor'
           AND mentor_id IS ?
           AND content = ?
         ORDER BY id DESC
         LIMIT 1`
      );
      const setMsg = db.prepare(
        `UPDATE candidates SET message_id = ? WHERE id = ?`
      );
      for (const c of selected) {
        const msg = findMsg.get(c.conversation_id, c.mentor_id, c.content);
        if (msg) setMsg.run(msg.id, c.id);
      }
    });
    migrate();
  } finally {
    db.pragma('foreign_keys = ON');
  }
}

migrateCandidatesSchema();
// After the rebuild above, which recreates the table without this column.
ensureColumn('candidates', 'tool_trace', 'TEXT');

export function sweepOrphanUserMessages() {
  db.prepare(
    `DELETE FROM messages
     WHERE role = 'user'
       AND id NOT IN (SELECT user_message_id FROM candidates)`
  ).run();
}

sweepOrphanUserMessages();

// Uploads that never made it into a message.
db.prepare(`DELETE FROM attachments WHERE message_id IS NULL`).run();

export function touchConversation(id) {
  db.prepare(
    `UPDATE conversations SET updated_at = datetime('now') WHERE id = ?`
  ).run(id);
}

export function getConversation(id) {
  const row = db.prepare(`SELECT * FROM conversations WHERE id = ?`).get(id);
  return row && { ...row, mcp_servers: parseList(row.mcp_servers) };
}

export function listConversations() {
  return db
    .prepare(
      `SELECT id, title, language, project_id, created_at, updated_at
       FROM conversations
       ORDER BY updated_at DESC`
    )
    .all();
}

function badRequest(message) {
  return Object.assign(new Error(message), { status: 400 });
}

function normalizeProjectId(value) {
  if (value == null || value === '') return null;
  const project = getProject(Number(value));
  if (!project) throw badRequest('Esa escuela no existe');
  return project.id;
}

function normalizeModelId(value) {
  return String(value ?? '').trim() || null;
}

export function createConversation({
  title = 'Nueva sala',
  language = 'es',
  project_id = null,
} = {}) {
  const lang = language === 'en' ? 'en' : 'es';
  const nextTitle = String(title ?? '').trim() || 'Nueva sala';
  const result = db
    .prepare(
      `INSERT INTO conversations (title, language, project_id) VALUES (?, ?, ?)`
    )
    .run(nextTitle, lang, normalizeProjectId(project_id));
  return getConversation(result.lastInsertRowid);
}

export function updateConversation(id, patch = {}) {
  const current = getConversation(id);
  if (!current) return null;
  const { title, language } = patch;
  const nextTitle =
    title !== undefined ? String(title).trim() || current.title : current.title;
  const nextLang =
    language !== undefined
      ? language === 'en'
        ? 'en'
        : 'es'
      : current.language;
  const nextProject =
    patch.project_id !== undefined
      ? normalizeProjectId(patch.project_id)
      : current.project_id;
  const nextScribe =
    patch.scribe_model_id !== undefined
      ? normalizeModelId(patch.scribe_model_id)
      : current.scribe_model_id;
  let nextServers = current.mcp_servers;
  if (patch.mcp_servers !== undefined) {
    if (
      !Array.isArray(patch.mcp_servers) ||
      patch.mcp_servers.some((name) => typeof name !== 'string')
    ) {
      throw badRequest('mcp_servers debe ser una lista de nombres');
    }
    nextServers = [...new Set(patch.mcp_servers)];
  }
  // Another notebook now applies, so its scribe has to read this room again.
  const nextScribed =
    nextProject === current.project_id ? current.scribed_message_id : 0;
  db.prepare(
    `UPDATE conversations
     SET title = ?, language = ?, project_id = ?, scribe_model_id = ?,
         mcp_servers = ?, scribed_message_id = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    nextTitle,
    nextLang,
    nextProject,
    nextScribe,
    JSON.stringify(nextServers),
    nextScribed,
    id
  );
  return getConversation(id);
}

export function getProject(id) {
  return db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id);
}

export function listProjects() {
  return db.prepare(`SELECT * FROM projects ORDER BY name COLLATE NOCASE`).all();
}

function normalizeProjectName(value) {
  const name = String(value ?? '').trim();
  if (!name) throw badRequest('El nombre es obligatorio');
  return name;
}

export function createProject({ name, instructions = '' } = {}) {
  const result = db
    .prepare(`INSERT INTO projects (name, instructions) VALUES (?, ?)`)
    .run(normalizeProjectName(name), String(instructions ?? '').trim());
  return getProject(result.lastInsertRowid);
}

export function updateProject(id, patch = {}) {
  const current = getProject(id);
  if (!current) return null;
  db.prepare(
    `UPDATE projects
     SET name = ?, instructions = ?, scribe_model_id = ?, updated_at = datetime('now')
     WHERE id = ?`
  ).run(
    patch.name !== undefined ? normalizeProjectName(patch.name) : current.name,
    patch.instructions !== undefined
      ? String(patch.instructions ?? '').trim()
      : current.instructions,
    patch.scribe_model_id !== undefined
      ? normalizeModelId(patch.scribe_model_id)
      : current.scribe_model_id,
    id
  );
  return getProject(id);
}

/** Rooms survive without a project; the shared notebook goes with it. */
export const deleteProject = db.transaction((id) => {
  db.prepare(
    `UPDATE conversations SET project_id = NULL, scribed_message_id = 0
     WHERE project_id = ?`
  ).run(id);
  return db.prepare(`DELETE FROM projects WHERE id = ?`).run(id);
});

/**
 * Whose notebook a room writes to: its project's when it has one, else its own.
 */
export function memoryScope(conversation) {
  if (conversation.project_id) {
    const project = getProject(conversation.project_id);
    return {
      kind: 'project',
      column: 'project_id',
      id: project.id,
      scribeModelId: project.scribe_model_id,
    };
  }
  return {
    kind: 'conversation',
    column: 'conversation_id',
    id: conversation.id,
    scribeModelId: conversation.scribe_model_id,
  };
}

const MEMORY_REVISIONS_KEPT = 50;

export function getMemory(scope) {
  return (
    db
      .prepare(
        `SELECT id, content, author, model_id, created_at
         FROM memory_revisions WHERE ${scope.column} = ?
         ORDER BY id DESC LIMIT 1`
      )
      .get(scope.id) || null
  );
}

export function listMemoryRevisions(scope) {
  return db
    .prepare(
      `SELECT id, content, author, model_id, created_at
       FROM memory_revisions WHERE ${scope.column} = ?
       ORDER BY id DESC`
    )
    .all(scope.id);
}

/**
 * Append a revision. Returns null when baseRevisionId is no longer the latest,
 * so neither the scribe nor the user overwrites the other unseen.
 */
export const saveMemory = db.transaction(
  (scope, { content, author, modelId = null, baseRevisionId = null }) => {
    const latest = getMemory(scope);
    if ((latest?.id ?? null) !== (baseRevisionId ?? null)) return null;
    if ((latest?.content ?? '') === content) {
      return latest || { id: null, content: '' };
    }
    db.prepare(
      `INSERT INTO memory_revisions (${scope.column}, content, author, model_id)
       VALUES (?, ?, ?, ?)`
    ).run(scope.id, content, author, modelId);
    db.prepare(
      `DELETE FROM memory_revisions
       WHERE ${scope.column} = ? AND id NOT IN (
         SELECT id FROM memory_revisions WHERE ${scope.column} = ?
         ORDER BY id DESC LIMIT ${MEMORY_REVISIONS_KEPT}
       )`
    ).run(scope.id, scope.id);
    return getMemory(scope);
  }
);

/**
 * Messages the scribe has not read yet, leaving out any round the user can
 * still change: what is not chosen must never reach the notebook.
 * includeChosen also takes a last round whose opinions were all chosen.
 */
export function getUnscribedMessages(conversation, { includeChosen = false } = {}) {
  const messages = getMessages(conversation.id);
  const lastUser = messages.findLast((m) => m.role === 'user');
  let limit = Infinity;
  if (lastUser) {
    const statuses = db
      .prepare(`SELECT status FROM candidates WHERE user_message_id = ?`)
      .all(lastUser.id)
      .map((row) => row.status);
    const closed =
      statuses.includes('dismissed') ||
      (includeChosen &&
        statuses.length > 0 &&
        statuses.every((status) => status === 'selected'));
    if (!closed) limit = lastUser.id;
  }
  return messages.filter(
    (m) => m.id > conversation.scribed_message_id && m.id < limit
  );
}

export function markScribed(conversationId, messageId) {
  db.prepare(
    `UPDATE conversations SET scribed_message_id = ? WHERE id = ?`
  ).run(messageId, conversationId);
}

export function insertAttachment(conversationId, { name, mime, data }) {
  const result = db
    .prepare(
      `INSERT INTO attachments (conversation_id, name, mime, size, data)
       VALUES (?, ?, ?, ?, ?)`
    )
    .run(conversationId, name, mime, data.length, data);
  return { id: Number(result.lastInsertRowid), name, mime, size: data.length };
}

export function getAttachment(id, conversationId) {
  return db
    .prepare(`SELECT * FROM attachments WHERE id = ? AND conversation_id = ?`)
    .get(id, conversationId);
}

export function deleteConversation(id) {
  return db.prepare(`DELETE FROM conversations WHERE id = ?`).run(id);
}

export function getMentors(conversationId) {
  return db
    .prepare(
      `SELECT ${MENTOR_COLUMNS}
       FROM mentors
       WHERE conversation_id = ?
       ORDER BY sort_order ASC, id ASC`
    )
    .all(conversationId);
}

export function normalizeMentorInput(mentors) {
  const seen = new Set();
  const out = [];
  for (const m of mentors || []) {
    const model_id = String(m?.model_id || '').trim();
    if (!model_id || seen.has(model_id)) continue;
    seen.add(model_id);
    const item = {
      model_id,
      name: m.name,
      sort_order: m.sort_order,
    };
    if (Object.prototype.hasOwnProperty.call(m, 'reasoning_effort')) {
      item.reasoning_effort = normalizeReasoningEffort(m.reasoning_effort);
    }
    out.push(item);
  }
  return out;
}

export function replaceMentors(conversationId, mentors) {
  const items = normalizeMentorInput(mentors);
  if (items.length > MAX_MENTORS) {
    throw Object.assign(new Error(`Máximo ${MAX_MENTORS} sofistas por sala`), {
      status: 400,
    });
  }
  const replace = db.transaction((nextItems) => {
    const existing = getMentors(conversationId);
    const keep = new Set(nextItems.map((m) => m.model_id));
    const del = db.prepare(`DELETE FROM mentors WHERE id = ?`);
    for (const m of existing) {
      if (!keep.has(m.model_id)) del.run(m.id);
    }

    const insert = db.prepare(
      `INSERT INTO mentors (conversation_id, name, model_id, reasoning_effort, sort_order)
       VALUES (?, ?, ?, ?, ?)`
    );
    const update = db.prepare(
      `UPDATE mentors SET name = ?, sort_order = ? WHERE id = ?`
    );
    const updateEffort = db.prepare(
      `UPDATE mentors SET name = ?, reasoning_effort = ?, sort_order = ? WHERE id = ?`
    );
    const remaining = new Map(
      getMentors(conversationId).map((m) => [m.model_id, m])
    );

    nextItems.forEach((m, index) => {
      const name = String(m.name || `Sofista ${index + 1}`).trim() || `Sofista ${index + 1}`;
      const sort = Number.isFinite(m.sort_order) ? m.sort_order : index;
      const found = remaining.get(m.model_id);
      if (found && m.reasoning_effort === undefined) {
        update.run(name, sort, found.id);
      } else if (found) {
        updateEffort.run(name, m.reasoning_effort, sort, found.id);
      } else {
        insert.run(
          conversationId,
          name,
          m.model_id,
          m.reasoning_effort ?? null,
          sort
        );
      }
    });

    touchConversation(conversationId);
    return getMentors(conversationId);
  });
  return replace(items);
}

export function addMentors(conversationId, mentors) {
  const items = normalizeMentorInput(mentors);
  const add = db.transaction((nextItems) => {
    const existing = getMentors(conversationId);
    const have = new Set(existing.map((m) => m.model_id));
    const fresh = nextItems.filter((m) => !have.has(m.model_id));
    if (existing.length + fresh.length > MAX_MENTORS) {
      throw Object.assign(new Error(`Máximo ${MAX_MENTORS} sofistas por sala`), {
        status: 400,
      });
    }
    const insert = db.prepare(
      `INSERT INTO mentors (conversation_id, name, model_id, reasoning_effort, sort_order)
       VALUES (?, ?, ?, ?, ?)`
    );
    let sort =
      existing.reduce(
        (n, m) => Math.max(n, Number(m.sort_order) || 0),
        -1
      ) + 1;
    fresh.forEach((m) => {
      const name =
        String(m.name || `Sofista ${sort + 1}`).trim() || `Sofista ${sort + 1}`;
      insert.run(
        conversationId,
        name,
        m.model_id,
        m.reasoning_effort ?? null,
        sort
      );
      sort += 1;
    });
    touchConversation(conversationId);
    return getMentors(conversationId);
  });
  return add(items);
}

export function updateMentor(mentorId, conversationId, patch = {}) {
  const current = db
    .prepare(
      `SELECT ${MENTOR_COLUMNS}
       FROM mentors WHERE id = ? AND conversation_id = ?`
    )
    .get(mentorId, conversationId);
  if (!current) return null;
  const name =
    patch.name !== undefined ? String(patch.name).trim() : current.name;
  if (!name) {
    throw Object.assign(new Error('El nombre es obligatorio'), { status: 400 });
  }
  const reasoning_effort =
    patch.reasoning_effort !== undefined
      ? normalizeReasoningEffort(patch.reasoning_effort)
      : current.reasoning_effort;
  db.prepare(
    `UPDATE mentors SET name = ?, reasoning_effort = ?
     WHERE id = ? AND conversation_id = ?`
  ).run(name, reasoning_effort, mentorId, conversationId);
  return db
    .prepare(`SELECT ${MENTOR_COLUMNS} FROM mentors WHERE id = ?`)
    .get(mentorId);
}

export function deleteMentor(conversationId, mentorId) {
  const remove = db.transaction((convId, id) => {
    const mentor = db
      .prepare(`SELECT * FROM mentors WHERE id = ? AND conversation_id = ?`)
      .get(id, convId);
    if (!mentor) return null;
    const count = db
      .prepare(`SELECT COUNT(*) AS n FROM mentors WHERE conversation_id = ?`)
      .get(convId).n;
    if (count <= 1) {
      throw Object.assign(new Error('Debe quedar al menos un sofista'), {
        status: 400,
      });
    }
    db.prepare(
      `DELETE FROM candidates
       WHERE conversation_id = ?
         AND mentor_id = ?
         AND status = 'pending'`
    ).run(convId, id);
    db.prepare(`DELETE FROM mentors WHERE id = ? AND conversation_id = ?`).run(
      id,
      convId
    );
    touchConversation(convId);
    return {
      mentors: getMentors(convId),
      roundCandidates: getRoundCandidates(convId),
    };
  });
  return remove(conversationId, mentorId);
}

export function deleteMessage(messageId, conversationId) {
  return db
    .prepare(`DELETE FROM messages WHERE id = ? AND conversation_id = ?`)
    .run(messageId, conversationId);
}

export function getMessages(conversationId) {
  const byMessage = Map.groupBy(
    db
      .prepare(
        `SELECT id, message_id, name, mime, size FROM attachments
         WHERE conversation_id = ? AND message_id IS NOT NULL
         ORDER BY id ASC`
      )
      .all(conversationId),
    (attachment) => attachment.message_id
  );
  return db
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.mentor_id, m.content, m.created_at,
              COALESCE(m.speaker_name, mentors.name) AS mentor_name
       FROM messages m
       LEFT JOIN mentors ON mentors.id = m.mentor_id
       WHERE m.conversation_id = ?
       ORDER BY m.id ASC`
    )
    .all(conversationId)
    .map((m) => ({ ...m, attachments: byMessage.get(m.id) || [] }));
}

export const insertUserMessage = db.transaction(
  (conversationId, content, attachmentIds = []) => {
    const { lastInsertRowid } = db
      .prepare(
        `INSERT INTO messages (conversation_id, role, content)
         VALUES (?, 'user', ?)`
      )
      .run(conversationId, content);
    const attach = db.prepare(
      `UPDATE attachments SET message_id = ?
       WHERE id = ? AND conversation_id = ? AND message_id IS NULL`
    );
    for (const id of attachmentIds) {
      if (attach.run(lastInsertRowid, id, conversationId).changes !== 1) {
        throw badRequest('Una de las imágenes ya no está disponible');
      }
    }
    touchConversation(conversationId);
    return getMessages(conversationId).find((m) => m.id === lastInsertRowid);
  }
);

export function insertMentorMessage(conversationId, mentorId, content) {
  const mentor = db
    .prepare(`SELECT name FROM mentors WHERE id = ?`)
    .get(mentorId);
  const speakerName = mentor?.name || 'Sofista';
  const result = db
    .prepare(
      `INSERT INTO messages (conversation_id, role, mentor_id, speaker_name, content)
       VALUES (?, 'mentor', ?, ?, ?)`
    )
    .run(conversationId, mentorId, speakerName, content);
  touchConversation(conversationId);
  return db
    .prepare(
      `SELECT m.id, m.conversation_id, m.role, m.mentor_id, m.content, m.created_at,
              COALESCE(m.speaker_name, mentors.name) AS mentor_name
       FROM messages m
       LEFT JOIN mentors ON mentors.id = m.mentor_id
       WHERE m.id = ?`
    )
    .get(result.lastInsertRowid);
}

export function insertCandidate({
  conversationId,
  userMessageId,
  mentorId,
  content,
  toolTrace = [],
}) {
  const mentor = db
    .prepare(`SELECT name, model_id FROM mentors WHERE id = ?`)
    .get(mentorId);
  if (!mentor) {
    throw Object.assign(new Error('Sofista no encontrado'), { status: 409 });
  }
  const result = db
    .prepare(
      `INSERT INTO candidates
         (conversation_id, user_message_id, mentor_id, mentor_name, model_id, content, tool_trace, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending')`
    )
    .run(
      conversationId,
      userMessageId,
      mentorId,
      mentor.name || 'Sofista',
      mentor.model_id,
      content,
      toolTrace.length ? JSON.stringify(toolTrace) : null
    );
  return getCandidate(result.lastInsertRowid);
}

export function getPendingCandidates(conversationId, userMessageId = null) {
  if (userMessageId) {
    return db
      .prepare(
        `${CANDIDATE_SELECT}
         WHERE c.conversation_id = ?
           AND c.user_message_id = ?
           AND c.status = 'pending'
         ORDER BY c.id ASC`
      )
      .all(conversationId, userMessageId)
      .map(hydrateCandidate);
  }
  return db
    .prepare(
      `${CANDIDATE_SELECT}
       WHERE c.conversation_id = ? AND c.status = 'pending'
       ORDER BY c.id ASC`
    )
    .all(conversationId)
    .map(hydrateCandidate);
}

/**
 * Council round for the latest user message only.
 * Closed once any opinion is dismissed. Fully selected rounds stay
 * open so the user can unselect before sending the next turn.
 */
export function getRoundCandidates(conversationId) {
  const latestUser = db
    .prepare(
      `SELECT id FROM messages
       WHERE conversation_id = ? AND role = 'user'
       ORDER BY id DESC
       LIMIT 1`
    )
    .get(conversationId);
  if (!latestUser) return [];

  const statuses = db
    .prepare(
      `SELECT status FROM candidates
       WHERE conversation_id = ? AND user_message_id = ?`
    )
    .all(conversationId, latestUser.id);
  if (statuses.length === 0) return [];
  if (statuses.some((s) => s.status === 'dismissed')) return [];

  return db
    .prepare(
      `${CANDIDATE_SELECT}
       WHERE c.conversation_id = ?
         AND c.user_message_id = ?
         AND c.status IN ('pending', 'selected')
       ORDER BY c.id ASC`
    )
    .all(conversationId, latestUser.id)
    .map(hydrateCandidate);
}

export function getOpenRoundCandidates(conversationId) {
  return getRoundCandidates(conversationId);
}

export function countOpenRoundChoices(conversationId) {
  return getRoundCandidates(conversationId).filter((c) => c.status === 'pending')
    .length;
}

export function getCandidate(id) {
  return hydrateCandidate(
    db.prepare(`${CANDIDATE_SELECT} WHERE c.id = ?`).get(id)
  );
}

export function selectCandidate(candidateId, conversationId) {
  const select = db.transaction((id, convId) => {
    const candidate = getCandidate(id);
    if (!candidate) return null;
    if (Number(candidate.conversation_id) !== Number(convId)) {
      throw Object.assign(new Error('Candidata de otra conversación'), {
        status: 400,
      });
    }
    if (candidate.status !== 'pending') {
      throw new Error('Esta opinión ya no se puede elegir');
    }
    if (!candidate.mentor_id) {
      throw Object.assign(new Error('Sofista no encontrado'), { status: 409 });
    }

    const message = insertMentorMessage(
      candidate.conversation_id,
      candidate.mentor_id,
      candidate.content
    );

    db.prepare(
      `UPDATE candidates SET status = 'selected', message_id = ? WHERE id = ?`
    ).run(message.id, id);

    return {
      candidate: getCandidate(id),
      message,
      roundCandidates: getRoundCandidates(convId),
    };
  });

  return select(candidateId, conversationId);
}

export function unselectCandidate(candidateId, conversationId) {
  const unselect = db.transaction((id, convId) => {
    const candidate = getCandidate(id);
    if (!candidate) return null;
    if (Number(candidate.conversation_id) !== Number(convId)) {
      throw Object.assign(new Error('Candidata de otra conversación'), {
        status: 400,
      });
    }
    if (candidate.status !== 'selected') {
      throw new Error('Esta opinión no está elegida');
    }

    const siblings = db
      .prepare(
        `SELECT status FROM candidates
         WHERE conversation_id = ? AND user_message_id = ?`
      )
      .all(convId, candidate.user_message_id);
    if (siblings.some((s) => s.status === 'dismissed')) {
      throw new Error('La ronda ya se cerró');
    }

    if (candidate.message_id) {
      deleteMessage(candidate.message_id, convId);
    }

    db.prepare(
      `UPDATE candidates SET status = 'pending', message_id = NULL WHERE id = ?`
    ).run(id);
    touchConversation(convId);

    return {
      candidate: getCandidate(id),
      messages: getMessages(convId),
      roundCandidates: getRoundCandidates(convId),
    };
  });

  return unselect(candidateId, conversationId);
}

export function dismissPendingCandidates(conversationId) {
  const dismiss = db.transaction((convId) => {
    const round = getRoundCandidates(convId);
    const open = round.filter((c) => c.status === 'pending');
    if (open.length === 0) {
      return { dismissed: 0, roundCandidates: [] };
    }
    const result = db
      .prepare(
        `UPDATE candidates SET status = 'dismissed'
         WHERE conversation_id = ? AND user_message_id = ? AND status = 'pending'`
      )
      .run(convId, open[0].user_message_id);
    touchConversation(convId);
    return {
      dismissed: result.changes,
      rejected: result.changes,
      roundCandidates: [],
      dismissedFromUserMessageId: open[0].user_message_id,
    };
  });
  return dismiss(conversationId);
}

/**
 * Opinions set aside (dismissed) — read-only archive for the Discarded tab.
 */
export function getDiscardedCandidates(conversationId) {
  const open = getRoundCandidates(conversationId);
  const openIds = new Set(open.map((c) => c.id));

  return db
    .prepare(
      `SELECT ${CANDIDATE_COLUMNS},
              um.content AS user_prompt
       ${CANDIDATE_FROM}
       LEFT JOIN messages um ON um.id = c.user_message_id
       WHERE c.conversation_id = ?
         AND c.status = 'dismissed'
       ORDER BY c.user_message_id DESC, c.id ASC`
    )
    .all(conversationId)
    .filter((c) => !openIds.has(c.id))
    .map(hydrateCandidate);
}

export default db;
