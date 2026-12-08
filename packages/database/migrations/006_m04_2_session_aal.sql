-- Smart Vyapar RDMS — M04.2 Session-Specific MFA Assurance (sv_auth.ba_session)
-- Tracks per-session aal ('aal1' | 'aal2') and mfaVerifiedAt in PostgreSQL.
-- Execute as sv_migrator.

BEGIN;

ALTER TABLE sv_auth.ba_session
  ADD COLUMN IF NOT EXISTS "aal" text NOT NULL DEFAULT 'aal1' CHECK ("aal" IN ('aal1', 'aal2')),
  ADD COLUMN IF NOT EXISTS "mfaVerifiedAt" timestamptz;

COMMIT;
