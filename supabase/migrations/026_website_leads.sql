-- ============================================
-- MIGRATION 026: LEADS FROM THE WEBSITE
-- Safe to run more than once. Run after 025_roles.sql.
--
-- Leads from www.obatek.net (the booking modal, the contact form and the
-- early-access forms) arrive in their own "Website inquiry" stage, never in
-- "New": the outreach scheduler drafts cold emails for every lead in "New"
-- (outreach_settings.source_stage_name), and an inbound lead must not get
-- a cold pitch. See the site repo's seo-rebuild-stages.md, Stage 6.
--
-- Only record_website_lead() writes them. Two callers:
--   - the CRM's booking route (027_booking.sql), with the admin key
--   - later, the site's lead-api, logging in as website_intake
-- ============================================

-- --------------------------------------------
-- STEP 1: 'website' AS A LEAD SOURCE
-- The full list from 019_lead_sources.sql, plus website
-- --------------------------------------------
DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'leads'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%lead_source%'
  LOOP
    EXECUTE format('ALTER TABLE leads DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

ALTER TABLE leads ADD CONSTRAINT leads_lead_source_check
  CHECK (lead_source IN (
    'places', 'lusha', 'import', 'manual', 'referral', 'other', 'theirstack', 'state_license', 'state_filing',
    'website'
  ));

-- --------------------------------------------
-- STEP 2: THE "WEBSITE INQUIRY" STAGE
-- First column of the pipeline that owns "New". No owner_role (025): a
-- website lead stays with whoever it's given to, or unassigned, where
-- managers see it.
-- --------------------------------------------
DO $$
DECLARE
  v_new RECORD;
BEGIN
  SELECT id, pipeline_id, order_index INTO v_new
  FROM stages
  WHERE lower(name) = 'new'
  ORDER BY created_at, id
  LIMIT 1;

  IF v_new.id IS NULL THEN
    RAISE NOTICE 'No stage named New: the Website inquiry stage was not created';
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM stages WHERE pipeline_id = v_new.pipeline_id AND lower(name) = 'website inquiry'
  ) THEN
    UPDATE stages SET order_index = order_index + 1
    WHERE pipeline_id = v_new.pipeline_id AND order_index >= v_new.order_index;

    INSERT INTO stages (pipeline_id, name, color, order_index)
    VALUES (v_new.pipeline_id, 'Website inquiry', '#0ea5e9', v_new.order_index);
  END IF;
END $$;

-- --------------------------------------------
-- STEP 3: RECORDING A WEBSITE LEAD
-- p: { form: contact | booking | early-access, name, email, company,
--      website, phone, message, page, product,
--      consent (bool), consent_version, consent_text,
--      assign_to (uuid, a new lead only) }
-- Known email: a note on that lead, which keeps its stage and owner (the
-- CRM may already be talking to them). New email: a lead in "Website
-- inquiry" plus a note. Returns the lead's id.
-- --------------------------------------------
CREATE OR REPLACE FUNCTION record_website_lead(p JSONB)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form TEXT := coalesce(p->>'form', '');
  v_email TEXT := lower(btrim(coalesce(p->>'email', '')));
  v_name TEXT := btrim(coalesce(p->>'name', ''));
  v_stage UUID;
  v_lead UUID;
  v_title TEXT;
  v_lines TEXT[] := ARRAY[]::TEXT[];
  v_consent BOOLEAN := coalesce((p->>'consent')::BOOLEAN, FALSE);
  v_assign UUID := nullif(p->>'assign_to', '')::UUID;
