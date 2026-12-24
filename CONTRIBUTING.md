# Contribuir a Sophistaí

Gracias por querer sentarte a la mesa. Puedes ayudar reportando errores, proponiendo ideas, mejorando textos o escribiendo código. Al participar aceptas el [código de conducta](CODE_OF_CONDUCT.md).

## Antes de escribir código

- **Un error:** abre un [issue](https://github.com/Claviata/sophistai/issues/new/choose) con los pasos para repetirlo.
- **Una idea o un cambio grande:** cuéntala primero en un issue, para no trabajar en algo que no encaje.
- **Un arreglo pequeño:** manda el pull request directamente.
- **Un fallo de seguridad:** no abras un issue. Sigue la [política de seguridad](SECURITY.md).

No pegues API keys ni conversaciones privadas en issues, capturas o registros. Con el modo debug, `data/logs/` contiene el texto completo de tus salas.

## Preparar el proyecto

Necesitas Node.js 22 o superior.

```bash
npm install
npm run dev   # recarga el servidor y la interfaz al guardar
npm test      # no llama a OpenRouter ni gasta saldo
```

Para ejecutar un solo archivo de tests: `node --test test/room.test.js`.

Para no tocar tus salas y notas mientras pruebas, usa otras rutas:

```bash
SOPHISTAI_DB_PATH=/tmp/prueba.sqlite SOPHISTAI_NOTES_PATH=/tmp/notas npm run dev
```

## Dónde está cada cosa

| Ruta | Qué hay |
| --- | --- |
| `server/routes/` | La API: salas, rondas, notas, imágenes, escuelas y MCP |
| `server/openrouter.js` | Lo que se envía a los modelos y cómo se lee su respuesta |
| `server/db.js` | SQLite y las reglas de cada ronda |
| `server/notes.js`, `server/scribe.js` | Las notas y el escribano |
| `server/mcp.js` | Las herramientas de Órganon |
| `public/` | La interfaz: HTML, CSS y JavaScript, sin framework ni compilación |
| `test/` | Los tests, con el ejecutor de Node |

## Lo que cuidamos

- **La regla del olvido.** Lo descartado nunca llega a un modelo: ni en la conversación, ni en las notas, ni en los avisos. Si tu cambio toca lo que se envía, añade un test que lo compruebe.
- **Una mesa de personas.** Cada sofista cree ser la única IA. Nada de lo que recibe debe revelar que los demás también lo son.
- **Interfaz mínima y simétrica.** Antes de añadir un control, mira si alguno sobra.
- **Accesible.** Todo se puede usar con el teclado y con un lector de pantalla.
- **Pocas dependencias.** Si hace falta una nueva, explica por qué.
- **Palabras claras.** La interfaz está en español. Los nombres griegos llevan siempre una explicación sencilla al lado. El código y los comentarios van en inglés.

## El pull request

1. Crea una rama a partir de `master`.
2. Cambia una sola cosa.
3. Añade o ajusta un test si cambia el comportamiento del servidor.
4. Ejecuta `npm test`.
5. Explica qué cambia y por qué. Si cambia la interfaz, incluye una captura sin datos privados.

Escribe los mensajes de commit en inglés y en imperativo, como `Keep the reading position when an opinion arrives.`

Al enviar una contribución aceptas que se publique con la [licencia MIT](LICENSE) del proyecto.
