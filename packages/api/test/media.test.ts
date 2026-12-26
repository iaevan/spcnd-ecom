import type { MediaAdapter } from '@spacendigital/core';
import { afterEach, describe, expect, it } from 'vitest';
import { createApp } from './helpers.js';
import { GIF, JPEG, PNG, WEBP } from './pictures.js';

/** Uploading pictures, and what anyone may load of the files in the same place. */

type App = Awaited<ReturnType<typeof createApp>>;
type Body = Record<string, unknown>;

let open: App | undefined;
afterEach(async () => {
  await open?.core.close();
  open = undefined;
});

/** Keeps files in a Map, the way a folder or a bucket would. */
function memory() {
  const files = new Map<string, Uint8Array>();
  const adapter: MediaAdapter = {
    async put(key, data) {
      files.set(key, data);
      return { url: `/api/media/${key}` };
    },
    async delete(key) {
      files.delete(key);
    },
    async stream(key) {
      return new Response(files.get(key) as Uint8Array<ArrayBuffer>).body as ReadableStream;
    },
  };
  return { files, adapter };
}

async function boot({ storage = true } = {}) {
  const { files, adapter } = memory();
  open = await createApp([], storage ? { mediaAdapter: adapter } : {});
  const { app, raw, core } = open;
  const upload = async (data: Uint8Array | string, query = '', type = 'image/png') => {
    const response = await app.request(`/api/v1/media${query}`, {
      method: 'POST',
      headers: { 'Content-Type': type },
      body: data as BodyInit,
    });
    return { status: response.status, body: (await response.json()) as Body & { id: number } };
  };
  const call = async <T = Body>(method: string, path: string, body?: unknown) => {
    const response = await app.request(`/api/v1${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  return { files, core, raw, upload, call };
}

describe('uploading a picture', () => {
  it.each([
    ['png', PNG, 'image/png', { width: 3, height: 2 }],
    ['jpg', JPEG, 'image/jpeg', { width: 5, height: 4 }],
    ['gif', GIF, 'image/gif', { width: 7, height: 6 }],
    ['webp', WEBP, 'image/webp', { width: 9, height: 8 }],
  ])('keeps a %s and gives its size', async (ending, data, mimeType, size) => {
    const { upload, raw } = await boot();
    const { status, body } = await upload(data, '?name=Front%20view.HEIC&alt=The%20front');
    expect(status, JSON.stringify(body)).toBe(201);
    expect(body).toMatchObject({ mimeType, alt: 'The front', fileSize: data.length, ...size });
    expect(body.url).toMatch(new RegExp(`^/api/media/front-view-\\w{8}\\.${ending}$`));

    const seen = await raw.request(String(body.url));
    expect(seen.status).toBe(200);
    expect(seen.headers.get('Content-Type')).toBe(mimeType);
    expect(seen.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(seen.headers.get('Cache-Control')).toMatch(/immutable/);
    expect(new Uint8Array(await seen.arrayBuffer())).toEqual(data);
  });

  it('goes by what is in the file, not by its name or type', async () => {
    const { upload, files } = await boot();
    const page = '<html><script>alert(1)</script></html>';
    const svg = '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"/>';
    for (const data of [page, svg, '', 'GIF', PNG.slice(0, 12)]) {
      const refused = await upload(data, '?name=photo.png');
      expect(refused.status).toBe(400);
      expect(refused.body.message).toMatch(/JPG, PNG, WebP, GIF or AVIF/);
    }
    expect(files.size).toBe(0);
  });

  it('refuses one over 10 MB', async () => {
    const { upload, files } = await boot();
    const big = new Uint8Array(10 * 1024 * 1024 + 1);
    big.set(PNG);
    const refused = await upload(big);
    expect(refused.status).toBe(413);
    expect(refused.body.message).toMatch(/10 MB/);
    expect(files.size).toBe(0);
  });

  it('says so when the shop has no place for pictures', async () => {
    const { upload } = await boot({ storage: false });
    expect(await upload(PNG)).toMatchObject({
      status: 501,
      body: { code: 'media_adapter_missing' },
    });
  });

  it('is for staff', async () => {
    const { raw, files } = await boot();
    for (const [method, path] of [
      ['POST', '/api/v1/media'],
      ['GET', '/api/v1/media'],
      ['PUT', '/api/v1/media/1'],
      ['DELETE', '/api/v1/media/1'],
    ] as const) {
      const body = method === 'GET' ? undefined : (PNG as BodyInit);
      expect((await raw.request(path, { method, body })).status, `${method} ${path}`).toBe(401);
    }
    expect(files.size).toBe(0);
  });
});

describe('the pictures of a shop', () => {
  it('can also be somewhere else on the web', async () => {
    const { call } = await boot();
    const added = await call('POST', '/media', { url: 'https://img.example/a.jpg', alt: 'A' });
    expect(added).toMatchObject({
      status: 201,
      body: { url: 'https://img.example/a.jpg', alt: 'A', source: 'external' },
    });
    const refused = await call('POST', '/media', { url: 'javascript:alert(1)' });
    expect(refused).toMatchObject({ status: 400, body: { field: 'url' } });
  });

  it('are listed newest first, described and deleted', async () => {
    const { upload, call, files, raw } = await boot();
    const front = (await upload(PNG, '?name=front.png')).body;
    const back = (await upload(JPEG, '?name=back.jpg')).body;
    expect((await call<Body[]>('GET', '/media')).body.map((m) => m.id)).toEqual([
      back.id,
      front.id,
    ]);
    expect((await call<Body[]>('GET', '/media?search=fro')).body).toMatchObject([{ id: front.id }]);
    expect((await call('PUT', `/media/${front.id}`, { alt: 'From the front' })).body).toMatchObject(
      {
        alt: 'From the front',
        name: 'front.png',
      },
    );

    const tee = await call('POST', '/products', {
      name: 'Tee',
      imageId: front.id,
      galleryImageIds: [back.id],
    });
    expect(tee.body.images).toHaveLength(2);
    expect((await call('DELETE', `/media/${front.id}`)).status).toBe(200);
    expect(files.size).toBe(1);
    expect((await raw.request(String(front.url))).status).toBe(404);
    expect((await call('GET', `/products/${tee.body.id}`)).body).toMatchObject({
      image: { id: back.id },
      images: [{ id: back.id }],
    });
  });

  it('are the only files anyone can load', async () => {
    const { core, files, raw } = await boot();
    files.set('ebook.pdf', new Uint8Array([1, 2, 3]));
    await core.media.upload({
      fileName: 'Paid pack.zip',
      data: new Uint8Array([4, 5, 6]),
      contentType: 'application/zip',
    });
    expect(files.size).toBe(2);
    for (const key of [...files.keys(), '..%2F..%2Fetc%2Fpasswd', 'nothing.png']) {
      expect((await raw.request(`/api/media/${key}`)).status, key).toBe(404);
    }
  });

  it('have a whole address in the WooCommerce shapes', async () => {
    const { core, upload, call } = await boot();
    await core.settings.set('store_url', 'https://shop.example/');
    const front = (await upload(PNG)).body;
    await call('POST', '/products', { name: 'Tee', imageId: front.id });
    const response = await open?.app.request('/api/v3/products');
    expect(await response?.json()).toMatchObject([
      { images: [{ src: `https://shop.example${front.url}` }] },
    ]);
  });
});
