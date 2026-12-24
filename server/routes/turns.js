import { Router } from 'express';
import {
  deleteMessage,
  getConversation,
  getMentors,
  getMessages,
  getRoundCandidates,
  countOpenRoundChoices,
  getDiscardedCandidates,
  insertCandidate,
  insertUserMessage,
  selectCandidate,
  unselectCandidate,
  dismissPendingCandidates,
  getMemory,
  getProject,
  memoryScope,
} from '../db.js';
import { MAX_IMAGES_PER_MESSAGE } from '../constants.js';
import { withImages } from '../images.js';
import { openToolbox } from '../mcp.js';
import { runScribe } from '../scribe.js';
import { conversationLog } from '../debug.js';
import { buildSystemPrompt, buildRoomTranscript, chatCompletion } from '../openrouter.js';
import { shouldRetryMentorError } from '../reasoning.js';
import {
  beginConversationTurn,
  endConversationTurn,
  isConversationBusy,
} from '../locks.js';

const router = Router({ mergeParams: true });

function pendingFromRound(round) {
  return round.filter((c) => c.status === 'pending');
}

function busyPayload() {
  return {
    error:
      'Ya hay un turno en curso en esta sala. Espera a que terminen los sofistas.',
  };
}

function requireIdle(conversationId, res) {
  if (!isConversationBusy(conversationId)) return false;
  res.status(409).json(busyPayload());
  return true;
}

/** What every sofista in the room shares for this turn. */
async function roomContext(conversation) {
  const context = {
    instructions: conversation.project_id
      ? getProject(conversation.project_id).instructions
      : '',
    notebook: getMemory(memoryScope(conversation))?.content || '',
    toolbox: null,
    toolErrors: [],
  };
  if (conversation.mcp_servers.length === 0) return context;
  try {
    context.toolbox = await openToolbox(conversation.mcp_servers);
    context.toolErrors = context.toolbox.errors;
  } catch (err) {
    context.toolErrors = [{ server: 'Órganon', error: err.message }];
  }
  return context;
}

function completeMentor(conversation, context, history, conversationId, userMessage, mentor) {
  const { instructions, notebook, toolbox } = context;
  const system = buildSystemPrompt({
    mentorName: mentor.name,
    language: conversation.language,
    instructions,
    hasTools: Boolean(toolbox?.tools.length),
  });
  const transcript = buildRoomTranscript(history);
  conversationLog(conversationId, 'mentor.request', {
    mentorId: mentor.id,
    mentorName: mentor.name,
    modelId: mentor.model_id,
    reasoningEffort: mentor.reasoning_effort || null,
    userMessageId: userMessage.id,
    system,
    notebook,
    transcript,
  });
  const started = Date.now();
  return chatCompletion({
    model: mentor.model_id,
    mentorName: mentor.name,
    language: conversation.language,
    messages: history,
    reasoningEffort: mentor.reasoning_effort,
    instructions,
    notebook,
    toolbox,
  }).then(({ text, trace }) => {
    conversationLog(conversationId, 'mentor.response', {
      mentorId: mentor.id,
      mentorName: mentor.name,
      modelId: mentor.model_id,
      ms: Date.now() - started,
      chars: text.length,
      content: text,
      tools: trace,
    });
    return { mentor, text, trace };
  });
}

async function fanOutMentors(mentors, conversation, context, history, conversationId, userMessage) {
  let results = await Promise.allSettled(
    mentors.map((mentor) =>
      completeMentor(conversation, context, history, conversationId, userMessage, mentor)
    )
  );
  results = await Promise.all(
    results.map(async (result, index) => {
      if (result.status === 'fulfilled') return result;
      if (!shouldRetryMentorError(result.reason)) return result;
      try {
        const value = await completeMentor(
          conversation,
          context,
          history,
          conversationId,
          userMessage,
          mentors[index]
        );
        return { status: 'fulfilled', value };
      } catch (reason) {
        return { status: 'rejected', reason };
      }
    })
  );
  return results;
}

