-- ============================================
-- MIGRATION 025: ROLES (SETTERS, CLOSERS, MANAGERS)
-- Safe to run more than once. Run after 023_home_care.sql (and after
-- 024_no_double_send.sql if that's applied; they don't depend on each other).
-- Back up the database first.
--
-- Before this, every team member saw and could change every lead.
-- Now each lead has an owner:
--   - Setters work their own leads in New and Contacted. New leads are
--     shared out to setters in turn as they're created.
--   - Moving a lead into Qualified hands it to the next closer in turn;
--     the setter no longer sees it. Closers can also view (not change)
--     setters' leads.
--   - Managers (and the owner) see and change everything, and are the
--     only ones who use the outreach tools.
--
-- Nothing changes when this first runs: every existing 'member' becomes a
-- 'manager'. Set roles afterwards in Settings → Team, then press
-- "Share out unassigned leads" once.
--
-- Roles by hand, if ever needed (in the SQL editor):
--   UPDATE team_members SET role = 'setter'
--   WHERE user_id = (SELECT id FROM profiles WHERE email = '...');
-- See OUTREACH_PLAN.md "Roles".
-- ============================================

-- ============================================
-- STEP 1: ROLES ON TEAM MEMBERS
-- ============================================

DO $$
DECLARE
  c RECORD;
BEGIN
  FOR c IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'team_members'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%''owner''%'
  LOOP
    EXECUTE format('ALTER TABLE team_members DROP CONSTRAINT %I', c.conname);
  END LOOP;
END $$;

-- Everyone keeps full access until roles are set
UPDATE team_members SET role = 'manager' WHERE role = 'member';

ALTER TABLE team_members ADD CONSTRAINT team_members_role_check
  CHECK (role IN ('owner', 'manager', 'closer', 'setter'));

-- Someone added by hand with no role gets the least access
ALTER TABLE team_members ALTER COLUMN role SET DEFAULT 'setter';

ALTER TABLE team_members
  -- Round-robin order: the lowest goes next
  ADD COLUMN IF NOT EXISTS assign_seq BIGINT NOT NULL DEFAULT 0,
  -- Off = keeps their leads but gets no new ones (holiday, left the rotation)
  ADD COLUMN IF NOT EXISTS active BOOLEAN NOT NULL DEFAULT TRUE;

CREATE SEQUENCE IF NOT EXISTS team_assign_seq;

-- ============================================
-- STEP 2: WHO OWNS EACH LEAD
-- ============================================

ALTER TABLE leads
  ADD COLUMN IF NOT EXISTS assigned_to UUID REFERENCES auth.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ,
  -- The setter who qualified it: where it goes back to, and their credit
  ADD COLUMN IF NOT EXISTS setter_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_leads_assigned_to ON leads(assigned_to);

-- ============================================
-- STEP 3: WHICH ROLE WORKS EACH STAGE
-- NULL (Lost, or a stage added later) keeps whoever has the lead
-- ============================================

ALTER TABLE stages
  ADD COLUMN IF NOT EXISTS owner_role TEXT CHECK (owner_role IN ('setter', 'closer'));

UPDATE stages SET owner_role = 'setter'
WHERE owner_role IS NULL AND lower(name) IN ('new', 'contacted');

UPDATE stages SET owner_role = 'closer'
WHERE owner_role IS NULL AND lower(name) IN ('qualified', 'proposal', 'won');

-- ============================================
-- STEP 4: HELPERS
-- SECURITY DEFINER so policies can read team_members without the caller
-- needing access to it (and without recursive policy checks)
-- ============================================

CREATE OR REPLACE FUNCTION my_role()
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM team_members WHERE user_id = auth.uid();
$$;

CREATE OR REPLACE FUNCTION is_manager()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM team_members WHERE user_id = auth.uid() AND role IN ('owner', 'manager')
  );
$$;

