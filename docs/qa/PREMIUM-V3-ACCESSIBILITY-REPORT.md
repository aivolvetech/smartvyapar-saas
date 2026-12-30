# Premium V3 accessibility report

Audit baseline: PR #28, `feature/ui-premium-enterprise-v3`, `e8f9be6a47f883cdb5aa1d9bafc56f58d9c3d212`. QA-only branch: `qa/premium-v3-enterprise-ux-audit`. Evidence window: 2026-12-29T18:14:50.721Z to 2026-12-29T18:16:46.762Z. Runtime source, manifests/lockfile, auth, backend, database, financial logic and deployment configuration remain unchanged. No integration branch was checked out, merged or edited.

Scope: applicable WCAG 2.2 AA objectives. This is a bounded audit, not certification. Tools: custom DOM label/contrast/bounds checks, actual keyboard interaction, Chrome Accessibility Tree, reduced-motion emulation and selected manual screenshots. Axe/Lighthouse were absent from the locked dependencies; none were installed. NVDA, JAWS, VoiceOver, touch assistive technology and speech-input users were not tested.

| Criterion / concern | Actual evidence | Result / limit |
| --- | --- | --- |
| 1.3.1 / 4.1.2 labels and semantics | Source labels and DOM probes; [AX sample](evidence/premium-v3-ux-audit/accessibility-tree-sample.json) | Most sampled controls expose labels; Universal Search input relies on placeholder instead of a persistent label. Custom probe is not a full accessible-name algorithm. |
| 1.4.3 text contrast | CSS foreground/background computation with alpha blending | Default key V3 text surfaces were readable in selected captures. Decorative breadcrumb slash (2.01:1) is not counted as meaningful-text failure. Platform small-text 4.48:1 candidate needs final confirmation (UX-012). Gradients, inherited opacity and custom tenant branding require manual review. |
| 1.4.10 / 2.4.11 reflow and obscured focus | All seven required viewport sizes; element bounds | No body-overflow captures in the final sample, but mobile menus are off-left (UX-003). Passing body width alone is insufficient. |
| 2.1.1 keyboard / 2.4.3 focus order | Actual menu, modal and entry interactions | Header gear/context Escape restores focus; mobile drawer makes main inert and initially contains focus. Universal Search lets Tab escape and does not handle Escape from Close or restore trigger focus (UX-004). |
| 2.4.7 visible focus | Existing V3 outline rules and captured keyboard states | Present on sampled controls; off-left popup placement and escaping modal focus can still hide the focused control. Not every control/state has been verified. |
| 2.5.8 target size | 13px checkbox / 21px summary candidates | Review effective label hit areas and spacing exceptions before deciding compliance. UX-013 is optional touch review, not a blanket failure. |
| 3.3.1 / 3.3.2 errors and instructions | Source labels, rendered controlled 403/503/error states | Context failure is silently replaced by empty state (UX-011). Native validation and actual server validation/error announcements require authenticated UAT; global message behavior is not certified by the component fixture. |
| 4.1.3 status messages | Source alert/status/live regions and fixture observations | Existing regions present; no manual screen-reader announcement test. Do not infer correct announcements from DOM roles alone. |
| Reduced motion | Browser context reducedMotion=reduce and CSS source | CSS reductions present. Programmatic smooth scrolling and every tour transition remain unverified; this is not a blanket motion-conformance pass. |

The P1 Universal Search and mobile-popover findings block approval of the affected keyboard/mobile experience. New Product's eight Tabs to first field (UX-006) is a practical focus-order improvement, not automatically a WCAG failure. No changes were implemented.

## Measured popup placement

| Width | Context panel x / width | Setup panel x / width | Outcome |
| ---: | --- | --- | --- |
| 390px | -80px / 320px | -25px / 300px | FAIL — clipped left |
| 360px | -110px / 320px | -55px / 300px | FAIL — clipped left |

Universal Search actual probe: `{"escapeFromCloseRetainsModal":true,"focusEscaped":true,"focusReturned":false}`. Mobile drawer probe: `{"mainInert":true,"focusInDrawer":true}`. Complete reproduction and recommendations are in [UX-003/004/012/013](PREMIUM-V3-UX-IMPROVEMENT-BACKLOG.md).

## Required post-integration verification

Use actual roles/MFA and authorized synthetic records; test keyboard-only create/edit/post/recovery, 200%/400% zoom, text spacing, focused controls under sticky headers, all menus/dialogs, invalid fields and live error announcements. Repeat on 360/390 touch devices and with NVDA or VoiceOver, including tenant-supplied branding and Classic/dark preferences. Test after approved corrections, then obtain owner/accessibility sign-off; automated scans alone are insufficient.

[browser measurements](evidence/premium-v3-ux-audit/browser-results.json)
