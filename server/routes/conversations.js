import { Router } from 'express';
import {
  createConversation,
  deleteConversation,
  getConversation,
  getMentors,
  getMessages,
  listConversations,
  replaceMentors,
  addMentors,
  deleteMentor,
  updateConversation,
  updateMentor,
  getRoundCandidates,
  countOpenRoundChoices,
  getDiscardedCandidates,
} from '../db.js';
import { MAX_MENTORS } from '../constants.js';
import { conversationLog, debugLog } from '../debug.js';
import { listModels } from '../openrouter.js';
import { isConversationBusy } from '../locks.js';
import { trashVault } from '../notes.js';

const router = Router();

function handle(fn) {
  return (req, res, next) => {
    try {
      const out = fn(req, res, next);
      if (out && typeof out.then === 'function') out.catch(next);
    } catch (err) {
      next(err);
    }
  };
}

function pendingFromRound(round) {
  return round.filter((c) => c.status === 'pending');
}

function busyIfInFlight(id, res) {
  if (!isConversationBusy(id)) return false;
  res.status(409).json({
    error:
      'Ya hay un turno en curso en esta sala. Espera a que terminen los sofistas.',
  });
  return true;
}

router.get(
  '/',
  handle((_req, res) => {
    const conversations = listConversations();
    debugLog('conversations.list', { count: conversations.length });
    res.json({ conversations });
  })
);

router.post(
  '/',
  handle((req, res) => {
    const { title, language, project_id } = req.body || {};
    const conversation = createConversation({ title, language, project_id });
    conversationLog(conversation.id, 'conversation.created', {
      title: conversation.title,
      language: conversation.language,
    });
    res.status(201).json({ conversation });
  })
);

