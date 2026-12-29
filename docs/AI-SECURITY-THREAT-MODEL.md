# M11 AI Security & Privacy Threat Model

| Threat | Mitigation Implemented | Verification |
| :--- | :--- | :--- |
| Prompt Injection via Chat or Spreadsheet | `detectPromptInjection` blocks instruction overrides (`403`), logs to `sv_data.ai_interaction_audit` | `m11-onboarding-ai-unit.test.mjs`, `m11-intelligent-onboarding-live.test.mjs` |
| Sensitive PII / GSTIN / Credential Leakage | `redactSensitivePromptText` masks GSTIN, PAN, phone/card digits, and `secret`/`api_key` tokens before processing | `m11-onboarding-ai-unit.test.mjs` |
| Cross-Tenant Data Access | All M11 tables enforce `ENABLE` + `FORCE ROW LEVEL SECURITY` (`sv_control.current_tenant_id()`) and `verifyTenantContext` | `052_m11_intelligent_onboarding_ai_guide.sql` |
| Unauthorized Master Creation | `resolve-dependencies` requires `products.create` on `product_catalog` | `m11-intelligent-onboarding-live.test.mjs` (`403` for outsider) |
| Direct AI Mutation of Ledgers/Stock | Vyapar AI has zero SQL/shell/posting tools; all mutations use explicit user confirmation & domain services | `SmartImportAiController` |
| XLSX ZIP Bomb / Formula Injection | `MAX_XLSX_BYTES=4MB`, `MAX_UNCOMPRESSED_XLSX_BYTES=16MB`, `MAX_XLSX_ENTRIES=64`, leading `=,+,-,@` prefixed with `'` | `m11-onboarding-ai-unit.test.mjs` |
