import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import express from 'express';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sophistai-db-'));
process.env.SOPHISTAI_DB_PATH = path.join(dir, 'test.sqlite');

const {
  createConversation,
  replaceMentors,
  addMentors,
  deleteMentor,
  insertUserMessage,
  insertCandidate,
  selectCandidate,
  unselectCandidate,
  dismissPendingCandidates,
  getRoundCandidates,
  countOpenRoundChoices,
  getDiscardedCandidates,
  getMessages,
  sweepOrphanUserMessages,
} = await import('../server/db.js');
const { MAX_MENTORS } = await import('../server/constants.js');
const conversationsRouter = (await import('../server/routes/conversations.js'))
  .default;
const { apiErrorHandler } = await import('../server/security.js');

function seedRoom() {
  const conv = createConversation({ title: 'Sala test' });
  const mentors = replaceMentors(conv.id, [
    { model_id: 'model/a', name: 'Ada' },
    { model_id: 'model/b', name: 'Bea' },
  ]);
  return { conv, mentors };
}

async function withMentorsApp(fn) {
  const app = express();
  app.use(express.json());
  app.use('/api/conversations', conversationsRouter);
  app.use(apiErrorHandler);
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  try {
    const { port } = server.address();
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  }
}

test('createConversation coerces a null title', () => {
  const conv = createConversation({ title: null });
  assert.equal(conv.title, 'Nueva sala');
});

test('select then unselect deletes only the linked message', () => {
  const { conv, mentors } = seedRoom();
  const user = insertUserMessage(conv.id, 'hola');
  const first = insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'same text',
  });
  const second = insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'same text',
  });
  const selectedFirst = selectCandidate(first.id, conv.id);
  const selectedSecond = selectCandidate(second.id, conv.id);
  assert.ok(selectedFirst.candidate.message_id);
  assert.ok(selectedSecond.candidate.message_id);

  unselectCandidate(first.id, conv.id);
  const mentorMessages = getMessages(conv.id).filter((m) => m.role === 'mentor');
  assert.equal(mentorMessages.length, 1);
  assert.equal(mentorMessages[0].id, selectedSecond.message.id);
});

test('replaceMentors upserts by model_id and keeps dismissed archive', () => {
  const { conv, mentors } = seedRoom();
  const adaId = mentors[0].id;
  const user = insertUserMessage(conv.id, 'pregunta');
  const keep = insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'quédate',
  });
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'descarta',
  });
  selectCandidate(keep.id, conv.id);
  dismissPendingCandidates(conv.id);

  const before = getDiscardedCandidates(conv.id);
  assert.equal(before.length, 1);
  assert.equal(before[0].mentor_name, 'Bea');

  const next = replaceMentors(conv.id, [
    { model_id: 'model/a', name: 'Ada Prime' },
    { model_id: 'model/c', name: 'Cora' },
  ]);
  assert.equal(next.find((m) => m.model_id === 'model/a').id, adaId);
  assert.equal(next.find((m) => m.model_id === 'model/a').name, 'Ada Prime');
  assert.ok(next.find((m) => m.model_id === 'model/c'));
  assert.equal(next.find((m) => m.model_id === 'model/b'), undefined);

  const discarded = getDiscardedCandidates(conv.id);
  assert.equal(discarded.length, 1);
  assert.equal(discarded[0].content, 'descarta');
  assert.equal(discarded[0].mentor_name, 'Bea');
});

