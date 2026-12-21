# Authenticated Client Portal evidence

Disposable PostgreSQL 18, real Better Auth + TOTP, synthetic QA data. [Results](results.json): 21 workflows passed, zero unexpected console errors.

- [Desktop reports, 1366px](report-directory-1366.png)
- [Desktop reports, 1920px](report-directory-1920.png)
- [Mobile reports](report-directory-390.png)
- [Modern dark, collapsed desktop](reports-modern-dark-collapsed-1366.png)
- [Modern dark mobile](reports-modern-dark-390.png)
- [CSV retry verification](csv-safe-retry-desktop.png)
- [Opening stock](opening-stock-mobile.png)
- [API-backed customization](customization-controls-1366.png)

Refreshed after merged PR #18 / foundation `92e2b7d`: actual 21/21 Web workflows passed on isolated QA UI ports 5193/5194. No mocked sessions or weakened email assertions. See the closure report for exact build/unit/CI results and the separate native mobile blocker.
