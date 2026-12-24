import { Router } from 'express';
import {
  createProject,
  deleteProject,
  listProjects,
  updateProject,
} from '../db.js';

const router = Router();
const NOT_FOUND = { error: 'Escuela no encontrada' };

router.get('/', (_req, res) => {
  res.json({ projects: listProjects() });
});

router.post('/', (req, res) => {
  res.status(201).json({ project: createProject(req.body || {}) });
});

router.patch('/:id', (req, res) => {
  const project = updateProject(Number(req.params.id), req.body || {});
  if (!project) return res.status(404).json(NOT_FOUND);
  res.json({ project });
});

router.delete('/:id', (req, res) => {
  if (deleteProject(Number(req.params.id)).changes === 0) {
    return res.status(404).json(NOT_FOUND);
  }
  res.json({ ok: true });
});

export default router;
