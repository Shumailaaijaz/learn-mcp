-- 002: first normal form (1NF). Rule: one value per cell, and a key for every row.
-- Broken by: product_name, category_name, unit_price and quantity, which sometimes
-- hold a list such as "Mango Juice 1L, Turmeric 500g".
-- Fix: one row per product on an order, with real types instead of text.
CREATE TABLE staging.sales_1nf (
  org_id         text          NOT NULL,
  order_id       integer       NOT NULL,
  product_name   text          NOT NULL,
  order_date     date          NOT NULL,
  customer_name  text          NOT NULL,
  customer_email text          NOT NULL,
  customer_city  text          NOT NULL,
  category_name  text          NOT NULL,
  unit_price     numeric(12,2) NOT NULL,
  quantity       integer       NOT NULL,
  PRIMARY KEY (org_id, order_id, product_name)
);

-- ROWS FROM walks the four lists side by side, so the first price stays with the first
-- product. If a cell has too few values the gap becomes NULL, and NOT NULL stops us.
INSERT INTO staging.sales_1nf
SELECT f.org_id, f.order_id, cell.product_name, f.order_date,
       f.customer_name, f.customer_email, f.customer_city,
       cell.category_name, cell.unit_price::numeric, cell.quantity::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL ROWS FROM (
  regexp_split_to_table(f.product_name, ',\s*'),
  regexp_split_to_table(f.category_name, ',\s*'),
  regexp_split_to_table(f.unit_price, ',\s*'),
  regexp_split_to_table(f.quantity, ',\s*')
) AS cell(product_name, category_name, unit_price, quantity);
