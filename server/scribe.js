import {
  getConversation,
  getUnscribedMessages,
  markScribed,
  memoryScope,
} from './db.js';
import { conversationLog } from './debug.js';
import {
  findNote,
  listNotes,
  noteKey,
  noteTitle,
  saveNote,
} from './notes.js';
import { scribeCompletion } from './openrouter.js';

/** What the scribe reads each time, about 15,000 tokens. Latest notes first. */
const MAX_NOTES_CHARS = 60_000;

/**
 * One queue per folder of notes: rooms of the same project share it, and two scribes
 * writing at once would lose one of the two updates.
 */
const queues = new Map();
const lastErrors = new Map();

function scopeKey(scope) {
  return `${scope.kind}:${scope.id}`;
}

export function scribeStatus(scope) {
  const key = scopeKey(scope);
  return { running: queues.has(key), error: lastErrors.get(key) || '' };
}

function splitByBudget(notes) {
  const shown = [];
  const hidden = [];
  let left = MAX_NOTES_CHARS;
  for (const note of notes) {
    left -= note.content.length;
    (left >= 0 ? shown : hidden).push(note);
  }
  return { shown, hidden };
}

async function writeNotes(conversationId, key, options) {
  // The user may edit a note while the scribe writes: read them again once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const conversation = getConversation(conversationId);
    if (!conversation) return;
    const scope = memoryScope(conversation);
    // Moved to other notes, or scribe turned off, while waiting in line.
    if (scopeKey(scope) !== key || !scope.scribeModelId) return;
    const messages = getUnscribedMessages(conversation, options);
    if (messages.length === 0) return;

    const before = listNotes(scope);
    const { shown, hidden } = splitByBudget(before);
    const { written, usage } = await scribeCompletion({
      model: scope.scribeModelId,
      language: conversation.language,
      notes: shown,
      otherTitles: hidden.map((note) => note.title),
      messages: messages.map((m) => ({ ...m, images: m.attachments })),
    });

    const after = getConversation(conversationId);
    if (!after || scopeKey(memoryScope(after)) !== key) return;

    const updates = new Map(
      written
        .filter((note) => noteTitle(note.title))
        .map((note) => [noteKey(note.title), note])
    );
    // Nothing is awaited from here on: all the notes are saved, or none.
    const now = listNotes(scope);
    const versionIn = (notes, title) => findNote(notes, title)?.version ?? null;
    const changed = [...updates.values()].some(
      ({ title }) => versionIn(before, title) !== versionIn(now, title)
    );
    if (changed) continue;

    for (const { title, content } of updates.values()) {
      const unseen = findNote(hidden, title);
      saveNote(scope, title, {
        content: unseen ? `${unseen.content}\n\n${content}` : content,
        author: 'scribe',
        modelId: scope.scribeModelId,
        baseVersion: versionIn(now, title),
      });
    }
    markScribed(conversationId, messages.at(-1).id);
    conversationLog(conversationId, 'scribe.saved', {
      messageCount: messages.length,
      notes: [...updates.values()],
      usage,
    });
    return;
  }
  throw new Error('Las notas cambiaron mientras el escribano escribía');
}

/** Never rejects: a failing scribe must not take the conversation with it. */
export function runScribe(conversationId, options = {}) {
  const conversation = getConversation(conversationId);
  if (!conversation) return Promise.resolve();
  const scope = memoryScope(conversation);
  if (!scope.scribeModelId) return Promise.resolve();
  if (getUnscribedMessages(conversation, options).length === 0) {
    return Promise.resolve();
  }

  const key = scopeKey(scope);
  const run = (queues.get(key) || Promise.resolve())
    .then(() => writeNotes(conversationId, key, options))
    .then(
      () => lastErrors.delete(key),
      (err) => {
        lastErrors.set(key, err.message);
        conversationLog(conversationId, 'scribe.error', { error: err.message });
      }
    )
    .finally(() => {
      if (queues.get(key) === run) queues.delete(key);
    });
  queues.set(key, run);
  return run;
}
