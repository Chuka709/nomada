-- Тайлангийн загвар (M03, ADR-0020, 3-р PR; OpenAPI ReportTemplate). Байгууллагын бүх хүн ашиглана; өөрчлөхийг
-- зохиогч эсвэл хэрэглэгч удирддаг хүн.

-- migrate:up
CREATE TABLE report_templates (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id  uuid NOT NULL REFERENCES tenants (id),
  name       text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  -- Ажиллуулах өдрөөс тооцох хугацаа.
  period     text NOT NULL CHECK (period IN ('yesterday', 'today', 'week', 'month', 'last_month')),
  tables     text[] NOT NULL CHECK (cardinality(tables) BETWEEN 1 AND 20),
  scope      jsonb NOT NULL CHECK (jsonb_typeof(scope) = 'object'),
  options    jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(options) = 'object'),
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- Зохиогч нь устсан ч бусад нь ашигласаар байна.
  FOREIGN KEY (tenant_id, created_by) REFERENCES users (tenant_id, id) ON DELETE SET NULL (created_by)
);
CREATE UNIQUE INDEX report_templates_name_key ON report_templates (tenant_id, lower(name));
CREATE INDEX report_templates_author_idx ON report_templates (tenant_id, created_by);
CREATE TRIGGER report_templates_touch BEFORE UPDATE ON report_templates
  FOR EACH ROW EXECUTE FUNCTION app.touch_updated_at();

ALTER TABLE report_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_templates FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_templates TO gps_app
  USING (tenant_id = (SELECT app.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT app.current_tenant_id()));
GRANT SELECT, DELETE, INSERT (tenant_id, name, period, tables, scope, options, created_by),
  UPDATE (name, period, tables, scope, options) ON report_templates TO gps_app;

-- migrate:down
DROP TABLE report_templates;
