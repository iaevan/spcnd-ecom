ALTER TABLE order_items ADD COLUMN cost DECIMAL(19, 4);
--> statement-breakpoint
ALTER TABLE order_refunds
  ADD COLUMN tax_total DECIMAL(19, 4) DEFAULT 0 NOT NULL,
  ADD COLUMN shipping_total DECIMAL(19, 4) DEFAULT 0 NOT NULL;
--> statement-breakpoint
CREATE INDEX order_product_lookup_item_idx ON order_product_lookup (order_item_id);
--> statement-breakpoint
ALTER TABLE order_product_lookup DROP FOREIGN KEY order_product_lookup_product_id_products_id_fk;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  DROP PRIMARY KEY,
  ADD COLUMN id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD COLUMN refund_id BIGINT,
  ADD COLUMN cost DECIMAL(19, 4),
  MODIFY COLUMN product_id BIGINT NULL;
--> statement-breakpoint
ALTER TABLE order_product_lookup
  ADD CONSTRAINT order_product_lookup_refund_id_order_refunds_id_fk
    FOREIGN KEY (refund_id) REFERENCES order_refunds(id) ON DELETE CASCADE,
  ADD CONSTRAINT order_product_lookup_product_id_products_id_fk
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL;
--> statement-breakpoint
CREATE INDEX order_tax_lookup_order_idx ON order_tax_lookup (order_id);
--> statement-breakpoint
ALTER TABLE order_tax_lookup
  DROP PRIMARY KEY,
  ADD COLUMN id BIGINT NOT NULL AUTO_INCREMENT PRIMARY KEY FIRST,
  ADD COLUMN refund_id BIGINT;
--> statement-breakpoint
ALTER TABLE order_tax_lookup
  ADD CONSTRAINT order_tax_lookup_refund_id_order_refunds_id_fk
    FOREIGN KEY (refund_id) REFERENCES order_refunds(id) ON DELETE CASCADE;
