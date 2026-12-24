import { getAttachment } from './db.js';
import { MAX_ROOM_IMAGES } from './constants.js';

const SIGNATURES = [
  ['image/png', (b) => b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a'],
  ['image/jpeg', (b) => b.subarray(0, 3).toString('hex') === 'ffd8ff'],
  ['image/gif', (b) => /^GIF8[79]a/.test(b.subarray(0, 6).toString('latin1'))],
  [
    'image/webp',
    (b) =>
      b.subarray(0, 4).toString('latin1') === 'RIFF' &&
      b.subarray(8, 12).toString('latin1') === 'WEBP',
  ],
];

/** The type the bytes say, whatever the upload claimed. Null if unsupported. */
export function sniffImage(buffer) {
  return SIGNATURES.find(([, matches]) => matches(buffer))?.[0] || null;
}

/**
 * Load the images the sofistas get to see. The whole history is sent on every
 * turn, so only the latest MAX_ROOM_IMAGES travel; older ones are mentioned.
 */
export function withImages(messages, conversationId) {
  const visible = new Set(
    messages
      .flatMap((m) => m.attachments || [])
      .slice(-MAX_ROOM_IMAGES)
      .map((a) => a.id)
  );
  return messages.map((m) => ({
    ...m,
    images: (m.attachments || []).map(({ id, name }) => {
      if (!visible.has(id)) return { name, dataUrl: null };
      const { mime, data } = getAttachment(id, conversationId);
      return { name, dataUrl: `data:${mime};base64,${data.toString('base64')}` };
    }),
  }));
}
