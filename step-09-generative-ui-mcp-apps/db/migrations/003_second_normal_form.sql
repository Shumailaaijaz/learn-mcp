-- 003: second normal form (2NF). Rule: every column depends on the WHOLE key.
-- The key of sales_1nf is (order_id, product_name) inside a company.
-- Broken by: order_date and the customer columns, which depend on order_id alone, and
-- category_name, which depends on product_name alone.
-- Fix: give each part of the key its own table. Only unit_price and quantity need both.
CREATE TABLE staging.orders_2nf (
  org_id         text    NOT NULL,
  order_id       integer NOT NULL,
  order_date     date    NOT NULL,
  customer_name  text    NOT NULL,
  customer_email text    NOT NULL,
  customer_city  text    NOT NULL,
  PRIMARY KEY (org_id, order_id)
);

CREATE TABLE staging.products_2nf (
  org_id        text          NOT NULL,
  product_name  text          NOT NULL,
  category_name text          NOT NULL,
  price         numeric(12,2) NOT NULL,  -- today's price: the one on the newest order
  PRIMARY KEY (org_id, product_name)
);

CREATE TABLE staging.order_items_2nf (
  org_id       text          NOT NULL,
  order_id     integer       NOT NULL,
  product_name text          NOT NULL,
  unit_price   numeric(12,2) NOT NULL,
  quantity     integer       NOT NULL,
  PRIMARY KEY (org_id, order_id, product_name),
  FOREIGN KEY (org_id, order_id) REFERENCES staging.orders_2nf (org_id, order_id),
  FOREIGN KEY (org_id, product_name) REFERENCES staging.products_2nf (org_id, product_name)
);

-- If two lines of one order disagreed about its date or customer, DISTINCT would leave
-- two rows, and the primary key would stop the migration instead of picking one quietly.
INSERT INTO staging.orders_2nf
SELECT DISTINCT org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf;

-- The spreadsheet files one tea under two categories. We keep the newest order's answer.
INSERT INTO staging.products_2nf
SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category_name, unit_price
FROM staging.sales_1nf
ORDER BY org_id, product_name, order_date DESC, order_id DESC;

INSERT INTO staging.order_items_2nf
SELECT org_id, order_id, product_name, unit_price, quantity
FROM staging.sales_1nf;
