import path from 'node:path';
import { Router } from 'express';
import {
  getConversation,
  getProject,
  listNoteRevisions,
  memoryScope,
} from '../db.js';
import { rootDir } from '../env.js';
import {
  findNote,
  listNotes,
  noteTitle,
  relatedNotes,
  saveNote,
  trashNote,
  vaultPath,
} from '../notes.js';
import { runScribe, scribeStatus } from '../scribe.js';

const router = Router({ mergeParams: true });
const CHANGED = {
  error:
    'La nota cambió mientras la editabas. Copia tus cambios y vuelve a abrirla.',
};
const NOT_FOUND = { error: 'Nota no encontrada' };

router.use((req, res, next) => {
  const conversation = getConversation(Number(req.params.id));
  if (!conversation) {
    return res.status(404).json({ error: 'Conversación no encontrada' });
  }
  res.locals.conversation = conversation;
  res.locals.scope = memoryScope(conversation);
  next();
});

function memoryPayload(scope) {
  return {
    scope: scope.kind,
    folder: path.relative(rootDir, vaultPath(scope)),
    notes: listNotes(scope).map(({ title, updated_at }) => ({ title, updated_at })),
    scribe: { model_id: scope.scribeModelId, ...scribeStatus(scope) },
  };
}

function notePayload(scope, note) {
  const { title, content, version, updated_at } = note;
  return {
    note: {
      title,
      content,
      version,
      updated_at,
      ...relatedNotes(listNotes(scope), note),
    },
    revisions: listNoteRevisions(scope, title),
  };
}

router.get('/', (_req, res) => {
  res.json(memoryPayload(res.locals.scope));
});

router.get('/notes/:title', (req, res) => {
  const { scope } = res.locals;
  const note = findNote(listNotes(scope), req.params.title);
  if (!note) return res.status(404).json(NOT_FOUND);
  res.json(notePayload(scope, note));
});

router.put('/notes/:title', (req, res) => {
  const { scope } = res.locals;
  const title = noteTitle(req.params.title);
  if (!title) {
    return res.status(400).json({ error: 'Ponle un título a la nota' });
  }
  const saved = saveNote(scope, title, {
    content: String(req.body?.content ?? '').trim(),
    author: 'user',
    baseVersion: req.body?.version ?? null,
  });
  if (!saved) {
    return res.status(409).json(
      req.body?.version
        ? CHANGED
        : { error: `Ya existe una nota llamada «${title}»` }
    );
  }
  res.json(notePayload(scope, saved));
});

router.delete('/notes/:title', (req, res) => {
  const note = findNote(listNotes(res.locals.scope), req.params.title);
  if (!note) return res.status(404).json(NOT_FOUND);
  trashNote(note);
  res.json({ ok: true });
});

/** All the notes in one file, for other tools. */
router.get('/AGENTS.md', (_req, res) => {
  const { conversation, scope } = res.locals;
  const project =
    scope.kind === 'project' ? getProject(conversation.project_id) : null;
  const sections = [
    `# ${scope.name}`,
    project?.instructions,
    ...listNotes(scope).map((note) => `## ${note.title}\n\n${note.content}`),
  ];
  res.attachment('AGENTS.md').type('text/markdown');
  res.send(`${sections.filter(Boolean).join('\n\n')}\n`);
});

router.post('/scribe', async (_req, res) => {
  const { conversation, scope } = res.locals;
  if (!scope.scribeModelId) {
    return res.status(400).json({ error: 'Elige primero un escribano' });
  }
  await runScribe(conversation.id, { includeChosen: true });
  res.json(memoryPayload(memoryScope(getConversation(conversation.id) || conversation)));
});

export default router;
