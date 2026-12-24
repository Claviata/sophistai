![Grabado en blanco y negro: siete filósofos griegos discuten alrededor de una mesa de piedra. Debajo, el nombre σοφισταί.](docs/banner.webp)

<h1 align="center">Sophistaí</h1>

<p align="center">
  Varias IA responden a tu pregunta. Tú decides quién habló.
</p>

<p align="center">
  <a href="#empezar">Empezar</a> ·
  <a href="#cómo-funciona">Cómo funciona</a> ·
  <a href="#qué-más-hace">Qué más hace</a> ·
  <a href="#privacidad-y-costos">Privacidad y costos</a> ·
  <a href="#contribuir">Contribuir</a>
</p>

Sophistaí sienta a la misma mesa hasta ocho modelos de [OpenRouter](https://openrouter.ai). Cada uno lleva el nombre de un **sofista** griego y responde por su cuenta, sin oír a los demás. Lees las opiniones, eliges las que valen la pena y la conversación sigue desde ahí.

Es una aplicación web que corre en tu máquina, con tu propia API key.

## Empezar

Necesitas [Node.js](https://nodejs.org) 22 o superior y una [API key de OpenRouter](https://openrouter.ai/keys).

```bash
git clone https://github.com/Claviata/sophistai.git
cd sophistai
npm install
npm start
```

Abre [http://127.0.0.1:3847](http://127.0.0.1:3847) y pega tu API key cuando te la pida. Después:

1. **Crea una sala** y elige los modelos. El catálogo muestra el precio de cada uno por millón de tokens.
2. **Pregunta.** Todos responden a la vez y cada opinión aparece en cuanto llega.
3. **Elige** una o varias opiniones y pulsa **Continuar**.

El botón de ayuda, abajo a la izquierda, abre **Isagogé**, una guía paso a paso.

## Cómo funciona

Imagina a cuatro personas en una mesa. Preguntas algo y una se adelanta; las otras tres no llegan a opinar, pero la oyeron. Eso ocurre cuando eliges una sola opinión: para la mesa, solo habló esa persona.

| En la siguiente pregunta | Quién lo recuerda |
| --- | --- |
| Lo que preguntaste | Todos |
| Lo que elegiste | Todos |
| Lo que descartaste | Nadie, ni siquiera quien lo dijo |

Lo descartado va al **Lete**, el río del olvido. Tú puedes releerlo; los sofistas no.

Cada sofista cree ser la única IA de la mesa, así que valora las ideas de los demás como las de una persona. Si le cambias el nombre, evita los de modelos o empresas: los demás lo leen.

## Qué más hace

### Parámetros de la sala

Elige el idioma de la conversación, español o inglés, y cuánto piensa cada modelo que lo permita. Puedes invitar a otros sofistas o quitar alguno sin perder el hilo.

### Imágenes

Adjunta, pega o arrastra hasta 4 por mensaje: PNG, JPEG, WebP o GIF, de 8 MB como máximo. Los modelos sin visión solo reciben el aviso de que hay una imagen.

### Escuelas

Reúnen las salas de un mismo proyecto, como la Academia o el Liceo. Sus salas comparten instrucciones y notas. Si eliminas una escuela, las salas se conservan y sus notas pasan a la papelera.

### Hypomnémata: las notas

Así llamaban los antiguos a sus cuadernos. Nombra a un modelo **escribano** y, al cerrar cada ronda, anotará lo importante en archivos Markdown enlazados con `[[Título]]`, uno por persona, decisión o asunto.

- Son archivos normales en `data/notas/`, que puedes abrir y editar con [Obsidian](https://obsidian.md).
- El escribano solo lee lo que elegiste, nunca lo descartado.
- Los sofistas consultan las notas solo cuando las necesitan, y la opinión indica cuáles leyeron. El modelo tiene que admitir herramientas.
- Se guardan las últimas 50 versiones de cada nota. Lo eliminado pasa a `data/notas/.trash`.
- Puedes descargarlas todas juntas como `AGENTS.md`.

### Órganon: herramientas MCP

Conecta servidores [MCP](https://modelcontextprotocol.io) y actívalos sala por sala para que los sofistas consulten datos antes de opinar.

- Por defecto solo se ofrecen las herramientas que el servidor declara de solo lectura. Si activas otras, un sofista puede ejecutarlas aunque luego descartes su opinión.
- Un servidor local es un programa que corre con tus permisos: añade solo los que conozcas.
- Se configuran en la app o en `data/mcp.json`, con el formato `mcpServers` habitual. `${NOMBRE}` lee una variable de `.env`.
- Admite servidores con cabecera `Authorization`. El inicio de sesión con OAuth aún no está soportado.

## Privacidad y costos

**Qué se queda en tu máquina.** Las salas y las imágenes se guardan en SQLite, y las notas en archivos, todo dentro de `data/`. La API key va en `.env`. Git ignora ambos.

**Qué sale de ella.** Tus mensajes, las imágenes y lo que consulten los sofistas viajan a OpenRouter y al proveedor de cada modelo. Los servidores MCP remotos reciben las consultas que se les hagan.

**Qué pagas.** Sophistaí es gratis; OpenRouter te cobra por uso.

- Cada pregunta cuesta una respuesta por sofista. Las consultas a notas o herramientas añaden llamadas.
- El escribano, si lo activas, hace una consulta por ronda cerrada.
- La conversación viaja entera en cada ronda, con sus 12 imágenes más recientes. Lo ya enviado puede leerse de la caché del proveedor, mucho más barata, si la ronda anterior es reciente.

## Configuración

Todo es opcional salvo la API key, que la app escribe por ti. Copia `.env.example` como `.env` para cambiar el resto.

| Variable | Por defecto | Para qué |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | | Tu API key de OpenRouter |
| `PORT` | `3847` | Puerto del servidor |
| `HOST` | `127.0.0.1` | Dirección en la que escucha |
| `SOPHISTAI_ALLOW_REMOTE` | `0` | Permite un `HOST` accesible desde la red |
| `SOPHISTAI_DEBUG` | `0` | Registra cada interacción en `data/logs/` |

> [!WARNING]
> Sophistaí no tiene cuentas ni contraseñas. Si lo abres a la red, cualquiera que llegue al puerto podrá leer tus salas y gastar tu saldo.

Con el modo debug, los registros incluyen el texto completo de las conversaciones, los tokens y el costo de cada respuesta. Las API keys se ocultan.

## Contribuir

Las ideas, los errores y los pull requests son bienvenidos.

```bash
npm run dev   # recarga el servidor y la interfaz al guardar
npm test      # ejecuta los tests, sin gastar saldo
```

- Para un error o una propuesta, abre un [issue](https://github.com/Claviata/sophistai/issues). Si el cambio es grande, conversémoslo ahí antes de escribir código.
- Haz pull requests pequeños, sobre una sola cosa, y añade un test si cambias el comportamiento del servidor.
- Si encuentras un fallo de seguridad, no abras un issue: [repórtalo en privado](https://github.com/Claviata/sophistai/security/advisories/new).

El servidor usa Express y SQLite; la interfaz es HTML, CSS y JavaScript, sin framework ni compilación.

## Licencia

[MIT](LICENSE) © [Claviata](https://github.com/Claviata). La tipografía [Carlito](https://fonts.google.com/specimen/Carlito) se distribuye con la licencia SIL Open Font License.
