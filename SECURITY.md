# Política de seguridad

## Reportar un fallo

No abras un issue público. Usa una de estas vías:

1. [Repórtalo en privado en GitHub](https://github.com/Claviata/sophistai/security/advisories/new). Es la preferida.
2. Escribe a [hello@claviata.com](mailto:hello@claviata.com) con el asunto «Seguridad en Sophistaí».

Cuéntanos qué ocurre, cómo repetirlo y qué consecuencias tiene. No incluyas API keys ni conversaciones reales. Te responderemos en cuanto podamos y te avisaremos cuando esté corregido. Si quieres, te mencionaremos en el arreglo.

## Versiones con soporte

Corregimos los fallos en `master`. Antes de reportar, comprueba que ocurre con la última versión.

## Qué nos interesa sobre todo

- Que la API key salga de `.env` o aparezca en los registros.
- Que una página web abierta en el navegador pueda leer las salas o usar la API local.
- Que el texto de un modelo o de una nota ejecute código en la interfaz.
- Que un servidor MCP o una nota permita leer o escribir archivos fuera de su lugar.
- Que un sofista ejecute herramientas que no se activaron.

## Cómo está pensado

Sophistaí es una aplicación local para una sola persona. Escucha solo en `127.0.0.1` y no tiene cuentas ni contraseñas. Si activas `SOPHISTAI_ALLOW_REMOTE`, cualquiera que llegue al puerto puede usarla: es lo esperado, no un fallo.

Los servidores MCP locales son programas que corren con tus permisos. Añade solo los que conozcas.
