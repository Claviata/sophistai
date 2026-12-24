const NEW_NOTE = '';

/**
 * Hypomnémata: the linked Markdown notes the scribe keeps. One folder per
 * school, or per room when the room has no school.
 */
export function setupNotebook({ state, api, formatDate, paintStatus }) {
  const dialog = document.getElementById('notebook-dialog');
  const form = document.getElementById('notebook-form');
  const picker = document.getElementById('notebook-note');
  const newField = document.getElementById('notebook-new');
  const nameInput = document.getElementById('notebook-name');
  const area = document.getElementById('notebook-content');
  const links = document.getElementById('notebook-links');
  const copy = document.getElementById('notebook-copy');
  const history = document.getElementById('notebook-history');
  const download = document.getElementById('notebook-download');
  const update = document.getElementById('notebook-update');
  const remove = document.getElementById('notebook-delete');
  const message = document.getElementById('notebook-message');

  let conversationId = null;
  /** The note on screen as it was read; null while writing a new one. */
  let note = null;
  let revisions = [];
  let polling = null;

  const url = (suffix = '') =>
    `/api/conversations/${conversationId}/memory${suffix}`;
  const noteUrl = (title) => url(`/notes/${encodeURIComponent(title)}`);

  function say(text, isError = false) {
    message.textContent = text;
    message.className = isError ? 'error' : 'muted';
  }

  function authorOf(revision) {
    return revision.author === 'scribe' ? 'Escribano' : 'Tú';
  }

  function isDirty() {
    return area.value.trim() !== (note?.content || '');
  }

  function linkGroup(label, titles) {
    if (titles.length === 0) return [];
    return [
      Object.assign(document.createElement('span'), { textContent: label }),
      ...titles.map((title) => {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = title;
        button.addEventListener('click', () => choose(title));
        return button;
      }),
    ];
  }

  /** data is what the server says of a note, or null for a blank one. */
  function show(data) {
    note = data?.note || null;
    revisions = data?.revisions || [];
    // Edited outside the app: what is on disk is not a version yet.
    if (note && revisions[0]?.content !== note.content) {
      revisions = [
        { id: 0, content: note.content, author: 'user', created_at: note.updated_at },
        ...revisions,
      ];
    }
    picker.value = note?.title ?? NEW_NOTE;
    newField.hidden = Boolean(note);
    nameInput.value = '';
    area.value = note?.content || '';
    remove.disabled = !note;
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
    links.replaceChildren(
      ...linkGroup('Enlaza con', note?.links || []),
      ...linkGroup('La enlazan', note?.backlinks || [])
    );
    links.hidden = links.childElementCount === 0;
  }

  async function load(title) {
    show(title ? await api(noteUrl(title)) : null);
  }

  /** Read the state of the notes, and keep reading while the scribe writes. */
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

  function fillPicker() {
    picker.replaceChildren(
      ...state.notebook.notes.map(({ title }) => new Option(title, title)),
      new Option('Nota nueva…', NEW_NOTE)
    );
  }

  /** Show a note if it still exists, else the latest one, else a blank one. */
  async function reload(title) {
    await refresh();
    fillPicker();
    const titles = state.notebook.notes.map((n) => n.title);
    await load(titles.includes(title) ? title : titles[0]);
  }

  async function choose(title) {
    if (isDirty()) {
      picker.value = note?.title ?? NEW_NOTE;
      say('Guarda tus cambios antes de abrir otra nota.', true);
      return;
    }
    say('');
    try {
      await load(title);
      if (!title) nameInput.focus();
    } catch (err) {
      picker.value = note?.title ?? NEW_NOTE;
      say(err.message, true);
    }
  }

  async function open() {
    conversationId = state.conversation.id;
    const whose = state.notebook?.scope === 'project' ? 'esta escuela' : 'esta sala';
    copy.textContent = `La memoria de ${whose}, en ${state.notebook?.folder}. Los sofistas la consultan solo cuando la necesitan.`;
    download.href = url('/AGENTS.md');
    update.disabled = !state.notebook?.scribe.model_id;
    say('');
    fillPicker();
    show(null);
    dialog.showModal();
    try {
      await reload();
    } catch (err) {
      say(err.message, true);
    }
  }

  picker.addEventListener('change', () => choose(picker.value));

  // Enter would press the first button of the form, which closes it.
  nameInput.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter') return;
    event.preventDefault();
    area.focus();
  });

  history.addEventListener('change', () => {
    const revision = revisions.find((r) => r.id === Number(history.value));
    area.value = revision.content;
    say(
      revision === revisions[0] ? '' : 'Versión anterior. Guarda para recuperarla.'
    );
  });

  update.addEventListener('click', async () => {
    if (isDirty()) {
      say('Guarda tus cambios antes de llamar al escribano.', true);
      return;
    }
    update.disabled = true;
    area.disabled = true;
    say('El escribano está escribiendo…');
    try {
      const stamp = () =>
        JSON.stringify(state.notebook.notes.map((n) => [n.title, n.updated_at]));
      const before = stamp();
      const data = await api(url('/scribe'), { method: 'POST' });
      await reload(note?.title);
      if (data.scribe.error) say(data.scribe.error, true);
      else say(stamp() === before ? 'No había nada nuevo que anotar.' : 'Al día.');
    } catch (err) {
      say(err.message, true);
    } finally {
      update.disabled = false;
      area.disabled = false;
    }
  });

  remove.addEventListener('click', async () => {
    const { title } = note;
    try {
      await api(noteUrl(title), { method: 'DELETE' });
      await reload();
      say(`«${title}» está en data/notas/.trash.`);
    } catch (err) {
      say(err.message, true);
    }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (event.submitter?.value === 'cancel') {
      dialog.close();
      return;
    }
    const title = note?.title ?? nameInput.value.trim();
    if (!title) {
      say('Ponle un título a la nota.', true);
      nameInput.focus();
      return;
    }
    try {
      const data = await api(noteUrl(title), {
        method: 'PUT',
        body: JSON.stringify({ content: area.value, version: note?.version ?? null }),
      });
      await reload(data.note.title);
      say('Guardada.');
    } catch (err) {
      say(err.message, true);
    }
  });

  return { open, refresh };
}
