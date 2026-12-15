-- ============================================
-- CHECK: 026_website_leads.sql and 027_booking.sql
-- Paste the whole file into the Supabase SQL editor and run it after 027.
-- It makes test users, a test lead and test meetings, and checks that the
-- database refuses double bookings, guards calls that are on a calendar,
-- and records website leads. Everything is rolled back at the end, so
-- nothing is left behind, even on the live database.
--
-- Passes: the last result says "All booking checks passed".
-- Fails: it stops with the message of the check that failed.
-- ============================================

BEGIN;

-- --------------------------------------------
-- Test people: two hosts and a setter
-- --------------------------------------------
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a000-00000000bb01', 'booking-check-host1@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000bb02', 'booking-check-host2@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000bb03', 'booking-check-setter@example.test', 'authenticated', 'authenticated');

INSERT INTO profiles (id, email)
SELECT id, email FROM auth.users WHERE email LIKE 'booking-check-%@example.test'
ON CONFLICT (id) DO NOTHING;

-- Out of the lead rotation, so real leads aren't given to them
INSERT INTO team_members (user_id, role, active) VALUES
  ('00000000-0000-4000-a000-00000000bb01', 'closer', FALSE),
  ('00000000-0000-4000-a000-00000000bb02', 'closer', FALSE),
  ('00000000-0000-4000-a000-00000000bb03', 'setter', FALSE);

INSERT INTO pipelines (id, name) VALUES ('00000000-0000-4000-a000-0000000000d0', 'Booking check');
INSERT INTO stages (id, pipeline_id, name, order_index) VALUES
  ('00000000-0000-4000-a000-0000000000d1', '00000000-0000-4000-a000-0000000000d0', 'Check stage', 0);
-- The setter's own lead
INSERT INTO leads (id, stage_id, contact_name, assigned_to) VALUES
  ('00000000-0000-4000-a000-0000000000d2', '00000000-0000-4000-a000-0000000000d1', 'Booking check lead',
   '00000000-0000-4000-a000-00000000bb03');

-- --------------------------------------------
-- The overlap rule (as the server, which books every call)
-- Host 1 has 10:00-10:30 with a 15-minute buffer: blocked until 10:45
-- --------------------------------------------
INSERT INTO meetings (id, lead_id, meeting_date, ends_at, blocked_until, title, attendee_name, host_id, source, outlook_event_id)
VALUES ('00000000-0000-4000-a000-0000000000e1', '00000000-0000-4000-a000-0000000000d2',
        '2030-01-07 10:00-05', '2030-01-07 10:30-05', '2030-01-07 10:45-05',
        'Check call', 'Check attendee', '00000000-0000-4000-a000-00000000bb01', 'setter', 'check-event-1');

CREATE FUNCTION pg_temp.try_book(p_host UUID, p_start TIMESTAMPTZ, p_minutes INT, p_buffer INT)
RETURNS BOOLEAN
LANGUAGE plpgsql
AS $$
BEGIN
  INSERT INTO meetings (lead_id, meeting_date, ends_at, blocked_until, title, attendee_name, host_id, source)
  VALUES ('00000000-0000-4000-a000-0000000000d2', p_start,
          p_start + make_interval(mins => p_minutes),
          p_start + make_interval(mins => p_minutes + p_buffer),
          'Check call', 'Check attendee', p_host, 'setter');
  RETURN TRUE;
EXCEPTION WHEN exclusion_violation THEN
  RETURN FALSE;
END;
$$;

DO $$
DECLARE
  h1 CONSTANT UUID := '00000000-0000-4000-a000-00000000bb01';
  h2 CONSTANT UUID := '00000000-0000-4000-a000-00000000bb02';
