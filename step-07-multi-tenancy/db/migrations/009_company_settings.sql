-- 009: each company's own settings, so a difference between companies is a row and not a
-- branch in the code. A company with no row uses the defaults in src/settings.ts.
CREATE TABLE company_settings (
  org_id                  text PRIMARY KEY CHECK (org_id <> ''),
  currency                text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),        -- such as PKR
  fiscal_year_start_month integer NOT NULL CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold         numeric(14, 2) CHECK (sales_threshold > 0)            -- null: not set
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_connector;
REVOKE TRUNCATE ON company_settings FROM CURRENT_USER, stockroom_connector, PUBLIC;
