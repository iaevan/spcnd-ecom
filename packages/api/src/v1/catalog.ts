import {
  InvalidFieldError,
  NotFoundError,
  PRODUCT_ORDERS,
  type Product,
  type ProductDetails,
  type ProductListQuery,
  type ProductVariation,
} from '@spacendigital/core';
import type { Context } from 'hono';
import { isStaff } from '../auth.js';
import {
  type ApiEnv,
  createRouter,
  errorAnswer,
  intParam,
  pageQuery,
  setListHeaders,
} from '../shared.js';
import { jsonBody } from './fields.js';
import {
  copyName,
  newProduct,
  productChanges,
  productsChange,
  variationFields,
} from './product-fields.js';

/** Without what only staff may see: paid files, the note for buyers, the password, the cost. */
function forShoppers<T extends Product>(product: T) {
  const { downloads: _d, purchaseNote: _n, postPassword: _p, cost: _c, ...shown } = product;
  return shown;
}

/** All of a product. Shoppers get no extra fields, and no links to what isn't published. */
async function details(c: Context<ApiEnv>, product: Product) {
  const { products } = c.get('core');
  const full: ProductDetails = await products.getDetails(product);
  if (isStaff(c)) return full;
  const { extraFields: _e, ...shown } = forShoppers(full);
  return {
    ...shown,
    upsellIds: await products.onlyPublished(full.upsellIds),
    crosssellIds: await products.onlyPublished(full.crosssellIds),
    groupedIds: await products.onlyPublished(full.groupedIds),
  };
}

function variationForShoppers({ downloads: _d, cost: _c, ...variation }: ProductVariation) {
  return variation;
}

/** The product, or "not found" for shoppers when it isn't published. */
async function visibleProduct(c: Context<ApiEnv>): Promise<Product> {
  const id = intParam(c, 'id');
  const product = await c.get('core').products.get(id);
  if (product.status !== 'publish' && !isStaff(c)) throw new NotFoundError('Product', id);
  return product;
}

/** The variation in the address, which has to belong to the product in it. */
async function ownVariation(c: Context<ApiEnv>): Promise<ProductVariation> {
  const id = intParam(c, 'variationId');
  const variation = await c.get('core').products.getVariation(id);
  if (variation.productId !== intParam(c, 'id')) throw new NotFoundError('ProductVariation', id);
  return variation;
}

/** /api/v1 products and their variations (clean JSON shapes). */
export function catalogRoutes() {
  const app = createRouter();

  app.get('/products', async (c) => {
    const core = c.get('core');
    const { page, perPage } = pageQuery(c);
    const q = c.req.query();
    const orderBy = q.orderby as ProductListQuery['orderBy'];
    if (orderBy && !PRODUCT_ORDERS.includes(orderBy)) {
      throw new InvalidFieldError(
        'orderby',
        `"orderby" has to be one of ${PRODUCT_ORDERS.join(', ')}.`,
      );
    }
    const query: ProductListQuery = {
      page,
      perPage,
      status: (q.status as ProductListQuery['status']) ?? 'publish',
      type: q.type as ProductListQuery['type'],
      search: q.search,
      categoryId: q.category ? Number(q.category) : undefined,
      tagId: q.tag ? Number(q.tag) : undefined,
      brandId: q.brand ? Number(q.brand) : undefined,
      featured: q.featured === undefined ? undefined : q.featured === 'true',
      onSale: q.on_sale === undefined ? undefined : q.on_sale === 'true',
      stockStatus: q.stock_status as ProductListQuery['stockStatus'],
      lowStock: q.low_stock === 'true',
      minPrice: q.min_price,
      maxPrice: q.max_price,
      orderBy,
      order: q.order as ProductListQuery['order'],
      // Staff look for a product; shoppers see what the shop or its search shows.
      shownIn: isStaff(c) ? undefined : q.search ? 'search' : 'catalog',
    };
    const result = await core.products.list(query);
    setListHeaders(c, result.total, result.totalPages, result.page);
    const items = await core.products.summarize(result.items);
    return c.json(isStaff(c) ? items : items.map(forShoppers));
  });

  app.post('/products', async (c) => {
    const product = await c.get('core').products.create(newProduct(await jsonBody(c)));
    return c.json(await details(c, product), 201);
  });

  /** For the tabs above the list. */
  app.get('/products-counts', async (c) => c.json(await c.get('core').products.counts()));

  /** The same change for up to 100 products. Says which ones couldn't be changed, and why. */
  app.post('/products/bulk', async (c) => {
    const core = c.get('core');
    const { ids, change } = productsChange(await jsonBody(c));
    const { changed, failed } = await core.products.changeMany(ids, change);
    return c.json({
      changed,
      failed: failed.map(({ id, error }) => ({ id, ...errorAnswer(error, core).body })),
    });
  });

  /** Makes a draft like this one, called `name` when it's sent. */
  app.post('/products/:id/duplicate', async (c) => {
    const name = (await c.req.text()) ? copyName(await jsonBody(c)) : undefined;
    const copy = await c.get('core').products.duplicate(intParam(c, 'id'), name);
    return c.json(await details(c, copy), 201);
  });

  app.get('/products/:id', async (c) => c.json(await details(c, await visibleProduct(c))));

  app.put('/products/:id', async (c) => {
    const changes = productChanges(await jsonBody(c));
    const product = await c.get('core').products.update(intParam(c, 'id'), changes);
    return c.json(await details(c, product));
  });

  app.delete('/products/:id', async (c) => {
    const core = c.get('core');
    const id = intParam(c, 'id');
    const force = c.req.query('force') === 'true';
    const product = await core.products.get(id);
    if (force) await core.products.delete(id);
    else await core.products.trash(id);
    return c.json(product);
  });

  app.get('/products/:id/variations', async (c) => {
    const { id } = await visibleProduct(c);
    const variations = await c.get('core').products.getVariations(id);
    return c.json(
      isStaff(c) ? variations : variations.filter((v) => v.enabled).map(variationForShoppers),
    );
  });

  /** The options, what each combination costs and whether it's there, for an option picker. */
  app.get('/products/:id/choices', async (c) => {
    const { id } = await visibleProduct(c);
    return c.json(await c.get('core').products.getChoices(id));
  });

  app.post('/products/:id/variations', async (c) => {
    const fields = variationFields(await jsonBody(c));
    return c.json(await c.get('core').products.createVariation(intParam(c, 'id'), fields), 201);
  });

  app.put('/products/:id/variations/:variationId', async (c) => {
    const changes = variationFields(await jsonBody(c));
    const { id } = await ownVariation(c);
    return c.json(await c.get('core').products.updateVariation(id, changes));
  });

  app.delete('/products/:id/variations/:variationId', async (c) => {
    const variation = await ownVariation(c);
    await c.get('core').products.deleteVariation(variation.id);
    return c.json(variation);
  });

  app.get('/products/:id/related', async (c) => {
    const { id } = await visibleProduct(c);
    return c.json(await c.get('core').products.getRelatedIds(id));
  });

  return app;
}
