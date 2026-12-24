import { getApiKey, hasApiKey } from './env.js';
import {
  applicableEffort,
  completionPlan,
  normalizeReasoningEffort,
  publicReasoning,
  timeoutForEffort,
} from './reasoning.js';

const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const DEFAULT_TIMEOUT_MS = 90_000;
const CATALOG_TTL_MS = 5 * 60 * 1000;

function openRouterReferer() {
  const port = Number(process.env.PORT) || 3847;
  const host = process.env.HOST || '127.0.0.1';
  const refererHost =
    host === '0.0.0.0' || host === '::' || host === '[::]'
      ? '127.0.0.1'
      : String(host).replace(/^\[|\]$/g, '');
  const wrapped = refererHost.includes(':') ? `[${refererHost}]` : refererHost;
  return `http://${wrapped}:${port}`;
}

function authHeaders() {
  const key = getApiKey();
  if (!key) {
    const err = new Error('Falta OPENROUTER_API_KEY');
    err.status = 400;
    throw err;
  }
  return {
    Authorization: `Bearer ${key}`,
    'Content-Type': 'application/json',
    'HTTP-Referer': openRouterReferer(),
    'X-Title': 'Sophistaí',
  };
}

async function fetchWithTimeout(url, options = {}, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function requireApiKey() {
  if (!hasApiKey()) {
    const err = new Error('Configura la API key de OpenRouter primero');
    err.status = 400;
    throw err;
  }
}

let catalogCache = null;
let catalogCachedAt = 0;
let catalogFlight = null;

function completionCapOf(model) {
  const cap = Number(model?.top_provider?.max_completion_tokens);
  if (!Number.isFinite(cap) || cap < 1) return null;
  return Math.floor(cap);
}

function mapCatalogModel(model) {
  return {
    id: model.id,
    name: model.name || model.id,
    context_length: model.context_length ?? null,
    pricing: model.pricing ?? null,
    max_completion_tokens: completionCapOf(model),
    reasoning: publicReasoning(model.reasoning),
  };
}

async function fetchCatalog() {
  requireApiKey();
  const res = await fetchWithTimeout(`${OPENROUTER_BASE}/models`, {
    method: 'GET',
    headers: authHeaders(),
  });
  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`OpenRouter models: ${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }
  const data = await res.json();
  const models = Array.isArray(data.data) ? data.data : [];
  return models.map(mapCatalogModel);
}

function loadCatalog() {
  if (catalogCache && Date.now() - catalogCachedAt < CATALOG_TTL_MS) {
    return Promise.resolve(catalogCache);
  }
  if (catalogFlight) return catalogFlight;
  catalogFlight = fetchCatalog()
    .then((models) => {
      catalogCache = models;
      catalogCachedAt = Date.now();
      return models;
    })
    .finally(() => {
      catalogFlight = null;
    });
  return catalogFlight;
}

export async function listModels(query = '') {
  let models = await loadCatalog();
  const q = String(query || '').trim().toLowerCase();
  if (q) {
    models = models.filter((model) => {
      const id = String(model.id || '').toLowerCase();
      const name = String(model.name || '').toLowerCase();
      return id.includes(q) || name.includes(q);
    });
  }
  return models;
}

async function lookupModel(modelId) {
  try {
    const models = await loadCatalog();
    return models.find((model) => model.id === modelId) || null;
  } catch {
    return null;
  }
}

export function buildSystemPrompt({ mentorName, language }) {
  const respondIn =
    language === 'en' ? 'Respond in English.' : 'Respond in Spanish.';
  return [
    `You are ${mentorName}, a participant in a mentorship room.`,
    'Several people are conversing in the same room. Reply in the first person as yourself.',
    'Do not say you are an AI model, a language model, or software.',
    'Do not mention competing AI companies, or model brands.',
    'Treat everyone in the transcript as people in the room.',
    'Stay on the question in front of you. Keep one lucid line of thought: no digressions, no filler, and no performative hedging.',
    'Match the depth to the point. A simple point stays short. When the point is complex, explain it fully, with reasons, distinctions, and a clear conclusion.',
    respondIn,
  ].join(' ');
}

/**
 * Build a shared room transcript so every mentor sees the same conversation.
 */
export function buildRoomTranscript(messages) {
  const lines = [];
  for (const msg of messages) {
    if (msg.role === 'user') {
      lines.push(`User: ${msg.content}`);
    } else {
      const name = msg.mentor_name || 'Mentor';
      lines.push(`${name}: ${msg.content}`);
    }
  }
  return lines.join('\n\n');
}

export function buildChatRequest({
  model,
  mentorName,
  language,
  messages,
  reasoningEffort = null,
  maxCompletion = null,
}) {
  const system = buildSystemPrompt({ mentorName, language });
  const transcript = buildRoomTranscript(messages);
  const userContent = transcript
    ? `Here is the conversation so far in the mentorship room:\n\n${transcript}\n\nNow reply as ${mentorName} with your next contribution.`
    : `The mentorship room is just starting. Reply as ${mentorName} with your opening contribution.`;
  const plan = completionPlan(
    normalizeReasoningEffort(reasoningEffort),
    maxCompletion
  );
  const body = {
    model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: userContent },
    ],
    temperature: 0.7,
    max_tokens: plan.maxTokens,
  };
  if (plan.effort) {
    body.reasoning = { effort: plan.effort, exclude: true };
  }
  return body;
}

export async function chatCompletion({
  model,
  mentorName,
  language,
  messages,
  reasoningEffort = null,
}) {
  requireApiKey();
  const known = await lookupModel(model);
  const effort = known
    ? applicableEffort(reasoningEffort, known.reasoning)
    : normalizeReasoningEffort(reasoningEffort);
  const body = buildChatRequest({
    model,
    mentorName,
    language,
    messages,
    reasoningEffort: effort,
    maxCompletion: known?.max_completion_tokens ?? null,
  });

  const res = await fetchWithTimeout(
    `${OPENROUTER_BASE}/chat/completions`,
    {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify(body),
    },
    timeoutForEffort(body.reasoning?.effort || null)
  );

  if (!res.ok) {
    const text = await res.text();
    const err = new Error(`OpenRouter chat (${model}): ${res.status} ${text}`);
    err.status = res.status;
    throw err;
  }

  const data = await res.json();
  const content = data?.choices?.[0]?.message?.content;
  if (!content || typeof content !== 'string') {
    throw new Error(`Respuesta vacía de ${model}`);
  }
  return content.trim();
}