test('a closed later round does not resurrect an earlier fully selected round', () => {
  const { conv, mentors } = seedRoom();
  const firstUser = insertUserMessage(conv.id, 'turno 1');
  const a1 = insertCandidate({
    conversationId: conv.id,
    userMessageId: firstUser.id,
    mentorId: mentors[0].id,
    content: 'uno-a',
  });
  const b1 = insertCandidate({
    conversationId: conv.id,
    userMessageId: firstUser.id,
    mentorId: mentors[1].id,
    content: 'uno-b',
  });
  selectCandidate(a1.id, conv.id);
  selectCandidate(b1.id, conv.id);
  assert.equal(countOpenRoundChoices(conv.id), 0);
  assert.equal(getRoundCandidates(conv.id).length, 2);

  const secondUser = insertUserMessage(conv.id, 'turno 2');
  const a2 = insertCandidate({
    conversationId: conv.id,
    userMessageId: secondUser.id,
    mentorId: mentors[0].id,
    content: 'dos-a',
  });
  insertCandidate({
    conversationId: conv.id,
    userMessageId: secondUser.id,
    mentorId: mentors[1].id,
    content: 'dos-b',
  });
  selectCandidate(a2.id, conv.id);
  dismissPendingCandidates(conv.id);

  assert.equal(getRoundCandidates(conv.id).length, 0);
  assert.equal(countOpenRoundChoices(conv.id), 0);
  assert.equal(getDiscardedCandidates(conv.id).length, 1);
});

test('deleteMentor drops pending opinions and keeps the thread', () => {
  const { conv, mentors } = seedRoom();
  const user = insertUserMessage(conv.id, 'hola');
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'ada dice',
  });
  const chosen = insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'bea dice',
  });
  selectCandidate(chosen.id, conv.id);

  const result = deleteMentor(conv.id, mentors[0].id);
  assert.equal(result.mentors.length, 1);
  assert.equal(result.mentors[0].id, mentors[1].id);
  assert.equal(
    result.roundCandidates.some((c) => c.mentor_id === mentors[0].id),
    false
  );
  const mentorMessages = getMessages(conv.id).filter((m) => m.role === 'mentor');
  assert.equal(mentorMessages.length, 1);
  assert.equal(mentorMessages[0].content, 'bea dice');

  assert.throws(() => deleteMentor(conv.id, mentors[1].id), /al menos un sofista/);
});

test('deleteMentor keeps chosen thread text after SET NULL', () => {
  const { conv, mentors } = seedRoom();
  const user = insertUserMessage(conv.id, 'hola');
  const chosen = insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'ada dice',
  });
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'bea dice',
  });
  selectCandidate(chosen.id, conv.id);

  const result = deleteMentor(conv.id, mentors[0].id);
  assert.equal(result.mentors.length, 1);
  assert.equal(result.mentors[0].id, mentors[1].id);

  const mentorMessages = getMessages(conv.id).filter((m) => m.role === 'mentor');
  assert.equal(mentorMessages.length, 1);
  assert.equal(mentorMessages[0].content, 'ada dice');
  assert.equal(mentorMessages[0].mentor_id, null);
  assert.equal(mentorMessages[0].mentor_name, 'Ada');

  const round = getRoundCandidates(conv.id);
  const orphan = round.find((c) => c.id === chosen.id);
  assert.equal(orphan?.status, 'selected');
  assert.equal(orphan?.mentor_id, null);

  unselectCandidate(chosen.id, conv.id);
  assert.throws(
    () => selectCandidate(chosen.id, conv.id),
    /Sofista no encontrado/
  );
});

test('addMentors appends without dropping seated sofistas or open rounds', () => {
  const { conv, mentors } = seedRoom();
  const user = insertUserMessage(conv.id, 'hola');
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'ada dice',
  });
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'bea dice',
  });

  const next = addMentors(conv.id, [
    { model_id: 'model/b', name: 'Bea clone' },
    { model_id: 'model/c', name: 'Cora' },
  ]);
  assert.equal(next.length, 3);
  assert.equal(next[0].id, mentors[0].id);
  assert.equal(next[1].name, 'Bea');
  assert.equal(next.find((m) => m.model_id === 'model/c').name, 'Cora');
  assert.equal(getRoundCandidates(conv.id).length, 2);

  deleteMentor(conv.id, mentors[1].id);
  const afterHole = addMentors(conv.id, [{ model_id: 'model/d', name: 'Dee' }]);
  const sorts = afterHole.map((m) => m.sort_order);
  assert.equal(new Set(sorts).size, sorts.length);
  assert.equal(afterHole.at(-1).sort_order, 3);

  const tooMany = Array.from({ length: MAX_MENTORS }, (_, i) => ({
    model_id: `model/extra-${i}`,
  }));
  assert.throws(() => addMentors(conv.id, tooMany), /Máximo/);
});

