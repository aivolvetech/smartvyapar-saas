# PR #25 documentation reconciliation

PR #25 (`qa/full-e2e-validation-user-manual`, verified `22e5c9a7061322db246ebb0c015a42c6ecefc7f8`) remains a separate draft. Its manual and binary deliverables are not imported wholesale into this frontend branch.

When integrating it with M11:

1. Replace CSV-only claims in `docs/user-manual/04-DATA-IMPORT-GUIDE.md` with the [Smart Import guide](../user-manual/SMART-IMPORT-GUIDE.md). Keep the separate legacy CSV workflow described as legacy compatibility, not the primary import journey.
2. Link `03-INITIAL-COMPANY-SETUP.md` and `01-QUICK-START.md` to the [saved setup guide](../user-manual/SMART-SETUP-GUIDE.md). Explain authoritative progress and optional skipping.
3. Keep `10-client-workspace-modern.png` and `11-client-workspace-classic.png` as supported preference examples. Neither mode is removed or silently migrated by M11.
4. Update `14-PLATFORM-ADMIN-GUIDE.md` to distinguish stored AI configuration from provider/quota/retention enforcement. Do not call counters verified usage.
5. Update practice/manual chapters to explain conceptual synthetic exercises, not live transactions. Never claim manual payment references prove bank settlement.
6. Regenerate PDF/DOCX/quick-start and screenshot deliverables after authenticated M11 acceptance. Current component screenshots are evidence, not a replacement for signed-in manuals.
7. Reconcile both PRs' `package.json` scripts and append both engineering-memory entries. No unrelated desktop history or generated financial balances should be introduced.

M11 acceptance claims in the original reports are superseded by [the premium frontend report](M11-PREMIUM-FRONTEND-ACCEPTANCE.md) and its explicit blocked tests.