router.get(
  '/:id',
  handle((req, res) => {
    const id = Number(req.params.id);
    const conversation = getConversation(id);
    if (!conversation) {
      conversationLog(id, 'conversation.get', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const mentors = getMentors(id);
    const messages = getMessages(id);
    const roundCandidates = getRoundCandidates(id);
    const pendingCandidates = pendingFromRound(roundCandidates);
    const discardedCandidates = getDiscardedCandidates(id);
    conversationLog(id, 'conversation.get', {
      found: true,
      mentorCount: mentors.length,
      messageCount: messages.length,
      pendingCount: pendingCandidates.length,
      roundCount: roundCandidates.length,
      discardedCount: discardedCandidates.length,
    });
    res.json({
      conversation,
      mentors,
      messages,
      roundCandidates,
      pendingCandidates,
      discardedCandidates,
      deliberating: isConversationBusy(id),
    });
  })
);

router.patch(
  '/:id',
  handle((req, res) => {
    const id = Number(req.params.id);
    if (busyIfInFlight(id, res)) return;
    const conversation = updateConversation(id, req.body || {});
    if (!conversation) {
      conversationLog(id, 'conversation.update', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    conversationLog(id, 'conversation.updated', {
      title: conversation.title,
      language: conversation.language,
    });
    res.json({ conversation });
  })
);

router.delete(
  '/:id',
  handle((req, res) => {
    const id = Number(req.params.id);
    if (busyIfInFlight(id, res)) return;
    const result = deleteConversation(id);
    if (result.changes === 0) {
      conversationLog(id, 'conversation.delete', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    trashVault({ kind: 'conversation', id });
    conversationLog(id, 'conversation.deleted', {});
    res.json({ ok: true });
  })
);

router.put(
  '/:id/mentors',
  handle((req, res) => {
    const id = Number(req.params.id);
    if (busyIfInFlight(id, res)) return;
    const conversation = getConversation(id);
    if (!conversation) {
      conversationLog(id, 'mentors.replace', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const openChoices = countOpenRoundChoices(id);
    if (openChoices > 0) {
      conversationLog(id, 'mentors.replace', {
        rejected: 'open_round',
        openChoices,
      });
      return res.status(409).json({
        error:
          'Hay opiniones por revisar. Elige las que quieras o Continuar antes de cambiar sofistas.',
        roundCandidates: getRoundCandidates(id),
      });
    }
    const mentorsInput = Array.isArray(req.body?.mentors) ? req.body.mentors : [];
    if (mentorsInput.length === 0) {
      conversationLog(id, 'mentors.replace', { rejected: 'empty' });
      return res.status(400).json({ error: 'Selecciona al menos un sofista' });
    }
    for (const m of mentorsInput) {
      if (!m?.model_id) {
        conversationLog(id, 'mentors.replace', { rejected: 'missing_model_id' });
        return res.status(400).json({ error: 'Cada sofista necesita model_id' });
      }
    }
    if (mentorsInput.length > MAX_MENTORS) {
      conversationLog(id, 'mentors.replace', { rejected: 'too_many' });
      return res.status(400).json({
        error: `Máximo ${MAX_MENTORS} sofistas por sala`,
      });
    }
    const mentors = replaceMentors(id, mentorsInput);
    conversationLog(id, 'mentors.replaced', {
      mentors: mentors.map((m) => ({
        id: m.id,
        name: m.name,
        model_id: m.model_id,
        reasoning_effort: m.reasoning_effort,
      })),
    });
    res.json({
      mentors,
      discardedCandidates: getDiscardedCandidates(id),
    });
  })
);

router.post(
  '/:id/mentors',
  handle((req, res) => {
    const id = Number(req.params.id);
    if (busyIfInFlight(id, res)) return;
    const conversation = getConversation(id);
    if (!conversation) {
      conversationLog(id, 'mentors.add', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const mentorsInput = Array.isArray(req.body?.mentors) ? req.body.mentors : [];
    if (mentorsInput.length === 0) {
      conversationLog(id, 'mentors.add', { rejected: 'empty' });
      return res.status(400).json({ error: 'Selecciona al menos un sofista' });
    }
    for (const m of mentorsInput) {
      if (!m?.model_id) {
        conversationLog(id, 'mentors.add', { rejected: 'missing_model_id' });
        return res.status(400).json({ error: 'Cada sofista necesita model_id' });
      }
    }
    // Invitar suma sofistas; no sustituye el consejo ni se bloquea por ronda abierta.
    const mentors = addMentors(id, mentorsInput);
    conversationLog(id, 'mentors.added', {
      mentors: mentors.map((m) => ({
        id: m.id,
        name: m.name,
        model_id: m.model_id,
        reasoning_effort: m.reasoning_effort,
      })),
    });
    const round = getRoundCandidates(id);
    res.json({
      mentors,
      roundCandidates: round,
      pendingCandidates: pendingFromRound(round),
      discardedCandidates: getDiscardedCandidates(id),
    });
  })
);

router.patch(
  '/:id/mentors/:mentorId',
  handle((req, res) => {
    const conversationId = Number(req.params.id);
    if (busyIfInFlight(conversationId, res)) return;
    const mentorId = Number(req.params.mentorId);
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'mentor.rename', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const body = req.body || {};
    const hasName = Object.prototype.hasOwnProperty.call(body, 'name');
    const hasEffort = Object.prototype.hasOwnProperty.call(
      body,
      'reasoning_effort'
    );
    if (!hasName && !hasEffort) {
      return res.status(400).json({ error: 'Nada que actualizar' });
    }
    if (hasName && !String(body.name || '').trim()) {
      conversationLog(conversationId, 'mentor.rename', {
        rejected: 'empty_name',
        mentorId,
      });
      return res.status(400).json({ error: 'El nombre es obligatorio' });
    }
    const mentor = updateMentor(mentorId, conversationId, {
      ...(hasName ? { name: body.name } : {}),
      ...(hasEffort ? { reasoning_effort: body.reasoning_effort } : {}),
    });
    if (!mentor) {
      conversationLog(conversationId, 'mentor.rename', {
        found: false,
        mentorId,
      });
      return res.status(404).json({ error: 'Sofista no encontrado' });
    }
    conversationLog(conversationId, 'mentor.updated', {
      mentorId: mentor.id,
      name: mentor.name,
      model_id: mentor.model_id,
      reasoning_effort: mentor.reasoning_effort,
    });
    res.json({ mentor });
  })
);

router.delete(
  '/:id/mentors/:mentorId',
  handle((req, res) => {
    const conversationId = Number(req.params.id);
    if (busyIfInFlight(conversationId, res)) return;
    const mentorId = Number(req.params.mentorId);
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'mentor.delete', { found: false });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const result = deleteMentor(conversationId, mentorId);
    if (!result) {
      conversationLog(conversationId, 'mentor.delete', {
        found: false,
        mentorId,
      });
      return res.status(404).json({ error: 'Sofista no encontrado' });
    }
    conversationLog(conversationId, 'mentor.deleted', { mentorId });
    const round = result.roundCandidates;
    res.json({
      mentors: result.mentors,
      roundCandidates: round,
      pendingCandidates: pendingFromRound(round),
      discardedCandidates: getDiscardedCandidates(conversationId),
      messages: getMessages(conversationId),
    });
  })
);

export default router;

export async function modelsHandler(req, res) {
  try {
    const q = req.query.q || '';
    const models = await listModels(q);
    debugLog('models.list', { query: q, count: models.length });
    res.json({ models });
  } catch (err) {
    debugLog('models.list.error', {
      error: err.message,
      status: err.status || 500,
    });
    res.status(err.status || 500).json({ error: err.message });
  }
}
