import { mkdir, open, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { Readable } from 'node:stream';
import { type MediaAdapter, NotFoundError } from '@spacendigital/core';

export interface LocalMediaOptions {
  /** Where the files are on the web. The API serves pictures at /api/media. */
  url?: string;
}

/** Keeps pictures and files in a folder on this server. */
export function localMedia(folder: string, { url = '/api/media' }: LocalMediaOptions = {}) {
  const root = resolve(folder);
  /** The file for a key; "not found" for one that points out of the folder. */
  const pathOf = (key: string): string => {
    const path = resolve(root, key);
    if (!path.startsWith(root + sep) || key.includes('\0')) throw new NotFoundError('File', key);
    return path;
  };
  const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === 'ENOENT';

  return {
    async put(key, data) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      // wx: fail rather than write over a file that is there.
      await writeFile(path, data, { flag: 'wx' });
      return { url: `${url.replace(/\/+$/, '')}/${key}` };
    },
    async delete(key) {
      await rm(pathOf(key), { force: true });
    },
    async stream(key) {
      const path = pathOf(key);
      const file = await open(path).catch((error) => {
        throw missing(error) ? new NotFoundError('File', key) : error;
      });
      return Readable.toWeb(file.createReadStream()) as ReadableStream<Uint8Array>;
    },
  } satisfies MediaAdapter;
}
