CREATE INDEX products_sale_dates_idx ON products (date_on_sale_from, date_on_sale_to);
--> statement-breakpoint
CREATE INDEX product_variations_sale_dates_idx
  ON product_variations (date_on_sale_from, date_on_sale_to);
