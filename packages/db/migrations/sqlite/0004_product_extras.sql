CREATE TABLE product_brands (
  id INTEGER PRIMARY KEY AUTOINCREMENT NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  thumbnail_id INTEGER REFERENCES media(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX product_brands_slug_uq ON product_brands (slug);
--> statement-breakpoint
ALTER TABLE products ADD COLUMN cost INTEGER;
--> statement-breakpoint
ALTER TABLE products ADD COLUMN brand_id INTEGER REFERENCES product_brands(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE products ADD COLUMN origin_country TEXT;
--> statement-breakpoint
ALTER TABLE products ADD COLUMN customs_code TEXT;
--> statement-breakpoint
ALTER TABLE products ADD COLUMN publish_at TEXT;
--> statement-breakpoint
CREATE INDEX products_brand_idx ON products (brand_id);
--> statement-breakpoint
CREATE INDEX products_publish_at_idx ON products (publish_at);
--> statement-breakpoint
ALTER TABLE product_variations ADD COLUMN cost INTEGER;
--> statement-breakpoint
ALTER TABLE product_variations ADD COLUMN global_unique_id TEXT;
--> statement-breakpoint
ALTER TABLE product_variations ADD COLUMN low_stock_amount INTEGER;
--> statement-breakpoint
ALTER TABLE product_upsell_map ADD COLUMN sort_order INTEGER DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE product_crosssell_map ADD COLUMN sort_order INTEGER DEFAULT 0 NOT NULL;
