-- ============================================
-- MIGRATION 028: EMAIL DOMAIN CHECK
-- Safe to run more than once. Run after 027_booking.sql.
--
-- Remembers whether a lead's email domain can receive mail (a DNS MX
-- lookup, done by the app at Check sites, drafting and sending). The Gather
-- list blocks leads whose domain can't, before any Claude credit is spent.
--   ok       the domain has a mail server
--   no_mail  no mail server: every email to it bounces
--   invalid  reserved for a paid mailbox verifier (not built yet)
-- email_checked_address is the address that was checked, so a result
-- stops counting as soon as someone changes the email.
-- See OUTREACH_PLAN.md "Email domain check".
-- ============================================

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS email_check TEXT,
  ADD COLUMN IF NOT EXISTS email_checked_address TEXT,
  ADD COLUMN IF NOT EXISTS email_checked_at TIMESTAMPTZ;

ALTER TABLE leads DROP CONSTRAINT IF EXISTS leads_email_check_check;
ALTER TABLE leads ADD CONSTRAINT leads_email_check_check
  CHECK (email_check IS NULL OR email_check IN ('ok', 'no_mail', 'invalid'));

-- Make the API pick up the new columns
NOTIFY pgrst, 'reload schema';
