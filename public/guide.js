/** The figures are made with the pieces of the app itself. */
function table(...seats) {
  return `<div class="seats">${seats
    .map(
      ([name, look = '']) =>
        `<span class="seat ${look}"><span class="seat-name">${name}</span></span>`
    )
    .join('')}</div>`;
}

function rows(...items) {
  return `<ul class="guide-rows">${items
    .map(([name, aside = '']) => `<li><span>${name}</span><span class="aside">${aside}</span></li>`)
    .join('')}</ul>`;
}

const LINKED_NOTES = `<svg class="guide-notes" viewBox="0 0 280 96">
  <path d="M56 28h168M56 28l84 40 84-40" />
  <circle cx="56" cy="28" r="5" /><circle cx="224" cy="28" r="5" /><circle cx="140" cy="68" r="5" />
  <text x="56" y="14">Cliente</text><text x="224" y="14">Propuesta</text><text x="140" y="90">Decisión</text>
</svg>`;

/** Trusted HTML: nothing here comes from the user. */
const STEPS = [
  {
    title: 'Una mesa, varias voces',
    figure: table(['Protágoras'], ['Gorgias'], ['Pródico']),
    text: `Haces una pregunta y varios modelos responden a la vez, cada uno por su cuenta. Son los <strong>sofistas</strong>. Tú decides qué opiniones siguen en la conversación.`,
  },
  {
    title: 'Sienta a los sofistas',
    figure: rows(['Modelo rápido', '$0.2 / $1'], ['Modelo profundo', '$4 / $20']),
    text: `Guarda tu <strong>API key</strong> de OpenRouter, crea una <strong>sala</strong> y elige hasta 8 modelos. El precio es por millón de tokens, lo que leen y lo que escriben. En Parámetros cambias su nombre y cuánto piensan.`,
  },
  {
    title: 'Pregunta',
    figure: table(['Protágoras', 'is-current'], ['Gorgias'], ['Pródico', 'is-waiting']),
    text: `Escribe y pulsa <kbd>Enter</kbd>; puedes pegar o arrastrar hasta 4 imágenes. Todos responden a la vez, sin oírse entre ellos. Lee cada opinión en cuanto llega y pasa de una a otra tocando su nombre.`,
  },
  {
    title: 'Elige quién habló',
    figure: table(['Protágoras', 'is-chosen'], ['Gorgias'], ['Pródico', 'is-chosen']),
    text: `<strong>Elegir</strong> lleva una opinión a la conversación. Pueden ser una, varias o ninguna. <strong>Continuar</strong> cierra la ronda: las demás van a <strong>Lete</strong>, el río del olvido, donde solo tú puedes releerlas.`,
  },
  {
    title: 'Unos hablan, otros escuchan',
    figure:
      table(['Gorgias', 'is-chosen'], ['Hipias'], ['Pródico'], ['Critias']) +
      rows(['Gorgias', 'Habló'], ['Hipias, Pródico y Critias', 'Escucharon']),
    text: `Imagina a cuatro personas en una mesa. Preguntas algo y una se adelanta; las otras tres no llegan a opinar, pero la oyeron. Eso ocurre cuando eliges <strong>una sola</strong> opinión: para la mesa, solo habló esa persona.`,
  },
  {
    title: 'Todos recuerdan lo mismo',
    figure: rows(
      ['Lo que preguntaste', 'Todos'],
      ['Lo que elegiste', 'Todos'],
      ['Lo que descartaste', 'Nadie']
    ),
    text: `En tu siguiente pregunta, los cuatro parten de lo que dijo Gorgias y siguen desde ahí. Los descartados no recuerdan haber respondido. Si eliges varias, es como si hubieran hablado por turnos, en el orden en que las elegiste.`,
  },
  {
    title: 'Reúne salas en una escuela',
    figure: `<p class="wired">Academia</p>${rows(['Ética'], ['Retórica'])}`,
    text: `Una <strong>escuela</strong> agrupa las salas de un mismo proyecto. Escribe una vez las instrucciones y el contexto, y valdrán para todas. También comparten las notas.`,
  },
  {
    title: 'Deja que alguien tome notas',
    figure: LINKED_NOTES,
    text: `En <strong>Hypomnémata</strong> eliges un escribano. Al cerrarse cada ronda anota lo importante en archivos Markdown enlazados, que puedes editar o abrir con Obsidian. Los sofistas los consultan solo si los necesitan.`,
  },
  {
    title: 'Dales instrumentos',
    figure: rows(['Archivos', 'Solo lectura'], ['Buscador', 'Solo lectura']),
    text: `Con <strong>Órganon</strong> conectas servidores MCP para que los sofistas consulten datos antes de opinar. Es opcional: para empezar basta una pregunta y dos o tres modelos.`,
  },
];

/** Isagogé: how the whole thing works, one step at a time. */
export function setupGuide() {
  const dialog = document.getElementById('guide-dialog');
  const progress = document.getElementById('guide-progress');
  const steps = document.getElementById('guide-steps');
  const status = document.getElementById('guide-status');
  const back = document.getElementById('guide-back');
  const next = document.getElementById('guide-next');
  let current = 0;

  progress.innerHTML = STEPS.map(
    ({ title }, index) =>
      `<button type="button" class="seat" aria-label="Paso ${index + 1}: ${title}"></button>`
  ).join('');
  steps.innerHTML = STEPS.map(
    ({ title, figure, text }) => `
      <section class="guide-step">
        <div class="guide-figure" aria-hidden="true">${figure}</div>
        <h2>${title}</h2>
        <p>${text}</p>
      </section>`
  ).join('');

  function show(index) {
    current = index;
    [...steps.children].forEach((step, i) => {
      step.classList.toggle('is-current', i === index);
    });
    [...progress.children].forEach((node, i) => {
      node.classList.toggle('is-chosen', i <= index);
      if (i === index) node.setAttribute('aria-current', 'step');
      else node.removeAttribute('aria-current');
    });
    // A disabled button would drop the keyboard focus it has.
    if (index === 0 && document.activeElement === back) next.focus();
    back.disabled = index === 0;
    next.textContent = index === STEPS.length - 1 ? 'Empezar' : 'Siguiente';
    status.textContent = `Paso ${index + 1} de ${STEPS.length}: ${STEPS[index].title}`;
  }

  function move(by) {
    const index = current + by;
    if (index >= 0 && index < STEPS.length) show(index);
  }

  [...progress.children].forEach((node, index) => {
    node.addEventListener('click', () => show(index));
  });
  back.addEventListener('click', () => move(-1));
  next.addEventListener('click', () => {
    if (current === STEPS.length - 1) dialog.close();
    else move(1);
  });
  dialog.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowLeft') move(-1);
    if (event.key === 'ArrowRight') move(1);
  });
  document
    .getElementById('guide-close')
    .addEventListener('click', () => dialog.close());

  document.getElementById('btn-guide').addEventListener('click', () => {
    show(0);
    dialog.showModal();
  });
}
