-- ============================================
-- SEED for tests/booking-store.integration.test.ts. NEVER run this on the
-- live database: it adds test people and turns website booking on.
-- Only for a throwaway local Postgres (see the test file's header).
-- ============================================

DELETE FROM meetings WHERE lead_id IN (SELECT id FROM leads WHERE contact_name LIKE 'IT %' OR email LIKE 'it-%@example.test');
DELETE FROM activities WHERE lead_id IN (SELECT id FROM leads WHERE contact_name LIKE 'IT %' OR email LIKE 'it-%@example.test');
DELETE FROM leads WHERE contact_name LIKE 'IT %' OR email LIKE 'it-%@example.test';

INSERT INTO auth.users (id, email) VALUES
  ('00000000-0000-4000-a000-0000000011a1', 'it-host1@example.test'),
  ('00000000-0000-4000-a000-0000000011a2', 'it-host2@example.test'),
  ('00000000-0000-4000-a000-0000000011a3', 'it-setter@example.test'),
  ('00000000-0000-4000-a000-0000000011a4', 'it-setter2@example.test')
ON CONFLICT (id) DO NOTHING;
INSERT INTO profiles (id, email, full_name) VALUES
  ('00000000-0000-4000-a000-0000000011a1', 'it-host1@example.test', 'Host One'),
  ('00000000-0000-4000-a000-0000000011a2', 'it-host2@example.test', 'Host Two'),
  ('00000000-0000-4000-a000-0000000011a3', 'it-setter@example.test', 'Sam Setter'),
  ('00000000-0000-4000-a000-0000000011a4', 'it-setter2@example.test', 'Sky Setter')
ON CONFLICT (id) DO NOTHING;
INSERT INTO team_members (user_id, role, active) VALUES
  ('00000000-0000-4000-a000-0000000011a1', 'closer', FALSE),
  ('00000000-0000-4000-a000-0000000011a2', 'closer', FALSE),
  ('00000000-0000-4000-a000-0000000011a3', 'setter', FALSE),
  ('00000000-0000-4000-a000-0000000011a4', 'setter', FALSE)
ON CONFLICT (user_id) DO NOTHING;

INSERT INTO calendar_connections (user_id, address, refresh_token_enc) VALUES
  ('00000000-0000-4000-a000-0000000011a1', 'host1@obatek.net', 'v1.test'),
  ('00000000-0000-4000-a000-0000000011a2', 'host2@obatek.net', 'v1.test')
ON CONFLICT (user_id) DO UPDATE SET status = 'connected';

INSERT INTO booking_hosts (user_id, active, takes_website_calls) VALUES
  ('00000000-0000-4000-a000-0000000011a1', TRUE, TRUE),
  ('00000000-0000-4000-a000-0000000011a2', TRUE, TRUE)
ON CONFLICT (user_id) DO UPDATE SET active = TRUE, takes_website_calls = TRUE;

UPDATE booking_settings SET website_enabled = TRUE, min_notice_hours = 0, max_days_ahead = 21, slot_minutes = 30;

-- One lead for each setter
INSERT INTO leads (id, stage_id, contact_name, email, assigned_to)
SELECT '00000000-0000-4000-a000-0000000011b1', id, 'IT Lead One', 'it-lead1@example.test', '00000000-0000-4000-a000-0000000011a3'
FROM stages WHERE name = 'New' LIMIT 1;
INSERT INTO leads (id, stage_id, contact_name, email, assigned_to)
SELECT '00000000-0000-4000-a000-0000000011b2', id, 'IT Lead Two', 'it-lead2@example.test', '00000000-0000-4000-a000-0000000011a4'
FROM stages WHERE name = 'New' LIMIT 1;
