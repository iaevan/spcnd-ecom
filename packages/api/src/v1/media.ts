import { SpcndError } from '@spacendigital/core';
import { bodyLimit } from 'hono/body-limit';
import { createRouter, intParam, pageQuery, setListHeaders } from '../shared.js';
import { jsonBody, link, optional, readFields, text } from './fields.js';

const MAX_MB = 10;

/** /api/v1/media — the shop's pictures. Staff only. */
export function mediaRoutes() {
  const app = createRouter();

  app.get('/media', async (c) => {
    const { media } = c.get('core');
    const result = await media.list({ ...pageQuery(c), search: c.req.query('search') });
    setListHeaders(c, result.total, result.totalPages, result.page);
    return c.json(result.items);
  });

  /**
   * One picture as the body, with `?name=` and `?alt=`. Or, as JSON, the
   * address of one that is on the web already: `{ url, alt }`.
   */
  app.post(
    '/media',
    bodyLimit({
      maxSize: MAX_MB * 1024 * 1024,
      onError: () => {
        const message = `That picture is too big. It can have ${MAX_MB} MB at most.`;
        throw new SpcndError(message, 'media_too_big', 413);
      },
    }),
    async (c) => {
      const { media } = c.get('core');
      if (c.req.header('Content-Type')?.startsWith('application/json')) {
        const body = { url: null, ...(await jsonBody(c)) };
        const fields = readFields(body, { url: link, alt: text(500), name: text(500) });
        const { url, alt, name } = fields as { url: string; alt?: string; name?: string };
        return c.json(await media.addExternal(url, alt, name), 201);
      }
      const data = new Uint8Array(await c.req.arrayBuffer());
      const { name, alt } = c.req.query();
      return c.json(await media.addPicture({ data, name, alt }), 201);
    },
  );

  app.put('/media/:id', async (c) => {
    const changes = readFields(await jsonBody(c), { name: text(500), alt: optional(text(500)) });
    return c.json(await c.get('core').media.update(intParam(c, 'id'), changes));
  });

  app.delete('/media/:id', async (c) => {
    const { media } = c.get('core');
    const picture = await media.get(intParam(c, 'id'));
    await media.delete(picture.id);
    return c.json(picture);
  });

  return app;
}

/** /api/media/:key — shows a stored picture to anyone. */
export function pictureFiles() {
  const app = createRouter();
  app.get('/:key', async (c) => {
    const picture = await c.get('core').media.findPicture(c.req.param('key'));
    if (!picture) return c.json({ code: 'media_not_found', message: 'No such picture.' }, 404);
    const { media, open } = picture;
    c.header('Content-Type', media.mimeType ?? 'application/octet-stream');
    // A new picture gets a new address, so this one never changes.
    c.header('Cache-Control', 'public, max-age=31536000, immutable');
    c.header('X-Content-Type-Options', 'nosniff');
    if (media.fileSize) c.header('Content-Length', String(media.fileSize));
    // Nobody reads the body of a HEAD answer, so the file stays closed.
    if (c.req.method === 'HEAD') return c.body(null);
    return c.body(await open());
  });
  return app;
}
