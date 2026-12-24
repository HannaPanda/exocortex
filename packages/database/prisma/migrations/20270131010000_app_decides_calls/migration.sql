-- Issue #438, ADR-140 addendum. The SHA-256 of the refused call a signed
-- decision in the app is about, read again when the signature comes back.
ALTER TABLE "app_decision_challenge" ADD COLUMN "callHash" TEXT;
