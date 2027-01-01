CREATE TABLE order_tax_lookup_old (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  tax_rate_id INTEGER NOT NULL,
  date_created TEXT NOT NULL,
  shipping_tax INTEGER DEFAULT 0 NOT NULL,
  order_tax INTEGER DEFAULT 0 NOT NULL,
  total_tax INTEGER DEFAULT 0 NOT NULL,
  PRIMARY KEY (order_id, tax_rate_id)
);
--> statement-breakpoint
INSERT INTO order_tax_lookup_old (order_id, tax_rate_id, date_created, shipping_tax, order_tax, total_tax)
SELECT order_id, tax_rate_id, date_created, shipping_tax, order_tax, total_tax FROM order_tax_lookup WHERE refund_id IS NULL;
--> statement-breakpoint
DROP TABLE order_tax_lookup;
--> statement-breakpoint
ALTER TABLE order_tax_lookup_old RENAME TO order_tax_lookup;
--> statement-breakpoint
CREATE INDEX order_tax_lookup_rate_idx ON order_tax_lookup (tax_rate_id);
--> statement-breakpoint
CREATE TABLE order_product_lookup_old (
  order_item_id INTEGER PRIMARY KEY NOT NULL REFERENCES order_items(id) ON DELETE CASCADE,
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  variation_id INTEGER,
  customer_id INTEGER,
  qty INTEGER DEFAULT 0 NOT NULL,
  total_sales INTEGER DEFAULT 0 NOT NULL,
  tax_total INTEGER DEFAULT 0 NOT NULL,
  shipping_total INTEGER DEFAULT 0 NOT NULL,
  coupon_amount INTEGER DEFAULT 0 NOT NULL,
  date_created TEXT NOT NULL
);
--> statement-breakpoint
INSERT INTO order_product_lookup_old (order_item_id, order_id, product_id, variation_id, customer_id, qty, total_sales, tax_total, shipping_total, coupon_amount, date_created)
SELECT order_item_id, order_id, product_id, variation_id, customer_id, qty, total_sales, tax_total, shipping_total, coupon_amount, date_created FROM order_product_lookup
WHERE refund_id IS NULL AND product_id IS NOT NULL;
--> statement-breakpoint
DROP TABLE order_product_lookup;
--> statement-breakpoint
ALTER TABLE order_product_lookup_old RENAME TO order_product_lookup;
--> statement-breakpoint
CREATE INDEX order_product_lookup_order_idx ON order_product_lookup (order_id);
--> statement-breakpoint
CREATE INDEX order_product_lookup_product_idx ON order_product_lookup (product_id);
--> statement-breakpoint
CREATE INDEX order_product_lookup_date_idx ON order_product_lookup (date_created);
--> statement-breakpoint
ALTER TABLE order_refunds DROP COLUMN shipping_total;
--> statement-breakpoint
ALTER TABLE order_refunds DROP COLUMN tax_total;
--> statement-breakpoint
ALTER TABLE order_items DROP COLUMN cost;
