import { mkdtemp, readdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { localMedia } from '../src/node.js';

/** Pictures in a folder next to the shop. */

const data = new Uint8Array([1, 2, 3]);
const inside = async () => {
  const root = await mkdtemp(join(tmpdir(), 'spcnd-media-'));
  await writeFile(join(root, 'secret.txt'), 'secret');
  return { root, media: localMedia(join(root, 'media')) };
};
const read = async (stream: ReadableStream<Uint8Array> | undefined) =>
  new Uint8Array(await new Response(stream as ReadableStream).arrayBuffer());

describe('localMedia', () => {
  it('makes the folder, keeps a file, gives it back and deletes it', async () => {
    const { root, media } = await inside();
    expect(await media.put('tee-a1.png', data, 'image/png')).toEqual({
      url: '/api/media/tee-a1.png',
    });
    expect(await readdir(join(root, 'media'))).toEqual(['tee-a1.png']);
    expect(await read(await media.stream?.('tee-a1.png'))).toEqual(data);
    await media.delete('tee-a1.png');
    await media.delete('tee-a1.png');
    await expect(media.stream?.('tee-a1.png')).rejects.toMatchObject({ status: 404 });
  });

  it('never writes over a file', async () => {
    const { media } = await inside();
    await media.put('tee.png', data, 'image/png');
    await expect(media.put('tee.png', new Uint8Array([9]), 'image/png')).rejects.toThrow();
    expect(await read(await media.stream?.('tee.png'))).toEqual(data);
  });

  it('stays in its folder', async () => {
    const { root, media } = await inside();
    const outside = join(root, 'secret.txt');
    for (const key of ['../secret.txt', 'a/../../secret.txt', outside, '..', '.', '', 'a\0b']) {
      await expect(media.stream?.(key), key).rejects.toMatchObject({ status: 404 });
      await expect(media.put(key, data, 'image/png'), key).rejects.toThrow();
      await expect(media.delete(key), key).rejects.toThrow();
    }
    expect(await readdir(root)).toContain('secret.txt');
  });

  it('can have another address, such as a CDN in front', async () => {
    const root = await mkdtemp(join(tmpdir(), 'spcnd-media-'));
    const media = localMedia(root, { url: 'https://cdn.example/media/' });
    expect((await media.put('a.png', data, 'image/png')).url).toBe(
      'https://cdn.example/media/a.png',
    );
  });
});
