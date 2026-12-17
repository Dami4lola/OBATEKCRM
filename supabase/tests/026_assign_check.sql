-- ============================================
-- CHECK: 026_assign_fallback_and_pick.sql
-- Paste the whole file into the Supabase SQL editor and run it after 026.
-- Same way as 025_roles_check.sql: test users, a test pipeline, acts as
-- each user, and rolls everything back at the end.
--
-- Passes: the last result says "All assignment checks passed".
-- Fails: it stops with the message of the check that failed.
-- ============================================

BEGIN;

-- --------------------------------------------
-- Test users: a manager, two setters, a closer
-- --------------------------------------------
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a000-00000000ab01', 'assign-check-manager@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000ab02', 'assign-check-setter1@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000ab03', 'assign-check-setter2@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000ab04', 'assign-check-closer@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000ab05', 'assign-check-outsider@example.test', 'authenticated', 'authenticated');

INSERT INTO profiles (id, email)
SELECT id, email FROM auth.users WHERE email LIKE 'assign-check-%@example.test'
ON CONFLICT (id) DO NOTHING;

-- Only the test people take part in the rotation (the owner too is
-- switched off, so the manager fallback can only pick the test manager)
UPDATE team_members SET active = FALSE WHERE active;

-- The outsider signed up but isn't on the team
INSERT INTO team_members (user_id, role, assign_seq) VALUES
  ('00000000-0000-4000-a000-00000000ab01', 'manager', 0),
  ('00000000-0000-4000-a000-00000000ab02', 'setter', 0),
  ('00000000-0000-4000-a000-00000000ab03', 'setter', 0),
  ('00000000-0000-4000-a000-00000000ab04', 'closer', 0);

INSERT INTO pipelines (id, name) VALUES ('00000000-0000-4000-a000-0000000000d0', 'Assign check');
INSERT INTO stages (id, pipeline_id, name, order_index, owner_role) VALUES
  ('00000000-0000-4000-a000-0000000000d1', '00000000-0000-4000-a000-0000000000d0', 'Check new', 0, 'setter'),
  ('00000000-0000-4000-a000-0000000000d2', '00000000-0000-4000-a000-0000000000d0', 'Check qualified', 1, 'closer');

-- Four leads for setter 1
INSERT INTO leads (id, stage_id, contact_name, position_index, assigned_to)
SELECT ('00000000-0000-4000-a000-0000000000e' || n)::uuid, '00000000-0000-4000-a000-0000000000d1',
       'Assign lead ' || n, n, '00000000-0000-4000-a000-00000000ab02'
FROM generate_series(1, 4) AS n;

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM leads WHERE contact_name LIKE 'Assign lead %'
          AND assigned_to = '00000000-0000-4000-a000-00000000ab02') = 4,
    'An owner given on insert should be kept';
END $$;

-- The closer is out of the rotation from here on
UPDATE team_members SET active = FALSE WHERE user_id = '00000000-0000-4000-a000-00000000ab04';

-- --------------------------------------------
-- Setter 1: qualifying with no closer free
-- --------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000ab02","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  ASSERT move_lead('00000000-0000-4000-a000-0000000000e1', '00000000-0000-4000-a000-0000000000d2', 0)
         = '00000000-0000-4000-a000-00000000ab01',
    'With no closer in the rotation, a setter''s qualified lead should go to the manager';

  -- Can't pick who gets leads
  BEGIN
    PERFORM pick_assignees(ARRAY['00000000-0000-4000-a000-00000000ab02']::uuid[], 1);
    ASSERT FALSE, 'A setter should not be able to call pick_assignees';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END $$;

RESET ROLE;

DO $$
BEGIN
  ASSERT (SELECT setter_id FROM leads WHERE id = '00000000-0000-4000-a000-0000000000e1')
         = '00000000-0000-4000-a000-00000000ab02',
    'The setter should still be recorded on a lead that went to a manager';
END $$;

-- With the managers out of the rotation too, it waits unassigned as before
UPDATE team_members SET active = FALSE WHERE user_id = '00000000-0000-4000-a000-00000000ab01';

SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000ab02","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  ASSERT move_lead('00000000-0000-4000-a000-0000000000e2', '00000000-0000-4000-a000-0000000000d2', 0) IS NULL,
    'With no closer and no manager in the rotation, the lead should be left unassigned';
END $$;

RESET ROLE;
UPDATE team_members SET active = TRUE WHERE user_id = '00000000-0000-4000-a000-00000000ab01';

-- --------------------------------------------
-- Closer: sending back still returns it to its setter
-- --------------------------------------------
UPDATE team_members SET active = TRUE WHERE user_id = '00000000-0000-4000-a000-00000000ab04';

SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000ab02","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  ASSERT move_lead('00000000-0000-4000-a000-0000000000e3', '00000000-0000-4000-a000-0000000000d2', 0)
         = '00000000-0000-4000-a000-00000000ab04',
    'With a closer in the rotation, the lead should go to the closer as before';
END $$;

RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000ab04","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
BEGIN
  ASSERT move_lead('00000000-0000-4000-a000-0000000000e3', '00000000-0000-4000-a000-0000000000d1', 0)
         = '00000000-0000-4000-a000-00000000ab02',
    'A lead sent back by a closer should return to its setter';
END $$;

-- --------------------------------------------
-- Manager: picking who gets a batch
-- --------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000ab01","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_ids UUID[];
  v_next UUID[];
  v_pair UUID[] := ARRAY['00000000-0000-4000-a000-00000000ab02', '00000000-0000-4000-a000-00000000ab03']::uuid[];
BEGIN
  v_ids := pick_assignees(v_pair, 4);
  ASSERT array_length(v_ids, 1) = 4, 'pick_assignees should return one id per lead';
  ASSERT (SELECT count(*) FROM unnest(v_ids) AS id WHERE id = v_pair[1]) = 2
     AND (SELECT count(*) FROM unnest(v_ids) AS id WHERE id = v_pair[2]) = 2,
    'Two people should get two leads each';
  ASSERT v_ids[1] <> v_ids[2] AND v_ids[1] = v_ids[3], 'The two should take turns';

  -- The turn carries on into the next call
  v_next := pick_assignees(v_pair, 1);
  ASSERT v_next[1] = v_ids[1], 'The next call should carry on the turn';

  -- One person gets them all, even out of the rotation
  ASSERT pick_assignees(ARRAY['00000000-0000-4000-a000-00000000ab04']::uuid[], 3)
         = ARRAY['00000000-0000-4000-a000-00000000ab04', '00000000-0000-4000-a000-00000000ab04', '00000000-0000-4000-a000-00000000ab04']::uuid[],
    'One person picked should get every lead';

  -- Nothing to pick: an empty list back (the routes' upfront check)
  ASSERT pick_assignees(v_pair, 0) = ARRAY[]::uuid[], 'A count of 0 should return an empty list';

  -- Someone not on the team is refused
  BEGIN
    PERFORM pick_assignees(ARRAY['00000000-0000-4000-a000-00000000ab05']::uuid[], 1);
    ASSERT FALSE, 'Someone not on the team should be refused';
  EXCEPTION WHEN invalid_parameter_value THEN NULL;
  END;
END $$;

RESET ROLE;
SELECT 'All assignment checks passed' AS result;

ROLLBACK;
