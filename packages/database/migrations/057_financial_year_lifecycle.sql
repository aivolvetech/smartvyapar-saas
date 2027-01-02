-- M10.5.2: Financial year lifecycle safety. Additive; does not rewrite existing rows.
-- Existing overlaps are intentionally not auto-corrected. The trigger prevents new
-- overlaps while leaving an owner-approved remediation path for legacy duplicates.
CREATE OR REPLACE FUNCTION sv_data.prevent_financial_year_overlap()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = pg_catalog, sv_data
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM sv_data.financial_year fy
    WHERE fy.tenant_id = NEW.tenant_id
      AND fy.organization_id = NEW.organization_id
      AND fy.id <> NEW.id
      AND daterange(fy.starts_on, fy.ends_on, '[]') && daterange(NEW.starts_on, NEW.ends_on, '[]')
  ) THEN
    RAISE EXCEPTION 'FINANCIAL_YEAR_OVERLAP'
      USING ERRCODE = '23P01',
            DETAIL = 'Financial year dates overlap another year in this organization';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS financial_year_overlap_guard ON sv_data.financial_year;
CREATE TRIGGER financial_year_overlap_guard
  BEFORE INSERT OR UPDATE OF organization_id, starts_on, ends_on
  ON sv_data.financial_year
  FOR EACH ROW EXECUTE FUNCTION sv_data.prevent_financial_year_overlap();
