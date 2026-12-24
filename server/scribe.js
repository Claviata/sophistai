import {
  getConversation,
  getMemory,
  getUnscribedMessages,
  markScribed,
  memoryScope,
  saveMemory,
} from './db.js';
import { conversationLog } from './debug.js';
import { scribeCompletion } from './openrouter.js';

/**
 * One queue per notebook: rooms of the same project share it, and two scribes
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

async function writeNotebook(conversationId, key, options) {
  // The user may edit the notebook while the scribe writes: read it again once.
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const conversation = getConversation(conversationId);
    if (!conversation) return;
    const scope = memoryScope(conversation);
    // Moved to another notebook, or scribe turned off, while waiting in line.
    if (scopeKey(scope) !== key || !scope.scribeModelId) return;
    const messages = getUnscribedMessages(conversation, options);
    if (messages.length === 0) return;

    const current = getMemory(scope);
    const content = await scribeCompletion({
      model: scope.scribeModelId,
      language: conversation.language,
      notebook: current?.content || '',
      messages: messages.map((m) => ({ ...m, images: m.attachments })),
    });

    const after = getConversation(conversationId);
    if (!after || scopeKey(memoryScope(after)) !== key) return;
    const saved = saveMemory(scope, {
      content,
      author: 'scribe',
      modelId: scope.scribeModelId,
      baseRevisionId: current?.id ?? null,
    });
    if (saved) {
      markScribed(conversationId, messages.at(-1).id);
      conversationLog(conversationId, 'scribe.saved', {
        revisionId: saved.id,
        messageCount: messages.length,
        content,
      });
      return;
    }
  }
  throw new Error('El cuaderno cambió mientras el escribano escribía');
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
    .then(() => writeNotebook(conversationId, key, options))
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
