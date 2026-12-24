![Grabado en blanco y negro: siete filósofos griegos discuten alrededor de una mesa de piedra. Debajo, el nombre σοφισταί.](docs/banner.webp)

# Sophistaí

Consejo local de mentores vía [OpenRouter](https://openrouter.ai). Varios modelos escuchan la misma conversación, responden en paralelo, y **tú eliges** qué opinión entra al historial.

## Requisitos

- Node.js 22+
- Una API key de OpenRouter

## Arranque

```bash
npm install
npm start
```

Abre [http://127.0.0.1:3847](http://127.0.0.1:3847). La sala abierta queda en la URL (`#/c/3`) para que un refresh no te saque del hilo.

La primera vez la UI te pide la API key y la escribe en un archivo `.env` del proyecto (`OPENROUTER_API_KEY=...`) con permisos `0600`. También puedes crear `.env` a mano a partir de `.env.example`.

La key **no** se guarda en SQLite. El servidor escucha por defecto solo en `127.0.0.1` (`HOST` en `.env` para cambiarlo). Si `HOST` no es loopback, hay que definir `SOPHISTAI_ALLOW_REMOTE=1`.

## Uso

1. Crea una sala y elige idioma de la conversación (español o inglés).
2. **Elegir modelos**: modal con el catálogo de OpenRouter y checkboxes.
3. Cada modelo se sienta con el nombre de un sofista griego. Puedes cambiarlo, pero evita nombres de modelos o empresas: cada uno cree ser la única IA de la mesa y los demás leen ese nombre.
4. Escribe: todos los mentores responden en paralelo (candidatas).
5. Selecciona **una o varias** opiniones; cada elegida entra al hilo. **Continuar sin elegir más** manda el resto al **Lete**, el río del olvido: tú puedes releerlas, los sofistas ya no las recuerdan.

Los system prompts de los mentores están siempre en **inglés**; dentro se indica `Respond in Spanish.` o `Respond in English.` según el idioma de la sala.

### Imágenes

Adjunta, pega o arrastra hasta 4 imágenes por mensaje (PNG, JPEG, WebP o GIF, 8 MB cada una). Los modelos sin visión solo reciben el aviso de que hay una imagen. En cada turno viajan las 12 más recientes de la sala.

### Escuelas

Un proyecto que reúne varias salas, como la Academia o el Liceo. Sus salas comparten instrucciones y memoria. Al eliminar una escuela, sus salas se conservan.

### Hypomnémata: la memoria

Los antiguos llamaban así a sus cuadernos de notas. Elige un modelo como **escribano** y, cada vez que se cierra una ronda, tomará notas en archivos Markdown enlazados entre sí con `[[Título]]`, al estilo de Obsidian: una por persona, decisión o asunto. Hay una carpeta por escuela, o por sala si no tiene escuela.

- Las notas no viajan en cada ronda. Los sofistas las buscan y abren solo cuando las necesitan, y la opinión indica cuáles consultaron. Los modelos que no usan herramientas no pueden consultarlas.
- El escribano solo lee lo que entró al hilo, nunca lo descartado.
- Son archivos normales en `data/notas/`: puedes abrir esa carpeta con Obsidian y editarlos. Se leen los `.md` de la carpeta de cada escuela, no los de subcarpetas.
- Se conservan las últimas 50 versiones de cada nota. Lo que eliminas pasa a `data/notas/.trash`.
- Todas juntas se descargan como `AGENTS.md`.

### Órganon: herramientas MCP

Conecta servidores [MCP](https://modelcontextprotocol.io) remotos (URL) o locales (comando) y actívalos sala por sala. Los sofistas los consultan antes de opinar; al hilo solo entra su respuesta.

- Por defecto solo se ofrecen las herramientas que el servidor declara de solo lectura. Si marcas otras, cada sofista puede ejecutarlas por su cuenta, incluso si luego descartas su opinión.
- La configuración vive en `data/mcp.json`, con el formato `mcpServers` habitual. `${NOMBRE}` lee una variable de `.env`.
- Un servidor local es un programa que corre en tu máquina con tus permisos: añade solo los que conozcas.
- Los servidores que exigen iniciar sesión con OAuth aún no están soportados; sí los que aceptan una cabecera `Authorization`.

## La ronda

Elegir es decidir quién habló en la mesa. Si de cuatro sofistas eliges a uno, es como si se hubiera adelantado: los otros tres no opinaron, pero lo oyeron. En la siguiente pregunta todos recuerdan lo que preguntaste y lo que elegiste, y nadie lo descartado, ni siquiera quien lo dijo.

Cada opinión aparece en cuanto llega y ya se puede leer y elegir. **Continuar** espera a que respondan todos. Si cierras o recargas la página a mitad de ronda, las opiniones se guardan igual.

## Ayuda

El botón de ayuda, abajo a la izquierda, abre **Isagogé**: una guía de nueve pasos sobre cómo se usa todo esto.

## Costos

- Listar modelos (`GET /api/v1/models`) es gratis.
- Generar respuestas (chat completions) consume créditos según el modelo.
- El escribano hace una consulta por ronda cerrada.
- La conversación viaja entera en cada ronda, pero lo que ya se envió se lee de la caché del proveedor, mucho más barata, si la ronda anterior es reciente. En los modelos Claude, que hay que pedírselo, se guarda una hora; en los demás decide el proveedor.
- Las imágenes se reenvían en cada turno a cada sofista, y cada consulta a una herramienta o a las notas añade otra llamada al modelo.

## Datos

- SQLite en `data/sophistai.sqlite` (gitignored), imágenes incluidas.
- Notas en `data/notas/` (gitignored).
- Servidores MCP en `data/mcp.json` (gitignored, permisos `0600`).
- Puerto por defecto: `3847` (`PORT` en `.env`).

## Debug

Pon `SOPHISTAI_DEBUG=1` en `.env` y reinicia. Con eso se registra cada interacción:

- Consola: líneas `[sophistai:debug] …`
- `data/logs/app.jsonl` — todo el servidor
- `data/logs/conversation-{id}.jsonl` — eventos de esa sala (mensajes, requests a mentores, respuestas, selección, errores). Cada respuesta anota en `usage` los tokens, los leídos de caché y el costo

Las API keys se redactan en los logs. `/api/health` incluye `"debug": true|false`.

Con debug activo, los JSONL pueden contener el texto completo de la conversación en disco: úsalo solo en local.

## Scripts

| Comando     | Descripción              |
| ----------- | ------------------------ |
| `npm start` | Servidor Express (sin live reload) |
| `npm run dev` | Servidor con `--watch` en `server/` y live reload de HTML/CSS/JS en `public/` |
| `npm test` | Tests de la máquina de estado SQLite, las salas, el escribano, MCP y `.env` |

## Licencia

[MIT](LICENSE) © [Claviata](https://github.com/Claviata)
