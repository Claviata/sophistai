import { Router } from 'express';
import {
  addServer,
  describeTools,
  listServers,
  removeServer,
  setAllowedTools,
} from '../mcp.js';
import { isLoopbackHost } from '../security.js';

const router = Router();

router.get('/', (_req, res) => {
  res.json({ servers: listServers() });
});

// Adding a server can mean running a command on this machine, and allowing a
// tool can let it act. Only the machine's own user gets to do either.
router.use((req, res, next) => {
  if (req.method === 'GET') return next();
  if (isLoopbackHost(process.env.HOST || '127.0.0.1')) return next();
  res.status(403).json({
    error:
      'Con acceso remoto activo, los servidores MCP solo se configuran editando data/mcp.json',
  });
});

router.post('/', (req, res) => {
  res.status(201).json({ server: addServer(req.body || {}) });
});

router.get('/:name/tools', async (req, res) => {
  try {
    res.json({ tools: await describeTools(req.params.name) });
  } catch (err) {
    res.status(err.status || 502).json({ error: err.message });
  }
});

router.put('/:name/tools', (req, res) => {
  setAllowedTools(req.params.name, req.body?.allowedTools);
  res.json({ ok: true });
});

router.delete('/:name', (req, res) => {
  removeServer(req.params.name);
  res.json({ ok: true });
});

export default router;
