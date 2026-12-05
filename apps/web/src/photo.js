// Prepares an ID photo on the phone before upload: turned the right way up, shrunk to at most
// 1600 px and saved again as JPEG — which also drops hidden data such as the GPS location.
const MAX_SIDE = 1600;
const MAX_BYTES = 5 * 1024 * 1024;

export async function preparePhoto(file) {
  if (!file || !/^image\//.test(file.type)) throw new Error('Choose a photo (JPEG, PNG or WebP)');
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((res) => canvas.toBlob(res, 'image/jpeg', 0.82));
    if (blob && blob.size <= MAX_BYTES) return blob;
  } catch {
    /* fall through: send the original if it is small enough */
  }
  if (['image/jpeg', 'image/png', 'image/webp'].includes(file.type) && file.size <= MAX_BYTES) return file;
  throw new Error('This photo can’t be used. Take it again, or choose a JPEG under 5 MB.');
}

/** Uploads a prepared photo. Returns an api()-style result. */
export async function uploadPhoto(path, blob) {
  try {
    const res = await fetch(`/api${path}`, {
      method: 'POST',
      headers: { 'Content-Type': blob.type || 'image/jpeg' },
      body: blob,
      credentials: 'same-origin',
      signal: AbortSignal.timeout(60_000),
    });
    const data = await res.json().catch(() => null);
    return res.ok
      ? { ok: true, data }
      : { ok: false, error: data?.error || `Upload failed (${res.status}). Try again.` };
  } catch {
    return { ok: false, error: 'The photo didn’t upload. Check your internet and try again.' };
  }
}
