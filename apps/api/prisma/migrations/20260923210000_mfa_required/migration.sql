-- Per-person switch for the staff authenticator step (on by default).
ALTER TABLE "users" ADD COLUMN "mfaRequired" BOOLEAN NOT NULL DEFAULT true;
