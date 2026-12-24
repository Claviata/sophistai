import express, { Router } from 'express';
import { MAX_IMAGE_BYTES } from '../constants.js';
import { getAttachment, getConversation, insertAttachment } from '../db.js';
import { sniffImage } from '../images.js';

const router = Router({ mergeParams: true });

function cleanName(value) {
  // Goes into the transcript the models read: keep it to one plain line.
  const name = String(value || '')
    .replace(/[\p{Cc}[\]]+/gu, ' ')
    .trim()
    .slice(0, 120);
  return name || 'imagen';
}

router.post(
  '/',
  express.raw({ type: () => true, limit: MAX_IMAGE_BYTES }),
  (req, res) => {
    const conversationId = Number(req.params.id);
    if (!getConversation(conversationId)) {
      return res.status(404).json({ error: 'Conversación no encontrada' });
    }
    const mime = Buffer.isBuffer(req.body) ? sniffImage(req.body) : null;
    if (!mime) {
      return res
        .status(415)
        .json({ error: 'Solo se admiten imágenes PNG, JPEG, WebP o GIF' });
    }
    const attachment = insertAttachment(conversationId, {
      name: cleanName(req.query.name),
      mime,
      data: req.body,
    });
    res.status(201).json({ attachment });
  },
  (err, _req, res, next) => {
    if (err.type !== 'entity.too.large') return next(err);
    res.status(413).json({
      error: `La imagen supera ${MAX_IMAGE_BYTES / 1024 / 1024} MB`,
    });
  }
);

router.get('/:attachmentId', (req, res) => {
  const attachment = getAttachment(
    Number(req.params.attachmentId),
    Number(req.params.id)
  );
  if (!attachment) return res.status(404).json({ error: 'Imagen no encontrada' });
  res.set({
    'Content-Type': attachment.mime,
    'Cache-Control': 'private, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  });
  res.send(attachment.data);
});

export default router;
