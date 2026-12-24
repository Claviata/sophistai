export const MAX_IMAGES = 4;
export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];

// Every image is sent again on each turn, to each sofista: past this size it
// costs more without showing the models anything new.
const MAX_SIDE = 2048;

/** Scale a large photo down. Small images, GIFs and failures pass untouched. */
async function shrinkImage(file) {
  if (file.type === 'image/gif') return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return file;
  }
  try {
    const scale = MAX_SIDE / Math.max(bitmap.width, bitmap.height);
    if (scale >= 1) return file;
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas
      .getContext('2d')
      .drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((resolve) =>
      canvas.toBlob(resolve, file.type, 0.9)
    );
    return blob && blob.size < file.size ? blob : file;
  } finally {
    bitmap.close();
  }
}

/** Upload one image to a room and return its attachment id. */
export async function uploadImage(api, conversationId, file) {
  const body = await shrinkImage(file);
  const { attachment } = await api(
    `/api/conversations/${conversationId}/attachments?name=${encodeURIComponent(file.name)}`,
    { method: 'POST', headers: { 'Content-Type': body.type }, body }
  );
  return attachment.id;
}

export function imagesFrom(dataTransfer) {
  return [...(dataTransfer?.files || [])].filter((file) =>
    IMAGE_TYPES.includes(file.type)
  );
}
