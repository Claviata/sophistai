import fs from 'node:fs';
import path from 'node:path';
import {
  Client,
  SSEClientTransport,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { debugLog, isDebugEnabled } from './debug.js';
import { rootDir } from './env.js';

/**
 * Same `mcpServers` format other MCP clients use, so an entry can be copied
 * over as is. Our one addition is `allowedTools` per server.
 */
const configPath =
  process.env.SOPHISTAI_MCP_PATH || path.join(rootDir, 'data', 'mcp.json');

// The first run of an `npx` server downloads it.
const CONNECT_TIMEOUT_MS = 60_000;
const CALL_TIMEOUT_MS = 60_000;
const MAX_RESULT_CHARS = 20_000;

function fail(message, status = 400) {
  return Object.assign(new Error(message), { status });
}

function readConfig() {
  let raw;
  try {
    raw = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err.code === 'ENOENT') return { mcpServers: {} };
    throw err;
  }
  let config;
  try {
    config = JSON.parse(raw);
  } catch (err) {
    throw fail(`${configPath} no es JSON válido: ${err.message}`, 500);
  }
  const servers = config?.mcpServers ?? {};
  if (typeof servers !== 'object' || Array.isArray(servers)) {
    throw fail(`${configPath}: mcpServers debe ser un objeto`, 500);
  }
  return { ...config, mcpServers: servers };
}