router.post('/turns', async (req, res) => {
  const conversationId = Number(req.params.id);
  try {
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'turn.rejected', {
        reason: 'not_found',
      });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }

    const content = String(req.body?.content || '').trim();
    const attachmentIds = [
      ...new Set([].concat(req.body?.attachment_ids ?? []).map(Number)),
    ];
    if (attachmentIds.length > MAX_IMAGES_PER_MESSAGE) {
      return res.status(400).json({
        error: `Máximo ${MAX_IMAGES_PER_MESSAGE} imágenes por mensaje`,
      });
    }
    if (!content && attachmentIds.length === 0) {
      conversationLog(conversationId, 'turn.rejected', {
        reason: 'empty_content',
      });
      return res.status(400).json({ error: 'El mensaje no puede estar vacío' });
    }

    if (!beginConversationTurn(conversationId)) {
      conversationLog(conversationId, 'turn.rejected', {
        reason: 'turn_in_flight',
      });
      return res.status(409).json(busyPayload());
    }

    try {
      const openChoices = countOpenRoundChoices(conversationId);
      const existingRound = getRoundCandidates(conversationId);
      if (openChoices > 0) {
        conversationLog(conversationId, 'turn.rejected', {
          reason: 'open_round',
          openChoices,
        });
        return res.status(409).json({
          error:
            'Hay opiniones por revisar. Elige las que quieras o pulsa Continuar sin elegir más.',
          roundCandidates: existingRound,
          pendingCandidates: pendingFromRound(existingRound),
        });
      }

      const mentors = getMentors(conversationId);
      if (mentors.length === 0) {
        conversationLog(conversationId, 'turn.rejected', {
          reason: 'no_mentors',
        });
        return res
          .status(400)
          .json({ error: 'Agrega al menos un sofista a la sala' });
      }

      const userMessage = insertUserMessage(
        conversationId,
        content,
        attachmentIds
      );
      const history = withImages(getMessages(conversationId), conversationId);
      const context = await roomContext(conversation);
      // The previous round can no longer change. Not awaited: this turn still
      // has that round in its transcript.
      runScribe(conversationId);

      conversationLog(conversationId, 'turn.started', {
        userMessageId: userMessage.id,
        content,
        mentorCount: mentors.length,
        mentors: mentors.map((m) => ({
          id: m.id,
          name: m.name,
          model_id: m.model_id,
          reasoning_effort: m.reasoning_effort || null,
        })),
        historyLength: history.length,
        language: conversation.language,
      });

      const results = await fanOutMentors(
        mentors,
        conversation,
        context,
        history,
        conversationId,
        userMessage
      );

      const still = getConversation(conversationId);
      if (!still) {
        conversationLog(conversationId, 'turn.aborted', {
          reason: 'conversation_deleted',
          userMessageId: userMessage.id,
        });
        return res.status(410).json({
          error: 'La sala se eliminó mientras los sofistas respondían.',
        });
      }

      const currentMentorIds = new Set(
        getMentors(conversationId).map((m) => m.id)
      );

      const candidates = [];
      const errors = [];

      results.forEach((result, index) => {
        const mentor = mentors[index];
        if (result.status !== 'fulfilled') {
          const error = result.reason?.message || String(result.reason);
          errors.push({
            mentor_id: mentor.id,
            mentor_name: mentor.name,
            model_id: mentor.model_id,
            error,
          });
          conversationLog(conversationId, 'mentor.error', {
            mentorId: mentor.id,
            mentorName: mentor.name,
            modelId: mentor.model_id,
            error,
          });
          return;
        }
        if (!currentMentorIds.has(mentor.id)) {
          errors.push({
            mentor_id: mentor.id,
            mentor_name: mentor.name,
            model_id: mentor.model_id,
            error: 'El sofista cambió durante el turno',
          });
          return;
        }
        try {
          const candidate = insertCandidate({
            conversationId,
            userMessageId: userMessage.id,
            mentorId: mentor.id,
            content: result.value.text,
            toolTrace: result.value.trace,
          });
          candidates.push(candidate);
          conversationLog(conversationId, 'candidate.created', {
            candidateId: candidate.id,
            mentorId: mentor.id,
            mentorName: mentor.name,
            modelId: mentor.model_id,
          });
        } catch (err) {
          errors.push({
            mentor_id: mentor.id,
            mentor_name: mentor.name,
            model_id: mentor.model_id,
            error: err.message,
          });
          conversationLog(conversationId, 'candidate.insert_failed', {
            mentorId: mentor.id,
            error: err.message,
          });
        }
      });

      if (candidates.length === 0) {
        deleteMessage(userMessage.id, conversationId);
        conversationLog(conversationId, 'turn.rolled_back', {
          userMessageId: userMessage.id,
          reason: 'all_mentors_failed',
          errors,
        });
        return res.status(502).json({
          error:
            'Ningún sofista respondió. Tu mensaje no se guardó; puedes reintentar.',
          errors,
        });
      }

      conversationLog(conversationId, 'turn.completed', {
        userMessageId: userMessage.id,
        candidateCount: candidates.length,
        errorCount: errors.length,
      });

      res.json({
        userMessage,
        candidates,
        roundCandidates: getRoundCandidates(conversationId),
        errors,
        toolErrors: context.toolErrors,
      });
    } finally {
      endConversationTurn(conversationId);
    }
  } catch (err) {
    conversationLog(conversationId, 'turn.error', {
      error: err.message,
      status: err.status || 500,
    });
    if (!res.headersSent) {
      res.status(err.status || 500).json({ error: err.message });
    }
  }
});

