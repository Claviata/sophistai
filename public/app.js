import { marked } from '/vendor/marked/marked.esm.js';
import DOMPurify from '/vendor/dompurify/purify.es.mjs';
import { chooseReasoningEffort } from '/reasoning.js';
import { IMAGE_TYPES, MAX_IMAGES, imagesFrom, uploadImage } from '/images.js';
import { pickNames } from '/names.js';
import { setupGuide } from '/guide.js';
import { setupNotebook } from '/notebook.js';
import { setupOrganon } from '/organon.js';

const appEl = document.getElementById('app');
const main = document.getElementById('main');
const sidebar = document.getElementById('sidebar');
const btnCollapse = document.getElementById('btn-collapse');
const paramsBody = document.getElementById('params-body');
const btnParamsCollapse = document.getElementById('btn-params-collapse');
const salaNav = document.getElementById('sala-nav');
const sidebarSearch = document.getElementById('sidebar-search');
const sidebarBackdrop = document.getElementById('sidebar-backdrop');
const keyDialog = document.getElementById('key-dialog');
const keyForm = document.getElementById('key-form');
const keyInput = document.getElementById('api-key-input');
const keyError = document.getElementById('key-error');
const keyCancel = document.getElementById('key-cancel');
const btnSettings = document.getElementById('btn-settings');
const btnNew = document.getElementById('btn-new');
const modelsDialog = document.getElementById('models-dialog');
const modelsSearch = document.getElementById('models-search');
const modelsList = document.getElementById('models-list');
const modelsStatus = document.getElementById('models-status');
const modelsCancel = document.getElementById('models-cancel');
const modelsConfirm = document.getElementById('models-confirm');
const deleteDialog = document.getElementById('delete-dialog');
const deleteForm = document.getElementById('delete-form');
const deleteCopy = document.getElementById('delete-copy');
const btnNewSchool = document.getElementById('btn-new-school');
const schoolDialog = document.getElementById('school-dialog');
const schoolForm = document.getElementById('school-form');
const schoolError = document.getElementById('school-error');
const schoolDelete = document.getElementById('school-delete');

const LANG_KEY = 'sophistai.language';
const MAX_MENTORS = 8;
const EFFORT_LABELS = {
  max: 'Máximo',
  xhigh: 'Muy alto',
  high: 'Alto',
  medium: 'Medio',
  low: 'Bajo',
  minimal: 'Mínimo',
  none: 'Ninguno',
};
let catalogPromise = null;
let catalogFailed = false;
let catalogLoaded = false;
let reconcilePromise = null;
let reconcileFailed = false;
const ROOM_HASH_RE = /^#\/c\/(\d+)$/;

const ICON_PANEL_LEFT = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3h11v10h-11zM6.5 3v10"/></svg>`;
const ICON_PANEL_RIGHT = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2.5 3h11v10h-11zM9.5 3v10"/></svg>`;
const ICON_MORE = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3.5h.01M8 8h.01M8 12.5h.01" stroke-width="3"/></svg>`;
const ICON_SEND = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/></svg>`;
const ICON_TRASH = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M3.5 4h9M6 4V3h4v1M5 4.5l.4 8.5h5.2L11 4.5M6.5 6.5v5M9.5 6.5v5"/></svg>`;
const ICON_PLUS = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 3v10M3 8h10"/></svg>`;

const ICON_IMAGE = `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="M2 3h12v10H2zM2 11l3.5-3.5L8 10l2-2 4 4M10.5 5.5h.01"/></svg>`;

/** 'replace' and 'invite' seat sofistas; 'scribe' picks one model, or none. */
let modelsModalMode = 'replace';

const state = {
  apiKeyConfigured: false,
  view: 'list',
  conversations: [],
  conversation: null,
  mentors: [],
  messages: [],
  roundCandidates: [],
  pendingCandidates: [],
  discardedCandidates: [],
  roomTab: 'conversation',
  draftTabId: null,
  loading: false,
  error: '',
  modelsCache: [],
  selectedModelIds: new Set(),
  modelsLoading: false,
  catalogError: '',
  keyRequired: false,
  sidebarQuery: '',
  sidebarCollapsed: window.matchMedia('(max-width: 768px)').matches,
  paramsCollapsed: window.matchMedia('(max-width: 768px)').matches,
  composerDraft: '',
  /** Images waiting to be sent: [{ file, url }], url being the local preview. */
  composerImages: [],
  /**
   * The turn under way: { conversationId, started, failed } plus the question
   * and its images until the server has saved them.
   */
  asking: null,
  /** An opinion is being chosen or let go. It can happen during a turn. */
  choosing: false,
  deleteTarget: null,
  projects: [],
  editingProjectId: null,
  notebook: null,
  mcpServers: [],
  mcpError: '',
};

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    data = null;
  }
  if (!res.ok) throw apiError(res.status, data);
  return data;
}

function apiError(status, data) {
  return Object.assign(new Error(data?.error || `Error ${status}`), {
    status,
    data,
  });
}

/**
 * Ask the table. onEvent gets each thing as it happens; resolves with the last
 * one. An error without data means the line was cut, not that the turn failed.
 */
async function streamTurn(conversationId, payload, onEvent) {
  const res = await fetch(`/api/conversations/${conversationId}/turns`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/x-ndjson',
    },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw apiError(res.status, await res.json().catch(() => null));

  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let last = null;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (buffer + value).split('\n');
    buffer = lines.pop();
    for (const line of lines) {
      last = JSON.parse(line);
      onEvent(last);
    }
  }
  if (last?.type === 'failed') throw apiError(last.status, last);
  if (last?.type !== 'done') throw new Error('Se cortó la conexión con el servidor');
  return last;
}

function escapeHtml(str) {
  return String(str)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

marked.setOptions({
  gfm: true,
  breaks: true,
});

function wrapMarkdownTables(html) {
  return String(html).replace(
    /<table[\s\S]*?<\/table>/gi,
    (table) => `<div class="table-wrap">${table}</div>`
  );
}

function renderMarkdown(text) {
  const raw = marked.parse(String(text ?? ''), { async: false });
  const clean = DOMPurify.sanitize(raw, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['class'],
  });
  return wrapMarkdownTables(clean);
}

function isPending(candidate) {
  return candidate?.status === 'pending';
}

function hasPendingChoices(round = state.roundCandidates) {
  return (round || []).some(isPending);
}

function isBusy() {
  return state.loading || state.choosing;
}

/** The turn under way in the room on screen, if there is one. */
function roomAsking() {
  const { asking, conversation } = state;
  return asking && asking.conversationId === conversation?.id ? asking : null;
}

function waitingMentors() {
  const asking = roomAsking();
  if (!asking) return [];
  const answered = new Set(state.roundCandidates.map((c) => c.mentor_id));
  return state.mentors.filter(
    (m) => !answered.has(m.id) && !asking.failed.includes(m.id)
  );
}

/** Place at the table; whoever left it goes last. */
function seatOrder(mentorId) {
  const index = state.mentors.findIndex((m) => m.id === mentorId);
  return index < 0 ? state.mentors.length : index;
}

function setRound(round) {
  state.roundCandidates = round;
  state.pendingCandidates = round.filter(isPending);
}

/** Add or update opinions, without moving the reader from the one on screen. */
function mergeRound(candidates) {
  const byId = new Map(
    [...state.roundCandidates, ...candidates].map((c) => [c.id, c])
  );
  setRound(
    [...byId.values()].sort(
      (a, b) => seatOrder(a.mentor_id) - seatOrder(b.mentor_id) || a.id - b.id
    )
  );
  if (!byId.has(state.draftTabId)) {
    state.draftTabId = candidates[0]?.id ?? null;
  }
}

function dateLocale() {
  return state.conversation?.language === 'en' ? 'en' : 'es';
}

function formatDate(iso) {
  try {
    return new Date(iso + (iso.endsWith('Z') ? '' : 'Z')).toLocaleString(
      dateLocale(),
      {
        dateStyle: 'short',
        timeStyle: 'short',
      }
    );
  } catch {
    return iso;
  }
}

/** The hour if it is today, the day if it is this year, else the month. */
function formatShortDate(iso) {
  const date = new Date(iso + (iso.endsWith('Z') ? '' : 'Z'));
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const options =
    date.toDateString() === now.toDateString()
      ? { hour: '2-digit', minute: '2-digit' }
      : date.getFullYear() === now.getFullYear()
        ? { day: 'numeric', month: 'short' }
        : { month: 'short', year: 'numeric' };
  return date.toLocaleString('es', options);
}

function syncDocumentLang() {
  document.documentElement.lang =
    state.conversation?.language === 'en' ? 'en' : 'es';
}

function parseRoomHash() {
  const match = String(location.hash || '').match(ROOM_HASH_RE);
  return match ? Number(match[1]) : null;
}

function setRoomHash(id) {
  const next = `#/c/${id}`;
  if (location.hash !== next) {
    history.replaceState(null, '', next);
  }
}