BEGIN
  ASSERT NOT pg_temp.try_book(h1, '2030-01-07 10:00-05', 30, 15), 'The same host at the same time must be refused';
  ASSERT NOT pg_temp.try_book(h1, '2030-01-07 10:15-05', 30, 15), 'A partial overlap must be refused';
  ASSERT NOT pg_temp.try_book(h1, '2030-01-07 09:45-05', 30, 15), 'A call running into the next one must be refused';
  ASSERT NOT pg_temp.try_book(h1, '2030-01-07 10:30-05', 30, 15), 'A call inside the buffer must be refused';
  ASSERT pg_temp.try_book(h1, '2030-01-07 10:45-05', 30, 15), 'A call right after the buffer should be allowed';
  ASSERT pg_temp.try_book(h2, '2030-01-07 10:00-05', 30, 15), 'Another host at the same time should be allowed';

  -- Cancelling frees the time
  UPDATE meetings SET status = 'cancelled' WHERE id = '00000000-0000-4000-a000-0000000000e1';
  ASSERT pg_temp.try_book(h1, '2030-01-07 10:00-05', 30, 0), 'A cancelled call should free its time';

  -- Meetings logged by hand (no host) are never refused
  INSERT INTO meetings (lead_id, meeting_date, title, attendee_name, attendee_role)
  VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-07 10:00-05', 'Logged', 'Someone', 'employee');
  INSERT INTO meetings (lead_id, meeting_date, title, attendee_name, attendee_role)
  VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-07 10:00-05', 'Logged again', 'Someone', 'employee');

  -- A hosted meeting needs an end and a blocked time covering it
  BEGIN
    INSERT INTO meetings (lead_id, meeting_date, title, attendee_name, host_id)
    VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-08 10:00-05', 'No end', 'Someone', h1);
    ASSERT FALSE, 'A hosted meeting without an end must be refused';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END $$;

-- The second call of the day on host 1 has an Outlook event from here on
UPDATE meetings SET outlook_event_id = 'check-event-2'
WHERE host_id = '00000000-0000-4000-a000-00000000bb01' AND meeting_date = '2030-01-07 10:45-05';

-- --------------------------------------------
-- The setter, through the API's role and policies
-- --------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000bb03","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_call UUID;
  v_new UUID;
