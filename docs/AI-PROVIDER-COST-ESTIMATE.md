# M11 AI Provider Cost Estimate

| Mode | External API Dependency | Estimated Cost / 1,000 Requests | Recommended Default |
| :--- | :--- | :--- | :--- |
| `DETERMINISTIC` (Default) | None (in-process registry) | **\$0.00** | Enabled by default for all Phase 1 tenants |
| `GEMINI` (Optional, Flash-class) | Google Gemini API (tenant quota capped) | ~\$0.15 – \$0.40 | Optional opt-in via Platform Admin (`sv_control.ai_tenant_config`) |
| `OPENAI_COMPATIBLE` (Optional) | Configured provider (tenant quota capped) | ~\$0.30 – \$1.50 | Optional opt-in via Platform Admin |

All setup wizards, templates, CSV/XLSX imports, error recovery, tours, and help center continue functioning at **\$0.00 external AI cost** even if external providers are disabled or unreachable.
