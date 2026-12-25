-- 008: where each company's data lives. The router in src/db.ts reads this from the shared
-- database on every request. A company with no row is on the shared tier.
-- Only a script run by us, as the owner, can change it. The server may only read it.
CREATE TABLE tenants (
  org_id           text PRIMARY KEY CHECK (org_id <> ''),
  tier             text NOT NULL CHECK (tier IN ('shared', 'enterprise')),
  -- The name of the Worker's Hyperdrive binding, never an address or a password.
  database_binding text CHECK (database_binding ~ '^[A-Z][A-Z_]*$'),
  CHECK ((tier = 'enterprise') = (database_binding IS NOT NULL))
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON tenants
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT ON tenants TO stockroom_connector;
REVOKE TRUNCATE ON tenants FROM CURRENT_USER, stockroom_connector, PUBLIC;
