/** Órganon: the MCP servers, and which of their tools the sofistas may use. */
export function setupOrganon({ state, api, escapeHtml, onChange }) {
  const dialog = document.getElementById('organon-dialog');
  const list = document.getElementById('organon-list');
  const message = document.getElementById('organon-message');
  const form = document.getElementById('organon-form');
  const fields = form.elements;

  function say(text) {
    message.textContent = text;
    message.hidden = !text;
  }

  async function load() {
    try {
      state.mcpServers = (await api('/api/mcp')).servers;
      state.mcpError = '';
    } catch (err) {
      state.mcpServers = [];
      state.mcpError = err.message;
    }
  }

  function renderList() {
    say(state.mcpError);
    if (state.mcpServers.length === 0) {
      list.innerHTML = `<div class="pane-empty">Aún no hay instrumentos.</div>`;
      return;
    }
    list.innerHTML = state.mcpServers
      .map(
        (server) => `
        <details class="organon-server" data-server="${escapeHtml(server.name)}">
          <summary>
            <strong>${escapeHtml(server.name)}</strong>
            <span class="muted">${escapeHtml(server.target)}</span>
          </summary>
          <div class="organon-tools"></div>
          <button type="button" class="btn danger small" data-remove>Quitar servidor</button>
        </details>`
      )
      .join('');
  }

  async function loadTools(details) {
    const box = details.querySelector('.organon-tools');
    const path = `/api/mcp/${encodeURIComponent(details.dataset.server)}/tools`;
    box.innerHTML = `<p class="muted">Conectando…</p>`;
    let tools;
    try {
      ({ tools } = await api(path));
    } catch (err) {
      box.innerHTML = `<p class="error">${escapeHtml(err.message)}</p>`;
      return;
    }
    box.innerHTML =
      tools
        .map(
          (tool) => `
        <label class="organon-tool">
          <input type="checkbox" value="${escapeHtml(tool.name)}" ${tool.allowed ? 'checked' : ''} />
          <span>
            <span class="title">${escapeHtml(tool.name)}</span>
            ${tool.readOnly ? '' : '<span class="organon-acts">puede hacer cambios</span>'}
            <span class="muted">${escapeHtml(tool.description.slice(0, 200))}</span>
          </span>
        </label>`
        )
        .join('') || `<p class="muted">Este servidor no ofrece herramientas.</p>`;
    box.onchange = async () => {
      const allowedTools = [...box.querySelectorAll('input:checked')].map(
        (input) => input.value
      );
      try {
        await api(path, { method: 'PUT', body: JSON.stringify({ allowedTools }) });
        say('');
      } catch (err) {
        say(err.message);
      }
    };
  }

  // `toggle` does not bubble, but it can be captured on the way down.
  list.addEventListener(
    'toggle',
    (event) => {
      if (event.target.open) loadTools(event.target);
    },
    true
  );

  list.addEventListener('click', async (event) => {
    if (!event.target.closest('[data-remove]')) return;
    const { server } = event.target.closest('details').dataset;
    try {
      await api(`/api/mcp/${encodeURIComponent(server)}`, { method: 'DELETE' });
      await load();
      renderList();
      onChange();
    } catch (err) {
      say(err.message);
    }
  });

  function syncKind() {
    for (const group of form.querySelectorAll('[data-kind]')) {
      group.hidden = group.dataset.kind !== fields.kind.value;
    }
  }
  form.addEventListener('change', syncKind);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const remote = fields.kind.value === 'http';
    const name = fields.name.value.trim();
    try {
      await api('/api/mcp', {
        method: 'POST',
        body: JSON.stringify(
          remote
            ? {
                name,
                url: fields.url.value.trim(),
                authorization: fields.authorization.value,
              }
            : {
                name,
                commandLine: fields.commandLine.value,
                env: fields.env.value,
              }
        ),
      });
      form.reset();
      syncKind();
      await load();
      renderList();
      onChange();
      const added = [...list.querySelectorAll('details')].find(
        (details) => details.dataset.server === name
      );
      if (added) added.open = true;
    } catch (err) {
      say(err.message);
    }
  });

  document
    .getElementById('organon-close')
    .addEventListener('click', () => dialog.close());

  async function open() {
    await load();
    renderList();
    syncKind();
    dialog.showModal();
  }

  return { load, open };
}
