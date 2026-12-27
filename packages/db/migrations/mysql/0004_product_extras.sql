CREATE TABLE product_brands (
  id BIGINT AUTO_INCREMENT NOT NULL PRIMARY KEY,
  name VARCHAR(200) NOT NULL,
  slug VARCHAR(200) NOT NULL,
  description TEXT NOT NULL DEFAULT (''),
  thumbnail_id BIGINT,
  CONSTRAINT product_brands_slug_uq UNIQUE (slug),
  CONSTRAINT product_brands_thumbnail_id_media_id_fk
    FOREIGN KEY (thumbnail_id) REFERENCES media(id) ON DELETE SET NULL
);
--> statement-breakpoint
ALTER TABLE products
  ADD COLUMN cost DECIMAL(19, 4),
  ADD COLUMN brand_id BIGINT,
  ADD COLUMN origin_country VARCHAR(2),
  ADD COLUMN customs_code VARCHAR(20),
  ADD COLUMN publish_at DATETIME(3),
  ADD INDEX products_brand_idx (brand_id),
  ADD INDEX products_publish_at_idx (publish_at),
  ADD CONSTRAINT products_brand_id_product_brands_id_fk
    FOREIGN KEY (brand_id) REFERENCES product_brands(id) ON DELETE SET NULL;
--> statement-breakpoint
ALTER TABLE product_variations
  ADD COLUMN cost DECIMAL(19, 4),
  ADD COLUMN global_unique_id VARCHAR(100),
  ADD COLUMN low_stock_amount INT;
--> statement-breakpoint
ALTER TABLE product_upsell_map ADD COLUMN sort_order INT DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE product_crosssell_map ADD COLUMN sort_order INT DEFAULT 0 NOT NULL;
