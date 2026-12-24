// A minimal MCP server over stdio: one read-only tool and one that writes.
import readline from 'node:readline';

const TOOLS = [
  {
    name: 'look.up',
    description: 'Look up a word',
    inputSchema: { type: 'object', properties: { word: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'erase',
    description: 'Erase everything',
    inputSchema: { type: 'object' },
  },
];

const handlers = {
  initialize: (params) => ({
    protocolVersion: params.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: 'fixture', version: '1.0.0' },
  }),
  'tools/list': () => ({ tools: TOOLS }),
  'tools/call': ({ name, arguments: args }) => ({
    content: [
      {
        type: 'text',
        text: `${name}(${args.word}) secret=${process.env.FIXTURE_SECRET} key=${process.env.OPENROUTER_API_KEY}`,
      },
    ],
  }),
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const handler = handlers[method];
  const reply = handler
    ? { result: handler(params) }
    : { error: { code: -32601, message: 'Method not found' } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, ...reply })}\n`);
});
