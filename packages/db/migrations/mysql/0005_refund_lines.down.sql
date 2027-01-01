DELETE FROM order_tax_lookup WHERE refund_id IS NOT NULL;
--> statement-breakpoint
ALTER TABLE order_tax_lookup DROP FOREIGN KEY order_tax_lookup_refund_id_order_refunds_id_fk;
--> statement-breakpoint
ALTER TABLE order_tax_lookup
  DROP COLUMN refund_id,
  DROP COLUMN id,
  ADD PRIMARY KEY (order_id, tax_rate_id);
--> statement-breakpoint
DROP INDEX order_tax_lookup_order_idx ON order_tax_lookup;
--> statement-breakpoint
DELETE FROM order_product_lookup WHERE refund_id IS NOT NULL OR product_id IS NULL;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  DROP FOREIGN KEY order_product_lookup_refund_id_order_refunds_id_fk,
  DROP FOREIGN KEY order_product_lookup_product_id_products_id_fk;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  DROP COLUMN cost,
  DROP COLUMN refund_id,
  DROP COLUMN id,
  MODIFY COLUMN product_id BIGINT NOT NULL,
  ADD PRIMARY KEY (order_item_id);
--> statement-breakpoint
ALTER TABLE order_product_lookup
  ADD CONSTRAINT order_product_lookup_product_id_products_id_fk
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE;
--> statement-breakpoint
DROP INDEX order_product_lookup_item_idx ON order_product_lookup;
--> statement-breakpoint
ALTER TABLE order_refunds
  DROP COLUMN shipping_total,
  DROP COLUMN tax_total;
--> statement-breakpoint
ALTER TABLE order_items DROP COLUMN cost;