router.post('/select', (req, res) => {
  const conversationId = Number(req.params.id);
  try {
    if (requireIdle(conversationId, res)) return;
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'select.rejected', {
        reason: 'not_found',
      });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }

    const candidateId = Number(req.body?.candidate_id);
    if (!candidateId) {
      conversationLog(conversationId, 'select.rejected', {
        reason: 'missing_candidate_id',
      });
      return res.status(400).json({ error: 'candidate_id es obligatorio' });
    }

    conversationLog(conversationId, 'select.requested', { candidateId });

    const result = selectCandidate(candidateId, conversationId);
    if (!result) {
      conversationLog(conversationId, 'select.rejected', {
        reason: 'candidate_not_found',
        candidateId,
      });
      return res.status(404).json({ error: 'Candidata no encontrada' });
    }

    conversationLog(conversationId, 'select.committed', {
      candidateId: result.candidate.id,
      mentorId: result.candidate.mentor_id,
      mentorName: result.candidate.mentor_name,
      messageId: result.message.id,
      content: result.message.content,
      remainingPending: pendingFromRound(result.roundCandidates).length,
    });

    res.json({
      message: result.message,
      candidate: result.candidate,
      messages: getMessages(conversationId),
      roundCandidates: result.roundCandidates,
      pendingCandidates: pendingFromRound(result.roundCandidates),
      discardedCandidates: getDiscardedCandidates(conversationId),
    });
  } catch (err) {
    conversationLog(conversationId, 'select.error', { error: err.message });
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/unselect', (req, res) => {
  const conversationId = Number(req.params.id);
  try {
    if (requireIdle(conversationId, res)) return;
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'unselect.rejected', {
        reason: 'not_found',
      });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }

    const candidateId = Number(req.body?.candidate_id);
    if (!candidateId) {
      conversationLog(conversationId, 'unselect.rejected', {
        reason: 'missing_candidate_id',
      });
      return res.status(400).json({ error: 'candidate_id es obligatorio' });
    }

    conversationLog(conversationId, 'unselect.requested', { candidateId });

    const result = unselectCandidate(candidateId, conversationId);
    if (!result) {
      conversationLog(conversationId, 'unselect.rejected', {
        reason: 'candidate_not_found',
        candidateId,
      });
      return res.status(404).json({ error: 'Candidata no encontrada' });
    }

    conversationLog(conversationId, 'unselect.committed', {
      candidateId: result.candidate.id,
      mentorId: result.candidate.mentor_id,
      mentorName: result.candidate.mentor_name,
    });

    res.json({
      candidate: result.candidate,
      messages: result.messages,
      roundCandidates: result.roundCandidates,
      pendingCandidates: pendingFromRound(result.roundCandidates),
      discardedCandidates: getDiscardedCandidates(conversationId),
    });
  } catch (err) {
    conversationLog(conversationId, 'unselect.error', { error: err.message });
    res.status(err.status || 400).json({ error: err.message });
  }
});

router.post('/dismiss', (req, res) => {
  const conversationId = Number(req.params.id);
  try {
    if (requireIdle(conversationId, res)) return;
    const conversation = getConversation(conversationId);
    if (!conversation) {
      conversationLog(conversationId, 'dismiss.rejected', {
        reason: 'not_found',
      });
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }

    const result = dismissPendingCandidates(conversationId);
    runScribe(conversationId);
    conversationLog(conversationId, 'dismiss.completed', {
      rejected: result.rejected,
      userMessageId: result.dismissedFromUserMessageId ?? null,
    });

    res.json({
      rejected: result.rejected,
      dismissed: result.dismissed,
      roundCandidates: [],
      pendingCandidates: [],
      discardedCandidates: getDiscardedCandidates(conversationId),
      messages: getMessages(conversationId),
    });
  } catch (err) {
    conversationLog(conversationId, 'dismiss.error', { error: err.message });
    res.status(err.status || 400).json({ error: err.message });
  }
});

export default router;
