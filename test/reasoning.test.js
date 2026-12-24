import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildChatRequest, buildSystemPrompt } from '../server/openrouter.js';
import {
  ANSWER_BUDGET,
  applicableEffort,
  chooseReasoningEffort,
  completionPlan,
  maxTokensForEffort,
  publicReasoning,
  shouldRetryMentorError,
  timeoutForEffort,
} from '../server/reasoning.js';

test('prompt stays focused and may explain a complex point', () => {
  const prompt = buildSystemPrompt({ mentorName: 'Ada', language: 'es' });
  assert.match(prompt, /lucid line of thought/);
  assert.match(prompt, /explain it fully/);
  assert.match(prompt, /Respond in Spanish/);
  assert.doesNotMatch(prompt, /Be concise/);
  assert.doesNotMatch(prompt, /one clear opinion/);
});

test('max effort keeps an answer budget after reasoning', () => {
  const total = maxTokensForEffort('max');
  const reasoning = Math.min(Math.floor(total * 0.95), 128_000);
  assert.ok(total - reasoning >= ANSWER_BUDGET);
  assert.equal(maxTokensForEffort(null), ANSWER_BUDGET);
  assert.equal(maxTokensForEffort('none'), ANSWER_BUDGET);
  assert.ok(maxTokensForEffort('high') > maxTokensForEffort('low'));
});

test('completion stays inside the model output cap', () => {
  assert.equal(completionPlan(null, 4096).maxTokens, 4096);
  assert.equal(completionPlan('max', 4096).maxTokens, 4096);
  assert.equal(completionPlan('max', 4096).effort, 'max');

  const muse = completionPlan('max', 943_718);
  assert.equal(muse.effort, 'max');
  assert.equal(muse.maxTokens, maxTokensForEffort('max'));
  assert.ok(muse.maxTokens <= 943_718);

  const tooSmall = completionPlan('max', 1024);
  assert.equal(tooSmall.effort, null);
  assert.equal(tooSmall.maxTokens, 1024);
});

test('an unsupported effort is not sent', () => {
  const muse = publicReasoning({
    supported_efforts: ['max', 'high', 'medium', 'low', 'minimal'],
    default_effort: 'medium',
    mandatory: true,
  });
  assert.equal(applicableEffort('max', muse), 'max');
  assert.equal(applicableEffort('none', muse), 'medium');
  assert.equal(applicableEffort(null, muse), null);
  assert.equal(applicableEffort('high', null), null);
});

test('por defecto survives confirming the council', () => {
  const choices = ['max', 'high', 'medium', 'low'];
  assert.equal(chooseReasoningEffort(null, choices, 'medium'), null);
  assert.equal(chooseReasoningEffort(undefined, choices, 'medium'), 'medium');
  assert.equal(chooseReasoningEffort('max', choices, 'medium'), 'max');
  assert.equal(chooseReasoningEffort('none', choices, 'medium'), 'medium');
});

test('max reasoning waits longer and a timeout is not retried', () => {
  assert.equal(timeoutForEffort(null), 90_000);
  assert.equal(timeoutForEffort('medium'), 120_000);
  assert.equal(timeoutForEffort('max'), 300_000);
  assert.equal(shouldRetryMentorError({ name: 'AbortError' }), false);
  assert.equal(shouldRetryMentorError(new Error('caída')), true);
});

test('chat request sends reasoning only when an effort is chosen', () => {
  const base = {
    model: 'meta/muse-spark-1.3',
    mentorName: 'Ada',
    language: 'es',
    messages: [],
  };
  const plain = buildChatRequest(base);
  assert.equal(plain.reasoning, undefined);
  assert.equal(plain.max_tokens, ANSWER_BUDGET);

  const maxed = buildChatRequest({ ...base, reasoningEffort: 'max' });
  assert.deepEqual(maxed.reasoning, { effort: 'max', exclude: true });
  assert.ok(maxed.max_tokens > ANSWER_BUDGET);

  const gpt4 = buildChatRequest({
    ...base,
    model: 'openai/gpt-4',
    maxCompletion: 4096,
  });
  assert.equal(gpt4.reasoning, undefined);
  assert.equal(gpt4.max_tokens, 4096);

  const cappedMax = buildChatRequest({
    ...base,
    reasoningEffort: 'max',
    maxCompletion: 4096,
  });
  assert.equal(cappedMax.max_tokens, 4096);
  assert.equal(cappedMax.reasoning.effort, 'max');
});

test('reasoning options follow each model', () => {
  assert.equal(publicReasoning(undefined), null);
  assert.equal(publicReasoning({}), null);

  const muse = publicReasoning({
    supported_efforts: ['max', 'high', 'medium', 'low', 'minimal', 'none'],
    default_effort: 'medium',
    mandatory: true,
  });
  assert.deepEqual(muse.supported_efforts, [
    'max',
    'high',
    'medium',
    'low',
    'minimal',
  ]);
  assert.equal(muse.default_effort, 'medium');
  assert.equal(muse.mandatory, true);

  const open = publicReasoning({
    supported_efforts: null,
    default_effort: 'high',
  });
  assert.equal(open.supported_efforts[0], 'max');
  assert.ok(open.supported_efforts.includes('none'));
  assert.equal(open.default_effort, 'high');
});
