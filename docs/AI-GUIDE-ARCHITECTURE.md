# Vyapar AI Assistant & Hybrid Guidance Architecture (M11)

## 1. Hybrid Deterministic-First Design
Vyapar AI Assistant never makes core onboarding, templates, validation, or navigation dependent on an external LLM API:
1. **Deterministic Guidance Registry (`guidance-registry.ts`):** Versioned 17-step onboarding sequence, 21 interactive guided tours, 12 searchable Help Center topics, and multilingual (`en`, `hi`, `hinglish`) intent answers bound to verified `RdmsWorkspace` / `SetupWorkspace` routes.
2. **Optional Provider-Neutral Adapter:** Configurable per tenant by Platform Operators (`sv_control.ai_tenant_config`: `DETERMINISTIC`, `OPENAI_COMPATIBLE`, `GEMINI`, `DISABLED`) with monthly quota, daily rate limit, and retention controls.
3. **Zero-Hallucination Guard:** Navigation links and action recommendations are filtered by verified tenant permissions, role, and business type.
