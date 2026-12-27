/** What a picture file says about itself in its first bytes. */
export interface PictureInfo {
  mimeType: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp' | 'image/avif';
  extension: '.png' | '.jpg' | '.gif' | '.webp' | '.avif';
  width: number;
  height: number;
}

/**
 * Reads what kind of picture this is and its size from the bytes, never from a
 * file name. Undefined for anything else, SVG included: it can carry scripts.
 */
export function readPicture(data: Uint8Array): PictureInfo | undefined {
  // Every offset below is checked by DataView, which throws past the end.
  try {
    const info = png(data) ?? jpeg(data) ?? gif(data) ?? webp(data) ?? avif(data);
    return info && info.width > 0 && info.height > 0 ? info : undefined;
  } catch (error) {
    if (error instanceof RangeError) return undefined;
    throw error;
  }
}

const says = (data: Uint8Array, at: number, words: string) =>
  [...words].every((letter, i) => data[at + i] === letter.charCodeAt(0));
const view = (data: Uint8Array) => new DataView(data.buffer, data.byteOffset, data.byteLength);

function png(data: Uint8Array): PictureInfo | undefined {
  if (!says(data, 0, '\x89PNG\r\n\x1a\n') || !says(data, 12, 'IHDR')) return undefined;
  const v = view(data);
  return {
    mimeType: 'image/png',
    extension: '.png',
    width: v.getUint32(16),
    height: v.getUint32(20),
  };
}

function jpeg(data: Uint8Array): PictureInfo | undefined {
  if (!says(data, 0, '\xff\xd8\xff')) return undefined;
  const v = view(data);
  for (let at = 2; ; ) {
    if (v.getUint8(at) !== 0xff) return undefined;
    const marker = v.getUint8(at + 1);
    // A frame header holds the size; C4, C8 and CC look like one and aren't.
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      return {
        mimeType: 'image/jpeg',
        extension: '.jpg',
        width: v.getUint16(at + 7),
        height: v.getUint16(at + 5),
      };
    }
    // 0xff may be repeated before a marker; other segments give their length.
    at += marker === 0xff ? 1 : 2 + v.getUint16(at + 2);
  }
}

function gif(data: Uint8Array): PictureInfo | undefined {
  if (!says(data, 0, 'GIF87a') && !says(data, 0, 'GIF89a')) return undefined;
  const v = view(data);
  return {
    mimeType: 'image/gif',
    extension: '.gif',
    width: v.getUint16(6, true),
    height: v.getUint16(8, true),
  };
}

function webp(data: Uint8Array): PictureInfo | undefined {
  if (!says(data, 0, 'RIFF') || !says(data, 8, 'WEBPVP8')) return undefined;
  const v = view(data);
  const size = (width: number, height: number) =>
    ({ mimeType: 'image/webp', extension: '.webp', width, height }) as const;
  if (says(data, 15, 'X')) {
    const at = (offset: number) => v.getUint16(offset, true) + (v.getUint8(offset + 2) << 16) + 1;
    return size(at(24), at(27));
  }
  if (says(data, 15, 'L')) {
    const bits = v.getUint32(21, true);
    return size((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  return size(v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff);
}

function avif(data: Uint8Array): PictureInfo | undefined {
  if (!says(data, 4, 'ftypavif') && !says(data, 4, 'ftypavis')) return undefined;
  // The size is in an "ispe" box, somewhere in the first few kilobytes.
  const end = Math.min(data.length, 16_384);
  for (let at = 12; at < end; at++) {
    if (!says(data, at, 'ispe')) continue;
    const v = view(data);
    return {
      mimeType: 'image/avif',
      extension: '.avif',
      width: v.getUint32(at + 8),
      height: v.getUint32(at + 12),
    };
  }
  return undefined;
}
