// Checks an uploaded ID photo by its actual bytes (not its name or the type the phone claims),
// and removes hidden metadata (EXIF: location, phone model) from JPEGs.
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

/** 'image/jpeg' | 'image/png' | 'image/webp' | null */
export function detectImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])))
    return 'image/png';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP')
    return 'image/webp';
  return null;
}

/**
 * Drops APP1–APP15 and comment segments (EXIF, XMP, GPS…) before the image data. Returns the
 * original bytes unchanged if the file isn't laid out as expected (the picture still shows).
 */
export function stripJpegMetadata(buf) {
  const keep = [buf.subarray(0, 2)];
  let i = 2;
  while (i + 4 <= buf.length) {
    if (buf[i] !== 0xff) return buf;
    const marker = buf[i + 1];
    if (marker === 0xda) {
      keep.push(buf.subarray(i)); // start of scan: the rest is the picture
      return Buffer.concat(keep);
    }
    const len = buf.readUInt16BE(i + 2);
    if (len < 2 || i + 2 + len > buf.length) return buf;
    const drop = (marker >= 0xe1 && marker <= 0xef) || marker === 0xfe;
    if (!drop) keep.push(buf.subarray(i, i + 2 + len));
    i += 2 + len;
  }
  return buf;
}
