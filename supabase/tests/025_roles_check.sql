-- ============================================
-- CHECK: 025_roles.sql
-- Paste the whole file into the Supabase SQL editor and run it after 025.
-- It makes test users, a test pipeline and test leads, acts as each user,
-- and checks what they can see and do. Everything is rolled back at the
-- end, so nothing is left behind, even on the live database.
--
-- Passes: the last result says "All role checks passed".
-- Fails: it stops with the message of the check that failed.
-- ============================================

BEGIN;

-- --------------------------------------------
-- Test users: a manager, two setters, two closers
-- --------------------------------------------
INSERT INTO auth.users (id, email, aud, role) VALUES
  ('00000000-0000-4000-a000-00000000aa01', 'roles-check-manager@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000aa02', 'roles-check-setter1@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000aa03', 'roles-check-setter2@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000aa04', 'roles-check-closer1@example.test', 'authenticated', 'authenticated'),
  ('00000000-0000-4000-a000-00000000aa05', 'roles-check-closer2@example.test', 'authenticated', 'authenticated');

INSERT INTO profiles (id, email)
SELECT id, email FROM auth.users WHERE email LIKE 'roles-check-%@example.test'
ON CONFLICT (id) DO NOTHING;

-- Only the test people take part in the rotation
UPDATE team_members SET active = FALSE WHERE active;

-- All at 0: ties go by id, so setter 1 and closer 1 are first in turn
INSERT INTO team_members (user_id, role, assign_seq) VALUES
  ('00000000-0000-4000-a000-00000000aa01', 'manager', 0),
  ('00000000-0000-4000-a000-00000000aa02', 'setter', 0),
  ('00000000-0000-4000-a000-00000000aa03', 'setter', 0),
  ('00000000-0000-4000-a000-00000000aa04', 'closer', 0),
  ('00000000-0000-4000-a000-00000000aa05', 'closer', 0);

-- A pipeline of its own, so real leads don't change the counts
INSERT INTO pipelines (id, name) VALUES ('00000000-0000-4000-a000-0000000000b0', 'Roles check');
INSERT INTO stages (id, pipeline_id, name, order_index, owner_role) VALUES
  ('00000000-0000-4000-a000-0000000000b1', '00000000-0000-4000-a000-0000000000b0', 'Check new', 0, 'setter'),
  ('00000000-0000-4000-a000-0000000000b2', '00000000-0000-4000-a000-0000000000b0', 'Check qualified', 1, 'closer'),
  ('00000000-0000-4000-a000-0000000000b3', '00000000-0000-4000-a000-0000000000b0', 'Check lost', 2, NULL);

-- Six new leads, added the way an import or the scheduler adds them
INSERT INTO leads (id, stage_id, contact_name, position_index)
SELECT ('00000000-0000-4000-a000-0000000000c' || n)::uuid, '00000000-0000-4000-a000-0000000000b1', 'Check lead ' || n, n
FROM generate_series(1, 6) AS n;

INSERT INTO activities (lead_id, type, title)
SELECT id, 'note', 'Check note' FROM leads WHERE contact_name LIKE 'Check lead %';

-- The test pipeline's leads. security_invoker: the view applies the
-- caller's policies, not its owner's. Rolled back with everything else.
CREATE VIEW check_leads WITH (security_invoker = true) AS
  SELECT * FROM leads WHERE stage_id IN (
    '00000000-0000-4000-a000-0000000000b1', '00000000-0000-4000-a000-0000000000b2', '00000000-0000-4000-a000-0000000000b3'
  );
GRANT SELECT ON check_leads TO authenticated;

DO $$
BEGIN
  ASSERT (SELECT count(*) FROM check_leads WHERE assigned_to = '00000000-0000-4000-a000-00000000aa02') = 3,
    'New leads should be shared out 3 and 3: setter 1 has a different number';
  ASSERT (SELECT count(*) FROM check_leads WHERE assigned_to = '00000000-0000-4000-a000-00000000aa03') = 3,
    'New leads should be shared out 3 and 3: setter 2 has a different number';
