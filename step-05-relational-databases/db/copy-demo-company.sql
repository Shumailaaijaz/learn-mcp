-- Copies the demo company's sales into the company $1. Safe to run twice: rows that are
-- already there are skipped. Parents go first, because foreign keys need them.
INSERT INTO staging.flat_sales
SELECT $1::text, row_no, order_id, order_date, customer_name, customer_email, customer_city, product_name, category_name, unit_price, quantity
FROM staging.flat_sales WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT $1::text, customer_id, name, email, city FROM customers WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;

INSERT INTO categories (org_id, category_id, name)
SELECT $1::text, category_id, name FROM categories WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;

INSERT INTO products (org_id, product_id, category_id, name, price)
SELECT $1::text, product_id, category_id, name, price FROM products WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;

INSERT INTO orders (org_id, order_id, customer_id, order_date)
SELECT $1::text, order_id, customer_id, order_date FROM orders WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT $1::text, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = 'demo-company' ON CONFLICT DO NOTHING;
