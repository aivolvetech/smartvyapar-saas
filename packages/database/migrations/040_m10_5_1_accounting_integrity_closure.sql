BEGIN;

CREATE UNIQUE INDEX journal_one_reversal_per_original
  ON sv_data.journal_entry(tenant_id,reversal_of_id)
  WHERE reversal_of_id IS NOT NULL;

CREATE OR REPLACE FUNCTION sv_data.prevent_posted_journal_line_mutation() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE old_status text; new_status text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    SELECT status INTO old_status FROM sv_data.journal_entry
     WHERE tenant_id=OLD.tenant_id AND id=OLD.journal_id FOR UPDATE;
    IF old_status IN ('POSTED','REVERSED') THEN
      RAISE EXCEPTION 'Posted accounting lines are immutable' USING ERRCODE='42501';
    END IF;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT status INTO new_status FROM sv_data.journal_entry
     WHERE tenant_id=NEW.tenant_id AND id=NEW.journal_id FOR UPDATE;
    IF new_status IS NULL OR new_status IN ('POSTED','REVERSED') THEN
      RAISE EXCEPTION 'Cannot add or move lines into a posted accounting journal' USING ERRCODE='42501';
    END IF;
  END IF;
  RETURN COALESCE(NEW,OLD);
END $$;

DROP TRIGGER journal_line_immutable ON sv_data.journal_entry_line;
CREATE TRIGGER journal_line_immutable BEFORE INSERT OR UPDATE OR DELETE
  ON sv_data.journal_entry_line FOR EACH ROW
  EXECUTE FUNCTION sv_data.prevent_posted_journal_line_mutation();

ALTER TABLE sv_data.journal_entry
  ADD CONSTRAINT journal_reversal_link_check
  CHECK ((source_type='REVERSAL') = (reversal_of_id IS NOT NULL)) NOT VALID;

COMMIT;
