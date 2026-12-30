-- Copies the demo company's sales into the company given as the parameter. Run it inside ONE transaction. Safe to
-- run twice: rows that are already there are skipped.
--
-- Row-level security shows one company at a time, also to a script. So it reads as the demo
-- company into temporary tables, then switches company and writes.
SELECT set_config('app.tenant_id', 'demo-company', true);
CREATE TEMP TABLE demo_flat_sales ON COMMIT DROP AS SELECT * FROM staging.flat_sales WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_customers ON COMMIT DROP AS SELECT * FROM customers WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_customer_past_cities ON COMMIT DROP AS SELECT * FROM customer_past_cities WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_categories ON COMMIT DROP AS SELECT * FROM categories WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_products ON COMMIT DROP AS SELECT * FROM products WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_orders ON COMMIT DROP AS SELECT * FROM orders WHERE org_id = 'demo-company';
CREATE TEMP TABLE demo_order_items ON COMMIT DROP AS SELECT * FROM order_items WHERE org_id = 'demo-company';

SELECT set_config('app.tenant_id', $1, true);
-- Parents go first, because foreign keys need them.
INSERT INTO staging.flat_sales (org_id, row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, unit_price, quantity)
SELECT $1::text, row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, unit_price, quantity FROM demo_flat_sales ON CONFLICT DO NOTHING;
INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT $1::text, customer_id, name, email, city FROM demo_customers ON CONFLICT DO NOTHING;
INSERT INTO customer_past_cities (org_id, customer_id, moved_on, city)
SELECT $1::text, customer_id, moved_on, city FROM demo_customer_past_cities ON CONFLICT DO NOTHING;
INSERT INTO categories (org_id, category_id, name)
SELECT $1::text, category_id, name FROM demo_categories ON CONFLICT DO NOTHING;
-- The embeddings are not copied: npm run embed makes them, for each company.
INSERT INTO products (org_id, product_id, category_id, name, price, description)
SELECT $1::text, product_id, category_id, name, price, description FROM demo_products ON CONFLICT DO NOTHING;
INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT $1::text, order_id, customer_id, order_date FROM demo_orders ON CONFLICT DO NOTHING;
INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT $1::text, order_id, product_id, quantity, unit_price FROM demo_order_items ON CONFLICT DO NOTHING;
