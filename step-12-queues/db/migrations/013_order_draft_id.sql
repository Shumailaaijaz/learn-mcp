-- 013: which draft an order came from. submit_draft may run twice for one draft, because the
-- answer to the first call can get lost on the way. The unique key makes a second order from
-- the same draft impossible, also when both calls arrive at the same moment.
-- It is empty for orders that never were a draft, and Postgres lets any number of rows be empty.
ALTER TABLE orders ADD COLUMN draft_id uuid;
ALTER TABLE orders ADD CONSTRAINT one_order_per_draft UNIQUE (org_id, draft_id);
