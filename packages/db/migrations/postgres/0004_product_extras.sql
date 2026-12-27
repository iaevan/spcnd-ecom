CREATE TABLE product_brands (
  id BIGSERIAL PRIMARY KEY NOT NULL,
  name TEXT NOT NULL,
  slug TEXT NOT NULL,
  description TEXT DEFAULT '' NOT NULL,
  thumbnail_id BIGINT REFERENCES media(id) ON DELETE SET NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX product_brands_slug_uq ON product_brands (slug);
--> statement-breakpoint
ALTER TABLE products
  ADD COLUMN cost NUMERIC(19, 4),
  ADD COLUMN brand_id BIGINT REFERENCES product_brands(id) ON DELETE SET NULL,
  ADD COLUMN origin_country TEXT,
  ADD COLUMN customs_code TEXT,
  ADD COLUMN publish_at TIMESTAMP WITH TIME ZONE;
--> statement-breakpoint
CREATE INDEX products_brand_idx ON products (brand_id);
--> statement-breakpoint
CREATE INDEX products_publish_at_idx ON products (publish_at);
--> statement-breakpoint
ALTER TABLE product_variations
  ADD COLUMN cost NUMERIC(19, 4),
  ADD COLUMN global_unique_id TEXT,
  ADD COLUMN low_stock_amount INTEGER;
--> statement-breakpoint
ALTER TABLE product_upsell_map ADD COLUMN sort_order INTEGER DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE product_crosssell_map ADD COLUMN sort_order INTEGER DEFAULT 0 NOT NULL;
