export const REASONING_EFFORTS = [
  'max',
  'xhigh',
  'high',
  'medium',
  'low',
  'minimal',
  'none',
];

/** Visible answer tokens kept aside after the reasoning share of max_tokens. */
export const ANSWER_BUDGET = 8192;

const EFFORT_RATIO = {
  max: 0.95,
  xhigh: 0.95,
  high: 0.8,
  medium: 0.5,
  low: 0.2,
  minimal: 0.1,
  none: 0,
};

export function normalizeReasoningEffort(value) {
  if (value == null || value === '') return null;
  const effort = String(value).trim().toLowerCase();
  if (!REASONING_EFFORTS.includes(effort)) {
    throw Object.assign(new Error('Nivel de pensamiento no válido'), {
      status: 400,
    });
  }
  return effort;
}

/**
 * OpenRouter takes the reasoning budget out of max_tokens.
 * Size the cap so the written answer still has ANSWER_BUDGET tokens.
 */
export function maxTokensForEffort(effort) {
  const ratio = EFFORT_RATIO[effort] ?? 0;
  if (ratio <= 0) return ANSWER_BUDGET;
  const total = Math.ceil(ANSWER_BUDGET / (1 - ratio));
  const reasoningBudget = Math.min(Math.floor(total * ratio), 128_000);
  if (total - reasoningBudget >= ANSWER_BUDGET) return total;
  return reasoningBudget + ANSWER_BUDGET;
}

function completionCap(maxCompletion) {
  const cap = Number(maxCompletion);
  if (!Number.isFinite(cap) || cap < 1) return null;
  return Math.floor(cap);
}

/**
 * Fit the request to the model's max completion.
 * Drop reasoning when the cap cannot leave room after the provider's
 * minimum reasoning budget (1024).
 */
export function completionPlan(effort, maxCompletion = null) {
  const cap = completionCap(maxCompletion);
  const clamp = (tokens) => (cap ? Math.min(tokens, cap) : tokens);
  if (!effort || effort === 'none') {
    return {
      effort: effort === 'none' ? 'none' : null,
      maxTokens: Math.max(1, clamp(ANSWER_BUDGET)),
    };
  }
  const maxTokens = Math.max(1, clamp(maxTokensForEffort(effort)));
  const ratio = EFFORT_RATIO[effort] ?? 0;
  const budget = Math.max(
    Math.min(Math.floor(maxTokens * ratio), 128_000),
    1024
  );
  if (ratio > 0 && budget >= maxTokens) {
    return {
      effort: null,
      maxTokens: Math.max(1, clamp(ANSWER_BUDGET)),
    };
  }
  return { effort, maxTokens };
}

/**
 * Effort actually sent for this model. Unsupported values fall back to the
 * model's default, then to omitting reasoning.
 */
export function applicableEffort(stored, reasoning) {
  const effort = normalizeReasoningEffort(stored);
  if (!effort) return null;
  const supported = reasoning?.supported_efforts;
  if (!Array.isArray(supported) || supported.length === 0) return null;
  if (supported.includes(effort)) return effort;
  if (
    reasoning.default_effort &&
    supported.includes(reasoning.default_effort)
  ) {
    return reasoning.default_effort;
  }
  return null;
}

/**
 * previousEffort null means the user chose "Por defecto" and must be kept.
 * undefined means a new sofista and takes the model default.
 * A stored value the model no longer accepts takes the default.
 */
export function chooseReasoningEffort(
  previousEffort,
  supportedEfforts,
  defaultEffort
) {
  if (!Array.isArray(supportedEfforts) || supportedEfforts.length === 0) {
    return null;
  }
  if (previousEffort === null) return null;
  if (
    typeof previousEffort === 'string' &&
    supportedEfforts.includes(previousEffort)
  ) {
    return previousEffort;
  }
  if (defaultEffort && supportedEfforts.includes(defaultEffort)) {
    return defaultEffort;
  }
  if (supportedEfforts.includes('medium')) return 'medium';
  return supportedEfforts[0];
}

const TIMEOUT_BY_EFFORT = {
  max: 300_000,
  xhigh: 300_000,
  high: 180_000,
  medium: 120_000,
};

export function timeoutForEffort(effort) {
  return TIMEOUT_BY_EFFORT[effort] || 90_000;
}

export function shouldRetryMentorError(err) {
  return err?.name !== 'AbortError' && !err?.toolsRan;
}

/**
 * Shape from GET /api/v1/models. Null means this model has no effort control.
 * supported_efforts is the list the UI should show, highest first.
 */
export function publicReasoning(reasoning) {
  if (!reasoning || typeof reasoning !== 'object') return null;

  let efforts;
  if (Array.isArray(reasoning.supported_efforts)) {
    efforts = reasoning.supported_efforts.filter((effort) =>
      REASONING_EFFORTS.includes(effort)
    );
  } else if (
    reasoning.supported_efforts === null ||
    reasoning.default_effort ||
    reasoning.mandatory
  ) {
    efforts = [...REASONING_EFFORTS];
  } else {
    return null;
  }

  if (reasoning.mandatory) {
    efforts = efforts.filter((effort) => effort !== 'none');
  }
  if (efforts.length === 0) return null;

  const preferred = REASONING_EFFORTS.includes(reasoning.default_effort)
    ? reasoning.default_effort
    : null;

  return {
    supported_efforts: efforts,
    default_effort: preferred && efforts.includes(preferred) ? preferred : null,
    mandatory: Boolean(reasoning.mandatory),
  };
}
