-- Mandatory Product Publish Approval Workflow + AI 4-Eyes Review
CREATE TABLE IF NOT EXISTS product_publish_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_number integer GENERATED ALWAYS AS IDENTITY UNIQUE,
  status text NOT NULL DEFAULT 'pending_approval'
    CHECK (status IN ('pending_approval', 'approved', 'revision_requested', 'denied')),
  submitted_by_email text,
  submitted_by_name text,
  source text NOT NULL DEFAULT 'smartphone_editor'
    CHECK (source IN ('smartphone_editor', 'admin_product', 'admin_batch', 'telegram_bot')),
  draft_id uuid,
  ai_verdict text NOT NULL DEFAULT 'ok'
    CHECK (ai_verdict IN ('ok', 'warnings', 'critical')),
  ai_summary jsonb NOT NULL DEFAULT '{}'::jsonb,
  decision_note text,
  decided_by_telegram_id text,
  decided_by_name text,
  decided_at timestamptz,
  telegram_message_refs jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS product_publish_request_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES product_publish_requests(id) ON DELETE CASCADE,
  product_id uuid NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  title text NOT NULL,
  color text,
  storage text,
  qty integer NOT NULL DEFAULT 0,
  price_cents integer NOT NULL DEFAULT 0,
  condition text NOT NULL DEFAULT 'new',
  ai_issues jsonb NOT NULL DEFAULT '[]'::jsonb,
  ai_auto_filled jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_publish_requests_status_created
  ON product_publish_requests (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_publish_requests_updated
  ON product_publish_requests (updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_publish_request_items_request
  ON product_publish_request_items (request_id);
CREATE INDEX IF NOT EXISTS idx_publish_request_items_product
  ON product_publish_request_items (product_id);

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'apfel_park_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE product_publish_requests, product_publish_request_items TO apfel_park_app;
    GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO apfel_park_app;
  END IF;
END $$;
