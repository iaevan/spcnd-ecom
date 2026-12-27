ALTER TABLE product_crosssell_map DROP COLUMN sort_order;
--> statement-breakpoint
ALTER TABLE product_upsell_map DROP COLUMN sort_order;
--> statement-breakpoint
ALTER TABLE product_variations
  DROP COLUMN cost, DROP COLUMN global_unique_id, DROP COLUMN low_stock_amount;
--> statement-breakpoint
ALTER TABLE products DROP FOREIGN KEY products_brand_id_product_brands_id_fk;
--> statement-breakpoint
ALTER TABLE products
  DROP INDEX products_brand_idx,
  DROP INDEX products_publish_at_idx,
  DROP COLUMN cost,
  DROP COLUMN brand_id,
  DROP COLUMN origin_country,
  DROP COLUMN customs_code,
  DROP COLUMN publish_at;
--> statement-breakpoint
DROP TABLE IF EXISTS product_brands;