BEGIN
  SELECT id INTO v_call FROM meetings
  WHERE host_id = '00000000-0000-4000-a000-00000000bb01' AND meeting_date = '2030-01-07 10:45-05';
  ASSERT v_call IS NOT NULL, 'The setter should see the call on their own lead';

  -- Claiming a slot: the setter's insert goes through the overlap rule too
  BEGIN
    INSERT INTO meetings (lead_id, meeting_date, ends_at, blocked_until, title, attendee_name, host_id, source)
    VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-07 11:00-05', '2030-01-07 11:30-05',
            '2030-01-07 11:45-05', 'Clash', 'Someone', '00000000-0000-4000-a000-00000000bb01', 'setter');
    ASSERT FALSE, 'A setter''s clashing booking must be refused';
  EXCEPTION WHEN exclusion_violation THEN NULL;
  END;

  INSERT INTO meetings (lead_id, meeting_date, ends_at, blocked_until, title, attendee_name, host_id, source, booked_by)
  VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-09 11:00-05', '2030-01-09 11:30-05',
          '2030-01-09 11:45-05', 'Free time', 'Someone', '00000000-0000-4000-a000-00000000bb02', 'setter',
          '00000000-0000-4000-a000-00000000bb01')
  RETURNING id INTO v_new;
  ASSERT (SELECT booked_by FROM meetings WHERE id = v_new) = '00000000-0000-4000-a000-00000000bb03',
    'booked_by should be whoever booked, whatever the insert says';

  -- Website bookings and Outlook events are the server's
  BEGIN
    INSERT INTO meetings (lead_id, meeting_date, title, attendee_name, source)
    VALUES ('00000000-0000-4000-a000-0000000000d2', '2030-01-10 11:00-05', 'Fake', 'Someone', 'website');
    ASSERT FALSE, 'A user must not add a website booking';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- A call on a calendar can't be moved, cancelled or deleted from the app
  BEGIN
    UPDATE meetings SET meeting_date = meeting_date + INTERVAL '1 day' WHERE id = v_call;
    ASSERT FALSE, 'Moving a call that is on a calendar must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE meetings SET status = 'cancelled' WHERE id = v_call;
    ASSERT FALSE, 'Cancelling a call outside the server must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    DELETE FROM meetings WHERE id = v_call;
    ASSERT FALSE, 'Deleting a booked call must be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Notes and the outcome stay editable
  UPDATE meetings SET notes = 'Went well', outcome = 'Proposal' WHERE id = v_call;
  ASSERT (SELECT notes FROM meetings WHERE id = v_call) = 'Went well', 'Notes on a booked call should be editable';

  -- Calendar logins are out of reach
  BEGIN
    PERFORM count(*) FROM calendar_connections;
    ASSERT FALSE, 'Users must not read calendar_connections';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM * FROM get_calendar_secret('00000000-0000-4000-a000-00000000bb01');
    ASSERT FALSE, 'Users must not read calendar secrets';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Their own calendar and host settings
  PERFORM connect_my_calendar('Setter@Obatek.net', 'v1.check');
  ASSERT (SELECT address FROM calendar_connection_status() WHERE user_id = '00000000-0000-4000-a000-00000000bb03')
    = 'setter@obatek.net', 'Connecting saves the address, lower-cased';
  UPDATE booking_hosts SET active = TRUE, daily_cap = 3 WHERE user_id = '00000000-0000-4000-a000-00000000bb03';
  ASSERT (SELECT active FROM booking_hosts WHERE user_id = '00000000-0000-4000-a000-00000000bb03'),
    'A user should change their own host settings';

  -- Not someone else's
  BEGIN
    INSERT INTO booking_hosts (user_id) VALUES ('00000000-0000-4000-a000-00000000bb02');
    ASSERT FALSE, 'A setter must not add host settings for someone else';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

RESET ROLE;

-- --------------------------------------------
-- Website leads (as the server)
-- --------------------------------------------
DO $$
DECLARE
  v_first UUID;
  v_again UUID;
  v_stage TEXT;
BEGIN
  v_first := record_website_lead(jsonb_build_object(
    'form', 'booking', 'name', 'Check Visitor', 'email', 'Booking-Check@Example.test',
    'company', 'Check Co', 'message', 'Hello', 'page', '/'
  ));
  SELECT s.name INTO v_stage FROM leads l JOIN stages s ON s.id = l.stage_id WHERE l.id = v_first;
  ASSERT lower(v_stage) = 'website inquiry', 'A new website lead goes to Website inquiry, not ' || v_stage;
  ASSERT (SELECT lead_source FROM leads WHERE id = v_first) = 'website', 'Its source should be website';
  ASSERT (SELECT email FROM leads WHERE id = v_first) = 'booking-check@example.test', 'Its email is lower-cased';

  v_again := record_website_lead(jsonb_build_object(
    'form', 'contact', 'name', 'Check Visitor', 'email', 'booking-check@example.test', 'message', 'Again'
  ));
  ASSERT v_again = v_first, 'The same email again should not make a second lead';
  ASSERT (SELECT count(*) FROM activities WHERE lead_id = v_first) = 2, 'Each submission adds a note';

  BEGIN
    PERFORM record_website_lead(jsonb_build_object('form', 'booking', 'name', 'X', 'email', 'not-an-email'));
    ASSERT FALSE, 'A bad email must be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;

-- Not callable from the browser
SET LOCAL ROLE anon;
DO $$
BEGIN
  PERFORM record_website_lead('{"form":"contact","name":"X","email":"x@example.test"}');
  ASSERT FALSE, 'anon must not call record_website_lead';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END $$;
RESET ROLE;

SELECT 'All booking checks passed' AS result;

ROLLBACK;
