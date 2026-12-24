/**
 * Hypomnémata: the notebook the scribe keeps. One per project, or one per room
 * when the room has no project.
 */
export function setupNotebook({ state, api, formatDate, paintStatus }) {
  const dialog = document.getElementById('notebook-dialog');
  const form = document.getElementById('notebook-form');
  const area = document.getElementById('notebook-content');
  const copy = document.getElementById('notebook-copy');
  const history = document.getElementById('notebook-history');
  const download = document.getElementById('notebook-download');
  const update = document.getElementById('notebook-update');
  const message = document.getElementById('notebook-message');

  let conversationId = null;
  let revisions = [];
  let baseRevisionId = null;
  let polling = null;

  const url = (suffix = '') =>
    `/api/conversations/${conversationId}/memory${suffix}`;

  function say(text, isError = false) {
    message.textContent = text;
    message.className = isError ? 'error' : 'muted';
  }

  function authorOf(revision) {
    return revision.author === 'scribe' ? 'Escribano' : 'Tú';
  }

  async function showLatest() {
    const data = await api(url('/revisions'));
    revisions = data.revisions;
    baseRevisionId = revisions[0]?.id ?? null;
    area.value = revisions[0]?.content || '';
    history.replaceChildren(
      ...revisions.map(
        (revision, index) =>
          new Option(
            `${index === 0 ? 'Actual' : formatDate(revision.created_at)} · ${authorOf(revision)}`,
            revision.id
          )
      )
    );
    history.disabled = revisions.length < 2;
  }

  /** Read the notebook's state, and keep reading while the scribe writes. */
  async function refresh() {
    clearTimeout(polling);
    const id = state.conversation?.id;
    if (!id) return;
    let data;
    try {
      data = await api(`/api/conversations/${id}/memory`);
    } catch {
      return;
    }
    if (state.conversation?.id !== id) return;
    state.notebook = data;
    paintStatus();
    if (data.scribe.running) polling = setTimeout(refresh, 2000);
  }

  async function open() {
    conversationId = state.conversation.id;
    const shared = state.notebook?.scope === 'project';
    copy.textContent = shared
      ? 'La memoria de esta escuela. Todos los sofistas de sus salas la leen antes de hablar.'
      : 'La memoria de esta sala. Todos los sofistas la leen antes de hablar.';
    download.href = url('/AGENTS.md');
    update.disabled = !state.notebook?.scribe.model_id;
    say('');
    try {
      await showLatest();
    } catch (err) {
      say(err.message, true);
    }
    dialog.showModal();
  }

  history.addEventListener('change', () => {
    const revision = revisions.find((r) => r.id === Number(history.value));
    area.value = revision.content;
    say(
      revision === revisions[0] ? '' : 'Versión anterior. Guarda para recuperarla.'
    );
  });

  update.addEventListener('click', async () => {
    if (area.value.trim() !== (revisions[0]?.content || '')) {
      say('Guarda tus cambios antes de llamar al escribano.', true);
      return;
    }
    update.disabled = true;
    area.disabled = true;
    say('El escribano está escribiendo…');
    try {
      const before = baseRevisionId;
      const data = await api(url('/scribe'), { method: 'POST' });
      await showLatest();
      if (data.scribe.error) say(data.scribe.error, true);
      else say(baseRevisionId === before ? 'No había nada nuevo que anotar.' : 'Al día.');
    } catch (err) {
      say(err.message, true);
    } finally {
      update.disabled = false;
      area.disabled = false;
      refresh();
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (event.submitter?.value !== 'save') {
      dialog.close();
      return;
    }
    try {
      await api(url(), {
        method: 'PUT',
        body: JSON.stringify({
          content: area.value,
          base_revision_id: baseRevisionId,
        }),
      });
      dialog.close();
      refresh();
    } catch (err) {
      say(err.message, true);
    }
  });

  return { open, refresh };
}