BEGIN
  IF v_form NOT IN ('contact', 'booking', 'early-access') THEN
    RAISE EXCEPTION 'form must be contact, booking or early-access' USING ERRCODE = '22023';
  END IF;
  IF v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' OR length(v_email) > 254 THEN
    RAISE EXCEPTION 'A valid email is needed' USING ERRCODE = '22023';
  END IF;
  IF v_name = '' THEN
    RAISE EXCEPTION 'A name is needed' USING ERRCODE = '22023';
  END IF;

  v_title := CASE v_form
    WHEN 'contact' THEN 'Website contact form'
    WHEN 'booking' THEN 'Booking request'
    ELSE 'Early access request'
  END;

  IF nullif(p->>'product', '') IS NOT NULL THEN
    v_lines := v_lines || ('Product: ' || (p->>'product'));
  END IF;
  IF nullif(p->>'page', '') IS NOT NULL THEN
    v_lines := v_lines || ('Page: ' || (p->>'page'));
  END IF;
  IF nullif(p->>'message', '') IS NOT NULL THEN
    v_lines := v_lines || ('Message: ' || (p->>'message'));
  END IF;
  IF v_form = 'early-access' THEN
    v_lines := v_lines || (
      'Consent to emails: ' || CASE WHEN v_consent THEN 'yes' ELSE 'no' END
      || coalesce(' (wording ' || nullif(p->>'consent_version', '') || ')', '')
    );
    IF v_consent AND nullif(p->>'consent_text', '') IS NOT NULL THEN
      v_lines := v_lines || ('Wording: ' || (p->>'consent_text'));
    END IF;
  END IF;

  -- One person, one lead: the most recently changed one with this email
  SELECT id INTO v_lead
  FROM leads
  WHERE lower(email) = v_email
  ORDER BY updated_at DESC NULLS LAST, created_at DESC
  LIMIT 1;

  IF v_lead IS NULL THEN
    SELECT s.id INTO v_stage
    FROM stages s
    WHERE lower(s.name) = 'website inquiry'
    ORDER BY s.created_at, s.id
    LIMIT 1;
    IF v_stage IS NULL THEN
      RAISE EXCEPTION 'The Website inquiry stage is missing (026_website_leads.sql)' USING ERRCODE = 'P0002';
    END IF;

    INSERT INTO leads (
      stage_id, position_index, contact_name, email, company_name, website, phone, notes,
      lead_source, assigned_to, casl_confirmed_at, casl_note
    )
    VALUES (
      v_stage,
      (SELECT coalesce(max(position_index), -1) + 1 FROM leads WHERE stage_id = v_stage),
      left(v_name, 200),
      v_email,
      left(nullif(btrim(coalesce(p->>'company', '')), ''), 200),
      left(nullif(btrim(coalesce(p->>'website', '')), ''), 500),
      left(nullif(btrim(coalesce(p->>'phone', '')), ''), 50),
      left(nullif(p->>'message', ''), 5000),
      'website',
      v_assign,
      CASE WHEN v_consent THEN NOW() END,
      CASE WHEN v_consent THEN left(
        'Ticked the consent box on the website early-access form'
        || coalesce(' (wording ' || nullif(p->>'consent_version', '') || ')', ''), 500
      ) END
    )
    RETURNING id INTO v_lead;
  END IF;

  INSERT INTO activities (lead_id, type, title, description)
  VALUES (v_lead, 'note', v_title, nullif(array_to_string(v_lines, E'\n'), ''));

  RETURN v_lead;
END;
$$;

-- Not for the browser: PostgREST must not expose it to anon or users
REVOKE ALL ON FUNCTION record_website_lead(JSONB) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION record_website_lead(JSONB) TO service_role;

-- --------------------------------------------
-- STEP 4: THE ROLE THE SITE'S lead-api LOGS IN AS (Stage 6)
-- NOLOGIN here; set its password and LOGIN by hand when lead-api is built:
--   ALTER ROLE website_intake WITH LOGIN PASSWORD '...';
-- It can do nothing but call record_website_lead.
-- --------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'website_intake') THEN
    CREATE ROLE website_intake NOLOGIN;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO website_intake;
GRANT EXECUTE ON FUNCTION record_website_lead(JSONB) TO website_intake;

NOTIFY pgrst, 'reload schema';
