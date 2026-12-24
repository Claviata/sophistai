import { Router } from 'express';
import {
  getConversation,
  getMemory,
  getProject,
  listMemoryRevisions,
  memoryScope,
  saveMemory,
} from '../db.js';
import { runScribe, scribeStatus } from '../scribe.js';

const router = Router({ mergeParams: true });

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
    memory: getMemory(scope),
    scribe: { model_id: scope.scribeModelId, ...scribeStatus(scope) },
  };
}

router.get('/', (_req, res) => {
  res.json(memoryPayload(res.locals.scope));
});

router.put('/', (req, res) => {
  const { scope } = res.locals;
  const saved = saveMemory(scope, {
    content: String(req.body?.content ?? '').trim(),
    author: 'user',
    baseRevisionId: req.body?.base_revision_id ?? null,
  });
  if (!saved) {
    return res.status(409).json({
      error:
        'El escribano actualizó el cuaderno mientras lo editabas. Copia tus cambios y vuelve a abrirlo.',
    });
  }
  res.json(memoryPayload(scope));
});

router.get('/revisions', (_req, res) => {
  res.json({ revisions: listMemoryRevisions(res.locals.scope) });
});

router.get('/AGENTS.md', (_req, res) => {
  const { conversation, scope } = res.locals;
  const project =
    scope.kind === 'project' ? getProject(conversation.project_id) : null;
  const sections = [
    `# ${project?.name || conversation.title}`,
    project?.instructions,
    getMemory(scope)?.content,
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
