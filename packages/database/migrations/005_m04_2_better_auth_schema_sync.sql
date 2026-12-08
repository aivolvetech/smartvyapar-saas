-- Smart Vyapar RDMS — M04.2 Better Auth 1.7.30 Schema Alignment (sv_auth.ba_*)
-- Aligns ba_* column names to Better Auth's Kysely/PostgreSQL adapter expectations.
-- Execute as sv_migrator.

BEGIN;

ALTER TABLE sv_auth.ba_user
  RENAME COLUMN email_verified TO "emailVerified";
ALTER TABLE sv_auth.ba_user
  RENAME COLUMN two_factor_enabled TO "twoFactorEnabled";
ALTER TABLE sv_auth.ba_user
  RENAME COLUMN ban_reason TO "banReason";
ALTER TABLE sv_auth.ba_user
  RENAME COLUMN ban_expires TO "banExpires";
ALTER TABLE sv_auth.ba_user
  RENAME COLUMN created_at TO "createdAt";
ALTER TABLE sv_auth.ba_user
  RENAME COLUMN updated_at TO "updatedAt";

ALTER TABLE sv_auth.ba_session
  RENAME COLUMN user_id TO "userId";
ALTER TABLE sv_auth.ba_session
  RENAME COLUMN expires_at TO "expiresAt";
ALTER TABLE sv_auth.ba_session
  RENAME COLUMN ip_address TO "ipAddress";
ALTER TABLE sv_auth.ba_session
  RENAME COLUMN user_agent TO "userAgent";
ALTER TABLE sv_auth.ba_session
  RENAME COLUMN created_at TO "createdAt";
ALTER TABLE sv_auth.ba_session
  RENAME COLUMN updated_at TO "updatedAt";

ALTER TABLE sv_auth.ba_account
  RENAME COLUMN user_id TO "userId";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN account_id TO "accountId";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN provider_id TO "providerId";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN access_token TO "accessToken";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN refresh_token TO "refreshToken";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN access_token_expires_at TO "accessTokenExpiresAt";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN refresh_token_expires_at TO "refreshTokenExpiresAt";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN id_token TO "idToken";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN created_at TO "createdAt";
ALTER TABLE sv_auth.ba_account
  RENAME COLUMN updated_at TO "updatedAt";

ALTER TABLE sv_auth.ba_verification
  RENAME COLUMN expires_at TO "expiresAt";
ALTER TABLE sv_auth.ba_verification
  RENAME COLUMN created_at TO "createdAt";
ALTER TABLE sv_auth.ba_verification
  RENAME COLUMN updated_at TO "updatedAt";

ALTER TABLE sv_auth.ba_two_factor
  RENAME COLUMN user_id TO "userId";
ALTER TABLE sv_auth.ba_two_factor
  RENAME COLUMN backup_codes TO "backupCodes";
ALTER TABLE sv_auth.ba_two_factor
  ADD COLUMN IF NOT EXISTS "verified" boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "failedVerificationCount" integer NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lockedUntil" timestamptz;

COMMIT;
