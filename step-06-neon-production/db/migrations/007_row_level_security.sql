-- 007: Postgres itself keeps the companies apart, even if a tool's query forgets to.
--   USING       which rows a query can see, change or delete
--   WITH CHECK  which rows it may write
--   FORCE       the policy also counts for the owner of the table
-- The company is set for one transaction, by forTenant in src/db.ts. With no company set,
-- current_setting(..., true) is null or empty, no row matches, and the query sees nothing.
--
-- The policy is for all roles, not only the connector. Every table with an org_id is in
-- the list, and a test fails if a new one is left out.
DO $$
DECLARE
  business_table text;
BEGIN
  FOREACH business_table IN ARRAY ARRAY[
    'public.customers', 'public.customer_past_cities', 'public.categories', 'public.products', 'public.orders', 'public.order_items',
    'staging.flat_sales', 'staging.sales_1nf', 'staging.orders_2nf', 'staging.products_2nf', 'staging.order_items_2nf'
  ] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table);
  END LOOP;
END $$;