function clearRoomHash() {
  if (location.hash) {
    history.replaceState(null, '', `${location.pathname}${location.search}`);
  }
}

function languageLabel(lang) {
  return lang === 'en' ? 'EN' : 'ES';
}

function preferredLanguage() {
  try {
    const stored = localStorage.getItem(LANG_KEY);
    if (stored === 'en' || stored === 'es') return stored;
  } catch {
    /* ignore */
  }
  return 'es';
}

function rememberLanguage(lang) {
  try {
    localStorage.setItem(LANG_KEY, lang === 'en' ? 'en' : 'es');
  } catch {
    /* ignore */
  }
}

function snapshotComposer() {
  const area = document.querySelector('#compose-form textarea');
  if (area) state.composerDraft = area.value;
}

function restoreComposer() {
  const area = document.querySelector('#compose-form textarea');
  if (area && state.composerDraft) {
    area.value = state.composerDraft;
    resizeComposer(area);
  }
}

function resizeComposer(area) {
  area.style.height = 'auto';
  area.style.height = `${area.scrollHeight}px`; // CSS holds the limits.
}

function isNarrow() {
  return window.matchMedia('(max-width: 768px)').matches;
}

function inRoom() {
  return state.view === 'room' && Boolean(state.conversation);
}

function syncShell() {
  appEl.classList.toggle('sidebar-collapsed', state.sidebarCollapsed);
  appEl.classList.toggle('params-collapsed', state.paramsCollapsed);
  appEl.classList.toggle('has-params', inRoom());
  const overlay =
    isNarrow() &&
    (!state.sidebarCollapsed || (inRoom() && !state.paramsCollapsed));
  sidebarBackdrop.hidden = !overlay;
}

function closeSidebar() {
  state.sidebarCollapsed = true;
  syncShell();
}

function openSidebar() {
  state.sidebarCollapsed = false;
  if (isNarrow()) state.paramsCollapsed = true;
  syncShell();
}

function toggleSidebar() {
  if (state.sidebarCollapsed) openSidebar();
  else closeSidebar();
}

const notebook = setupNotebook({
  state,
  api,
  formatDate,
  paintStatus: paintScribeStatus,
});
const organon = setupOrganon({
  state,
  api,
  escapeHtml,
  onChange: () => {
    snapshotComposer();
    render();
  },
});

function closeSidebarIfNarrow() {
  if (isNarrow()) closeSidebar();
}

function closeParams() {
  state.paramsCollapsed = true;
  syncShell();
}

function openParams() {
  state.paramsCollapsed = false;
  if (isNarrow()) state.sidebarCollapsed = true;
  syncShell();
}

function toggleParams() {
  if (state.paramsCollapsed) openParams();
  else closeParams();
}

function headMenuHtml() {
  return `<button type="button" class="btn plain icon-only btn-menu" id="btn-menu" aria-label="Mostrar salas">
          ${ICON_PANEL_LEFT}
        </button>`;
}

async function refreshKeyStatus() {
  const data = await api('/api/settings/key');
  state.apiKeyConfigured = Boolean(data.configured);
  return state.apiKeyConfigured;
}

async function loadConversations() {
  const data = await api('/api/conversations');
  state.conversations = data.conversations || [];
}

async function loadProjects() {
  state.projects = (await api('/api/projects')).projects;
}

async function loadRoom(id, { keepDraft = false } = {}) {
  const [data, notebookData] = await Promise.all([
    api(`/api/conversations/${id}`),
    api(`/api/conversations/${id}/memory`),
  ]);
  state.notebook = notebookData;
  state.conversation = data.conversation;
  state.mentors = data.mentors || [];
  state.messages = data.messages || [];
  state.roundCandidates = data.roundCandidates || data.pendingCandidates || [];
  state.pendingCandidates =
    data.pendingCandidates || state.roundCandidates.filter(isPending);
  state.discardedCandidates = data.discardedCandidates || [];
  state.view = 'room';
  state.roomTab = 'conversation';
  if (!keepDraft) {
    state.composerDraft = '';
    clearComposerImages();
  }
  const firstOpen = state.roundCandidates.find(isPending);
  state.draftTabId = (firstOpen || state.roundCandidates[0] || {}).id ?? null;
  setRoomHash(id);
  if (notebookData.scribe.running) notebook.refresh();
  if (state.asking?.followed && !roomAsking()) stopFollowing();
  if (data.deliberating && !state.asking) followTurn(id);
}

async function createRoom(projectId = null) {
  const data = await api('/api/conversations', {
    method: 'POST',
    body: JSON.stringify({
      title: 'Nueva sala',
      language: preferredLanguage(),
      project_id: projectId,
    }),
  });
  await loadConversations();
  await loadRoom(data.conversation.id, { keepDraft: true });
}

function openKeyDialog({ required = false } = {}) {
  keyError.hidden = true;
  keyError.textContent = '';
  keyInput.value = '';
  state.keyRequired = required;
  keyCancel.hidden = required;
  keyDialog.showModal();
}

keyCancel.addEventListener('click', () => keyDialog.close());

keyDialog.addEventListener('cancel', (event) => {
  if (state.keyRequired && !state.apiKeyConfigured) {
    event.preventDefault();
  }
});

keyForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  keyError.hidden = true;
  try {
    await api('/api/settings/key', {
      method: 'PUT',
      body: JSON.stringify({ apiKey: keyInput.value }),
    });
    state.apiKeyConfigured = true;
    state.keyRequired = false;
    keyDialog.close();
    await boot();
  } catch (err) {
    keyError.textContent = err.message;
    keyError.hidden = false;
  }
});

btnSettings.addEventListener('click', () => openKeyDialog());
setupGuide();

async function startRoom(projectId = null) {
  if (!state.apiKeyConfigured) {
    openKeyDialog({ required: true });
    return;
  }
  try {
    state.error = '';
    await createRoom(projectId);
    closeSidebarIfNarrow();
    render();
  } catch (err) {
    state.error = err.message;
    render();
  }
}

btnNew.addEventListener('click', () => startRoom());

function openSchoolDialog(project = null) {
  state.editingProjectId = project?.id ?? null;
  document.getElementById('school-title').textContent = project
    ? 'Escuela'
    : 'Nueva escuela';
  schoolForm.elements.name.value = project?.name || '';
  schoolForm.elements.instructions.value = project?.instructions || '';
  schoolDelete.hidden = !project;
  schoolError.hidden = true;
  schoolDialog.showModal();
}

btnNewSchool.addEventListener('click', () => openSchoolDialog());

document
  .getElementById('school-cancel')
  .addEventListener('click', () => schoolDialog.close());

schoolForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const id = state.editingProjectId;
  try {
    await api(id ? `/api/projects/${id}` : '/api/projects', {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify({
        name: schoolForm.elements.name.value,
        instructions: schoolForm.elements.instructions.value,
      }),
    });
    schoolDialog.close();
    await loadProjects();
    snapshotComposer();
    render();
  } catch (err) {
    schoolError.textContent = err.message;
    schoolError.hidden = false;
  }
});

schoolDelete.addEventListener('click', () => {
  const project = state.projects.find((p) => p.id === state.editingProjectId);
  schoolDialog.close();
  askDelete(
    { kind: 'project', id: project.id },
    `Se eliminará la escuela «${project.name}» con sus instrucciones. Sus salas se conservan y sus notas pasan a data/notas/.trash.`
  );
});

sidebarSearch.addEventListener('input', () => {
  state.sidebarQuery = sidebarSearch.value;
  renderSidebar();
});

btnCollapse.addEventListener('click', closeSidebar);
btnParamsCollapse.addEventListener('click', closeParams);
sidebarBackdrop.addEventListener('click', () => {
  closeSidebar();
  closeParams();
});
syncShell();

modelsCancel.addEventListener('click', () => modelsDialog.close());

modelsSearch.addEventListener('input', () => renderModelsList());

