import { NotFoundError, REVIEWS_SERVICE, type Review, SpcndError } from '@spacendigital/core';
import { REVIEW_STATUSES, type ReviewStatus } from '@spacendigital/types';
import { and, desc, eq, sql } from 'drizzle-orm';
import type { Context } from 'hono';
import { isStaff } from '../auth.js';
import { type ApiEnv, createRouter, intParam, pageQuery, setListHeaders } from '../shared.js';
import { jsonBody, oneOf, readFields } from './fields.js';

function forShoppers({ authorEmail: _e, customerId: _c, ...review }: Review) {
  return review;
}

function service(c: Context<ApiEnv>) {
  const reviews = c.get('core').container.tryResolve(REVIEWS_SERVICE);
  if (!reviews) throw new SpcndError('This shop has no reviews.', 'reviews_unavailable', 501);
  return reviews;
}

async function find(c: Context<ApiEnv>, id: number): Promise<Review> {
  const { drizzle, schema } = c.get('core').db;
  const { reviews } = schema;
  const review = (await drizzle.select().from(reviews).where(eq(reviews.id, id)))[0];
  if (!review) throw new NotFoundError('Review', id);
  return review;
}

/** /api/v1 reviews. Shoppers see approved ones of published products, without the email. */
export function reviewRoutes() {
  const app = createRouter();

  /** `?product=` and, for staff, `?status=`. 100 at a time unless `per_page` says otherwise. */
  app.get('/products-reviews', async (c) => {
    const { drizzle, schema } = c.get('core').db;
    const { reviews, products } = schema;
    const staff = isStaff(c);
    const page = pageQuery(c).page;
    const perPage = c.req.query('per_page') ? pageQuery(c).perPage : 100;
    const product = Number(c.req.query('product'));
    const status = staff ? c.req.query('status') : 'approved';
    const where = and(
      product ? eq(reviews.productId, product) : undefined,
      status && status !== 'any' ? eq(reviews.status, status as ReviewStatus) : undefined,
      staff ? undefined : eq(products.status, 'publish'),
    );
    const rows = await drizzle
      .select({ review: reviews })
      .from(reviews)
      .innerJoin(products, eq(products.id, reviews.productId))
      .where(where)
      .orderBy(desc(reviews.id))
      .limit(perPage)
      .offset((page - 1) * perPage);
    const counted = await drizzle
      .select({ count: sql<number>`count(*)` })
      .from(reviews)
      .innerJoin(products, eq(products.id, reviews.productId))
      .where(where);
    const total = Number(counted[0]?.count ?? 0);
    setListHeaders(c, total, Math.ceil(total / perPage), page);
    return c.json(rows.map(({ review }) => (staff ? review : forShoppers(review))));
  });

  /** Approve a review, or hide it as pending, spam or trash. The rating follows. */
  app.put('/products-reviews/:id', async (c) => {
    const id = intParam(c, 'id');
    const { status } = readFields(await jsonBody(c), { status: oneOf(REVIEW_STATUSES) });
    if (status) await service(c).setStatus(id, String(status));
    return c.json(await find(c, id));
  });

  app.delete('/products-reviews/:id', async (c) => {
    const review = await find(c, intParam(c, 'id'));
    await service(c).delete(review.id);
    return c.json(review);
  });

  return app;
}
