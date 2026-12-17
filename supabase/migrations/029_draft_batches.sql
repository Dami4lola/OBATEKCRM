-- ============================================
-- MIGRATION 029: HALF-PRICE SCHEDULED DRAFTS
-- Safe to run more than once. Run after 028_email_check.sql.
--
-- The scheduler's Claude drafts go through the Message Batches API, at
-- half the price of a live call. A tick sends the drafts off; a later tick
-- saves them when the batch ends (most within an hour, at most 24h).
-- Drafts made in the Run outreach pop-up are still written straight away.
--
-- Running this turns it on. To turn it off again:
--   UPDATE outreach_settings SET value = 'false'::jsonb WHERE key = 'cron_draft_batch';
-- See OUTREACH_PLAN.md §8.
-- ============================================

-- The batch an email's draft is waiting in, and when it was sent off
ALTER TABLE outreach_emails
  ADD COLUMN IF NOT EXISTS draft_batch_id TEXT,
  ADD COLUMN IF NOT EXISTS draft_batch_at TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS idx_outreach_emails_draft_batch
  ON outreach_emails(draft_batch_id)
  WHERE draft_batch_id IS NOT NULL;

INSERT INTO outreach_settings (key, value) VALUES
  ('cron_draft_batch', 'true'::jsonb)
ON CONFLICT (key) DO NOTHING;

-- Make the API pick up the new columns
NOTIFY pgrst, 'reload schema';