test('POST add mentors is allowed during an open round; PUT is not', async () => {
  const { conv, mentors } = seedRoom();
  const user = insertUserMessage(conv.id, 'hola');
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[0].id,
    content: 'ada dice',
  });
  insertCandidate({
    conversationId: conv.id,
    userMessageId: user.id,
    mentorId: mentors[1].id,
    content: 'bea dice',
  });
  assert.equal(countOpenRoundChoices(conv.id), 2);

  await withMentorsApp(async (base) => {
    const put = await fetch(`${base}/api/conversations/${conv.id}/mentors`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mentors: [{ model_id: 'model/z', name: 'Zed' }],
      }),
    });
    assert.equal(put.status, 409);

    const post = await fetch(`${base}/api/conversations/${conv.id}/mentors`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        mentors: [{ model_id: 'model/c', name: 'Cora' }],
      }),
    });
    assert.equal(post.status, 200);
    const data = await post.json();
    assert.equal(data.mentors.length, 3);
    assert.equal(data.roundCandidates.length, 2);
  });
});

test('replaceMentors rejects more than MAX_MENTORS', () => {
  const conv = createConversation();
  const tooMany = Array.from({ length: MAX_MENTORS + 1 }, (_, i) => ({
    model_id: `model/${i}`,
    name: `M${i}`,
  }));
  assert.throws(() => replaceMentors(conv.id, tooMany), /Máximo/);
});

test('sweepOrphanUserMessages deletes user turns with no candidates', () => {
  const { conv } = seedRoom();
  insertUserMessage(conv.id, 'huérfano');
  sweepOrphanUserMessages();
  assert.equal(getMessages(conv.id).length, 0);
});

test('each mentor keeps its own reasoning effort', async () => {
  const conv = createConversation({ title: 'Esfuerzo' });
  const mentors = replaceMentors(conv.id, [
    { model_id: 'model/a', name: 'Ada', reasoning_effort: 'max' },
    { model_id: 'model/b', name: 'Bea' },
  ]);
  assert.equal(mentors[0].reasoning_effort, 'max');
  assert.equal(mentors[1].reasoning_effort, null);

  const renamed = replaceMentors(conv.id, [
    { model_id: 'model/a', name: 'Ada Prime' },
    { model_id: 'model/b', name: 'Bea', reasoning_effort: 'low' },
  ]);
  assert.equal(
    renamed.find((m) => m.model_id === 'model/a').reasoning_effort,
    'max'
  );
  assert.equal(
    renamed.find((m) => m.model_id === 'model/b').reasoning_effort,
    'low'
  );
  assert.throws(
    () =>
      replaceMentors(conv.id, [
        { model_id: 'model/a', name: 'Ada', reasoning_effort: 'turbo' },
      ]),
    /no válido/
  );

  await withMentorsApp(async (base) => {
    const ada = renamed.find((m) => m.model_id === 'model/a');
    const res = await fetch(
      `${base}/api/conversations/${conv.id}/mentors/${ada.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasoning_effort: 'high' }),
      }
    );
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.mentor.name, 'Ada Prime');
    assert.equal(data.mentor.reasoning_effort, 'high');

    const cleared = await fetch(
      `${base}/api/conversations/${conv.id}/mentors/${ada.id}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reasoning_effort: null }),
      }
    );
    assert.equal(cleared.status, 200);
    const clearedData = await cleared.json();
    assert.equal(clearedData.mentor.reasoning_effort, null);

    const kept = replaceMentors(conv.id, [
      { model_id: 'model/a', name: 'Ada Prime', reasoning_effort: null },
      { model_id: 'model/b', name: 'Bea', reasoning_effort: 'low' },
    ]);
    assert.equal(
      kept.find((m) => m.model_id === 'model/a').reasoning_effort,
      null
    );
    assert.equal(
      kept.find((m) => m.model_id === 'model/b').reasoning_effort,
      'low'
    );
  });
});
