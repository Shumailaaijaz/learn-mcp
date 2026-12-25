-- 005: where a customer used to be. customers.city is the city now. When a customer moves,
-- the city they left is kept here, so revenue by city stays right for old orders.
-- Only customers who moved have a row, so the current city is still stored just once.
CREATE TABLE customer_past_cities (
  org_id      text    NOT NULL CHECK (org_id <> ''),
  customer_id integer NOT NULL,
  moved_on    date    NOT NULL,  -- the first day they were no longer in this city
  city        text    NOT NULL CHECK (btrim(city) <> ''),
  PRIMARY KEY (org_id, customer_id, moved_on),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id)
);

-- The spreadsheet never wrote down a moving date. The best evidence is the first order that
-- shows today's city. Later rows that still show the old one are rows nobody updated.
WITH seen AS (
  SELECT org_id, customer_email, customer_city, min(order_date) AS first_order
  FROM staging.flat_sales GROUP BY org_id, customer_email, customer_city
)
INSERT INTO customer_past_cities (org_id, customer_id, moved_on, city)
SELECT c.org_id, c.customer_id, now_in.first_order, before.customer_city
FROM customers AS c
JOIN seen AS now_in ON now_in.org_id = c.org_id AND now_in.customer_email = c.email AND now_in.customer_city = c.city
JOIN seen AS before ON before.org_id = c.org_id AND before.customer_email = c.email AND before.customer_city <> c.city
WHERE before.first_order < now_in.first_order;
