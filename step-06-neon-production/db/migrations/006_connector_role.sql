-- 006: the role the Worker connects as. It can read and write business rows, and nothing else.
-- Made here and not in the Neon Console: a role made there joins neon_superuser and gets
-- BYPASSRLS, which skips every policy in 007.
-- It can't sign in yet. A script gives it a password on each branch, so none is in git.
DO $$
BEGIN
  -- Roles belong to the whole Neon branch, not to one database, so it may exist already.
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    CREATE ROLE stockroom_connector NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  IF (SELECT rolbypassrls OR rolsuper FROM pg_roles WHERE rolname = 'stockroom_connector') THEN
    RAISE EXCEPTION 'stockroom_connector can skip row-level security. Make it with this migration, not in the console.';
  END IF;
END $$;

GRANT USAGE ON SCHEMA public, staging TO stockroom_connector;
-- No DELETE, because no tool deletes. No right on schema_migrations, and none to create tables.
GRANT SELECT, INSERT, UPDATE ON customers, customer_past_cities, categories, products, orders, order_items TO stockroom_connector;
-- compare_designs reads the old spreadsheet. Nothing may change it.
GRANT SELECT ON staging.flat_sales TO stockroom_connector;

-- Row-level security doesn't apply to TRUNCATE, so nobody keeps that right, not even the owner.
REVOKE TRUNCATE ON ALL TABLES IN SCHEMA public, staging FROM CURRENT_USER, stockroom_connector, PUBLIC;
