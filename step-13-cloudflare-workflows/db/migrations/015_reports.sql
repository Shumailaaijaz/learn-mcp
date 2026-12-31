-- 015: yearly sales reports. It only adds a table, so nothing that was here changes.
-- A Workflow makes the report, but Cloudflare forgets a finished run after 3 days on the free
-- plan. So what people ask about later, the status and the report itself, is kept here.
CREATE TABLE reports (
  org_id       text        NOT NULL CHECK (org_id <> ''),
  report_id    uuid        NOT NULL,  -- also the ID of the Workflow run
  user_id      text        NOT NULL CHECK (user_id <> ''),  -- who started it
  year         integer     NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  -- building: the steps are running. waiting: it is ready, and an admin has to approve it
  -- published: everyone in the company may read it. The other three ended without that
  status       text        NOT NULL DEFAULT 'building' CHECK (status IN ('building', 'waiting', 'published', 'refused', 'expired', 'failed')),
  step         text        NOT NULL,  -- what the run is doing now, in words
  reason       text        CHECK ((status IN ('refused', 'expired', 'failed')) = (reason IS NOT NULL)),
  report       jsonb,
  approved_by  text        CHECK ((status = 'published') = (approved_by IS NOT NULL)),
  started_at   timestamptz NOT NULL DEFAULT now(),
  published_at timestamptz,
  PRIMARY KEY (org_id, report_id),
  CHECK (report IS NOT NULL OR status NOT IN ('waiting', 'published'))
);

-- Two people who ask for the same year at the same moment get one run, not two.
CREATE UNIQUE INDEX one_open_report_per_year ON reports (org_id, year) WHERE status IN ('building', 'waiting');

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY one_company ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server can move a report forward. It can't give it to another company, person or year.
GRANT SELECT, INSERT, UPDATE (status, step, reason, report, approved_by, published_at) ON reports TO stockroom_connector;
REVOKE TRUNCATE ON reports FROM CURRENT_USER, stockroom_connector, PUBLIC;