CREATE OR REPLACE FUNCTION role_of(p_user_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT role FROM team_members WHERE user_id = p_user_id;
$$;

-- Whether the caller may see a lead with this owner. Closers watch setters.
CREATE OR REPLACE FUNCTION can_view_owner(p_assigned_to UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_manager()
      OR (p_assigned_to IS NOT NULL AND p_assigned_to = auth.uid() AND is_team_member())
      OR (my_role() = 'closer' AND role_of(p_assigned_to) = 'setter');
$$;

CREATE OR REPLACE FUNCTION can_view_lead(p_lead_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM leads WHERE id = p_lead_id AND can_view_owner(assigned_to));
$$;

-- Changing a lead, its notes, tasks and meetings: managers, or its owner
CREATE OR REPLACE FUNCTION can_edit_lead(p_lead_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_manager()
      OR (is_team_member() AND EXISTS (
        SELECT 1 FROM leads WHERE id = p_lead_id AND assigned_to = auth.uid()
      ));
$$;

-- The next active member of a role, in turn; NULL when there's nobody.
-- A sequence, not now(): now() is fixed for a whole transaction, so a
-- 500-lead import would all go to one person.
CREATE OR REPLACE FUNCTION next_assignee(p_role TEXT)
RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user UUID;
BEGIN
  SELECT user_id INTO v_user
  FROM team_members
  WHERE role = p_role AND active
  ORDER BY assign_seq, user_id
  LIMIT 1
  FOR UPDATE;

  IF v_user IS NOT NULL THEN
    UPDATE team_members SET assign_seq = nextval('team_assign_seq') WHERE user_id = v_user;
  END IF;
  RETURN v_user;
END;
$$;

REVOKE ALL ON FUNCTION my_role() FROM PUBLIC;
REVOKE ALL ON FUNCTION is_manager() FROM PUBLIC;
REVOKE ALL ON FUNCTION role_of(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION can_view_owner(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION can_view_lead(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION can_edit_lead(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION next_assignee(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION my_role() TO authenticated;
GRANT EXECUTE ON FUNCTION is_manager() TO authenticated;
GRANT EXECUTE ON FUNCTION role_of(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION can_view_owner(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION can_view_lead(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION can_edit_lead(UUID) TO authenticated;

-- ============================================
-- STEP 5: ASSIGNING LEADS
-- In a trigger, so every way a lead is added or moved is covered: the
-- board, the lead sheet, imports, Find leads and the scheduler.
-- ============================================

CREATE OR REPLACE FUNCTION assign_lead_owner()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_stage_role TEXT;
  v_owner_role TEXT;
BEGIN
  SELECT owner_role INTO v_stage_role FROM stages WHERE id = NEW.stage_id;

  IF TG_OP = 'INSERT' THEN
    IF NEW.assigned_to IS NULL AND v_stage_role IS NOT NULL THEN
      NEW.assigned_to := next_assignee(v_stage_role);
    END IF;
    IF NEW.assigned_to IS NOT NULL THEN
      NEW.assigned_at := NOW();
    END IF;
    RETURN NEW;
  END IF;

  -- Only managers, the server's admin key and the SQL editor (no signed-in
  -- user at all) set owners by hand. Everyone else's changes to them are
  -- ignored: the rules below decide.
  IF NOT (
    is_manager()
    OR coalesce(auth.role(), '') IN ('', 'service_role')
  ) THEN
    NEW.assigned_to := OLD.assigned_to;
    NEW.setter_id := OLD.setter_id;
    NEW.assigned_at := OLD.assigned_at;
  END IF;

  -- A move to another stage, with no owner picked by hand
  IF NEW.stage_id IS DISTINCT FROM OLD.stage_id
     AND NEW.assigned_to IS NOT DISTINCT FROM OLD.assigned_to
     AND v_stage_role IS NOT NULL THEN
    v_owner_role := role_of(NEW.assigned_to);

    IF NEW.assigned_to IS NULL THEN
      -- Nobody had it (no one in that role when it arrived)
      NEW.assigned_to := next_assignee(v_stage_role);
    ELSIF v_stage_role = 'closer' AND coalesce(v_owner_role, '') <> 'closer' THEN
      -- Qualified: hand to the next closer, remember the setter
      IF v_owner_role = 'setter' THEN
        NEW.setter_id := OLD.assigned_to;
      END IF;
      NEW.assigned_to := next_assignee('closer');
    ELSIF v_stage_role = 'setter' AND v_owner_role = 'closer' AND NEW.setter_id IS NOT NULL THEN
      -- Sent back by a closer: to the setter who qualified it
      NEW.assigned_to := NEW.setter_id;
    END IF;
  END IF;

  IF NEW.assigned_to IS DISTINCT FROM OLD.assigned_to THEN
    NEW.assigned_at := NOW();
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS assign_lead_owner_insert ON leads;
CREATE TRIGGER assign_lead_owner_insert
  BEFORE INSERT ON leads
  FOR EACH ROW
  EXECUTE FUNCTION assign_lead_owner();

DROP TRIGGER IF EXISTS assign_lead_owner_update ON leads;
CREATE TRIGGER assign_lead_owner_update
  BEFORE UPDATE OF stage_id, assigned_to, setter_id, assigned_at ON leads
  FOR EACH ROW
  EXECUTE FUNCTION assign_lead_owner();

-- ============================================
-- STEP 6: POLICIES
-- Drops whatever policies exist on these tables and recreates them.
-- The scheduler's admin key bypasses all of them.
-- ============================================

DO $$
DECLARE
  t TEXT;
  p RECORD;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'pipelines', 'stages', 'leads', 'activities', 'tasks', 'meetings',
    'outreach_runs', 'outreach_emails', 'outreach_messages', 'suppression_list',
    'outreach_settings', 'dismissed_leads', 'copy_feedback', 'google_calls',
    'lead_signals'
  ] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
      FOR p IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = t LOOP
        EXECUTE format('DROP POLICY %I ON public.%I', p.policyname, t);
      END LOOP;
    END IF;
  END LOOP;

  -- Managers only: the outreach machinery
  FOREACH t IN ARRAY ARRAY['outreach_runs', 'dismissed_leads', 'copy_feedback', 'google_calls'] LOOP
    IF to_regclass('public.' || t) IS NOT NULL THEN
      EXECUTE format(
        'CREATE POLICY "Managers can manage %s" ON public.%I FOR ALL TO authenticated USING ((SELECT is_manager())) WITH CHECK ((SELECT is_manager()))',
        t, t
      );
    END IF;
  END LOOP;

  -- Everyone reads (the board needs them); managers change them
  FOREACH t IN ARRAY ARRAY['pipelines', 'stages'] LOOP
    EXECUTE format(
      'CREATE POLICY "Team members can read %s" ON public.%I FOR SELECT TO authenticated USING ((SELECT is_team_member()))',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY "Managers can change %s" ON public.%I FOR ALL TO authenticated USING ((SELECT is_manager())) WITH CHECK ((SELECT is_manager()))',
      t, t
    );
  END LOOP;

  -- A lead's notes, tasks and meetings follow the lead
  FOREACH t IN ARRAY ARRAY['activities', 'tasks', 'meetings'] LOOP
    EXECUTE format(
      'CREATE POLICY "Who sees the lead sees its %s" ON public.%I FOR SELECT TO authenticated USING ((SELECT is_manager()) OR can_view_lead(lead_id))',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY "Who can change the lead adds %s" ON public.%I FOR INSERT TO authenticated WITH CHECK (can_edit_lead(lead_id))',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY "Who can change the lead changes %s" ON public.%I FOR UPDATE TO authenticated USING (can_edit_lead(lead_id)) WITH CHECK (can_edit_lead(lead_id))',
      t, t
    );
    EXECUTE format(
      'CREATE POLICY "Who can change the lead deletes %s" ON public.%I FOR DELETE TO authenticated USING (can_edit_lead(lead_id))',
      t, t
    );
  END LOOP;
END $$;

-- Leads: managers everything; owners their own; closers also view setters'.
-- Owners can't hand a lead to someone by hand: the trigger ignores it, so
-- the update check only needs team membership (a setter's move into
-- Qualified leaves the lead with a closer, which must not be refused).
CREATE POLICY "Who may see a lead reads it"
  ON leads FOR SELECT
  TO authenticated
  USING ((SELECT is_manager()) OR can_view_owner(assigned_to));

CREATE POLICY "Managers add leads"
  ON leads FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT is_manager()));

CREATE POLICY "Managers and owners change leads"
  ON leads FOR UPDATE
  TO authenticated
  USING ((SELECT is_manager()) OR (assigned_to = (SELECT auth.uid()) AND (SELECT is_team_member())))
  WITH CHECK ((SELECT is_team_member()));

CREATE POLICY "Managers delete leads"
  ON leads FOR DELETE
  TO authenticated
  USING ((SELECT is_manager()));

-- Emails, sends and buying signals: readable with the lead (its history),
-- changed by managers
CREATE POLICY "Who sees the lead reads its outreach emails"
  ON outreach_emails FOR SELECT
  TO authenticated
  USING ((SELECT is_manager()) OR can_view_lead(lead_id));

CREATE POLICY "Managers change outreach emails"
  ON outreach_emails FOR ALL
  TO authenticated
  USING ((SELECT is_manager()))
  WITH CHECK ((SELECT is_manager()));

CREATE POLICY "Who sees the lead reads its outreach messages"
  ON outreach_messages FOR SELECT
  TO authenticated
  USING (
    (SELECT is_manager())
    OR EXISTS (
      SELECT 1 FROM outreach_emails e
      WHERE e.id = outreach_messages.email_id AND can_view_lead(e.lead_id)
    )
  );

CREATE POLICY "Managers change outreach messages"
  ON outreach_messages FOR ALL
  TO authenticated
  USING ((SELECT is_manager()))
  WITH CHECK ((SELECT is_manager()));

CREATE POLICY "Who sees the lead reads its signals"
  ON lead_signals FOR SELECT
  TO authenticated
  USING ((SELECT is_manager()) OR (lead_id IS NOT NULL AND can_view_lead(lead_id)));

CREATE POLICY "Managers change signals"
  ON lead_signals FOR ALL
  TO authenticated
  USING ((SELECT is_manager()))
  WITH CHECK ((SELECT is_manager()));

-- Anyone on the team can mark someone do-not-contact (a call can end in
-- "stop calling me"); suppressions are never removed from the app
CREATE POLICY "Team members can read suppression list"
  ON suppression_list FOR SELECT
  TO authenticated
  USING ((SELECT is_team_member()));

CREATE POLICY "Team members can add suppressions"
  ON suppression_list FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT is_team_member()));

-- Everyone reads settings (today's calls scores leads with them);
-- managers change them
CREATE POLICY "Team members can read outreach settings"
  ON outreach_settings FOR SELECT
  TO authenticated
  USING ((SELECT is_team_member()));

CREATE POLICY "Managers can update outreach settings"
  ON outreach_settings FOR UPDATE
  TO authenticated
  USING ((SELECT is_manager()))
  WITH CHECK ((SELECT is_manager()));

-- ============================================
-- STEP 7: THE SENDING MAILBOX IS A MANAGER TOOL
-- ============================================

CREATE OR REPLACE FUNCTION outreach_mailbox_allowed()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT is_manager() OR coalesce(auth.role(), '') = 'service_role';
$$;

CREATE OR REPLACE FUNCTION connect_outreach_mailbox(p_address TEXT, p_refresh_token_enc TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  INSERT INTO outreach_mailbox (id, address, refresh_token_enc, status, connected_at, connected_by, inbox_checked_at, updated_at)
  VALUES (TRUE, lower(p_address), p_refresh_token_enc, 'connected', NOW(), auth.uid(), NOW(), NOW())
  ON CONFLICT (id) DO UPDATE SET
    address = EXCLUDED.address,
    refresh_token_enc = EXCLUDED.refresh_token_enc,
    status = 'connected',
    connected_at = NOW(),
    connected_by = auth.uid(),
    inbox_checked_at = CASE
      WHEN outreach_mailbox.address = EXCLUDED.address THEN outreach_mailbox.inbox_checked_at
      ELSE NOW()
    END,
    updated_at = NOW();
END;
$$;

CREATE OR REPLACE FUNCTION disconnect_outreach_mailbox()
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  DELETE FROM outreach_mailbox WHERE id;
END;
$$;

-- ============================================
-- STEP 8: MOVING A LEAD
-- SECURITY DEFINER so it can renumber a column that holds other people's
-- leads; it checks the caller may move this one. The trigger above does
-- any handoff. Returns who has the lead afterwards.
-- Every stage change by a setter or closer must come through here: a
-- plain UPDATE that hands the lead to a closer is refused, because
-- Postgres won't let you write a row you can't see afterwards.
-- A NULL position puts it at the end of the column.
-- ============================================

DROP FUNCTION IF EXISTS move_lead(UUID, UUID, INT);

CREATE FUNCTION move_lead(
  p_lead_id UUID,
  p_new_stage_id UUID,
  p_new_position INT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_stage_id UUID;
  v_old_position INT;
  v_assigned_to UUID;
BEGIN
  IF NOT can_edit_lead(p_lead_id) THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;

  SELECT stage_id, position_index INTO v_old_stage_id, v_old_position
  FROM leads WHERE id = p_lead_id
  FOR UPDATE;

  IF p_new_position IS NULL THEN
    IF v_old_stage_id = p_new_stage_id THEN
      RETURN (SELECT assigned_to FROM leads WHERE id = p_lead_id);
    END IF;
    SELECT coalesce(max(position_index), -1) + 1 INTO p_new_position
    FROM leads WHERE stage_id = p_new_stage_id;
  END IF;

  IF v_old_stage_id = p_new_stage_id THEN
    IF p_new_position > v_old_position THEN
      UPDATE leads
      SET position_index = position_index - 1
      WHERE stage_id = p_new_stage_id
        AND position_index > v_old_position
        AND position_index <= p_new_position;
    ELSE
      UPDATE leads
      SET position_index = position_index + 1
      WHERE stage_id = p_new_stage_id
        AND position_index >= p_new_position
        AND position_index < v_old_position;
    END IF;
  ELSE
    -- Close the gap in the old stage
    UPDATE leads
    SET position_index = position_index - 1
    WHERE stage_id = v_old_stage_id
      AND position_index > v_old_position;

    -- Make space in the new stage
    UPDATE leads
    SET position_index = position_index + 1
    WHERE stage_id = p_new_stage_id
      AND position_index >= p_new_position;
  END IF;

  UPDATE leads
  SET stage_id = p_new_stage_id,
      position_index = p_new_position,
      updated_at = NOW()
  WHERE id = p_lead_id
  RETURNING assigned_to INTO v_assigned_to;

  RETURN v_assigned_to;
END;
$$;

REVOKE ALL ON FUNCTION move_lead(UUID, UUID, INT) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION move_lead(UUID, UUID, INT) TO authenticated;

-- ============================================
-- STEP 9: MANAGING THE TEAM (managers only)
-- team_members has no write policy, so these are the only way in
-- ============================================

-- Adds a signed-up user to the team, or changes a member's role. Nobody
-- can make an owner here, change the owner, or change their own role.
CREATE OR REPLACE FUNCTION set_team_member(p_user_id UUID, p_role TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  IF p_role NOT IN ('manager', 'closer', 'setter') THEN
    RAISE EXCEPTION 'Role must be manager, closer or setter' USING ERRCODE = '22023';
  END IF;
  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'You can''t change your own role' USING ERRCODE = '42501';
  END IF;
  IF role_of(p_user_id) = 'owner' THEN
    RAISE EXCEPTION 'The owner''s role can''t be changed here' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM profiles WHERE id = p_user_id) THEN
    RAISE EXCEPTION 'No account with that id' USING ERRCODE = '22023';
  END IF;

  INSERT INTO team_members (user_id, role, assign_seq)
  -- Joins the rotation at the back, not ahead of everyone
  VALUES (p_user_id, p_role, nextval('team_assign_seq'))
  ON CONFLICT (user_id) DO UPDATE SET role = EXCLUDED.role;
END;
$$;

CREATE OR REPLACE FUNCTION set_member_active(p_user_id UUID, p_active BOOLEAN)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  UPDATE team_members
  SET active = p_active,
      -- Back in the rotation at the back
      assign_seq = CASE WHEN p_active AND NOT active THEN nextval('team_assign_seq') ELSE assign_seq END
  WHERE user_id = p_user_id;
END;
$$;

-- Their leads become unassigned (managers see them, and can share them out)
CREATE OR REPLACE FUNCTION remove_team_member(p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'You can''t remove yourself' USING ERRCODE = '42501';
  END IF;
  IF role_of(p_user_id) = 'owner' THEN
    RAISE EXCEPTION 'The owner can''t be removed here' USING ERRCODE = '42501';
  END IF;
  UPDATE leads SET assigned_to = NULL WHERE assigned_to = p_user_id;
  DELETE FROM team_members WHERE user_id = p_user_id;
END;
$$;

-- Hands one lead to someone on the team, or to nobody (NULL)
CREATE OR REPLACE FUNCTION assign_lead(p_lead_id UUID, p_user_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  IF p_user_id IS NOT NULL AND role_of(p_user_id) IS NULL THEN
    RAISE EXCEPTION 'That person isn''t on the team' USING ERRCODE = '22023';
  END IF;
  UPDATE leads SET assigned_to = p_user_id WHERE id = p_lead_id;
END;
$$;

-- Gives every unassigned lead in a setter or closer stage to the next
-- person in that role. Returns how many were given out.
CREATE OR REPLACE FUNCTION share_out_unassigned()
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lead RECORD;
  v_user UUID;
  v_count INT := 0;
BEGIN
  IF NOT is_manager() THEN
    RAISE EXCEPTION 'No access' USING ERRCODE = '42501';
  END IF;
  FOR v_lead IN
    SELECT l.id, s.owner_role
    FROM leads l
    JOIN stages s ON s.id = l.stage_id
    WHERE l.assigned_to IS NULL AND s.owner_role IS NOT NULL
    ORDER BY s.order_index, l.position_index
  LOOP
    v_user := next_assignee(v_lead.owner_role);
    IF v_user IS NOT NULL THEN
      UPDATE leads SET assigned_to = v_user WHERE id = v_lead.id;
      v_count := v_count + 1;
    END IF;
  END LOOP;
  RETURN v_count;
END;
$$;

REVOKE ALL ON FUNCTION set_team_member(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION set_member_active(UUID, BOOLEAN) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION remove_team_member(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION assign_lead(UUID, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION share_out_unassigned() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION set_team_member(UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION set_member_active(UUID, BOOLEAN) TO authenticated;
GRANT EXECUTE ON FUNCTION remove_team_member(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION assign_lead(UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION share_out_unassigned() TO authenticated;

-- Make the API pick up the new functions and columns
NOTIFY pgrst, 'reload schema';