END $$;

-- --------------------------------------------
-- Setter 1
-- --------------------------------------------
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000aa02","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_changed INT;
  v_owner UUID;
  v_first UUID;
  v_second UUID;
  v_theirs UUID;
  v_mine UUID;
BEGIN
  ASSERT (SELECT count(*) FROM check_leads) = 3, 'A setter should see only their own 3 leads';
  ASSERT (SELECT count(*) FROM activities a JOIN check_leads l ON l.id = a.lead_id) = 3,
    'A setter should see notes on their own leads only';
  ASSERT NOT is_manager(), 'A setter is not a manager';

  -- Someone else's lead can't be changed (it's invisible)
  SELECT id INTO v_theirs FROM leads
  WHERE assigned_to = '00000000-0000-4000-a000-00000000aa03' LIMIT 1;
  ASSERT v_theirs IS NULL, 'A setter should not be able to read setter 2''s leads';

  -- Can't give a lead away by hand
  SELECT id INTO v_mine FROM check_leads ORDER BY position_index LIMIT 1;
  UPDATE leads SET assigned_to = '00000000-0000-4000-a000-00000000aa03' WHERE id = v_mine;
  ASSERT (SELECT assigned_to FROM check_leads WHERE id = v_mine) = '00000000-0000-4000-a000-00000000aa02',
    'A setter changing assigned_to by hand should be ignored';

  -- Can't add or delete leads
  BEGIN
    INSERT INTO leads (stage_id, contact_name) VALUES ('00000000-0000-4000-a000-0000000000b1', 'Sneaky');
    ASSERT FALSE, 'A setter should not be able to add leads';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  DELETE FROM leads WHERE id = v_mine;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  ASSERT v_changed = 0, 'A setter should not be able to delete leads';

  -- Can't manage the team
  BEGIN
    PERFORM set_team_member('00000000-0000-4000-a000-00000000aa03', 'manager');
    ASSERT FALSE, 'A setter should not be able to change roles';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Can log a note on their own lead
  INSERT INTO activities (lead_id, type, title) VALUES (v_mine, 'call', 'Check call');

  -- A plain UPDATE can't hand a lead on (the setter couldn't see the
  -- result); the app sends stage changes through move_lead instead
  BEGIN
    UPDATE leads SET stage_id = '00000000-0000-4000-a000-0000000000b2' WHERE id = v_mine;
    ASSERT FALSE, 'A plain UPDATE into Qualified should be refused';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Qualifying hands the lead to closers in turn, and it disappears
  v_first := move_lead(v_mine, '00000000-0000-4000-a000-0000000000b2', 0);
  ASSERT v_first = '00000000-0000-4000-a000-00000000aa04', 'The first qualified lead should go to closer 1';
  ASSERT (SELECT count(*) FROM check_leads) = 2, 'A handed-off lead should leave the setter''s view';

  -- No position: the end of the column (the lead sheet's stage picker)
  SELECT id INTO v_mine FROM check_leads ORDER BY position_index LIMIT 1;
  v_second := move_lead(v_mine, '00000000-0000-4000-a000-0000000000b2', NULL);
  ASSERT v_second = '00000000-0000-4000-a000-00000000aa05', 'The second qualified lead should go to closer 2';

  -- Lost stays with the setter
  SELECT id INTO v_mine FROM check_leads ORDER BY position_index LIMIT 1;
  v_owner := move_lead(v_mine, '00000000-0000-4000-a000-0000000000b3', 0);
  ASSERT v_owner = '00000000-0000-4000-a000-00000000aa02', 'A lead moved to Lost should stay with its setter';
END $$;

-- --------------------------------------------
-- Closer 1
-- --------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000aa04","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_changed INT;
  v_mine UUID;
  v_setters UUID;
  v_owner UUID;
BEGIN
  -- Own: 1. Setters': setter 1 has 1 left, setter 2 has 3. Closer 2's: hidden.
  ASSERT (SELECT count(*) FROM check_leads) = 5, 'Closer 1 should see their 1 lead and the setters'' 4';
  ASSERT (SELECT count(*) FROM check_leads WHERE assigned_to = '00000000-0000-4000-a000-00000000aa05') = 0,
    'A closer should not see another closer''s leads';

  -- Setters' leads are view only
  SELECT id INTO v_setters FROM check_leads WHERE assigned_to = '00000000-0000-4000-a000-00000000aa03' LIMIT 1;
  UPDATE leads SET notes = 'Closer was here' WHERE id = v_setters;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  ASSERT v_changed = 0, 'A closer should not be able to change a setter''s lead';
  BEGIN
    INSERT INTO activities (lead_id, type, title) VALUES (v_setters, 'note', 'Closer note');
    ASSERT FALSE, 'A closer should not be able to add notes to a setter''s lead';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM move_lead(v_setters, '00000000-0000-4000-a000-0000000000b2', 0);
    ASSERT FALSE, 'A closer should not be able to move a setter''s lead';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  -- Their own lead: they can work it, and sending it back returns it to its setter
  SELECT id INTO v_mine FROM check_leads WHERE assigned_to = '00000000-0000-4000-a000-00000000aa04';
  UPDATE leads SET notes = 'Called them' WHERE id = v_mine;
  GET DIAGNOSTICS v_changed = ROW_COUNT;
  ASSERT v_changed = 1, 'A closer should be able to change their own lead';
  v_owner := move_lead(v_mine, '00000000-0000-4000-a000-0000000000b1', 0);
  ASSERT v_owner = '00000000-0000-4000-a000-00000000aa02', 'A lead sent back should return to the setter who qualified it';
END $$;

-- --------------------------------------------
-- Manager
-- --------------------------------------------
RESET ROLE;
SELECT set_config('request.jwt.claims', '{"sub":"00000000-0000-4000-a000-00000000aa01","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;

DO $$
DECLARE
  v_lead UUID;
BEGIN
  ASSERT (SELECT count(*) FROM check_leads) = 6, 'A manager should see every lead';
  ASSERT is_manager(), 'The manager should be a manager';

  SELECT id INTO v_lead FROM check_leads
  WHERE stage_id = '00000000-0000-4000-a000-0000000000b1'
  ORDER BY position_index LIMIT 1;
  PERFORM assign_lead(v_lead, NULL);
  ASSERT (SELECT assigned_to FROM check_leads WHERE id = v_lead) IS NULL, 'A manager should be able to unassign a lead';
  -- (Also gives out any real unassigned leads; rolled back at the end)
  ASSERT share_out_unassigned() >= 1, 'Share out should give out the unassigned lead';
  ASSERT (SELECT assigned_to FROM check_leads WHERE id = v_lead) IS NOT NULL, 'The shared-out lead should have an owner';

  -- With no closer in the rotation, a qualified lead goes to a manager (026)
  PERFORM set_member_active('00000000-0000-4000-a000-00000000aa04', FALSE);
  PERFORM set_member_active('00000000-0000-4000-a000-00000000aa05', FALSE);
  SELECT id INTO v_lead FROM check_leads
  WHERE assigned_to IN ('00000000-0000-4000-a000-00000000aa02', '00000000-0000-4000-a000-00000000aa03')
    AND stage_id = '00000000-0000-4000-a000-0000000000b1'
  LIMIT 1;
  ASSERT move_lead(v_lead, '00000000-0000-4000-a000-0000000000b2', 0) = '00000000-0000-4000-a000-00000000aa01',
    'With no closer in the rotation the lead should go to the manager';
  ASSERT (SELECT setter_id FROM check_leads WHERE id = v_lead) IS NOT NULL, 'The setter should still be recorded';
END $$;

RESET ROLE;
SELECT 'All role checks passed' AS result;

ROLLBACK;