function writeConfig(config) {
  const tmp = `${configPath}.tmp`;
  // Holds credentials, like .env.
  fs.writeFileSync(tmp, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  fs.renameSync(tmp, configPath);
}

function serverConfig(name, config = readConfig()) {
  if (!Object.hasOwn(config.mcpServers, name)) {
    throw fail(`No hay un servidor MCP llamado «${name}»`, 404);
  }
  return config.mcpServers[name];
}

/** What the browser may know: never headers, env, arguments or URL queries. */
function publicServer(name, cfg) {
  let target = cfg?.command || '';
  if (cfg?.url) {
    try {
      const url = new URL(cfg.url);
      target = `${url.origin}${url.pathname}`;
    } catch {
      target = 'URL no válida';
    }
  }
  return { name, kind: cfg?.url ? 'http' : 'stdio', target };
}

export function listServers() {
  return Object.entries(readConfig().mcpServers).map(([name, cfg]) =>
    publicServer(name, cfg)
  );
}

/** Split a command line the way a shell would, without running a shell. */
export function splitCommand(line) {
  const words = [];
  const pattern = /(?:[^\s"']+|"[^"]*"|'[^']*')+/g;
  for (const [word] of String(line || '').matchAll(pattern)) {
    words.push(word.replace(/"([^"]*)"|'([^']*)'/g, (_all, a, b) => a ?? b));
  }
  return words;
}

function parseEnv(text) {
  const env = {};
  for (const line of String(text || '').split('\n')) {
    if (!line.trim()) continue;
    const at = line.indexOf('=');
    if (at < 1) throw fail('Cada variable va en una línea: NOMBRE=valor');
    env[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return env;
}

export function addServer({ name, url, authorization, commandLine, env }) {
  const key = String(name || '').trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,39}$/u.test(key)) {
    throw fail('El nombre admite letras, números, espacios, punto y guion');
  }
  const config = readConfig();
  if (Object.hasOwn(config.mcpServers, key)) {
    throw fail(`Ya existe un servidor llamado «${key}»`, 409);
  }

  let cfg;
  if (url) {
    if (!URL.canParse(url) || !/^https?:$/.test(new URL(url).protocol)) {
      throw fail('La URL debe empezar por http:// o https://');
    }
    const auth = String(authorization || '').trim();
    cfg = {
      type: 'http',
      url,
      ...(auth ? { headers: { Authorization: auth } } : {}),
    };
  } else {
    const [command, ...args] = splitCommand(commandLine);
    if (!command) throw fail('Escribe la URL o el comando del servidor');
    cfg = { command, args, env: parseEnv(env) };
  }
  config.mcpServers[key] = cfg;
  writeConfig(config);
  return publicServer(key, cfg);
}

export function removeServer(name) {
  const config = readConfig();
  serverConfig(name, config);
  delete config.mcpServers[name];
  writeConfig(config);
  dropConnection(name);
}

export function setAllowedTools(name, allowedTools) {
  if (
    !Array.isArray(allowedTools) ||
    allowedTools.some((tool) => typeof tool !== 'string')
  ) {
    throw fail('allowedTools debe ser una lista de nombres');
  }
  const config = readConfig();
  serverConfig(name, config).allowedTools = [...new Set(allowedTools)];
  writeConfig(config);
}

/** `${NAME}` in the config reads the environment, so secrets can stay in .env. */
function expand(value) {
  return String(value).replace(/\$\{(\w+)\}/g, (_all, name) => {
    if (name === 'OPENROUTER_API_KEY') {
      throw fail('La API key de OpenRouter no se comparte con servidores MCP');
    }
    if (process.env[name] === undefined) {
      throw fail(`Falta la variable ${name} en .env`);
    }
    return process.env[name];
  });
}

function expandAll(record) {
  return Object.fromEntries(
    Object.entries(record || {}).map(([key, value]) => [key, expand(value)])
  );
}

function transportsFor(cfg) {
  if (cfg.url) {
    const url = new URL(expand(cfg.url));
    const options = { requestInit: { headers: expandAll(cfg.headers) } };
    const sse = () => new SSEClientTransport(url, options);
    if (cfg.type === 'sse') return [sse];
    return [() => new StreamableHTTPClientTransport(url, options), sse];
  }
  if (!cfg.command) throw fail('Al servidor le falta url o command');
  return [
    () =>
      new StdioClientTransport({
        command: expand(cfg.command),
        args: (cfg.args || []).map(expand),
        // The SDK adds only a safe base (PATH, HOME…), never our API key.
        env: expandAll(cfg.env),
        stderr: isDebugEnabled() ? 'inherit' : 'ignore',
      }),
  ];
}

async function openClient(cfg) {
  let firstError;
  for (const makeTransport of transportsFor(cfg)) {
    const client = new Client({ name: 'sophistai', version: '0.1.0' });
    try {
      await client.connect(makeTransport(), { timeout: CONNECT_TIMEOUT_MS });
      const { tools } = await client.listTools(undefined, {
        timeout: CONNECT_TIMEOUT_MS,
      });
      return { client, tools };
    } catch (err) {
      firstError ??= err;
      await client.close().catch(() => {});
    }
  }
  throw firstError;
}

/** name -> { signature, ready: Promise<{ client, tools }> } */
const connections = new Map();

function dropConnection(name) {
  const entry = connections.get(name);
  if (!entry) return;
  connections.delete(name);
  entry.ready.then(({ client }) => client.close()).catch(() => {});
}

function connect(name) {
  const { allowedTools, ...cfg } = serverConfig(name);
  const signature = JSON.stringify(cfg);
  const existing = connections.get(name);
  if (existing?.signature === signature) return existing.ready;
  dropConnection(name);

  const entry = { signature };
  const forget = () => {
    if (connections.get(name) === entry) connections.delete(name);
  };
  entry.ready = openClient(cfg).then((opened) => {
    opened.client.onclose = forget;
    return opened;
  });
  entry.ready.catch(forget);
  connections.set(name, entry);
  return entry.ready;
}

export async function closeAll() {
  const open = [...connections.values()];
  connections.clear();
  await Promise.allSettled(
    open.map(({ ready }) => ready.then(({ client }) => client.close()))
  );
}

/**
 * Several sofistas may call the same tool in one turn, and opinions that get
 * discarded would still have acted. So only tools the server declares
 * read-only are on until the user says otherwise.
 */
function isAllowed(tool, allowedTools) {
  if (Array.isArray(allowedTools)) return allowedTools.includes(tool.name);
  return tool.annotations?.readOnlyHint === true;
}

export async function describeTools(name) {
  const { allowedTools } = serverConfig(name);
  const { tools } = await connect(name);
  return tools.map((tool) => ({
    name: tool.name,
    description: tool.description || '',
    readOnly: tool.annotations?.readOnlyHint === true,
    allowed: isAllowed(tool, allowedTools),
  }));
}

function resultText(result) {
  const parts = (result.content || []).map((item) => {
    if (item.type === 'text') return item.text;
    if (item.type === 'resource' && item.resource?.text) {
      return item.resource.text;
    }
    if (item.type === 'resource_link') return item.uri;
    return `[${item.type} omitted]`;
  });
  if (parts.length === 0 && result.structuredContent !== undefined) {
    parts.push(JSON.stringify(result.structuredContent));
  }
  let text = parts.join('\n') || '(no output)';
  if (text.length > MAX_RESULT_CHARS) {
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n[truncated]`;
  }
  return result.isError ? `Error: ${text}` : text;
}

function functionName(server, tool, taken) {
  const slug = (text) =>
    text.normalize('NFKD').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const base = `${slug(server)}__${slug(tool)}`.slice(0, 60);
  let name = base;
  for (let n = 2; taken.has(name); n += 1) name = `${base}_${n}`;
  return name;
}

/**
 * The tools a room offers its sofistas for one turn. A server that fails is
 * reported in `errors` and the others still work.
 */
export async function openToolbox(serverNames) {
  const configured = new Set(listServers().map((server) => server.name));
  const names = serverNames.filter((name) => configured.has(name));
  const opened = await Promise.allSettled(names.map(connect));

  const byFunction = new Map();
  const tools = [];
  const errors = [];
  opened.forEach((result, index) => {
    const server = names[index];
    if (result.status === 'rejected') {
      errors.push({ server, error: result.reason?.message || 'Sin conexión' });
      return;
    }
    const { allowedTools } = serverConfig(server);
    for (const tool of result.value.tools) {
      if (!isAllowed(tool, allowedTools)) continue;
      const name = functionName(server, tool.name, byFunction);
      byFunction.set(name, {
        server,
        tool: tool.name,
        client: result.value.client,
      });
      const { $schema, ...parameters } = tool.inputSchema || { type: 'object' };
      tools.push({
        type: 'function',
        function: { name, description: tool.description || '', parameters },
      });
    }
  });

  async function call(name, argumentsJson) {
    const target = byFunction.get(name);
    if (!target) {
      return {
        text: `Error: there is no tool named ${name}`,
        trace: { server: '', tool: String(name), ok: false },
      };
    }
    const { server, tool, client } = target;
    try {
      const result = await client.callTool(
        { name: tool, arguments: JSON.parse(argumentsJson || '{}') },
        { timeout: CALL_TIMEOUT_MS }
      );
      return {
        text: resultText(result),
        trace: { server, tool, ok: !result.isError },
      };
    } catch (err) {
      debugLog('mcp.call_failed', { server, tool, error: err.message });
      return {
        text: `Error: ${err.message}`,
        trace: { server, tool, ok: false },
      };
    }
  }

  return { tools, call, errors };
}
