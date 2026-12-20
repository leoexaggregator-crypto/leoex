-- Authenticator-app second step for admin and staff logins.
ALTER TABLE "users" ADD COLUMN "mfaLastStep" BIGINT;
ALTER TABLE "sessions" ADD COLUMN "mfaVerified" BOOLEAN NOT NULL DEFAULT false;
