DELETE FROM order_tax_lookup WHERE refund_id IS NOT NULL;
--> statement-breakpoint
DROP INDEX order_tax_lookup_order_idx;
--> statement-breakpoint
ALTER TABLE order_tax_lookup
  DROP COLUMN refund_id,
  DROP COLUMN id,
  ADD CONSTRAINT order_tax_lookup_order_id_tax_rate_id_pk PRIMARY KEY (order_id, tax_rate_id);
--> statement-breakpoint
DELETE FROM order_product_lookup WHERE refund_id IS NOT NULL OR product_id IS NULL;
--> statement-breakpoint
DROP INDEX order_product_lookup_item_idx;
--> statement-breakpoint
ALTER TABLE order_product_lookup DROP CONSTRAINT order_product_lookup_product_id_products_id_fk;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  DROP COLUMN cost,
  DROP COLUMN refund_id,
  DROP COLUMN id,
  ALTER COLUMN product_id SET NOT NULL,
  ADD CONSTRAINT order_product_lookup_pkey PRIMARY KEY (order_item_id),
  ADD CONSTRAINT order_product_lookup_product_id_products_id_fk
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;
--> statement-breakpoint
ALTER TABLE order_refunds
  DROP COLUMN shipping_total,
  DROP COLUMN tax_total;
--> statement-breakpoint
ALTER TABLE order_items DROP COLUMN cost;
