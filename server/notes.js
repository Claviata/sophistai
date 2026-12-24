import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { latestNoteRevision, recordNoteRevision } from './db.js';
import { rootDir } from './env.js';

/**
 * Hypomnémata: a folder of linked Markdown notes per project, or per room when
 * it has no project. The files are the truth, so they can be edited with
 * Obsidian or any editor; the database only remembers earlier versions.
 */
export const notesRoot =
  process.env.SOPHISTAI_NOTES_PATH || path.join(rootDir, 'data', 'notas');

export const NOTES_SOURCE = 'Hypomnémata';

/** Obsidian's own name for it, and it hides folders that start with a dot. */
const TRASH = '.trash';
const MAX_TITLE_CHARS = 80;
const MAX_RESULT_CHARS = 20_000;
const MAX_MATCHES = 8;

/** A title that is safe as a file name and inside [[ ]]. May come out empty. */
export function noteTitle(raw) {
  const clean = String(raw ?? '')
    .normalize('NFC')
    .replace(/[\\/:*?"<>|#^[\]\p{Cc}]+/gu, ' ')
    .replace(/\.md\s*$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/^[\s.]+/, '');
  return [...clean].slice(0, MAX_TITLE_CHARS).join('').trim();
}

export function noteKey(title) {
  return noteTitle(title).toLowerCase();
}

function vaultKey({ kind, id }) {
  return `${kind === 'project' ? 'escuela' : 'sala'}-${id}`;
}

/** Found by its id, so renaming a school does not lose its folder. */
function findVault(scope) {
  const key = vaultKey(scope);
  let names = [];
  try {
    names = fs.readdirSync(notesRoot);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  const name = names.find((n) => n === key || n.startsWith(`${key}-`));
  return name ? path.join(notesRoot, name) : null;
}

/** Where the notes are, or will be once there is one. */
export function vaultPath(scope) {
  const slug = noteTitle(scope.name).toLowerCase().replaceAll(' ', '-');
  return (
    findVault(scope) ||
    path.join(notesRoot, slug ? `${vaultKey(scope)}-${slug}` : vaultKey(scope))
  );
}

function readNote(file) {
  const raw = fs.readFileSync(file, 'utf8');
  return {
    title: path.basename(file, '.md').normalize('NFC'),
    file,
    content: raw.trim(),
    version: crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16),
    updated_at: fs.statSync(file).mtime.toISOString(),
  };
}

/** Latest first. */
export function listNotes(scope) {
  const vault = findVault(scope);
  if (!vault) return [];
  return fs
    .readdirSync(vault, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith('.md') && !e.name.startsWith('.'))
    .map((e) => readNote(path.join(vault, e.name)))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
}

export function findNote(notes, title) {
  const key = noteKey(title);
  return notes.find((note) => noteKey(note.title) === key) || null;
}

function linksOf(content) {
  return [...content.matchAll(/\[\[([^\]|#^\n]+)[^\]\n]*\]\]/g)].map((m) =>
    noteKey(m[1])
  );
}

/** Titles of the notes this one points to, and of those that point to it. */
export function relatedNotes(notes, note) {
  const own = noteKey(note.title);
  const targets = new Set(linksOf(note.content));
  const others = notes.filter((other) => noteKey(other.title) !== own);
  return {
    links: others.filter((o) => targets.has(noteKey(o.title))).map((o) => o.title),
    backlinks: others
      .filter((o) => linksOf(o.content).includes(own))
      .map((o) => o.title),
  };
}

/** An edit made outside the app has no version yet: keep it before it goes. */
function keepOutsideEdit(scope, note) {
  if (latestNoteRevision(scope, note.title)?.content !== note.content) {
    recordNoteRevision(scope, note.title, {
      content: note.content,
      author: 'user',
    });
  }
}

/**
 * Write a note. Returns null when baseVersion is no longer what is on disk, so
 * neither the scribe nor the user overwrites the other unseen.
 */
export function saveNote(
  scope,
  title,
  { content, author, modelId = null, baseVersion = null }
) {
  const existing = findNote(listNotes(scope), title);
  if ((existing?.version ?? null) !== (baseVersion ?? null)) return null;
  if (existing?.content === content) return existing;
  if (existing) keepOutsideEdit(scope, existing);

  const vault = vaultPath(scope);
  fs.mkdirSync(vault, { recursive: true });
  const file = existing?.file || path.join(vault, `${noteTitle(title)}.md`);
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, `${content}\n`);
  fs.renameSync(tmp, file);

  const saved = readNote(file);
  recordNoteRevision(scope, saved.title, { content, author, modelId });
  return saved;
}

function moveToTrash(from, name) {
  const trash = path.join(notesRoot, TRASH);
  fs.mkdirSync(trash, { recursive: true });
  fs.renameSync(from, path.join(trash, `${Date.now()}-${name}`));
}

export function trashNote(note) {
  moveToTrash(note.file, path.basename(note.file));
}

/** The project or room is gone. Its files stay in the trash folder. */
export function trashVault(scope) {
  const vault = findVault(scope);
  if (vault) moveToTrash(vault, path.basename(vault));
}

function fold(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function searchNotes(notes, query) {
  const titles = `Notes: ${notes.map((n) => `[[${n.title}]]`).join(', ')}`;
  const terms = fold(query).match(/[\p{L}\p{N}]{2,}/gu);
  if (!terms) return titles;
  const hits = (text) => terms.filter((term) => fold(text).includes(term)).length;
  const found = notes
    .map((note) => ({
      note,
      score: hits(note.title) * 3 + hits(note.content),
      lines: note.content
        .split('\n')
        .filter((line) => hits(line))
        .sort((a, b) => hits(b) - hits(a))
        .slice(0, 3),
    }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_MATCHES);
  if (found.length === 0) return `No note mentions that. ${titles}`;
  return found
    .map(({ note, lines }) =>
      [`[[${note.title}]]`, ...lines.map((l) => `  ${l.trim().slice(0, 240)}`)].join('\n')
    )
    .join('\n\n');
}

function openNote(notes, note) {
  const { backlinks } = relatedNotes(notes, note);
  const from = backlinks.length
    ? `\n\nLinked from: ${backlinks.map((t) => `[[${t}]]`).join(', ')}`
    : '';
  return `# ${note.title}\n\n${note.content}${from}`;
}

const stringArg = (name, description) => ({
  type: 'object',
  properties: { [name]: { type: 'string', description } },
  required: [name],
});

export const NOTE_TOOLS = [
  {
    type: 'function',
    function: {
      name: 'search_notes',
      description:
        'Search the notes kept from earlier conversations. Returns matching titles with the lines that match. An empty query lists every title.',
      parameters: stringArg('query', 'A few key words'),
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_note',
      description:
        'Open one note in full by its title. [[Title]] inside a note points to another note you can open.',
      parameters: stringArg('title', 'The title, as search_notes gives it'),
    },
  },
];

function callNoteTool(scope, name, argumentsJson) {
  const source = { server: NOTES_SOURCE };
  let args;
  try {
    args = JSON.parse(argumentsJson || '{}') || {};
  } catch (err) {
    return { text: `Error: ${err.message}`, trace: { ...source, tool: name, ok: false } };
  }
  const notes = listNotes(scope);
  if (name === 'search_notes') {
    const query = String(args.query ?? '').trim();
    return {
      text: searchNotes(notes, query),
      trace: {
        ...source,
        tool: query ? `búsqueda «${query.slice(0, 60)}»` : 'índice',
        ok: true,
      },
    };
  }
  const note = findNote(notes, args.title);
  return {
    text: note
      ? openNote(notes, note)
      : `Error: there is no such note. ${searchNotes(notes, '')}`,
    trace: {
      ...source,
      tool: `nota «${note?.title ?? noteTitle(args.title)}»`,
      ok: Boolean(note),
    },
  };
}

/**
 * Let the sofistas look the notes up, next to whatever MCP tools the room has.
 * Nothing is offered while there are no notes.
 */
export function withNoteTools(toolbox, scope) {
  if (listNotes(scope).length === 0) return toolbox;
  const own = new Set(NOTE_TOOLS.map((tool) => tool.function.name));
  return {
    tools: [...NOTE_TOOLS, ...(toolbox?.tools || [])],
    async call(name, argumentsJson) {
      if (!own.has(name) && toolbox) return toolbox.call(name, argumentsJson);
      const { text, trace } = own.has(name)
        ? callNoteTool(scope, name, argumentsJson)
        : {
            text: `Error: there is no tool named ${name}`,
            trace: { server: '', tool: String(name), ok: false },
          };
      // Reading a note twice does no harm, so a failed answer can be retried.
      return { text: text.slice(0, MAX_RESULT_CHARS), trace, repeatable: true };
    },
  };
}
