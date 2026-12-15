-- ============================================
-- MIGRATION 027: BOOKING CALLS ON TEAM CALENDARS
-- Safe to run more than once. Run after 026_website_leads.sql.
--
-- Anyone on the team can book a call for a host (a team member who takes
-- meetings), from the CRM, and visitors book on www.obatek.net. Times come
-- from each host's own obatek.net Outlook calendar. See OUTREACH_PLAN.md
-- "Booking calls".
--
-- No double bookings: the database refuses two booked meetings that
-- overlap for the same host (meetings_no_overlap), whoever books them and
-- however close together.
-- ============================================

-- The exclusion constraint compares a UUID with = inside a GiST index
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname = 'extensions') THEN
    CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions;
  ELSE
    CREATE EXTENSION IF NOT EXISTS btree_gist;
  END IF;
END $$;

-- ============================================
-- STEP 1: EACH HOST'S CALENDAR LOGIN
-- One row per person. The Microsoft refresh token is encrypted with
-- MAIL_TOKEN_KEY, like the sending mailbox (014). RLS on with no policies:
-- only the functions below touch it.
-- ============================================

CREATE TABLE IF NOT EXISTS calendar_connections (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  address TEXT NOT NULL,
  refresh_token_enc TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reconnect')),
  connected_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE calendar_connections ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON calendar_connections FROM anon, authenticated;

-- Connecting (or reconnecting) your own calendar
CREATE OR REPLACE FUNCTION connect_my_calendar(p_address TEXT, p_refresh_token_enc TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_team_member() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  INSERT INTO calendar_connections (user_id, address, refresh_token_enc, status, connected_at, updated_at)
  VALUES (auth.uid(), lower(p_address), p_refresh_token_enc, 'connected', NOW(), NOW())
  ON CONFLICT (user_id) DO UPDATE SET
    address = EXCLUDED.address,
    refresh_token_enc = EXCLUDED.refresh_token_enc,
    status = 'connected',
    connected_at = NOW(),
    updated_at = NOW();
  -- Their booking settings, off until they turn them on
  INSERT INTO booking_hosts (user_id) VALUES (auth.uid()) ON CONFLICT (user_id) DO NOTHING;
END;
$$;

CREATE OR REPLACE FUNCTION disconnect_my_calendar()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_team_member() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  DELETE FROM calendar_connections WHERE user_id = auth.uid();
END;
$$;

-- Who has a calendar connected, for Settings and the host picker: never the token
CREATE OR REPLACE FUNCTION calendar_connection_status()
RETURNS TABLE (user_id UUID, address TEXT, status TEXT, connected_at TIMESTAMPTZ)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_team_member() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY SELECT c.user_id, c.address, c.status, c.connected_at FROM calendar_connections c;
END;
$$;

-- For the server only (the admin key): ciphertext, decrypted with MAIL_TOKEN_KEY
CREATE OR REPLACE FUNCTION get_calendar_secret(p_user_id UUID)
RETURNS TABLE (address TEXT, refresh_token_enc TEXT, status TEXT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT c.address, c.refresh_token_enc, c.status FROM calendar_connections c WHERE c.user_id = p_user_id;
END;
$$;

-- Token rotation and "needs reconnecting". NULL = unchanged. Server only.
CREATE OR REPLACE FUNCTION update_calendar_connection(
  p_user_id UUID,
  p_refresh_token_enc TEXT DEFAULT NULL,
  p_status TEXT DEFAULT NULL
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF coalesce(auth.role(), '') <> 'service_role' THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  UPDATE calendar_connections SET
    refresh_token_enc = coalesce(p_refresh_token_enc, refresh_token_enc),
    status = coalesce(p_status, status),
    updated_at = NOW()
  WHERE user_id = p_user_id;
END;
$$;

-- ============================================
-- STEP 2: HOSTS AND THEIR HOURS
-- One row per person who takes meetings. They change their own; managers
-- change anyone's. weekly_hours is in the host's time zone:
--   {"mon": [["09:00", "12:00"], ["13:00", "17:00"]], "tue": [...], ...}
-- ============================================

CREATE TABLE IF NOT EXISTS booking_hosts (
  user_id UUID PRIMARY KEY REFERENCES profiles(id) ON DELETE CASCADE,
  -- Off = no new bookings (holiday, not taking calls)
  active BOOLEAN NOT NULL DEFAULT FALSE,
  -- In the website's round robin
  takes_website_calls BOOLEAN NOT NULL DEFAULT FALSE,
  timezone TEXT NOT NULL DEFAULT 'America/Toronto',
  weekly_hours JSONB NOT NULL DEFAULT '{
    "mon": [["09:00", "17:00"]],
    "tue": [["09:00", "17:00"]],
    "wed": [["09:00", "17:00"]],
    "thu": [["09:00", "17:00"]],
    "fri": [["09:00", "17:00"]]
  }'::jsonb CHECK (jsonb_typeof(weekly_hours) = 'object'),
  -- Kept free after each meeting (and before, when offering times)
  buffer_minutes INT NOT NULL DEFAULT 15 CHECK (buffer_minutes BETWEEN 0 AND 120),
  -- Most booked calls a day
  daily_cap INT NOT NULL DEFAULT 4 CHECK (daily_cap BETWEEN 1 AND 20),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE booking_hosts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Team members can read hosts" ON booking_hosts;
CREATE POLICY "Team members can read hosts"
  ON booking_hosts FOR SELECT
  TO authenticated
  USING ((SELECT is_team_member()));

DROP POLICY IF EXISTS "Hosts and managers add host settings" ON booking_hosts;
CREATE POLICY "Hosts and managers add host settings"
  ON booking_hosts FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT is_manager()) OR (user_id = (SELECT auth.uid()) AND (SELECT is_team_member())));

DROP POLICY IF EXISTS "Hosts and managers change host settings" ON booking_hosts;
CREATE POLICY "Hosts and managers change host settings"
  ON booking_hosts FOR UPDATE
  TO authenticated
  USING ((SELECT is_manager()) OR (user_id = (SELECT auth.uid()) AND (SELECT is_team_member())))
  WITH CHECK ((SELECT is_manager()) OR (user_id = (SELECT auth.uid()) AND (SELECT is_team_member())));

DROP POLICY IF EXISTS "Managers remove hosts" ON booking_hosts;
CREATE POLICY "Managers remove hosts"
  ON booking_hosts FOR DELETE
  TO authenticated
  USING ((SELECT is_manager()));

-- ============================================
-- STEP 3: SETTINGS FOR EVERY HOST (one row, managers change it)
-- ============================================

CREATE TABLE IF NOT EXISTS booking_settings (
  id BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (id),
  -- Booking on www.obatek.net. Off = the site shows its request form.
  website_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  slot_minutes INT NOT NULL DEFAULT 30 CHECK (slot_minutes IN (15, 20, 30, 45, 60)),
  -- Website bookings only; the team can book from 15 minutes ahead
  min_notice_hours INT NOT NULL DEFAULT 24 CHECK (min_notice_hours BETWEEN 0 AND 336),
  max_days_ahead INT NOT NULL DEFAULT 21 CHECK (max_days_ahead BETWEEN 1 AND 90),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO booking_settings (id) VALUES (TRUE) ON CONFLICT (id) DO NOTHING;

ALTER TABLE booking_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Team members can read booking settings" ON booking_settings;
CREATE POLICY "Team members can read booking settings"
  ON booking_settings FOR SELECT
  TO authenticated
  USING ((SELECT is_team_member()));

DROP POLICY IF EXISTS "Managers change booking settings" ON booking_settings;
CREATE POLICY "Managers change booking settings"
  ON booking_settings FOR UPDATE
  TO authenticated
  USING ((SELECT is_manager()))
  WITH CHECK ((SELECT is_manager()));

-- ============================================
-- STEP 4: BOOKED MEETINGS
-- Meetings logged by hand keep host_id NULL and are unaffected.
-- ============================================

ALTER TABLE meetings
  ADD COLUMN IF NOT EXISTS host_id UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS booked_by UUID REFERENCES profiles(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ends_at TIMESTAMPTZ,
  -- ends_at plus the host's buffer: what the overlap rule compares
  ADD COLUMN IF NOT EXISTS blocked_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'manual',
  ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'booked',
  ADD COLUMN IF NOT EXISTS outlook_event_id TEXT,
  ADD COLUMN IF NOT EXISTS join_url TEXT;

-- A website booking doesn't know the attendee's role
ALTER TABLE meetings ALTER COLUMN attendee_role DROP NOT NULL;

ALTER TABLE meetings DROP CONSTRAINT IF EXISTS meetings_source_check;
ALTER TABLE meetings ADD CONSTRAINT meetings_source_check
  CHECK (source IN ('manual', 'setter', 'website'));

ALTER TABLE meetings DROP CONSTRAINT IF EXISTS meetings_status_check;
ALTER TABLE meetings ADD CONSTRAINT meetings_status_check
  CHECK (status IN ('booked', 'cancelled'));

-- A meeting with a host has an end, and its blocked time covers it.
-- Spelled out with IS NOT NULL: a CHECK that comes out NULL passes.
ALTER TABLE meetings DROP CONSTRAINT IF EXISTS meetings_host_times_check;
ALTER TABLE meetings ADD CONSTRAINT meetings_host_times_check
  CHECK (
    host_id IS NULL
    OR (
      ends_at IS NOT NULL AND blocked_until IS NOT NULL
      AND ends_at > meeting_date AND blocked_until >= ends_at
    )
  );

DO $$
BEGIN
  -- THE DOUBLE-BOOKING RULE: two booked meetings of one host never overlap
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'meetings_no_overlap') THEN
    ALTER TABLE meetings ADD CONSTRAINT meetings_no_overlap
      EXCLUDE USING gist (host_id WITH =, tstzrange(meeting_date, blocked_until, '[)') WITH &&)
      WHERE (status = 'booked' AND host_id IS NOT NULL);
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_meetings_host_date ON meetings(host_id, meeting_date) WHERE host_id IS NOT NULL;

-- Once a meeting is on someone's Outlook calendar, only the server (which
-- also changes Outlook) moves it, cancels it, changes its host or deletes
-- it. Otherwise an edit in the meeting form would leave the CRM and the
-- calendar disagreeing. Notes, outcome and the attendee stay editable.
CREATE OR REPLACE FUNCTION guard_booked_meeting()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_server BOOLEAN := coalesce(auth.role(), '') IN ('', 'service_role');
BEGIN
  IF v_server THEN
    RETURN coalesce(NEW, OLD);
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.source = 'website' OR NEW.outlook_event_id IS NOT NULL OR NEW.join_url IS NOT NULL THEN
      RAISE EXCEPTION 'Book calls through the booking screen' USING ERRCODE = '42501';
    END IF;
    IF NEW.host_id IS NOT NULL OR NEW.source = 'setter' THEN
      NEW.booked_by := auth.uid();
    END IF;
    RETURN NEW;
  END IF;

  IF OLD.outlook_event_id IS NULL THEN
    RETURN coalesce(NEW, OLD);
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'booked' THEN
      RAISE EXCEPTION 'Cancel the call first: it is on the host''s calendar' USING ERRCODE = '42501';
    END IF;
    RETURN OLD;
  END IF;

  IF NEW.meeting_date IS DISTINCT FROM OLD.meeting_date
     OR NEW.ends_at IS DISTINCT FROM OLD.ends_at
     OR NEW.blocked_until IS DISTINCT FROM OLD.blocked_until
     OR NEW.host_id IS DISTINCT FROM OLD.host_id
     OR NEW.status IS DISTINCT FROM OLD.status
     OR NEW.source IS DISTINCT FROM OLD.source
     OR NEW.booked_by IS DISTINCT FROM OLD.booked_by
     OR NEW.outlook_event_id IS DISTINCT FROM OLD.outlook_event_id
     OR NEW.join_url IS DISTINCT FROM OLD.join_url
     OR NEW.lead_id IS DISTINCT FROM OLD.lead_id THEN
    RAISE EXCEPTION 'This call is on the host''s calendar: cancel it and book a new time instead' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_booked_meeting_insert ON meetings;
CREATE TRIGGER guard_booked_meeting_insert
  BEFORE INSERT ON meetings
  FOR EACH ROW
  EXECUTE FUNCTION guard_booked_meeting();

DROP TRIGGER IF EXISTS guard_booked_meeting_change ON meetings;
CREATE TRIGGER guard_booked_meeting_change
  BEFORE UPDATE OR DELETE ON meetings
  FOR EACH ROW
  EXECUTE FUNCTION guard_booked_meeting();

-- ============================================
-- STEP 5: FUNCTIONS
-- ============================================

REVOKE ALL ON FUNCTION connect_my_calendar(TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION disconnect_my_calendar() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION calendar_connection_status() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION get_calendar_secret(UUID) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION update_calendar_connection(UUID, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION guard_booked_meeting() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION connect_my_calendar(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION disconnect_my_calendar() TO authenticated;
GRANT EXECUTE ON FUNCTION calendar_connection_status() TO authenticated;
GRANT EXECUTE ON FUNCTION get_calendar_secret(UUID) TO service_role;
GRANT EXECUTE ON FUNCTION update_calendar_connection(UUID, TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