async function saveScribe() {
  const patch = { scribe_model_id: [...state.selectedModelIds][0] || null };
  const projectId = state.conversation.project_id;
  modelsStatus.textContent = 'Guardando…';
  try {
    if (projectId) {
      await api(`/api/projects/${projectId}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
    } else {
      await saveRoomMeta(patch);
    }
    await notebook.refresh();
    modelsDialog.close();
    snapshotComposer();
    render();
  } catch (err) {
    modelsStatus.textContent = err.message;
  }
}

modelsConfirm.addEventListener('click', async () => {
  if (!state.conversation) return;
  if (modelsModalMode === 'scribe') {
    await saveScribe();
    return;
  }
  const selected = state.modelsCache.filter((m) =>
    state.selectedModelIds.has(m.id)
  );
  const seated = new Set(state.mentors.map((m) => m.model_id));
  const invitees =
    modelsModalMode === 'invite'
      ? selected.filter((m) => !seated.has(m.id))
      : selected;
  if (modelsModalMode !== 'invite' && selected.length === 0) {
    modelsStatus.textContent = 'Selecciona al menos un modelo.';
    return;
  }
  if (modelsModalMode === 'invite' && invitees.length === 0) {
    modelsDialog.close();
    return;
  }
  if (selected.length > MAX_MENTORS) {
    modelsStatus.textContent = `Máximo ${MAX_MENTORS} sofistas por sala.`;
    return;
  }

  const existingByModel = new Map(state.mentors.map((m) => [m.model_id, m]));

  const joining = modelsModalMode === 'invite' ? invitees : selected;
  const staying = state.mentors.filter((m) => state.selectedModelIds.has(m.model_id));
  const names = pickNames(joining.length, [
    ...staying.map((m) => m.name),
    ...state.messages.map((msg) => msg.mentor_name).filter(Boolean),
  ]);
  const mentors = joining.map((m, index) => {
    const previous = existingByModel.get(m.id);
    return mentorPayload(m, index, previous, previous?.name || names.shift());
  });

  try {
    modelsStatus.textContent = 'Guardando…';
    const data = await api(
      `/api/conversations/${state.conversation.id}/mentors`,
      {
        method: modelsModalMode === 'invite' ? 'POST' : 'PUT',
        body: JSON.stringify({ mentors }),
      }
    );
    state.mentors = data.mentors;
    if (data.roundCandidates) {
      state.roundCandidates = data.roundCandidates;
      state.pendingCandidates =
        data.pendingCandidates ||
        state.roundCandidates.filter(isPending);
    }
    if (data.discardedCandidates) {
      state.discardedCandidates = data.discardedCandidates;
    }
    modelsDialog.close();
    // Invitar no arranca un turno: el draft se queda para el siguiente envío.
    if (modelsModalMode === 'invite') {
      render();
      return;
    }
    await loadRoom(state.conversation.id, { keepDraft: true });
    const pendingSend = state.composerDraft.trim();
    if (
      (pendingSend || state.composerImages.length) &&
      state.conversation &&
      state.mentors.length > 0
    ) {
      await sendTurn(pendingSend);
    } else {
      render();
    }
  } catch (err) {
    modelsStatus.textContent = err.message;
  }
});

deleteForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = event.submitter?.value;
  const target = state.deleteTarget;
  state.deleteTarget = null;
  if (value !== 'delete' || !target) {
    deleteDialog.close();
    return;
  }
  const { kind, id } = target;
  try {
    snapshotComposer();
    await api(
      kind === 'project' ? `/api/projects/${id}` : `/api/conversations/${id}`,
      { method: 'DELETE' }
    );
    if (kind === 'project') {
      await loadProjects();
      if (state.conversation?.project_id === id) {
        await loadRoom(state.conversation.id, { keepDraft: true });
      }
    } else if (state.conversation?.id === id) {
      state.view = 'list';
      state.conversation = null;
      state.mentors = [];
      state.messages = [];
      state.roundCandidates = [];
      state.pendingCandidates = [];
      state.discardedCandidates = [];
      clearRoomHash();
    }
    deleteDialog.close();
    await loadConversations();
    render();
  } catch (err) {
    state.error = err.message;
    deleteDialog.close();
    render();
  }
});

/** What this model cannot do, among what the room may ask of it. */
function modelLimits(model) {
  if (!model) return '';
  return [
    model.vision ? '' : 'no ve imágenes',
    model.tools ? '' : 'no usa herramientas',
  ]
    .filter(Boolean)
    .join(' · ');
}

function modelName(id) {
  return state.modelsCache.find((m) => m.id === id)?.name || String(id || '');
}

function effortChoices(model) {
  const efforts = model?.reasoning?.supported_efforts;
  if (!Array.isArray(efforts)) return null;
  const choices = efforts.filter((effort) =>
    Object.prototype.hasOwnProperty.call(EFFORT_LABELS, effort)
  );
  return choices.length ? choices : null;
}

function defaultEffortFor(model) {
  const choices = effortChoices(model);
  if (!choices) return null;
  const preferred = model.reasoning?.default_effort;
  if (preferred && choices.includes(preferred)) return preferred;
  if (choices.includes('medium')) return 'medium';
  return choices[0];
}

function effortLabel(effort) {
  return EFFORT_LABELS[effort] || effort;
}

function mentorPayload(model, index, previous, name) {
  const choices = effortChoices(model);
  const reasoning_effort = choices
    ? chooseReasoningEffort(
        previous ? previous.reasoning_effort : undefined,
        choices,
        defaultEffortFor(model)
      )
    : null;
  return {
    model_id: model.id,
    name,
    sort_order: index,
    reasoning_effort,
  };
}

function rememberModels(models) {
  state.modelsCache = models || [];
  catalogLoaded = true;
  catalogFailed = false;
  state.catalogError = '';
}

function ensureModelCatalog() {
  if (
    state.modelsCache.length ||
    catalogLoaded ||
    !state.apiKeyConfigured ||
    catalogPromise ||
    catalogFailed
  ) {
    return;
  }
  catalogPromise = api('/api/models')
    .then((data) => {
      rememberModels(data.models || []);
    })
    .catch((err) => {
      catalogFailed = true;
      state.catalogError = err.message || 'No se pudo cargar el catálogo';
    })
    .finally(() => {
      catalogPromise = null;
      if (state.view === 'room') render();
    });
}

function retryModelCatalog() {
  catalogFailed = false;
  catalogLoaded = false;
  state.catalogError = '';
  ensureModelCatalog();
  render();
}

function modelForMentor(mentor) {
  return state.modelsCache.find((item) => item.id === mentor.model_id) || null;
}

function resolvedEffort(mentor, model) {
  if (!model) return mentor.reasoning_effort ?? null;
  const choices = effortChoices(model);
  if (!choices) return null;
  return chooseReasoningEffort(
    mentor.reasoning_effort ?? null,
    choices,
    defaultEffortFor(model)
  );
}

function reconcileEfforts() {
  if (
    !state.modelsCache.length ||
    reconcilePromise ||
    reconcileFailed ||
    isBusy()
  ) {
    return;
  }
  const fixes = [];
  for (const mentor of state.mentors) {
    const next = resolvedEffort(mentor, modelForMentor(mentor));
    if (next !== (mentor.reasoning_effort ?? null)) {
      fixes.push({ id: mentor.id, reasoning_effort: next });
    }
  }
  if (fixes.length === 0) return;
  reconcilePromise = Promise.all(
    fixes.map((fix) => saveMentorEffort(fix.id, fix.reasoning_effort))
  )
    .then(() => {
      reconcileFailed = false;
    })
    .catch((err) => {
      reconcileFailed = true;
      state.error = err.message;
    })
    .finally(() => {
      reconcilePromise = null;
      if (state.view === 'room') render();
    });
}

function effortControlHtml(mentor, busy) {
  if (state.catalogError || !state.modelsCache.length) {
    return '';
  }
  const model = modelForMentor(mentor);
  const choices = effortChoices(model);
  if (!choices) return '';
  const current = resolvedEffort(mentor, model) || '';
  const options = [
    `<option value="" ${current === '' ? 'selected' : ''}>Por defecto</option>`,
    ...choices.map(
      (effort) =>
        `<option value="${escapeHtml(effort)}" ${
          effort === current ? 'selected' : ''
        }>${escapeHtml(effortLabel(effort))}</option>`
    ),
  ].join('');
  return `<label class="mentor-effort">Pensamiento
    <select data-effort="${mentor.id}" aria-label="Nivel de pensamiento de ${escapeHtml(
      mentor.name
    )}" ${busy ? 'disabled' : ''}>${options}</select>
  </label>`;
}

/** OpenRouter quotes dollars per token; people compare them per million. */
function pricePerMillion(value) {
  const dollars = Number(value) * 1e6;
  const digits = dollars < 0.1 ? 3 : 2;
  return `$${dollars.toLocaleString('en', { maximumFractionDigits: digits })}`;
}

function formatPricing(pricing) {
  if (pricing?.prompt == null || pricing.completion == null) return '';
  const prices = [pricing.prompt, pricing.completion];
  if (prices.some((price) => !(Number(price) >= 0))) return 'Variable';
  if (prices.every((price) => Number(price) === 0)) return 'Gratis';
  return prices.map(pricePerMillion).join(' / ');
}

function modelRowHtml(model, { type, checked, disabled = false, seated = false }) {
  const limits = modelLimits(model);
  return `
    <label class="model-row${seated ? ' is-seated' : ''}">
      <input type="${type}" name="model" data-model-id="${escapeHtml(model.id)}" ${
        checked ? 'checked' : ''
      } ${disabled ? 'disabled' : ''} />
      <span>
        <span class="title">${escapeHtml(model.name || model.id)}</span>
        <span class="id">${escapeHtml(model.id)}${limits ? ` · ${limits}` : ''}</span>
      </span>
      <span class="aside">${
        seated ? 'Ya en la mesa' : escapeHtml(formatPricing(model.pricing))
      }</span>
    </label>`;
}

/** One choice: the current scribe and the models at the table come first. */
function scribeRowsHtml(models, showNone) {
  const chosen = [...state.selectedModelIds][0] || '';
  const near = [chosen, ...state.mentors.map((m) => m.model_id)];
  const rank = (m) => (near.includes(m.id) ? near.indexOf(m.id) : near.length);
  const none = `
    <label class="model-row">
      <input type="radio" name="model" data-model-id="" ${chosen ? '' : 'checked'} />
      <span>
        <span class="title">Sin escribano</span>
        <span class="id">Las notas las llevas tú</span>
      </span>
      <span class="aside"></span>
    </label>`;
  return [
    showNone ? none : '',
    ...models
      .toSorted((a, b) => rank(a) - rank(b))
      .map((m) =>
        modelRowHtml(
          { ...m, vision: true, tools: true }, // it needs neither
          { type: 'radio', checked: m.id === chosen }
        )
      ),
  ].join('');
}

function sofistaRowsHtml(models) {
  const seats = new Set(state.mentors.map((x) => x.model_id));
  const atCap = state.selectedModelIds.size >= MAX_MENTORS;
  return models
    .map((m) => {
      const seated = modelsModalMode === 'invite' && seats.has(m.id);
      const checked = state.selectedModelIds.has(m.id);
      return modelRowHtml(m, {
        type: 'checkbox',
        checked,
        seated,
        disabled: seated || (!checked && atCap),
      });
    })
    .join('');
}

function renderModelsList() {
  if (state.modelsLoading) {
    modelsList.innerHTML = `<div class="pane-empty">Cargando…</div>`;
    return;
  }

  const q = modelsSearch.value.trim().toLowerCase();
  const filtered = !q
    ? state.modelsCache
    : state.modelsCache.filter(
        (m) =>
          String(m.id).toLowerCase().includes(q) ||
          String(m.name).toLowerCase().includes(q)
      );
  const picksScribe = modelsModalMode === 'scribe';

  if (filtered.length === 0 && !(picksScribe && !q)) {
    modelsList.innerHTML = `<div class="pane-empty">Nada que mostrar.</div>`;
    return;
  }

  modelsList.innerHTML = picksScribe
    ? scribeRowsHtml(filtered, !q)
    : sofistaRowsHtml(filtered);

  modelsList.querySelectorAll('input').forEach((input) => {
    input.addEventListener('change', () => {
      const id = input.getAttribute('data-model-id');
      if (picksScribe) {
        // Not drawn again: the arrow keys would lose their place.
        state.selectedModelIds = new Set(id ? [id] : []);
        return;
      }
      if (input.checked) {
        if (state.selectedModelIds.size >= MAX_MENTORS) {
          input.checked = false;
          modelsStatus.textContent = `Máximo ${MAX_MENTORS} sofistas por sala.`;
          return;
        }
        state.selectedModelIds.add(id);
      } else {
        state.selectedModelIds.delete(id);
      }
      renderModelsList();
    });
  });
}

const MODELS_MODAL = {
  replace: {
    title: 'Modelos',
    copy: 'Catálogo de OpenRouter. Marca hasta 8 sofistas de esta sala.',
    confirm: 'Confirmar',
  },
  invite: {
    title: 'Invitar',
    copy: 'Suma modelos al consejo. Los sofistas actuales se quedan.',
    confirm: 'Invitar',
  },
  scribe: {
    title: 'Escribano',
    copy: 'Un modelo que toma notas al cerrar cada ronda. Uno económico suele bastar.',
    confirm: 'Confirmar',
  },
};

async function openModelsModal(mode = 'replace') {
  const invite = mode === 'invite';
  if (isBusy()) return;
  if (!state.apiKeyConfigured) {
    openKeyDialog({ required: true });
    return;
  }
  if (mode === 'replace' && state.roundCandidates.some(isPending)) {
    state.error = 'Hay opiniones por revisar. Elige o pulsa Continuar.';
    render();
    return;
  }
  if (invite && state.mentors.length >= MAX_MENTORS) {
    state.error = `Máximo ${MAX_MENTORS} sofistas por sala.`;
    render();
    return;
  }
  modelsModalMode = mode;
  const words = MODELS_MODAL[mode];
  document.getElementById('models-title').textContent = words.title;
  document.getElementById('models-copy').textContent = words.copy;
  modelsConfirm.textContent = words.confirm;
  state.selectedModelIds = new Set(
    mode === 'scribe'
      ? [state.notebook?.scribe.model_id].filter(Boolean)
      : state.mentors.map((m) => m.model_id)
  );
  modelsSearch.value = '';
  modelsStatus.textContent = '';
  state.modelsLoading = true;
  renderModelsList();
  modelsDialog.showModal();

  try {
    const data = await api('/api/models');
    rememberModels(data.models || []);
    modelsStatus.textContent = `${state.modelsCache.length} modelos. Dólares por millón de tokens, entrada / salida.`;
  } catch (err) {
    if (!state.modelsCache.length) {
      catalogFailed = true;
      state.catalogError = err.message || 'No se pudo cargar el catálogo';
      if (state.view === 'room') render();
    }
    modelsStatus.textContent = err.message;
  } finally {
    state.modelsLoading = false;
    renderModelsList();
  }
}

function askDelete(target, copy) {
  state.deleteTarget = target;
  deleteCopy.textContent = copy;
  deleteDialog.showModal();
}

async function saveMentorEffort(mentorId, reasoningEffort) {
  const data = await api(
    `/api/conversations/${state.conversation.id}/mentors/${mentorId}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ reasoning_effort: reasoningEffort }),
    }
  );
  const idx = state.mentors.findIndex((m) => m.id === mentorId);
  if (idx >= 0) state.mentors[idx] = data.mentor;
}

