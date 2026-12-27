/** The smallest files that start like real pictures, each with a size of its own. */

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((p) => (typeof p === 'string' ? [...p].map((c) => c.charCodeAt(0)) : p)),
  );

/** 3 × 2 */
export const PNG = bytes(
  [0x89],
  'PNG',
  [0x0d, 0x0a, 0x1a, 0x0a],
  [0, 0, 0, 13],
  'IHDR',
  [0, 0, 0, 3, 0, 0, 0, 2, 8, 6, 0, 0, 0],
);

/** 5 × 4, with a camera's notes in front as phones write them. */
export const JPEG = bytes(
  [0xff, 0xd8],
  [0xff, 0xe1, 0, 8],
  'Exif',
  [0, 0],
  [0xff, 0xc0, 0, 11, 8, 0, 4, 0, 5, 1, 1, 0x11, 0],
  [0xff, 0xd9],
);

/** 7 × 6 */
export const GIF = bytes('GIF89a', [7, 0, 6, 0, 0, 0, 0]);

/** 9 × 8 */
export const WEBP = bytes(
  'RIFF',
  [22, 0, 0, 0],
  'WEBPVP8X',
  [10, 0, 0, 0],
  [0, 0, 0, 0, 8, 0, 0, 7, 0, 0],
);
