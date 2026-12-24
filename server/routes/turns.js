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
  getProject,
  memoryScope,
} from '../db.js';
import { MAX_IMAGES_PER_MESSAGE } from '../constants.js';
import { withImages } from '../images.js';
import { openToolbox } from '../mcp.js';
import { withNoteTools } from '../notes.js';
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
    toolbox: null,
    toolErrors: [],
  };
  if (conversation.mcp_servers.length > 0) {
    try {
      context.toolbox = await openToolbox(conversation.mcp_servers);
      context.toolErrors = context.toolbox.errors;
    } catch (err) {
      context.toolErrors = [{ server: 'Órganon', error: err.message }];
    }
  }
  context.toolbox = withNoteTools(context.toolbox, memoryScope(conversation));
  return context;
}

async function completeMentor(conversation, context, history, conversationId, userMessage, mentor) {
  const { instructions, toolbox } = context;
  const system = buildSystemPrompt({
    mentorName: mentor.name,
    language: conversation.language,
    instructions,
    tools: toolbox?.tools,
  });
  const transcript = buildRoomTranscript(history);
  conversationLog(conversationId, 'mentor.request', {
    mentorId: mentor.id,
    mentorName: mentor.name,
    modelId: mentor.model_id,
    reasoningEffort: mentor.reasoning_effort || null,
    userMessageId: userMessage.id,
    system,
    tools: (toolbox?.tools || []).map((tool) => tool.function.name),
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
    toolbox,
    sessionId: `sophistai-${conversationId}-${mentor.id}`,
  }).then(({ text, trace, usage }) => {
    conversationLog(conversationId, 'mentor.response', {
      mentorId: mentor.id,
      mentorName: mentor.name,
      modelId: mentor.model_id,
      ms: Date.now() - started,
      chars: text.length,
      content: text,
      tools: trace,
      usage,
    });
    return { mentor, text, trace };
  });
}

/**
 * OpenRouter sets aside the most each answer could cost, so a full table can be
 * refused with credit to spare. What was set aside comes back shortly after the
 * others finish.
 */
const WAITS_FOR_ROOM_MS = [0, 2_000, 10_000, 30_000];

/**
 * Ask everyone at once. One promise each, which only fails when there is
 * nothing left to try.
 */
function askMentors(mentors, ask) {
  const first = mentors.map(ask);
  // Those refused for lack of room go one by one, not to be refused again.
  let queue = Promise.allSettled(first);

  async function askWithRoom(mentor) {
    let refusal;
    for (const ms of WAITS_FOR_ROOM_MS) {
      await new Promise((resolve) => setTimeout(resolve, ms));
      try {
        return await ask(mentor);
      } catch (err) {
        if (!err.noRoom) throw err;
        refusal = err;
      }
    }
    throw refusal;
  }

  return first.map((attempt, index) =>
    attempt.catch((err) => {
      if (!shouldRetryMentorError(err)) throw err;
      if (!err.noRoom) return ask(mentors[index]);
      const answer = queue.then(() => askWithRoom(mentors[index]));
      queue = answer.catch(() => {});
      return answer;
    })
  );
}

/**
 * One JSON answer when the turn is over or, for whoever accepts
 * application/x-ndjson, a line of JSON for each thing that happens in it.
 */
function turnReply(req, res) {
  const streams = req.get('accept') === 'application/x-ndjson';
  // The reader may leave halfway: the turn goes on and is saved all the same.
  const write = (line) => {
    if (!res.destroyed) res.write(`${JSON.stringify(line)}\n`);
  };
  return {
    event(type, data) {
      if (!streams) return;
      if (!res.headersSent) {
        res.type('application/x-ndjson').set('Cache-Control', 'no-store');
      }
      write({ type, ...data });
    },
    end(status, payload) {
      if (!res.headersSent) {
        res.status(status).json(payload);
        return;
      }
      write({ type: status < 400 ? 'done' : 'failed', status, ...payload });
      res.end();
    },
  };
}

router.post('/turns', async (req, res) => {
  const conversationId = Number(req.params.id);
  const reply = turnReply(req, res);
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

      reply.event('started', { userMessage });

      const errors = [];
      let saved = 0;
      const answers = askMentors(mentors, (mentor) =>
        completeMentor(
          conversation,
          context,
          history,
          conversationId,
          userMessage,
          mentor
        )
      );
      await Promise.all(
        mentors.map(async (mentor, index) => {
          const who = {
            mentorId: mentor.id,
            mentorName: mentor.name,
            modelId: mentor.model_id,
          };
          try {
            const { text, trace } = await answers[index];
            const candidate = insertCandidate({
              conversationId,
              userMessageId: userMessage.id,
              mentorId: mentor.id,
              content: text,
              toolTrace: trace,
            });
            saved += 1;
            conversationLog(conversationId, 'candidate.created', {
              candidateId: candidate.id,
              ...who,
            });
            reply.event('candidate', { candidate });
          } catch (err) {
            const error = {
              mentor_id: mentor.id,
              mentor_name: mentor.name,
              model_id: mentor.model_id,
              error: err?.message || String(err),
            };
            errors.push(error);
            conversationLog(conversationId, 'mentor.error', {
              ...who,
              error: error.error,
              detail: err?.detail,
            });
            reply.event('mentor_error', { error });
          }
        })
      );

      if (!getConversation(conversationId)) {
        conversationLog(conversationId, 'turn.aborted', {
          reason: 'conversation_deleted',
          userMessageId: userMessage.id,
        });
        reply.end(410, {
          error: 'La sala se eliminó mientras los sofistas respondían.',
        });
        return;
      }

      if (saved === 0) {
        deleteMessage(userMessage.id, conversationId);
        conversationLog(conversationId, 'turn.rolled_back', {
          userMessageId: userMessage.id,
          reason: 'all_mentors_failed',
          errors,
        });
        reply.end(502, {
          error:
            'Ningún sofista respondió. Tu mensaje no se guardó; puedes reintentar.',
          errors,
        });
        return;
      }

      conversationLog(conversationId, 'turn.completed', {
        userMessageId: userMessage.id,
        candidateCount: saved,
        errorCount: errors.length,
      });

      const round = getRoundCandidates(conversationId);
      reply.end(200, {
        userMessage,
        candidates: round,
        roundCandidates: round,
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
    if (!res.writableEnded) {
      reply.end(err.status || 500, { error: err.message });
    }
  }
});

// Choosing does not wait for the rest of the table: each sofista already has
// its own copy of the conversation. Closing the round does.
router.post('/select', (req, res) => {
  const conversationId = Number(req.params.id);
  try {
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
