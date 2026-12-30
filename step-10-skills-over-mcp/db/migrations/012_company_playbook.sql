-- 012: what the company-playbook skill says about each company. It only adds a table, so
-- nothing that was here before changes. A company with no row has no playbook yet.
-- The texts are plain data an admin wrote. src/playbook.ts checks each one and quotes it.
CREATE TABLE company_playbook (
  org_id         text PRIMARY KEY CHECK (org_id <> ''),
  monthly_target numeric(14, 2) CHECK (monthly_target > 0),  -- in the company's currency. null: not set
  product_terms  text[] NOT NULL DEFAULT '{}' CHECK (cardinality(product_terms) <= 10),
  sign_off_steps text[] NOT NULL DEFAULT '{}' CHECK (cardinality(sign_off_steps) <= 10)
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_playbook
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_connector;
REVOKE TRUNCATE ON company_playbook FROM CURRENT_USER, stockroom_connector, PUBLIC;
