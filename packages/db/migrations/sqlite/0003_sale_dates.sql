CREATE INDEX products_sale_dates_idx ON products (id)
  WHERE date_on_sale_from IS NOT NULL OR date_on_sale_to IS NOT NULL;
--> statement-breakpoint
CREATE INDEX product_variations_sale_dates_idx ON product_variations (id)
  WHERE date_on_sale_from IS NOT NULL OR date_on_sale_to IS NOT NULL;
