-- 010: search by meaning. pgvector gives Postgres a column type for embeddings, and <=>, the
-- cosine distance between two of them. An embedding is a list of numbers a model makes from a
-- text, so that texts with a similar meaning get similar numbers.
CREATE EXTENSION IF NOT EXISTS vector;  -- for each database, so every tenant database runs this file

CREATE TABLE policy_documents (
  org_id      text NOT NULL CHECK (org_id <> ''),
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),  -- such as credit-terms
  title       text NOT NULL CHECK (btrim(title) <> ''),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

-- One passage is one rule, so an answer can cite exactly the rule it used.
-- The company and the embedding are on the same row on purpose. With the embeddings in a table
-- of their own, a vector index could pick its nearest rows from every company first, and the
-- caller's company would get fewer passages than it asked for, with no error.
CREATE TABLE policy_passages (
  org_id          text         NOT NULL CHECK (org_id <> ''),
  document_id     text         NOT NULL,
  line            integer      NOT NULL CHECK (line > 0),  -- where the rule starts in the document
  content         text         NOT NULL CHECK (btrim(content) <> ''),
  embedding       vector(1024) NOT NULL,                   -- the length bge-m3 makes
  -- Numbers from two models can't be compared, so a search reads only its own model's rows.
  embedding_model text         NOT NULL CHECK (embedding_model <> ''),
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id)
);

-- What a product is for, in one sentence. A new product has none until someone writes it.
ALTER TABLE products
  ADD COLUMN description                 text CHECK (btrim(description) <> ''),
  ADD COLUMN description_embedding       vector(1024),
  ADD COLUMN description_embedding_model text,
  ADD CHECK (description_embedding IS NULL OR (description IS NOT NULL AND description_embedding_model IS NOT NULL));

-- The same policy as in 007, forced for the owner of the table too.
DO $$
DECLARE
  business_table text;
BEGIN
  FOREACH business_table IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages'] LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', business_table);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', business_table);
    EXECUTE format(
      'CREATE POLICY one_company ON %s
         USING (org_id = current_setting(''app.tenant_id'', true))
         WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', business_table);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON policy_documents, policy_passages TO stockroom_connector;
-- The only DELETE this role has: a new version of a document removes the old version's rules.
GRANT DELETE ON policy_passages TO stockroom_connector;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM CURRENT_USER, stockroom_connector, PUBLIC;

-- The sample products, in every company that has a copy of them. This runs as the owner, who
-- on Neon can skip row-level security, so no company is set here.
UPDATE products AS p SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',       'Long-grain white rice for biryani, pulao and everyday family meals.'),
  ('Black Tea 1kg',          'Strong loose tea leaves for making milky chai at breakfast or for guests.'),
  ('Cooking Oil 5L',         'Large can of vegetable oil for deep frying and daily cooking.'),
  ('Desi Ghee 1kg',          'Pure clarified butter that gives sweets, parathas and curries a rich taste.'),
  ('Dish Soap 1L',           'Liquid cleaner that cuts grease from plates, pots and pans.'),
  ('Garam Masala 200g',      'Warm blend of ground spices to finish curries and meat dishes.'),
  ('Green Tea 250g',         'Light tea leaves for a healthy hot drink without milk.'),
  ('Laundry Powder 2kg',     'Detergent for washing clothes by hand or in a machine.'),
  ('Mango Juice 1L',         'Sweet fruit drink to serve cold to children and guests in summer.'),
  ('Red Chilli Powder 500g', 'Ground hot chillies that make food spicy and red.'),
  ('Red Lentils 1kg',        'Dried masoor daal, a cheap source of protein that cooks quickly into soup.'),
  ('Turmeric 500g',          'Yellow ground spice that gives curries their colour.'),
  ('Wheat Flour 10kg',       'Fine atta for baking roti, naan and bread at home.'),
  ('Olive Oil 1L',           'Light oil for salad dressing and for people who watch their heart health.')
) AS d (name, description)
WHERE p.name = d.name;
