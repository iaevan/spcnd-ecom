import { isStaff } from '../auth.js';
import { createRouter, intParam } from '../shared.js';
import { jsonBody } from './fields.js';
import { categoryFields, tagFields } from './product-fields.js';

/** /api/v1 categories and tags. Reading is public; the counts leave drafts out for shoppers. */
export function taxonomyRoutes() {
  const app = createRouter();

  app.get('/products-categories', async (c) =>
    c.json(await c.get('core').taxonomy.categories(isStaff(c) ? 'all' : 'published')),
  );
  app.post('/products-categories', async (c) =>
    c.json(await c.get('core').taxonomy.createCategory(categoryFields(await jsonBody(c))), 201),
  );
  app.put('/products-categories/:id', async (c) => {
    const changes = categoryFields(await jsonBody(c));
    return c.json(await c.get('core').taxonomy.updateCategory(intParam(c, 'id'), changes));
  });
  app.delete('/products-categories/:id', async (c) =>
    c.json(await c.get('core').taxonomy.deleteCategory(intParam(c, 'id'))),
  );

  app.get('/products-tags', async (c) =>
    c.json(await c.get('core').taxonomy.tags(isStaff(c) ? 'all' : 'published')),
  );
  app.post('/products-tags', async (c) =>
    c.json(await c.get('core').taxonomy.createTag(tagFields(await jsonBody(c))), 201),
  );
  app.put('/products-tags/:id', async (c) => {
    const changes = tagFields(await jsonBody(c));
    return c.json(await c.get('core').taxonomy.updateTag(intParam(c, 'id'), changes));
  });
  app.delete('/products-tags/:id', async (c) =>
    c.json(await c.get('core').taxonomy.deleteTag(intParam(c, 'id'))),
  );

  return app;
}
