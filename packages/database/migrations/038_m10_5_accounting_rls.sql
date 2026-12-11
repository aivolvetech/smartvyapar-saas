BEGIN;

DO $$
DECLARE
  tbl text;
  tables text[] := ARRAY[
    'accounting_book','account_group','account','accounting_period','journal_entry',
    'journal_entry_line','accounting_voucher','accounting_open_item','accounting_allocation',
    'bank_account','bank_statement_import','bank_statement_transaction','bank_reconciliation',
    'accounting_event_processing','accounting_mapping','opening_balance','accounting_period_close',
    'accounting_audit_history'
  ];
BEGIN
  FOREACH tbl IN ARRAY tables LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON sv_data.%I', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON sv_data.%I FOR ALL TO sv_tenant_api
       USING (tenant_id = sv_control.request_tenant() AND EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id AND m.user_id = sv_control.request_user() AND m.active
       ))
       WITH CHECK (tenant_id = sv_control.request_tenant() AND EXISTS (
         SELECT 1 FROM sv_control.membership m
         WHERE m.tenant_id = %I.tenant_id AND m.user_id = sv_control.request_user() AND m.active
       ))', tbl, tbl, tbl
    );
    EXECUTE format('CREATE POLICY definer_all ON sv_data.%I FOR ALL TO CURRENT_USER USING (true) WITH CHECK (true)', tbl);
  END LOOP;
END $$;

COMMIT;
