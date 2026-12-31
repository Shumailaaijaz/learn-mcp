-- 014: bulk imports. It only adds tables and an empty column, so nothing that was here changes.
-- One row for each import. The rows of the file wait on the queue, not in this table.
CREATE TABLE imports (
  org_id     text        NOT NULL CHECK (org_id <> ''),
  import_id  uuid        NOT NULL,
  user_id    text        NOT NULL CHECK (user_id <> ''),  -- who started it. Only they can ask about it
  total_rows integer     NOT NULL CHECK (total_rows > 0),
  -- running: rows are being saved, or all are done (count import_rows to know)
  -- refused: the person may no longer import. failed: the rows never reached the queue
  status     text        NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'refused', 'failed')),
  reason     text        CHECK ((status = 'running') = (reason IS NULL)),
  started_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id)
);

-- What became of each row of the file: an order, or a reason why not. A queue may deliver a
-- message twice. The key lets a row in only once, and it is saved together with its order,
-- so the second delivery finds the row here and does nothing.
CREATE TABLE import_rows (
  org_id     text    NOT NULL CHECK (org_id <> ''),
  import_id  uuid    NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 1),  -- as in the spreadsheet: row 1 is the header
  order_id   integer,
  reason     text,
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  CHECK (order_id IS NULL OR reason IS NULL)
);

-- The customer's own number for an order, such as an invoice number. Sending a whole file
-- again makes a new import, so the key above can't see that its rows were saved before. This one can.
-- It is empty for orders made in the chat, and Postgres lets any number of rows be empty.
ALTER TABLE orders ADD COLUMN order_ref text CHECK (order_ref <> '');
ALTER TABLE orders ADD CONSTRAINT one_order_per_ref UNIQUE (org_id, order_ref);

DO $$
DECLARE
  import_table text;
BEGIN
  FOREACH import_table IN ARRAY ARRAY['imports', 'import_rows'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', import_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', import_table);
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', import_table);
  END LOOP;
END $$;

-- The server can close an import and fill in a row's result. It can't move either to another company or person.
GRANT SELECT, INSERT, UPDATE (status, reason) ON imports TO stockroom_connector;
GRANT SELECT, INSERT, UPDATE (order_id, reason) ON import_rows TO stockroom_connector;
REVOKE TRUNCATE ON imports, import_rows FROM CURRENT_USER, stockroom_connector, PUBLIC;
