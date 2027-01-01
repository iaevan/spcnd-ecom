ALTER TABLE order_items ADD COLUMN cost NUMERIC(19, 4);
--> statement-breakpoint
ALTER TABLE order_refunds
  ADD COLUMN tax_total NUMERIC(19, 4) DEFAULT 0 NOT NULL,
  ADD COLUMN shipping_total NUMERIC(19, 4) DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  DROP CONSTRAINT order_product_lookup_pkey,
  DROP CONSTRAINT order_product_lookup_product_id_products_id_fk;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  ADD COLUMN id BIGSERIAL PRIMARY KEY NOT NULL,
  ADD COLUMN refund_id BIGINT REFERENCES order_refunds(id) ON DELETE CASCADE,
  ADD COLUMN cost NUMERIC(19, 4),
  ALTER COLUMN product_id DROP NOT NULL,
  ADD CONSTRAINT order_product_lookup_product_id_products_id_fk
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX order_product_lookup_item_idx ON order_product_lookup (order_item_id);
--> statement-breakpoint
ALTER TABLE order_tax_lookup DROP CONSTRAINT order_tax_lookup_order_id_tax_rate_id_pk;
--> statement-breakpoint
ALTER TABLE order_tax_lookup
  ADD COLUMN id BIGSERIAL PRIMARY KEY NOT NULL,
  ADD COLUMN refund_id BIGINT REFERENCES order_refunds(id) ON DELETE CASCADE;
--> statement-breakpoint
CREATE INDEX order_tax_lookup_order_idx ON order_tax_lookup (order_id);