async function saveMentorName(mentorId, name) {
  const data = await api(
    `/api/conversations/${state.conversation.id}/mentors/${mentorId}`,
    {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    }
  );
  const idx = state.mentors.findIndex((m) => m.id === mentorId);
  if (idx >= 0) state.mentors[idx] = data.mentor;
}

async function saveRoomMeta(patch) {
  const c = state.conversation;
  const data = await api(`/api/conversations/${c.id}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
  state.conversation = data.conversation;
  rememberLanguage(data.conversation.language);
  await loadConversations();
}

function composerDisabled() {
  return hasPendingChoices() || isBusy();
}

function clearComposerImages() {
  for (const { url } of state.composerImages) URL.revokeObjectURL(url);
  state.composerImages = [];
}

function addComposerImages(files) {
  if (files.length === 0 || composerDisabled()) return;
  const room = MAX_IMAGES - state.composerImages.length;
  state.composerImages.push(
    ...files
      .slice(0, room)
      .map((file) => ({ file, url: URL.createObjectURL(file) }))
  );
  state.error =
    files.length > room ? `Máximo ${MAX_IMAGES} imágenes por mensaje.` : '';
  rerenderComposer();
}

function rerenderComposer() {
  snapshotComposer();
  render();
  document.querySelector('#compose-form textarea')?.focus();
}

function composerImagesHtml() {
  if (state.composerImages.length === 0) return '';
  const blind = state.mentors
    .filter((m) => modelForMentor(m)?.vision === false)
    .map((m) => m.name);
  return `
    ${
      blind.length
        ? `<p class="status-line">No verán las imágenes: ${escapeHtml(blind.join(', '))}.</p>`
        : ''
    }
    <div class="composer-images">
      ${state.composerImages
        .map(
          ({ file, url }, index) => `
        <div class="composer-image">
          <img src="${url}" alt="${escapeHtml(file.name)}" />
          <button type="button" data-remove-image="${index}" aria-label="Quitar ${escapeHtml(file.name)}">×</button>
        </div>`
        )
        .join('')}
    </div>`;
}

function composerHtml() {
  const disabled = composerDisabled() ? 'disabled' : '';
  return `
    <div class="composer-box" id="composer-box">
    ${composerImagesHtml()}
    <form id="compose-form" class="composer">
      <input type="file" id="image-input" accept="${IMAGE_TYPES.join(',')}" multiple hidden />
      <button type="button" class="btn plain icon-only" id="btn-image" aria-label="Adjuntar imágenes" ${disabled}>
        ${ICON_IMAGE}
      </button>
      <textarea name="content" rows="1" placeholder="Escribe…" aria-label="Mensaje" ${disabled}></textarea>
      <button type="submit" class="btn primary icon-only" aria-label="Enviar" ${disabled}>
        ${ICON_SEND}
      </button>
    </form>
    </div>
  `;
}

function bindComposer() {
  const form = document.getElementById('compose-form');
  const area = form?.querySelector('textarea');
  if (!form || !area) return;
  restoreComposer();
  area.addEventListener('input', () => {
    state.composerDraft = area.value;
    resizeComposer(area);
  });
  area.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });
  form.addEventListener('submit', onComposeSubmit);
  bindComposerImages(area);
}

function bindComposerImages(area) {
  const box = document.getElementById('composer-box');
  const input = document.getElementById('image-input');
  document
    .getElementById('btn-image')
    .addEventListener('click', () => input.click());
  input.addEventListener('change', () => addComposerImages(imagesFrom(input)));
  area.addEventListener('paste', (event) => {
    const files = imagesFrom(event.clipboardData);
    if (files.length === 0) return;
    event.preventDefault();
    addComposerImages(files);
  });
  box.addEventListener('dragover', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    box.classList.add('is-dropping');
  });
  box.addEventListener('dragleave', () => box.classList.remove('is-dropping'));
  box.addEventListener('drop', (event) => {
    if (!event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    box.classList.remove('is-dropping');
    addComposerImages(imagesFrom(event.dataTransfer));
  });
  box.querySelectorAll('[data-remove-image]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const [removed] = state.composerImages.splice(
        Number(btn.getAttribute('data-remove-image')),
        1
      );
      URL.revokeObjectURL(removed.url);
      rerenderComposer();
    });
  });
}

async function sendTurn(content) {
  const conversationId = state.conversation.id;
  const images = state.composerImages;
  const previousRound = state.roundCandidates;
  const asking = { conversationId, content, images, started: false, failed: [] };
  state.error = '';
  state.loading = true;
  state.composerDraft = '';
  state.composerImages = [];
  state.asking = asking;
  state.draftTabId = null;
  setRound([]);
  render();
  try {
    const attachment_ids = await Promise.all(
      images.map(({ file }) => uploadImage(api, conversationId, file))
    );
    const data = await streamTurn(
      conversationId,
      { content, attachment_ids },
      (event) => onTurnEvent(asking, event)
    );
    for (const { url } of images) URL.revokeObjectURL(url);
    if (roomAsking() === asking) {
      state.error = [
        ...data.errors.map(mentorErrorText),
        ...data.toolErrors.map((x) => `Órganon, ${x.server}: ${x.error}`),
      ].join(' · ');
      notebook.refresh();
    }
    await loadConversations();
  } catch (err) {
    if (roomAsking() === asking) {
      await recoverTurn(asking, err, previousRound);
    } else if (err.data || !asking.started) {
      // Looking at another room: the question must not be lost.
      const room = state.conversations.find((c) => c.id === conversationId);
      state.error = `«${room?.title ?? 'Otra sala'}»: ${err.message}`;
      state.composerDraft ||= content;
      if (state.composerImages.length === 0) state.composerImages = images;
    }
  } finally {
    if (state.asking === asking) {
      state.asking = null;
      state.loading = false;
    }
    renderInPlace();
  }
}

function mentorErrorText({ mentor_name, error }) {
  return `${mentor_name}: ${error}`;
}

function onTurnEvent(asking, event) {
  if (event.type === 'started') {
    asking.started = true;
    asking.messageId = event.userMessage.id;
  }
  if (event.type === 'mentor_error') asking.failed.push(event.error.mentor_id);
  if (roomAsking() !== asking) return;

  if (event.type === 'started') {
    if (!state.messages.some((m) => m.id === asking.messageId)) {
      state.messages = [...state.messages, event.userMessage];
    }
    renderInPlace();
  } else if (event.type === 'candidate') {
    mergeRound([event.candidate]);
    paintArrival();
  } else if (event.type === 'mentor_error') {
    state.error = [state.error, mentorErrorText(event.error)]
      .filter(Boolean)
      .join(' · ');
    renderInPlace();
  }
}

/** Give the question back, unless the server kept it with some opinions. */
async function recoverTurn(asking, err, previousRound) {
  const cut = asking.started && !err.data;
  let kept = false;
  if (cut) {
    state.asking = null;
    state.loading = false;
    try {
      await loadRoom(asking.conversationId, { keepDraft: true });
      kept = state.messages.some((m) => m.id === asking.messageId);
    } catch {
      // The server is still down: keep what is on screen.
    }
  } else {
    state.messages = state.messages.filter((m) => m.id !== asking.messageId);
    setRound(err.data?.roundCandidates || previousRound);
  }
  if (!kept) {
    state.composerDraft = asking.content;
    state.composerImages = asking.images;
  }
  state.error = [err.message, ...(err.data?.errors || []).map(mentorErrorText)].join(
    ' · '
  );
}

function stopFollowing() {
  state.asking = null;
  state.loading = false;
}

/** A turn this page did not start, or lost sight of: look until it is over. */
async function followTurn(conversationId) {
  const asking = { conversationId, started: true, failed: [], followed: true };
  state.asking = asking;
  state.loading = true;
  while (state.asking === asking) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    if (state.asking !== asking) return;
    if (roomAsking() !== asking) {
      stopFollowing();
      return;
    }
    try {
      const data = await api(`/api/conversations/${conversationId}`);
      if (roomAsking() !== asking) continue;
      state.messages = data.messages;
      mergeRound(data.roundCandidates);
      if (data.deliberating) {
        paintArrival();
        continue;
      }
    } catch (err) {
      if (roomAsking() !== asking) continue;
      state.error = err.message;
    }
    stopFollowing();
    renderInPlace();
  }
}

async function onComposeSubmit(event) {
  event.preventDefault();
  const form = event.target;
  const content = form.content.value.trim();
  if (!content && state.composerImages.length === 0) return;

  if (!state.apiKeyConfigured) {
    openKeyDialog({ required: true });
    return;
  }

  if (!state.conversation) {
    state.composerDraft = content;
    try {
      await createRoom();
      render();
      if (state.mentors.length === 0) openModelsModal();
      else await sendTurn(content);
    } catch (err) {
      state.error = err.message;
      render();
    }
    return;
  }
  if (state.mentors.length === 0) {
    state.composerDraft = content;
    openModelsModal();
    return;
  }

  await sendTurn(content);
}

function salaListHtml(items) {
  const activeId = state.conversation?.id;
  return `<ul class="sala-list">
    ${items
      .map(
        (c) => `
      <li class="sala-item ${c.id === activeId ? 'is-active' : ''}">
        <button type="button" class="sala-open" data-open="${c.id}" ${
          c.id === activeId ? 'aria-current="page"' : ''
        } title="${escapeHtml(
          `${c.title} · ${languageLabel(c.language)} · ${formatDate(c.updated_at)}`
        )}">
          <span class="title">${escapeHtml(c.title)}</span>
          <span class="meta">${escapeHtml(formatShortDate(c.updated_at))}</span>
        </button>
        <button type="button" class="sala-more" data-delete="${c.id}" aria-label="Eliminar ${escapeHtml(c.title)}" ${
            state.loading && c.id === activeId ? 'disabled' : ''
          }>
          ${ICON_TRASH}
        </button>
      </li>`
      )
      .join('')}
  </ul>`;
}

function schoolHtml(project, items) {
  const name = escapeHtml(project.name);
  return `<section class="school">
    <div class="school-head">
      <h2 class="school-name">${name}</h2>
      <button type="button" class="sala-more" data-new-in="${project.id}" aria-label="Nueva sala en ${name}" ${
        state.loading ? 'disabled' : ''
      }>${ICON_PLUS}</button>
      <button type="button" class="sala-more" data-edit-school="${project.id}" aria-label="Editar la escuela ${name}">${ICON_MORE}</button>
    </div>
    ${salaListHtml(items)}
  </section>`;
}

function renderSidebar() {
  const q = state.sidebarQuery.trim().toLowerCase();
  const items = !q
    ? state.conversations
    : state.conversations.filter((c) =>
        String(c.title).toLowerCase().includes(q)
      );
  const roomsOf = (projectId) =>
    items.filter((c) => (c.project_id ?? null) === projectId);
  // While searching, a school with no matching room is noise.
  const schools = state.projects.filter((p) => !q || roomsOf(p.id).length > 0);
  const loose = roomsOf(null);

  if (items.length === 0 && schools.length === 0) {
    salaNav.innerHTML = `<div class="nav-empty">${
      state.conversations.length === 0 ? 'Sin salas' : 'Sin coincidencias'
    }</div>`;
    return;
  }

  salaNav.innerHTML =
    schools.map((p) => schoolHtml(p, roomsOf(p.id))).join('') +
    (loose.length
      ? `<div class="${schools.length ? 'school-loose' : ''}">
          ${schools.length ? '<h2 class="school-name">Sin escuela</h2>' : ''}
          ${salaListHtml(loose)}
        </div>`
      : '');

  salaNav.querySelectorAll('[data-new-in]').forEach((btn) => {
    btn.addEventListener('click', () =>
      startRoom(Number(btn.getAttribute('data-new-in')))
    );
  });

  salaNav.querySelectorAll('[data-edit-school]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.getAttribute('data-edit-school'));
      openSchoolDialog(state.projects.find((p) => p.id === id));
    });
  });

  salaNav.querySelectorAll('[data-open]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        state.error = '';
        await loadRoom(Number(btn.getAttribute('data-open')));
        closeSidebarIfNarrow();
        render();
      } catch (err) {
        state.error = err.message;
        render();
      }
    });
  });

  salaNav.querySelectorAll('[data-delete]').forEach((btn) => {
    btn.addEventListener('click', (event) => {
      event.stopPropagation();
      const id = Number(btn.getAttribute('data-delete'));
      const conv = state.conversations.find((c) => c.id === id);
      if (conv) {
        askDelete({ kind: 'room', id }, `Se eliminará «${conv.title}».`);
      }
    });
  });
}

function bindRoomHead() {
  document.getElementById('btn-menu')?.addEventListener('click', toggleSidebar);
  document.getElementById('btn-params')?.addEventListener('click', openParams);

  const title = document.getElementById('room-title');
  title?.addEventListener('change', async () => {
    try {
      await saveRoomMeta({ title: title.value });
      renderSidebar();
    } catch (err) {
      state.error = err.message;
      render();
    }
  });
}

function bindParams() {
  document.getElementById('room-lang')?.addEventListener('change', async (e) => {
    try {
      await saveRoomMeta({ language: e.target.value });
      render();
    } catch (err) {
      state.error = err.message;
      render();
    }
  });

  const apply = async (change) => {
    snapshotComposer();
    try {
      state.error = '';
      await change();
    } catch (err) {
      state.error = err.message;
    }
    render();
  };

  document.getElementById('room-school')?.addEventListener('change', (e) =>
    apply(async () => {
      await saveRoomMeta({ project_id: Number(e.target.value) || null });
      await notebook.refresh();
    })
  );

  document
    .getElementById('room-scribe')
    ?.addEventListener('click', () => openModelsModal('scribe'));

  document
    .getElementById('btn-notebook')
    ?.addEventListener('click', () => notebook.open());

  document
    .getElementById('btn-organon')
    ?.addEventListener('click', () => organon.open());

  paramsBody.querySelectorAll('[data-mcp]').forEach((input) => {
    input.addEventListener('change', () =>
      apply(() =>
        saveRoomMeta({
          mcp_servers: [
            ...paramsBody.querySelectorAll('[data-mcp]:checked'),
          ].map((box) => box.getAttribute('data-mcp')),
        })
      )
    );
  });

  document.getElementById('btn-invite')?.addEventListener('click', () => {
    openModelsModal('invite');
  });

  document.getElementById('btn-models')?.addEventListener('click', () => {
    openModelsModal();
  });

  document.getElementById('btn-discarded')?.addEventListener('click', () => {
    state.roomTab =
      state.roomTab === 'discarded' ? 'conversation' : 'discarded';
    render();
  });

  paramsBody.querySelectorAll('[data-mentor]').forEach((input) => {
    input.addEventListener('change', async () => {
      try {
        await saveMentorName(Number(input.getAttribute('data-mentor')), input.value);
      } catch (err) {
        state.error = err.message;
        render();
      }
    });
  });

  paramsBody.querySelector('[data-retry-catalog]')?.addEventListener('click', () => {
    retryModelCatalog();
  });

  paramsBody.querySelectorAll('[data-effort]').forEach((select) => {
    select.addEventListener('change', async () => {
      try {
        await saveMentorEffort(
          Number(select.getAttribute('data-effort')),
          select.value || null
        );
      } catch (err) {
        state.error = err.message;
        render();
      }
    });
  });

  paramsBody.querySelectorAll('[data-remove-mentor]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        state.error = '';
        const data = await api(
          `/api/conversations/${state.conversation.id}/mentors/${btn.getAttribute('data-remove-mentor')}`,
          { method: 'DELETE' }
        );
        state.mentors = data.mentors || [];
        state.roundCandidates = data.roundCandidates || [];
        state.pendingCandidates =
          data.pendingCandidates || state.roundCandidates.filter(isPending);
        if (data.discardedCandidates) {
          state.discardedCandidates = data.discardedCandidates;
        }
        if (data.messages) state.messages = data.messages;
        const still = state.roundCandidates.find(
          (x) => x.id === state.draftTabId
        );
        if (!still) {
          state.draftTabId = (state.roundCandidates[0] || {}).id ?? null;
        }
        render();
      } catch (err) {
        state.error = err.message;
        render();
      }
    });
  });
}

function scribeStatusText() {
  const { scribe, notes = [] } = state.notebook || {};
  if (scribe?.running) return 'El escribano está escribiendo…';
  if (scribe?.error) return `El escribano falló: ${scribe.error}`;
  if (notes.length > 0) {
    const count = notes.length === 1 ? '1 nota' : `${notes.length} notas`;
    return `${count}. La última, ${formatDate(notes[0].updated_at)}.`;
  }
  return scribe?.model_id
    ? 'Tomará notas de cada ronda cuando la cierres.'
    : 'Elige un modelo para que tome las notas. Cada ronda le cuesta una consulta.';
}

/** Only the line of text: a full render would steal focus while polling. */
function paintScribeStatus() {
  const line = document.getElementById('scribe-status');
  if (line) line.textContent = scribeStatusText();
}

function scribeButtonHtml(disabled) {
  const id = state.notebook?.scribe.model_id;
  const price = formatPricing(state.modelsCache.find((m) => m.id === id)?.pricing);
  return `<button type="button" class="pick" id="room-scribe" ${disabled}>
          <span>${escapeHtml(id ? modelName(id) : 'Sin escribano')}</span>
          <span class="aside">${escapeHtml(id ? price : 'Elegir')}</span>
        </button>`;
}

function memoryParamsHtml(busy) {
  const c = state.conversation;
  const disabled = busy ? 'disabled' : '';
  const servers = state.mcpServers;
  return `
    <section class="params-section">
      <h2 class="wired">Hypomnémata</h2>
      <div class="field">
        <span>${c.project_id ? 'Escribano de la escuela' : 'Escribano'}</span>
        ${scribeButtonHtml(disabled)}
      </div>
      <p class="params-copy" id="scribe-status">${escapeHtml(scribeStatusText())}</p>
      <button type="button" class="btn ghost btn-block" id="btn-notebook">Abrir las notas</button>
    </section>
    <section class="params-section">
      <h2 class="wired">Órganon</h2>
      <p class="params-copy">Los instrumentos (MCP) que los sofistas de esta sala pueden consultar.</p>
      ${state.mcpError ? `<p class="error">${escapeHtml(state.mcpError)}</p>` : ''}
      ${servers
        .map(
          ({ name }) => `
        <label class="params-check">
          <input type="checkbox" data-mcp="${escapeHtml(name)}" ${
            c.mcp_servers.includes(name) ? 'checked' : ''
          } ${disabled} />
          ${escapeHtml(name)}
        </label>`
        )
        .join('')}
      <button type="button" class="btn ghost btn-block" id="btn-organon">Configurar</button>
    </section>`;
}

function renderParams(hasPending) {
  const c = state.conversation;
  const busy = isBusy();
  const tab = state.roomTab || 'conversation';
  const discarded = state.discardedCandidates || [];
  const viewingDiscarded = tab === 'discarded';
  const discardedCopy = viewingDiscarded
    ? 'Estás viendo las opiniones que no entraron al hilo. Vuelve cuando quieras seguir la conversación.'
    : 'El río del olvido. Aquí quedan las opiniones que no elegiste: tú puedes leerlas, los sofistas ya no las recuerdan.';
  const discardedLabel = viewingDiscarded
    ? 'Volver'
    : `Ver descartadas${discarded.length ? ` (${discarded.length})` : ''}`;
  if (state.mentors.length > 0 || state.notebook?.scribe.model_id) {
    ensureModelCatalog();
  }
  if (state.modelsCache.length) reconcileEfforts();
  const canRemove = state.mentors.length > 1 && !busy;
  const canInvite = !busy && state.mentors.length < MAX_MENTORS;
  const mentors = state.mentors
    .map(
      (m) => `
        <div class="mentor">
          <div class="mentor-row">
            <input type="text" value="${escapeHtml(m.name)}" data-mentor="${m.id}" aria-label="Seudónimo" ${
              busy ? 'disabled' : ''
            } />
            <button type="button" class="mentor-remove" data-remove-mentor="${m.id}" aria-label="Quitar a ${escapeHtml(m.name)}" ${
              canRemove ? '' : 'disabled'
            }>
              ${ICON_TRASH}
            </button>
          </div>
          <span class="mentor-model" title="${escapeHtml(m.model_id)}">${escapeHtml(
            [modelName(m.model_id), modelLimits(modelForMentor(m))]
              .filter(Boolean)
              .join(' · ')
          )}</span>
          ${effortControlHtml(m, busy)}
        </div>`
    )
    .join('');

  paramsBody.innerHTML = `
    <section class="params-section">
      <h2 class="wired">Sala</h2>
      <div class="pair">
        <label>
          Idioma
          <select id="room-lang" ${busy ? 'disabled' : ''}>
            <option value="es" ${c.language === 'es' ? 'selected' : ''}>Español</option>
            <option value="en" ${c.language === 'en' ? 'selected' : ''}>Inglés</option>
          </select>
        </label>
        <label>
          Escuela
          <select id="room-school" ${busy ? 'disabled' : ''}>
            <option value="">Ninguna</option>
            ${state.projects
              .map(
                (p) =>
                  `<option value="${p.id}" ${p.id === c.project_id ? 'selected' : ''}>${escapeHtml(p.name)}</option>`
              )
              .join('')}
          </select>
        </label>
      </div>
    </section>
    <section class="params-section">
      <h2 class="wired">Sofistas</h2>
      ${
        mentors
          ? `<div class="mentor-list">${mentors}</div>`
          : `<p class="params-copy">La mesa está vacía.</p>`
      }
      ${
        state.catalogError
          ? `<p class="error">${escapeHtml(state.catalogError)}</p>
             <button type="button" class="btn ghost btn-block" data-retry-catalog>Reintentar</button>`
          : !state.modelsCache.length && state.mentors.length
            ? `<p class="params-copy">Cargando el catálogo…</p>`
            : ''
      }
      <div class="pair">
        <button type="button" class="btn ghost" id="btn-invite" ${
          canInvite ? '' : 'disabled'
        }>Invitar</button>
        <button type="button" class="btn ghost" id="btn-models" ${
          hasPending || busy ? 'disabled' : ''
        }>Modelos</button>
      </div>
    </section>
    ${memoryParamsHtml(busy)}
    <section class="params-section">
      <h2 class="wired">Lete</h2>
      <p class="params-copy">${discardedCopy}</p>
      <button type="button" class="btn ghost btn-block ${
        viewingDiscarded ? 'is-on' : ''
      }" id="btn-discarded">
        ${discardedLabel}
      </button>
    </section>
  `;
  bindParams();
}

function renderEmptyLanding() {
  main.innerHTML = `
    <div class="canvas">
      <header class="head">
        ${headMenuHtml()}
        <p class="wordmark wordmark-head" lang="el">σοφισταί</p>
      </header>
      <div class="empty-canvas">
        <div class="inner">
          <p class="empty-prompt">¿Qué quieres preguntar o discutir hoy?</p>
          ${state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : ''}
          ${composerHtml()}
        </div>
      </div>
    </div>
  `;
  document.getElementById('btn-menu')?.addEventListener('click', toggleSidebar);
  bindComposer();
}

function toolTraceHtml(candidate) {
  if (!candidate.tool_trace?.length) return '';
  const used = candidate.tool_trace.map(
    ({ server, tool, ok }) =>
      `${server ? `${server}, ` : ''}${tool}${ok ? '' : ' (falló)'}`
  );
  return `<p class="tool-trace">Consultó: ${escapeHtml([...new Set(used)].join(' · '))}</p>`;
}

function messageImagesHtml(msg) {
  if (!msg.attachments?.length) return '';
  return `<div class="msg-images">${msg.attachments
    .map((image) => {
      const src = `/api/conversations/${msg.conversation_id}/attachments/${image.id}`;
      return `<a href="${src}" target="_blank" rel="noopener"><img src="${src}" alt="${escapeHtml(image.name)}" /></a>`;
    })
    .join('')}</div>`;
}

/** One name on the line of the table, with its node. */
function seatHtml(name, index, waiting = false) {
  return `<span class="seat ${waiting ? 'is-waiting' : ''}" style="--i: ${index}"><span class="seat-name">${escapeHtml(name)}</span></span>`;
}

function emptyRoomHtml() {
  if (state.mentors.length === 0) {
    return `<div class="empty-room">
      <p class="empty-prompt">La mesa está vacía</p>
      <p class="hint-line">Sienta hasta ${MAX_MENTORS} sofistas para empezar.</p>
      <button type="button" class="btn primary" id="btn-seat">Elegir modelos</button>
    </div>`;
  }
  return `<div class="empty-room">
    <div class="seats">${state.mentors.map((m, i) => seatHtml(m.name, i)).join('')}</div>
    <p class="hint-line">La mesa está lista. Escribe y todos responderán a la vez.</p>
  </div>`;
}

function askingHtml({ content, images }) {
  return `<article class="msg user">
      <div class="sr-only">Tú</div>
      ${
        images.length
          ? `<div class="msg-images">${images
              .map(
                ({ file, url }) =>
                  `<img src="${url}" alt="${escapeHtml(file.name)}" />`
              )
              .join('')}</div>`
          : ''
      }
      ${content ? `<div class="body md">${renderMarkdown(content)}</div>` : ''}
    </article>`;
}

/** The whole table thinking, before the first opinion arrives. */
function deliberatingHtml() {
  return `<div class="empty-room">
      <div class="seats" aria-hidden="true">${waitingMentors()
        .map((m, i) => seatHtml(m.name, i, true))
        .join('')}</div>
      <p class="hint-line" role="status">Los sofistas deliberan…</p>
    </div>`;
}

function roundStatusText() {
  const waiting = waitingMentors().map((m) => m.name);
  if (waiting.length > 0) {
    const names = new Intl.ListFormat('es').format(waiting);
    return `${waiting.length === 1 ? 'Falta' : 'Faltan'} ${names}. Puedes ir leyendo y eligiendo.`;
  }
  return hasPendingChoices()
    ? 'Elige una o varias opiniones. Continuar cierra la ronda.'
    : '';
}

function activeCandidate(round = state.roundCandidates) {
  return round.find((c) => c.id === state.draftTabId) || round[0] || null;
}

/** Opinions are tabs; those still to come hold their place at the table. */
function seatsHtml(active) {
  const seats = [
    ...state.roundCandidates.map((cand) => ({
      order: seatOrder(cand.mentor_id),
      html: () => {
        const chosen = cand.status === 'selected';
        const current = cand.id === active.id;
        return `
          <button type="button" class="seat ${chosen ? 'is-chosen' : ''}" data-draft="${cand.id}" role="tab" aria-selected="${current}" tabindex="${current ? 0 : -1}" title="${escapeHtml(cand.mentor_name)}">
            <span class="seat-name">${escapeHtml(cand.mentor_name)}</span>
            ${chosen ? '<span class="sr-only">, elegida</span>' : ''}
          </button>`;
      },
    })),
    ...waitingMentors().map((mentor) => ({
      order: seatOrder(mentor.id),
      html: (index) => seatHtml(mentor.name, index, true),
    })),
  ].sort((a, b) => a.order - b.order);
  return `<div class="seats" role="tablist" aria-label="Opiniones de los sofistas">
        ${seats.map(({ html }, index) => html(index)).join('')}
      </div>`;
}

function councilHtml(round, hasPending) {
  const active = activeCandidate(round);
  if (!active) return '';
  const cannotChoose =
    state.choosing || (state.loading && !roomAsking()) ? 'disabled' : '';

  return `
    <section class="council">
      ${seatsHtml(active)}
      <div role="tabpanel" tabindex="0" aria-label="Opinión de ${escapeHtml(active.mentor_name)}">
        ${toolTraceHtml(active)}
        <div class="draft-body md">${renderMarkdown(active.content)}</div>
      </div>
      <div class="council-actions">
        ${
          active.status === 'selected'
            ? `<button type="button" class="btn ghost" data-unselect="${active.id}" ${cannotChoose}>Desmarcar</button>`
            : `<button type="button" class="btn primary" data-select="${active.id}" ${cannotChoose}>Elegir</button>`
        }
        ${
          hasPending
            ? `<button type="button" class="btn ghost" id="btn-dismiss" ${isBusy() ? 'disabled' : ''}>Continuar</button>`
            : ''
        }
      </div>
    </section>
  `;
}

function discardedHtml(discarded) {
  if (discarded.length === 0) {
    return `<div class="empty-room">
      <p class="empty-prompt">Nada que olvidar</p>
      <p class="hint-line">Aquí aparecerán las opiniones que no elijas.</p>
    </div>`;
  }
  const grouped = discarded.reduce((acc, cand) => {
    const key = String(cand.user_message_id);
    if (!acc[key]) acc[key] = { prompt: cand.user_prompt || '', items: [] };
    acc[key].items.push(cand);
    return acc;
  }, {});
  return `<div class="discarded-list">
    ${Object.values(grouped)
      .map(
        (group) => `
      <section class="discarded-group">
        <p class="discarded-prompt">${escapeHtml(
          group.prompt.length > 180
            ? `${group.prompt.slice(0, 180)}…`
            : group.prompt
        )}</p>
        ${group.items
          .map(
            (cand) => `
          <article class="discarded-item">
            <h2 class="wired">
              <span>${escapeHtml(cand.mentor_name)}
                <span class="muted">${escapeHtml(modelName(cand.model_id))}</span>
              </span>
            </h2>
            <div class="body md">${renderMarkdown(cand.content)}</div>
          </article>`
          )
          .join('')}
      </section>`
      )
      .join('')}
  </div>`;
}

function bindSeats() {
  const tabs = [...main.querySelectorAll('[data-draft]')];
  const showDraft = (tab) => {
    snapshotComposer();
    state.draftTabId = Number(tab.getAttribute('data-draft'));
    render();
    main
      .querySelector('[data-draft][aria-selected="true"]')
      ?.focus({ preventScroll: true });
  };
  tabs.forEach((tab, index) => {
    tab.addEventListener('click', () => showDraft(tab));
    tab.addEventListener('keydown', (event) => {
      const next = {
        ArrowLeft: tabs.at(index - 1),
        ArrowRight: tabs[(index + 1) % tabs.length],
        Home: tabs[0],
        End: tabs.at(-1),
      }[event.key];
      if (!next) return;
      event.preventDefault();
      showDraft(next);
    });
  });
}

/** Draw the room again and leave the keyboard where it was. */
function renderInPlace() {
  const from = document.activeElement?.closest('.council [role]');
  render();
  if (!from) return;
  const target = from.matches('[role="tabpanel"]')
    ? '[role="tabpanel"]'
    : '[data-draft][aria-selected="true"]';
  main.querySelector(target)?.focus({ preventScroll: true });
}

/**
 * An opinion arrived. While another one is being read only the table changes:
 * a full render would drop the text the reader has selected.
 */
function paintArrival() {
  const seats = main.querySelector('.council .seats');
  if (!seats) {
    renderInPlace();
    return;
  }
  const focused = seats.contains(document.activeElement);
  const { scrollLeft } = seats;
  seats.outerHTML = seatsHtml(activeCandidate());
  bindSeats();
  const drawn = main.querySelector('.council .seats');
  drawn.scrollLeft = scrollLeft;
  if (focused) {
    drawn.querySelector('[aria-selected="true"]').focus({ preventScroll: true });
  }
  document.getElementById('round-status').textContent = roundStatusText();
}

function bindCouncil(c) {
  bindSeats();

  main.querySelectorAll('[data-select]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        state.error = '';
        state.choosing = true;
        snapshotComposer();
        render();
        const data = await api(`/api/conversations/${c.id}/select`, {
          method: 'POST',
          body: JSON.stringify({
            candidate_id: Number(btn.getAttribute('data-select')),
          }),
        });
        state.messages = data.messages;
        mergeRound(data.roundCandidates);
        if (data.discardedCandidates) {
          state.discardedCandidates = data.discardedCandidates;
        }
      } catch (err) {
        state.error = err.message;
      } finally {
        state.choosing = false;
        render();
      }
    });
  });

  main.querySelectorAll('[data-unselect]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      try {
        state.error = '';
        state.choosing = true;
        snapshotComposer();
        render();
        const data = await api(`/api/conversations/${c.id}/unselect`, {
          method: 'POST',
          body: JSON.stringify({
            candidate_id: Number(btn.getAttribute('data-unselect')),
          }),
        });
        state.messages = data.messages;
        mergeRound(data.roundCandidates);
        if (data.discardedCandidates) {
          state.discardedCandidates = data.discardedCandidates;
        }
      } catch (err) {
        state.error = err.message;
      } finally {
        state.choosing = false;
        render();
      }
    });
  });

  document.getElementById('btn-dismiss')?.addEventListener('click', async () => {
    try {
      state.error = '';
      state.loading = true;
      snapshotComposer();
      render();
      const data = await api(`/api/conversations/${c.id}/dismiss`, {
        method: 'POST',
        body: JSON.stringify({}),
      });
      state.messages = data.messages || state.messages;
      state.roundCandidates = [];
      state.pendingCandidates = [];
      state.discardedCandidates = data.discardedCandidates || [];
      notebook.refresh();
    } catch (err) {
      state.error = err.message;
    } finally {
      state.loading = false;
      render();
    }
  });
}

/** What the thread is showing. While it stays the same, so does the scroll. */
function threadKey() {
  return [
    state.conversation.id,
    state.roomTab,
    activeCandidate()?.id ??
      `${roomAsking() ? 'asking' : 'messages'}-${state.messages.length}`,
  ].join(':');
}

/** Distance scrolled, counted from the council: choosing adds messages above. */
function readThreadScroll() {
  const thread = document.getElementById('thread');
  if (!thread) return null;
  const anchor = thread.querySelector('.council')?.offsetTop ?? 0;
  return { key: thread.dataset.key, offset: thread.scrollTop - anchor };
}

/** An opinion opens at its beginning; a plain conversation, at its end. */
function placeThread(previous) {
  const thread = document.getElementById('thread');
  const council = thread.querySelector('.council');
  const anchor = council?.offsetTop ?? 0;
  if (previous?.key === thread.dataset.key) {
    thread.scrollTop = anchor + previous.offset;
  } else if (council) {
    thread.scrollTop = anchor;
  } else if (state.roomTab === 'conversation') {
    thread.scrollTop = thread.scrollHeight;
  }
  const tab = council?.querySelector('[aria-selected="true"]');
  if (tab) {
    const seats = tab.parentElement;
    seats.scrollLeft =
      tab.offsetLeft - (seats.clientWidth - tab.offsetWidth) / 2;
  }
}

function renderRoomView() {
  const c = state.conversation;
  const previousScroll = readThreadScroll();
  const tab = state.roomTab || 'conversation';
  const round = state.roundCandidates || [];
  const discarded = state.discardedCandidates || [];
  const hasPending = hasPendingChoices(round);
  const asking = roomAsking();
  const emptyThread =
    state.messages.length === 0 && round.length === 0 && !asking;
  const centered =
    tab === 'discarded' ? discarded.length === 0 : emptyThread;
  const error = state.error
    ? `<p class="error" role="alert">${escapeHtml(state.error)}</p>`
    : '';

  const messagesHtml = state.messages
    .map((msg) => {
      const who = msg.role === 'user' ? 'Tú' : msg.mentor_name || 'Sofista';
      const cls = msg.role === 'user' ? 'user' : 'mentor';
      return `<article class="msg ${cls}">
        <div class="${msg.role === 'user' ? 'sr-only' : 'wired'}">${escapeHtml(who)}</div>
        ${messageImagesHtml(msg)}
        ${msg.content ? `<div class="body md">${renderMarkdown(msg.content)}</div>` : ''}
      </article>`;
    })
    .join('');

  const threadBody =
    tab === 'discarded'
      ? discardedHtml(discarded)
      : emptyThread
        ? `${error}${emptyRoomHtml()}`
        : `${messagesHtml}${error}${
            asking && !asking.started ? askingHtml(asking) : ''
          }${
            asking && round.length === 0
              ? deliberatingHtml()
              : councilHtml(round, hasPending)
          }`;

  const showComposer = tab !== 'discarded';

  main.innerHTML = `
    <div class="canvas">
      <header class="head">
        ${headMenuHtml()}
        <input type="text" id="room-title" class="room-title" aria-label="Título de la sala" autocomplete="off" value="${escapeHtml(c.title)}" ${
          isBusy() ? 'disabled' : ''
        } />
        <button type="button" class="btn plain icon-only btn-params" id="btn-params" aria-label="Mostrar parámetros">
          ${ICON_PANEL_RIGHT}
        </button>
      </header>
      <div class="thread" id="thread" data-key="${threadKey()}">
        <div class="thread-inner ${centered ? 'is-empty' : ''}">
          ${threadBody}
        </div>
      </div>
      ${
        showComposer
          ? `<div class="composer-dock">
              ${
                round.length > 0
                  ? `<p class="status-line" id="round-status" role="status">${escapeHtml(roundStatusText())}</p>`
                  : ''
              }
              ${composerHtml()}
            </div>`
          : ''
      }
    </div>
  `;

  bindRoomHead();
  renderParams(hasPending);
  bindComposer();
  bindCouncil(c);
  document
    .getElementById('btn-seat')
    ?.addEventListener('click', () => openModelsModal());
  placeThread(previousScroll);
}

function render() {
  renderSidebar();
  if (state.view === 'room' && state.conversation) {
    renderRoomView();
  } else {
    renderEmptyLanding();
  }
  syncDocumentLang();
  syncShell();
}

window.addEventListener('hashchange', async () => {
  const id = parseRoomHash();
  if (!id) {
    if (state.view === 'room') {
      state.view = 'list';
      state.conversation = null;
      state.mentors = [];
      state.messages = [];
      state.roundCandidates = [];
      state.pendingCandidates = [];
      state.discardedCandidates = [];
      render();
    }
    return;
  }
  if (state.conversation?.id === id) return;
  try {
    state.error = '';
    await loadRoom(id);
    render();
  } catch (err) {
    state.error = err.message;
    clearRoomHash();
    state.view = 'list';
    state.conversation = null;
    render();
  }
});

async function boot() {
  try {
    const ok = await refreshKeyStatus();
    await Promise.all([loadConversations(), loadProjects(), organon.load()]);
    if (!ok) {
      openKeyDialog({ required: true });
    }
    const hashId = parseRoomHash();
    if (hashId) {
      try {
        await loadRoom(hashId);
      } catch (err) {
        clearRoomHash();
        state.view = 'list';
        state.error = err.message;
      }
    } else if (state.view === 'room' && state.conversation) {
      await loadRoom(state.conversation.id);
    } else {
      state.view = 'list';
    }
    render();
  } catch (err) {
    main.innerHTML = `<div class="empty-canvas"><p class="error">${escapeHtml(
      err.message
    )}</p></div>`;
  }
}

boot();
