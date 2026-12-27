ALTER TABLE product_crosssell_map DROP COLUMN sort_order;
--> statement-breakpoint
ALTER TABLE product_upsell_map DROP COLUMN sort_order;
--> statement-breakpoint
ALTER TABLE product_variations DROP COLUMN low_stock_amount;
--> statement-breakpoint
ALTER TABLE product_variations DROP COLUMN global_unique_id;
--> statement-breakpoint
ALTER TABLE product_variations DROP COLUMN cost;
--> statement-breakpoint
DROP INDEX IF EXISTS products_publish_at_idx;
--> statement-breakpoint
DROP INDEX IF EXISTS products_brand_idx;
--> statement-breakpoint
ALTER TABLE products DROP COLUMN publish_at;
--> statement-breakpoint
ALTER TABLE products DROP COLUMN customs_code;
--> statement-breakpoint
ALTER TABLE products DROP COLUMN origin_country;
--> statement-breakpoint
ALTER TABLE products DROP COLUMN brand_id;
--> statement-breakpoint
ALTER TABLE products DROP COLUMN cost;
--> statement-breakpoint
DROP TABLE IF EXISTS product_brands;
